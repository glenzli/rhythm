import {
  barTicks, durations, id, MAX_BARS, MAX_TRACKS, meters, newPianoTracks, newTrack, NOTE_GRID, pitchAllowed, PPQ, validateScore,
  type Instrument, type KeySignature, type Meter, type Score, type Track,
} from './score';
import { translator, type Translate } from '../i18n';

export const MAX_MIDI_BYTES = 8 * 1024 * 1024;
export function isMidiFile(name: string) { return /\.midi?$/i.test(name); }

interface MidiNote { start: number; end: number; channel: number; pitch: number; program: number }
interface MidiMeta { tick: number; type: number; data: Uint8Array }
interface MidiTrack { name: string; notes: MidiNote[]; end: number; programs: Map<number, number>; meta: MidiMeta[] }
type Warnings = Set<string>;

const decoder = new TextDecoder();
const originalLabels = translator('zh-CN');
const measureLimit = 'MIDI 乐谱超过 64 小节，请分段导入';
const trackLimit = 'MIDI 乐谱超过 12 个谱表，请分组导入';
const noteLimit = 'MIDI 文件包含过多音符，请分段导入';
const maxNotes = MAX_BARS * MAX_TRACKS * (barTicks('4/4') / NOTE_GRID) * 6;
const shortened = '同一谱表内重叠或不等长的音符已缩短';

function invalidMidi(): never { throw new Error('MIDI 文件格式无效或不完整'); }
function shortName(text: string, length: number) {
  return text.replace(/\p{Cc}/gu, '').trim().slice(0, length).replace(/[\uD800-\uDBFF]$/, '');
}

class MidiReader {
  private offset = 0;
  constructor(private readonly bytes: Uint8Array) {}
  get done() { return this.offset === this.bytes.length; }
  take(size: number) {
    const start = this.offset;
    if (size > this.bytes.length - start) invalidMidi();
    this.offset += size;
    return this.bytes.subarray(start, this.offset);
  }
  byte() {
    if (this.done) invalidMidi();
    return this.bytes[this.offset++];
  }
  uint16() { return this.byte() * 256 + this.byte(); }
  uint32() { return this.uint16() * 65536 + this.uint16(); }
  variable() {
    let value = 0;
    for (let index = 0; index < 4; index++) {
      const byte = this.byte();
      value = value * 128 + (byte & 0x7f);
      if (byte < 0x80) return value;
    }
    invalidMidi();
  }
  chunk() {
    const type = String.fromCharCode(...this.take(4));
    return { type, data: this.take(this.uint32()) };
  }
}

function readTrack(data: Uint8Array, warnings: Warnings): MidiTrack {
  const reader = new MidiReader(data);
  const track: MidiTrack = { name: '', notes: [], end: 0, programs: new Map(), meta: [] };
  const pending = new Map<number, Omit<MidiNote, 'end'>>();
  let tick = 0;
  let runningStatus = 0;
  let hasEnd = false;
  function finish(note: Omit<MidiNote, 'end'>) {
    if (track.notes.length === maxNotes) throw new Error(noteLimit);
    track.notes.push({ ...note, end: tick });
  }
  while (!reader.done) {
    tick += reader.variable();
    const first = reader.byte();
    const status = first >= 0x80 ? first : runningStatus;
    if (status >= 0xf0) {
      runningStatus = 0;
      if (status === 0xff) {
        const type = reader.byte();
        const data = reader.take(reader.variable());
        if (type === 0x03 && !track.name) track.name = shortName(decoder.decode(data), 80);
        if (type === 0x51 || type === 0x58 || type === 0x59) track.meta.push({ tick, type, data });
        if (type === 0x2f) {
          if (data.length || !reader.done) invalidMidi();
          hasEnd = true;
          break;
        }
      } else if (status === 0xf0 || status === 0xf7) {
        reader.take(reader.variable());
      } else {
        invalidMidi();
      }
      continue;
    }
    if (status < 0x80) invalidMidi();
    runningStatus = status;
    const command = status >> 4;
    const channel = status & 15;
    const value = first < 0x80 ? first : reader.byte();
    const secondary = command === 0xc || command === 0xd ? 0 : reader.byte();
    if (value >= 0x80 || secondary >= 0x80) invalidMidi();
    if (command === 0xc) track.programs.set(channel, value);
    if ((command === 0xb && value === 64 && secondary >= 64) || command === 0xe && (value !== 0 || secondary !== 64)) {
      warnings.add('延音踏板和弯音未写入谱面');
    }
    if (command !== 0x8 && command !== 0x9) continue;
    const key = channel * 128 + value;
    const open = pending.get(key);
    if (open) {
      finish(open);
      pending.delete(key);
    }
    if (command === 0x9 && secondary > 0) {
      if (open) warnings.add(shortened);
      pending.set(key, { start: tick, channel, pitch: value, program: track.programs.get(channel) ?? 0 });
    }
  }
  if (!hasEnd) invalidMidi();
  if (pending.size) warnings.add('缺少结束事件的 MIDI 音符已在轨道末尾收束');
  pending.forEach(finish);
  return { ...track, end: tick };
}

function fixedSetting<T>(meta: MidiMeta[], type: number, fallback: T, read: (data: Uint8Array) => T, error: string): T {
  const events = meta.filter(event => event.type === type).sort((a, b) => a.tick - b.tick);
  const setting = events[0]?.tick === 0 ? read(events[0].data) : fallback;
  if (events.some(event => read(event.data) !== setting)) throw new Error(error);
  return setting;
}

const midiKeys: Record<number, KeySignature> = {
  0: 'C', 1: 'G', 2: 'D', 3: 'A', 255: 'F', 254: 'Bb', 253: 'Eb', 256: 'Am', 510: 'Gm',
};
const alternateDrums: Record<number, number> = { 35: 36, 40: 38, 44: 42 };

function midiInstrument(channel: number, program: number): Instrument {
  if (channel === 9) return 'drums';
  return program >= 24 && program <= 31 ? 'guitar' : 'piano';
}

interface Lane { channel: number; program: number; notes: MidiNote[] }
function trackLanes(track: MidiTrack) {
  const lanes = new Map<string, Lane>();
  for (const note of track.notes) {
    const key = note.channel + ':' + midiInstrument(note.channel, note.program);
    let lane = lanes.get(key);
    if (!lane) {
      lane = { channel: note.channel, program: note.program, notes: [] };
      lanes.set(key, lane);
    }
    lane.notes.push(note);
  }
  if (!lanes.size && track.name) {
    for (const [channel, program] of track.programs) lanes.set(String(channel), { channel, program, notes: [] });
  }
  return [...lanes.values()].sort((a, b) => a.channel - b.channel);
}

interface GridNote { start: number; end: number; pitch: number }
function gridNotes(lane: Lane, instrument: Instrument, ticksPerBeat: number, warnings: Warnings): GridNote[] {
  const ratio = PPQ / ticksPerBeat;
  const result: GridNote[] = [];
  for (const note of lane.notes) {
    const pitch = instrument === 'drums' ? alternateDrums[note.pitch] ?? note.pitch : note.pitch;
    const supported = pitchAllowed(instrument, pitch);
    if (!supported || pitch !== note.pitch) warnings.add('超出音域或未支持的鼓音已跳过或映射到近似音色');
    if (!supported) continue;
    const start = Math.round(note.start * ratio / NOTE_GRID) * NOTE_GRID;
    const end = Math.max(start + NOTE_GRID, Math.round(note.end * ratio / NOTE_GRID) * NOTE_GRID);
    if (Math.abs(start - note.start * ratio) > .001 || Math.abs(end - note.end * ratio) > .001) {
      warnings.add('音符已对齐到最近的十六分音符网格');
    }
    result.push({ start, end, pitch });
  }
  return result.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
}

function crossesHands(notes: GridNote[]) {
  const ends = [0, 0];
  for (const note of notes) {
    const hand = Number(note.pitch < 60);
    if (ends[1 - hand] > note.start) return true;
    ends[hand] = Math.max(ends[hand], note.end);
  }
  return false;
}

function writeLane(track: Track, notes: GridNote[], capacity: number, warnings: Warnings) {
  for (let index = 0; index < notes.length;) {
    const head = notes[index++];
    const pitches = new Set([head.pitch]);
    let end = head.end;
    while (notes[index]?.start === head.start) {
      const note = notes[index++];
      pitches.add(note.pitch);
      if (note.end !== end) warnings.add(shortened);
      end = Math.min(end, note.end);
    }
    if (pitches.size > 6) throw new Error('MIDI 和弦超过单谱表支持的 6 个音高');
    if (notes[index] && notes[index].start < end) {
      end = notes[index].start;
      warnings.add(shortened);
    }
    for (let position = head.start; position < end;) {
      const bar = Math.floor(position / capacity);
      const start = position % capacity;
      if (!track.measures[bar]) throw new Error(measureLimit);
      const available = Math.min(end - position, capacity - start);
      const duration = durations.find(item => item.ticks <= available)!.ticks;
      track.measures[bar].push({ start, duration, pitches: [...pitches] });
      position += duration;
      if (position < end) warnings.add('较长音符已拆成当前谱面支持的时值');
    }
  }
}

function namedHand(name: string) {
  const match = /(?:右手|左手|\s+(?:right hand|left hand|rh|lh))$/i.exec(name);
  if (!match) return;
  return { group: name.slice(0, match.index).trim().toLowerCase(),
    clef: /左手|left hand|lh/i.test(match[0]) ? 'bass' as const : 'treble' as const };
}

/** Imports beat-based SMF 0/1 into the editable, single-voice-per-staff score. */
export function importMidi(bytes: Uint8Array, name: string, t: Translate = originalLabels): { score: Score; warnings: string[] } {
  if (bytes.length > MAX_MIDI_BYTES) throw new Error('MIDI 文件过大');
  const reader = new MidiReader(bytes);
  const header = reader.chunk();
  if (header.type !== 'MThd') invalidMidi();
  const fields = new MidiReader(header.data);
  const format = fields.uint16();
  const trackCount = fields.uint16();
  const ticksPerBeat = fields.uint16();
  if (format > 1 || (ticksPerBeat & 0x8000)) throw new Error('仅支持按拍计时的标准 MIDI 0 和 1 格式');
  if (!ticksPerBeat || !trackCount || (format === 0 && trackCount !== 1)) invalidMidi();
  const warnings: Warnings = new Set();
  const parsed: MidiTrack[] = [];
  let noteCount = 0;
  while (!reader.done) {
    const chunk = reader.chunk();
    if (chunk.type !== 'MTrk') continue;
    if (parsed.length === trackCount) invalidMidi();
    const track = readTrack(chunk.data, warnings);
    noteCount += track.notes.length;
    if (noteCount > maxNotes) throw new Error(noteLimit);
    parsed.push(track);
  }
  if (parsed.length !== trackCount) invalidMidi();

  const meta = parsed.flatMap(track => track.meta);
  const tempo = fixedSetting(meta, 0x51, 500_000, data => {
    if (data.length !== 3) invalidMidi();
    return data[0] * 65536 + data[1] * 256 + data[2];
  }, '当前版本支持全曲固定速度');
  const preciseBpm = 60_000_000 / tempo;
  const bpm = Math.round(preciseBpm);
  if (bpm < 30 || bpm > 300) throw new Error('速度应介于 30–300 BPM');
  if (Math.abs(bpm - preciseBpm) > .01) warnings.add('速度已取整到最接近的 BPM');
  const signature = fixedSetting(meta, 0x58, '4/4', data => {
    if (data.length !== 4) invalidMidi();
    return data[0] + '/' + 2 ** data[1];
  }, '当前版本支持全曲固定拍号') as Meter;
  if (!meters.includes(signature)) throw new Error('当前版本支持 2/4、3/4、4/4 和 6/8 拍号');
  const keyCode = fixedSetting(meta, 0x59, 0, data => {
    if (data.length !== 2 || (data[0] > 7 && data[0] < 249) || data[1] > 1) invalidMidi();
    return data[0] + data[1] * 256;
  }, '当前版本支持全曲固定调号');
  if (!midiKeys[keyCode]) warnings.add('未支持的调号已用 C 大调记谱，音高保持原样');
  const capacity = barTicks(signature);
  const tracks: Track[] = [];
  let end = parsed.reduce((max, track) => Math.max(max, track.end), 0) * PPQ / ticksPerBeat;
  const entries = parsed.flatMap(track => {
    const lanes = trackLanes(track);
    return lanes.map(lane => ({ lane, name: lanes.length === 1 ? track.name : shortName(track.name, 65)
      + (track.name ? ' · ' : '') + t('通道 {n}', { n: lane.channel + 1 }) }));
  });
  if (entries.length > MAX_TRACKS) throw new Error(trackLimit);
  const parts = entries.map(({ lane, name }) => {
    let instrument = midiInstrument(lane.channel, lane.program);
    if (instrument === 'guitar' && lane.notes.some(note => !pitchAllowed('guitar', note.pitch))) instrument = 'piano';
    if (lane.channel !== 9 && lane.notes.some(note => note.program !== 0 && (note.program !== 24 || instrument !== 'guitar'))) {
      warnings.add('未支持的乐器音色已映射到钢琴或尼龙弦吉他');
    }
    const notes = gridNotes(lane, instrument, ticksPerBeat, warnings);
    for (const note of notes) end = Math.max(end, note.end);
    return { name, instrument, notes };
  });
  const count = Math.max(1, Math.ceil(end / capacity - 1e-9));
  if (count > MAX_BARS) throw new Error(measureLimit);
  if (noteCount && !parts.some(part => part.notes.length)) throw new Error('MIDI 文件中没有可导入的音高');
  const hands = new Map<string, Track[]>();
  for (const { name, instrument, notes } of parts) {
    const hand = instrument === 'piano' ? namedHand(name) : undefined;
    if (instrument === 'piano' && !hand && crossesHands(notes)) {
      const pair = newPianoTracks(count, t);
      for (const [index, track] of pair.entries()) {
        if (name) track.name = shortName(t(index ? '{name}左手' : '{name}右手', { name: shortName(name, 65) }), 80);
        writeLane(track, notes.filter(note => (index === 1) === (note.pitch < 60)), capacity, warnings);
      }
      tracks.push(...pair);
    } else {
      const track = newTrack(instrument, count, name || t('音轨 {n}', { n: tracks.length + 1 }));
      if (hand) {
        track.clef = hand.clef;
        const group = hands.get(hand.group) ?? [];
        group.push(track);
        hands.set(hand.group, group);
      } else if (instrument === 'piano' && notes.length && notes.every(note => note.pitch < 60)) track.clef = 'bass';
      writeLane(track, notes, capacity, warnings);
      tracks.push(track);
    }
    if (tracks.length > MAX_TRACKS) throw new Error(trackLimit);
  }
  for (const group of hands.values()) {
    if (group.length === 2 && group[0].clef !== group[1].clef) {
      const pair = id();
      group.forEach(track => { track.pianoPair = pair; });
    }
  }
  const score = validateScore({
    title: shortName(name.split(/[/\\]/).pop()!.replace(/\.midi?$/i, ''), 200) || t('导入乐谱'),
    composer: '', bpm, meter: signature, key: midiKeys[keyCode] ?? 'C', tracks: tracks.length ? tracks : newPianoTracks(count, t),
  });
  return { score, warnings: [...warnings].map(warning => t(warning)) };
}
