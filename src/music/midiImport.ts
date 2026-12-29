import {
  barTicks, compareNotes, durations, id, instrumentForMidi, instrumentSettings, isKeyboardInstrument, mappedDrumPitch, MAX_BARS, MAX_TRACKS, meters, newPianoTracks, newTrack, NOTE_GRID, pitchAllowed, PPQ,
  signatureForFifths, staffVoices, validBpm, validateScore, withNoteVelocities, type Instrument, type Meter, type NoteEvent, type Score, type StaffVoice, type Track, type TrackMix,
} from './score';
import { translator, type Translate } from '../i18n';
import { pedalFromChanges, type PedalChange } from './pedal';

export const MAX_MIDI_BYTES = 8 * 1024 * 1024;
export function isMidiFile(name: string) { return /\.midi?$/i.test(name); }

interface MidiNote { start: number; end: number; channel: number; pitch: number; program: number; velocity: number }
interface MidiMeta { tick: number; type: number; data: Uint8Array }
interface MidiTrack {
  name: string; notes: MidiNote[]; end: number; programs: Map<number, number>;
  mixes: Map<number, TrackMix>; meta: MidiMeta[];
  pedals: Map<number, PedalChange[]>;
}
type Warnings = Set<string>;

const decoder = new TextDecoder();
const originalLabels = translator('zh-CN');
const measureLimit = 'MIDI 乐谱超过小节上限，请分段导入';
const trackLimit = 'MIDI 乐谱超过 12 个谱表，请分组导入';
const noteLimit = 'MIDI 文件包含过多音符，请分段导入';
const maxNotes = MAX_BARS * MAX_TRACKS * (barTicks('4/4') / NOTE_GRID) * 6 * staffVoices.length;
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
  const track: MidiTrack = { name: '', notes: [], end: 0, programs: new Map(), mixes: new Map(), meta: [], pedals: new Map() };
  const pending = new Map<number, Omit<MidiNote, 'end'>>();
  const heard = new Set<number>();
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
    if (command === 0xb && (value === 7 || value === 10)) {
      const mix = track.mixes.get(channel) ?? {};
      const key = value === 7 ? 'volume' : 'pan';
      const setting = value === 7 ? Math.min(secondary, 100)
        : Math.round((secondary - 64) * 100 / (secondary < 64 ? 64 : 63));
      if (!heard.has(channel)) track.mixes.set(channel, { ...mix, [key]: setting });
      else if (setting !== (mix[key] ?? (key === 'volume' ? 100 : 0))) warnings.add('MIDI 仅保留起始音量和声像');
    }
    if (command === 0xb && value === 64) {
      const changes = track.pedals.get(channel) ?? [];
      changes.push({ tick, down: secondary >= 64 });
      track.pedals.set(channel, changes);
    }
    if (command === 0xe && (value !== 0 || secondary !== 64)) warnings.add('弯音未写入谱面');
    if (command !== 0x8 && command !== 0x9) continue;
    const key = channel * 128 + value;
    const open = pending.get(key);
    if (open) {
      finish(open);
      pending.delete(key);
    }
    if (command === 0x9 && secondary > 0) {
      heard.add(channel);
      if (open) warnings.add(shortened);
      pending.set(key, { start: tick, channel, pitch: value, program: track.programs.get(channel) ?? 0, velocity: secondary });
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

interface Lane { channel: number; program: number; notes: MidiNote[]; mix?: TrackMix; pedal?: PedalChange[] }
function trackLanes(track: MidiTrack) {
  const lanes = new Map<string, Lane>();
  for (const note of track.notes) {
    const key = note.channel + ':' + instrumentForMidi(note.channel, note.program);
    let lane = lanes.get(key);
    if (!lane) {
      lane = { channel: note.channel, program: note.program, notes: [], mix: track.mixes.get(note.channel), pedal: track.pedals.get(note.channel) };
      lanes.set(key, lane);
    }
    lane.notes.push(note);
  }
  if (!lanes.size && track.name) {
    for (const channel of new Set([...track.programs.keys(), ...track.mixes.keys()])) {
      lanes.set(String(channel), { channel, program: track.programs.get(channel) ?? 0, notes: [],
        mix: track.mixes.get(channel), pedal: track.pedals.get(channel) });
    }
  }
  return [...lanes.values()].sort((a, b) => a.channel - b.channel);
}

export interface MidiPerformanceNote { start: number; end: number; pitch: number; velocity: number }
type GridNote = MidiPerformanceNote;

export function midiGridNotes(notes: readonly MidiPerformanceNote[], instrument: Instrument, ticksPerBeat: number,
  warnings: Warnings, limit = Infinity): GridNote[] {
  const ratio = PPQ / ticksPerBeat;
  const result: GridNote[] = [];
  for (const note of notes) {
    const pitch = instrument === 'drums' ? mappedDrumPitch(note.pitch) ?? note.pitch : note.pitch;
    const supported = pitchAllowed(instrument, pitch);
    if (!supported || pitch !== note.pitch) warnings.add('超出音域或未支持的鼓音已跳过或映射到近似音色');
    if (!supported) continue;
    if (note.start * ratio >= limit) continue;
    const start = Math.min(limit - NOTE_GRID, Math.round(note.start * ratio / NOTE_GRID) * NOTE_GRID);
    const end = Math.min(limit, Math.max(start + NOTE_GRID, Math.round(note.end * ratio / NOTE_GRID) * NOTE_GRID));
    if (Math.abs(start - note.start * ratio) > .001 || Math.abs(end - note.end * ratio) > .001) {
      warnings.add('音符已对齐到最近的十六分音符网格');
    }
    result.push({ start, end, pitch, velocity: note.velocity });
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

interface MidiChord { start: number; end: number; pitches: number[]; velocities: number[] }
interface VoicedChord extends MidiChord { voice: StaffVoice }

function groupChords(notes: GridNote[]): MidiChord[] {
  const chords: MidiChord[] = [];
  for (let index = 0; index < notes.length;) {
    const start = notes[index].start;
    const releases = new Map<number, Map<number, number>>();
    while (notes[index]?.start === start) {
      const note = notes[index++];
      const pitches = releases.get(note.end) ?? new Map<number, number>();
      if (!pitches.has(note.pitch)) pitches.set(note.pitch, note.velocity);
      releases.set(note.end, pitches);
    }
    for (const [end, releasePitches] of releases) {
      const pitches = [...releasePitches.keys()];
      for (let offset = 0; offset < pitches.length; offset += 6) {
        const group = pitches.slice(offset, offset + 6);
        chords.push({ start, end, pitches: group, velocities: group.map(pitch => releasePitches.get(pitch)!) });
      }
    }
  }
  return chords;
}

function assignVoices(chords: MidiChord[]): VoicedChord[] | null {
  const assigned: VoicedChord[] = [];
  const active: (MidiChord | undefined)[] = [undefined, undefined];
  let swap: boolean | undefined;
  const meanPitch = (chord: MidiChord) => chord.pitches.reduce((sum, pitch) => sum + pitch, 0) / chord.pitches.length;
  for (const chord of chords) {
    const free = active.map(note => !note || note.end <= chord.start);
    const lane = free.indexOf(true);
    if (lane === -1) return null;
    active[lane] = chord;
    if (swap === undefined && !free[1 - lane]) swap = meanPitch(active[0]!) < meanPitch(active[1]!);
    assigned.push({ ...chord, voice: staffVoices[lane] });
  }
  if (swap) assigned.forEach(chord => { chord.voice = chord.voice === 1 ? 2 : 1; });
  return assigned;
}

function simplifyOverlaps(chords: MidiChord[]): VoicedChord[] {
  const simplified: VoicedChord[] = [];
  for (let index = 0; index < chords.length;) {
    const first = chords[index++];
    const pitches = new Map(first.pitches.map((pitch, index) => [pitch, first.velocities[index]] as const));
    let end = first.end;
    while (chords[index]?.start === first.start) {
      const current = chords[index++];
      current.pitches.forEach((pitch, offset) => {
        if (!pitches.has(pitch)) pitches.set(pitch, current.velocities[offset]);
      });
      end = Math.min(end, current.end);
    }
    if (pitches.size > 6) throw new Error('MIDI 和弦超过单声部支持的 6 个音高');
    simplified.push({ start: first.start, end: Math.min(end, chords[index]?.start ?? end),
      pitches: [...pitches.keys()], velocities: [...pitches.values()], voice: 1 });
  }
  return simplified;
}

function separateVoices(notes: GridNote[], warnings: Warnings): VoicedChord[] {
  const chords = groupChords(notes);
  const result: VoicedChord[] = [];
  for (let index = 0; index < chords.length;) {
    const first = index;
    let end = chords[index++].end;
    // Overlapping notes share an assignment until both voices are free.
    while (chords[index]?.start < end) end = Math.max(end, chords[index++].end);
    if (index - first === 1) {
      result.push({ ...chords[first], voice: 1 });
      continue;
    }
    const passage = chords.slice(first, index);
    const assigned = assignVoices(passage);
    if (!assigned) warnings.add('部分同时发声的 MIDI 音符超过两个声部，已简化时值');
    result.push(...(assigned ?? simplifyOverlaps(passage)));
  }
  return result;
}

export function writeMidiLane(track: Track, notes: GridNote[], capacity: number, warnings: Warnings) {
  for (const chord of separateVoices(notes, warnings)) {
    for (let position = chord.start; position < chord.end;) {
      const bar = Math.floor(position / capacity);
      const start = position % capacity;
      if (!track.measures[bar]) throw new Error(measureLimit);
      const available = Math.min(chord.end - position, capacity - start);
      const duration = durations.find(item => item.ticks <= available)!.ticks;
      const note: NoteEvent = { start, duration, pitches: chord.pitches };
      if (chord.voice === 2) note.voice = 2;
      if (position !== chord.start && track.instrument !== 'drums') note.tieFromPrevious = chord.pitches;
      track.measures[bar].push(withNoteVelocities(note, chord.velocities));
      position += duration;
      if (position < chord.end && track.instrument === 'drums') warnings.add('较长音符已拆成当前谱面支持的时值');
    }
  }
  track.measures.forEach(measure => measure.sort(compareNotes));
}

function namedHand(name: string) {
  const match = /(?:右手|左手|\s+(?:right hand|left hand|rh|lh))$/i.exec(name);
  if (!match) return;
  return { group: name.slice(0, match.index).trim().toLowerCase(),
    clef: /左手|left hand|lh/i.test(match[0]) ? 'bass' as const : 'treble' as const };
}

/** Imports beat-based SMF 0/1 into the editable score, with up to two voices per staff. */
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
  const tempos = new Map<number, number>();
  for (const { tick, data } of meta.filter(event => event.type === 0x51)) {
    if (data.length !== 3) invalidMidi();
    const preciseBpm = 60_000_000 / (data[0] * 65536 + data[1] * 256 + data[2]);
    const bpm = Math.round(preciseBpm);
    if (!validBpm(bpm)) throw new Error('速度应介于 30–300 BPM');
    if (Math.abs(bpm - preciseBpm) > .01) warnings.add('速度已取整到最接近的 BPM');
    const position = Math.round(tick * PPQ / ticksPerBeat);
    const previous = tempos.get(position);
    if (previous !== undefined && previous !== bpm) warnings.add('同一拍位有多个速度标记，采用最后一个');
    tempos.set(position, bpm);
  }
  const bpm = tempos.get(0) ?? 120;
  const signature = fixedSetting(meta, 0x58, '4/4', data => {
    if (data.length !== 4) invalidMidi();
    return data[0] + '/' + 2 ** data[1];
  }, '当前版本支持全曲固定拍号') as Meter;
  if (!meters.includes(signature)) throw new Error('当前版本支持 2/4、3/4、4/4 和 6/8 拍号');
  const keyCode = fixedSetting(meta, 0x59, 0, data => {
    if (data.length !== 2 || (data[0] > 7 && data[0] < 249) || data[1] > 1) invalidMidi();
    return data[0] + data[1] * 256;
  }, '当前版本支持全曲固定调号');
  const fifths = keyCode & 255;
  const key = signatureForFifths(fifths > 127 ? fifths - 256 : fifths, keyCode >= 256);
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
    let instrument = instrumentForMidi(lane.channel, lane.program);
    if (instrument !== 'piano' && instrument !== 'drums' && lane.notes.some(note => !pitchAllowed(instrument, note.pitch))) {
      instrument = 'piano';
    }
    if (lane.channel !== 9 && lane.notes.some(note => note.program !== instrumentSettings[instrument].midiProgram)) {
      warnings.add('未支持的乐器音色已映射到钢琴或尼龙弦吉他');
    }
    const notes = midiGridNotes(lane.notes, instrument, ticksPerBeat, warnings);
    for (const note of notes) end = Math.max(end, note.end);
    return { name, instrument, notes, mix: lane.mix, pedal: lane.pedal };
  });
  const count = Math.max(1, Math.ceil(end / capacity - 1e-9));
  if (count > MAX_BARS) throw new Error(measureLimit);
  if (noteCount && !parts.some(part => part.notes.length)) throw new Error('MIDI 文件中没有可导入的音高');
  const hands = new Map<string, Track[]>();
  for (const { name, instrument, notes, mix, pedal } of parts) {
    const keyboard = isKeyboardInstrument(instrument);
    const pedalSpans = keyboard && pedal
      ? pedalFromChanges(pedal.map(change => ({ ...change, tick: Math.round(change.tick * PPQ / ticksPerBeat) })), count * capacity)
      : [];
    const hand = keyboard ? namedHand(name) : undefined;
    if (keyboard && !hand && crossesHands(notes)) {
      const pair = newPianoTracks(count, t, instrument);
      for (const [index, track] of pair.entries()) {
        Object.assign(track, mix);
        if (pedalSpans.length) track.pedal = pedalSpans;
        if (name) track.name = shortName(t(index ? '{name}左手' : '{name}右手', { name: shortName(name, 65) }), 80);
        writeMidiLane(track, notes.filter(note => (index === 1) === (note.pitch < 60)), capacity, warnings);
      }
      tracks.push(...pair);
    } else {
      const track = newTrack(instrument, count, name || t('音轨 {n}', { n: tracks.length + 1 }));
      Object.assign(track, mix);
      if (pedalSpans.length) track.pedal = pedalSpans;
      if (hand) {
        track.clef = hand.clef;
        const groupId = `${instrument}:${hand.group}`;
        const group = hands.get(groupId) ?? [];
        group.push(track);
        hands.set(groupId, group);
      } else if (keyboard && notes.length && notes.every(note => note.pitch < 60)) track.clef = 'bass';
      writeMidiLane(track, notes, capacity, warnings);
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
  let currentTempo = bpm;
  const tempoChanges = [...tempos].sort(([a], [b]) => a - b).flatMap(([tick, bpm]) => {
    if (tick === 0 || tick >= count * capacity || bpm === currentTempo) return [];
    currentTempo = bpm;
    return [{ tick, bpm }];
  });
  const score = validateScore({
    title: shortName(name.split(/[/\\]/).pop()!.replace(/\.midi?$/i, ''), 200) || t('导入乐谱'),
    composer: '', bpm, tempoChanges: tempoChanges.length ? tempoChanges : undefined,
    meter: signature, key: key ?? 'C', tracks: tracks.length ? tracks : newPianoTracks(count, t),
  });
  return { score, warnings: [...warnings].map(warning => t(warning)) };
}
