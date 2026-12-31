import { translator, type Translate } from '../i18n';
import { pedalForBarOrder, pedalForMeter, validPedal, type PedalSpan } from './pedal';

const originalLabels = translator('zh-CN');
const englishLabels = translator('en');
export const PPQ = 480;
export const NOTE_GRID = PPQ / 4;
export const MAX_BARS = 256;
export const MAX_TRACKS = 12;
export const DEFAULT_VELOCITY = 84;

export type PitchedClef = 'treble' | 'bass';
export type StaffClef = PitchedClef | 'percussion';
export const instrumentSettings = {
  piano: { name: '钢琴', midiProgram: 0, range: [21, 108], clef: 'treble', level: .65 },
  'electric-piano': { name: '电钢琴', midiProgram: 4, range: [33, 96], clef: 'treble', level: .51 },
  guitar: { name: '尼龙弦吉他', midiProgram: 24, range: [40, 83], clef: 'treble', level: .43 },
  'steel-guitar': { name: '钢弦吉他', midiProgram: 25, range: [40, 84], clef: 'treble', level: .48 },
  'clean-guitar': { name: '清音电吉他', midiProgram: 27, range: [40, 85], clef: 'treble', level: .49 },
  'electric-bass': { name: '电贝斯', midiProgram: 33, range: [28, 55], clef: 'bass', level: .55 },
  cello: { name: '大提琴', midiProgram: 42, range: [36, 77], clef: 'bass', level: .46 },
  strings: { name: '弦乐合奏', midiProgram: 48, range: [36, 91], clef: 'treble', level: .42 },
  flute: { name: '长笛', midiProgram: 73, range: [60, 96], clef: 'treble', level: .37 },
  pad: { name: '暖 Pad', midiProgram: 89, range: [36, 96], clef: 'treble', level: .33 },
  marimba: { name: '马林巴', midiProgram: 12, range: [41, 96], clef: 'treble', level: .52 },
  drums: { name: '鼓组', midiProgram: null, clef: 'percussion', level: .4 },
} as const;
export type Instrument = keyof typeof instrumentSettings;
export const instruments = Object.keys(instrumentSettings) as Instrument[];
type KeyboardInstrument = 'piano' | 'electric-piano';

export function isKeyboardInstrument(instrument: Instrument): instrument is KeyboardInstrument {
  return instrument === 'piano' || instrument === 'electric-piano';
}

export function instrumentForMidi(channel: number, program: number): Instrument {
  if (channel === 9) return 'drums';
  const match = instruments.find(instrument => instrumentSettings[instrument].midiProgram === program);
  return match ?? (program >= 24 && program <= 31 ? 'guitar' : 'piano');
}

export const drumKit: Record<number, { name: string; step: string; octave: number; cymbal?: true }> = {
  36: { name: '底鼓', step: 'F', octave: 4 },
  38: { name: '军鼓', step: 'C', octave: 5 },
  42: { name: '闭镲', step: 'G', octave: 5, cymbal: true },
  45: { name: '低音桶鼓', step: 'A', octave: 4 },
  46: { name: '开镲', step: 'A', octave: 5, cymbal: true },
  49: { name: '重音镲', step: 'B', octave: 5, cymbal: true },
  50: { name: '高音桶鼓', step: 'E', octave: 5 },
  51: { name: '叮叮镲', step: 'F', octave: 5, cymbal: true },
};
const drumAliases: Partial<Record<number, number>> = {
  35: 36, 40: 38, 41: 45, 43: 45, 44: 42, 47: 45, 48: 50, 57: 49, 59: 51,
};
export function mappedDrumPitch(pitch: number): number | undefined {
  return pitch in drumKit ? pitch : drumAliases[pitch];
}
export const meters = ['4/4', '3/4', '2/4', '6/8'] as const;
export type Meter = typeof meters[number];
const majorKeys = ['Cb', 'Gb', 'Db', 'Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#'] as const;
const minorKeys = ['Abm', 'Ebm', 'Bbm', 'Fm', 'Cm', 'Gm', 'Dm', 'Am', 'Em', 'Bm', 'F#m', 'C#m', 'G#m', 'D#m', 'A#m'] as const;
export const keys = [...majorKeys.slice(7), ...majorKeys.slice(0, 7).reverse(), ...minorKeys.slice(7), ...minorKeys.slice(0, 7).reverse()];
export type KeySignature = typeof keys[number];
const fifthsByKey = new Map<KeySignature, number>([
  ...majorKeys.map((key, index) => [key, index - 7] as const),
  ...minorKeys.map((key, index) => [key, index - 7] as const),
]);
export function keyFifths(key: KeySignature) { return fifthsByKey.get(key)!; }
export function signatureForFifths(fifths: number, minor: boolean): KeySignature | undefined {
  return (minor ? minorKeys : majorKeys)[fifths + 7];
}
export function keyAccidental(key: KeySignature, step: string) {
  const fifths = keyFifths(key);
  const position = (fifths < 0 ? 'BEADGCF' : 'FCGDAEB').indexOf(step);
  return position >= 0 && position < Math.abs(fifths) ? Math.sign(fifths) : 0;
}
export const durations = [
  { ticks: 1920, notation: 'w', label: '全音符' },
  { ticks: 1440, notation: 'hd', label: '附点二分音符' },
  { ticks: 960, notation: 'h', label: '二分音符' },
  { ticks: 720, notation: 'qd', label: '附点四分音符' },
  { ticks: 480, notation: 'q', label: '四分音符' },
  { ticks: 360, notation: '8d', label: '附点八分音符' },
  { ticks: 240, notation: '8', label: '八分音符' },
  { ticks: 120, notation: '16', label: '十六分音符' },
] as const;

export const staffVoices = [1, 2] as const;
export type StaffVoice = typeof staffVoices[number];

export interface NoteEvent {
  start: number;
  duration: number;
  pitches: number[];
  voice?: StaffVoice;
  tieFromPrevious?: number[];
  velocities?: number[] | null;
}
export interface TrackMix {
  volume?: number;
  pan?: number;
  solo?: boolean;
}
export interface Track extends TrackMix {
  id: string;
  name: string;
  instrument: Instrument;
  clef?: PitchedClef;
  pianoPair?: string;
  muted: boolean;
  measures: NoteEvent[][];
  pedal?: PedalSpan[];
}
export interface Score {
  title: string;
  composer: string;
  bpm: number;
  tempoChanges?: TempoChange[];
  meter: Meter;
  key: KeySignature;
  masterVolume?: number;
  room?: number;
  tracks: Track[];
}
export interface TempoChange { tick: number; bpm: number }
export const MAX_MASTER_VOLUME = 200;
export const MASTER_VOLUME_STEP = 0.1;
export function masterVolume(score: Pick<Score, 'masterVolume'>) { return score.masterVolume ?? 100; }
export function roomLevel(score: Pick<Score, 'room'>) { return score.room ?? 0; }
export function isMasterVolume(value: number) {
  return Number.isInteger(value * 10) && value >= 0 && value <= MAX_MASTER_VOLUME;
}
export interface Selection { trackId: string; bar: number; start: number; voice?: StaffVoice }
export interface MeasureRange { trackIds: string[]; startBar: number; endBar: number }
export interface Slot extends NoteEvent { rest: boolean }

export function id() { return crypto.randomUUID(); }
export function barTicks(meter: Meter) {
  const [numerator, denominator] = meter.split('/').map(Number);
  return numerator * PPQ * 4 / denominator;
}
export function barCount(score: Score) { return score.tracks[0].measures.length; }

export function validBpm(value: number) {
  return Number.isInteger(value) && value >= 30 && value <= 300;
}

export function changeMeter(score: Score, meter: Meter): Score {
  if (score.meter === meter) return score;
  requireValid(meters.includes(meter), '拍号或调号无效');
  const previous = barTicks(score.meter);
  const next = barTicks(meter);
  const tempoChanges = score.tempoChanges?.map(({ tick, bpm }) => {
    const offset = tick % previous;
    if (offset >= next) throw new Error('新拍号容纳不下现有速度标记');
    return { tick: Math.floor(tick / previous) * next + offset, bpm };
  });
  const tracks = score.tracks.map(track => track.pedal?.length
    ? { ...track, pedal: pedalForMeter(track.pedal, previous, next) } : track);
  return { ...score, meter, tempoChanges, tracks };
}

/** Structural edits keep the tempo and any internal changes with each surviving bar. */
export function tempoForBarOrder(score: Score, order: readonly (number | null)[]): Pick<Score, 'bpm' | 'tempoChanges'> {
  const marks = score.tempoChanges;
  if (!marks?.length) return { bpm: score.bpm };
  const capacity = barTicks(score.meter);
  let tempo = score.bpm;
  let index = 0;
  const bars = score.tracks[0].measures.map((_, bar) => {
    const start = bar * capacity;
    const changes: TempoChange[] = [];
    while (index < marks.length && marks[index].tick < start + capacity) {
      const { tick, bpm } = marks[index++];
      changes.push({ tick: tick - start, bpm });
    }
    if (changes[0]?.tick !== 0) changes.unshift({ tick: 0, bpm: tempo });
    tempo = changes.at(-1)!.bpm;
    return changes;
  });
  let initial = score.bpm;
  let current = initial;
  const changes: TempoChange[] = [];
  order.forEach((source, bar) => {
    if (source === null) return;
    for (const mark of bars[source]) {
      const tick = bar * capacity + mark.tick;
      if (!tick) initial = mark.bpm;
      else if (mark.bpm !== current) changes.push({ tick, bpm: mark.bpm });
      current = mark.bpm;
    }
  });
  return { bpm: initial, tempoChanges: changes.length ? changes : undefined };
}

export function audibleTrackIds(tracks: readonly Track[]) {
  const soloing = tracks.some(track => track.solo && !track.muted);
  return new Set(tracks.filter(track => !track.muted && (!soloing || track.solo)).map(track => track.id));
}

export function noteVoice(note: { voice?: StaffVoice }): StaffVoice { return note.voice ?? 1; }
export function measureVoices(events: NoteEvent[]): readonly StaffVoice[] {
  return events.some(event => event.voice === 2) ? staffVoices : [1];
}
export function compareNotes(a: NoteEvent, b: NoteEvent) {
  return a.start - b.start || noteVoice(a) - noteVoice(b);
}

export function connectedPitches(previous: NoteEvent | undefined, next: NoteEvent | undefined, barOffset: number) {
  if (!previous || !next?.tieFromPrevious || noteVoice(previous) !== noteVoice(next)
    || previous.start + previous.duration !== barOffset + next.start) return [];
  return next.tieFromPrevious.filter(pitch => previous.pitches.includes(pitch));
}

function withTies(event: NoteEvent, ties: number[] | undefined): NoteEvent {
  const pitches = ties?.filter(pitch => event.pitches.includes(pitch));
  if (pitches?.length) return { ...event, tieFromPrevious: pitches };
  if (event.tieFromPrevious === undefined) return event;
  const { tieFromPrevious, ...untied } = event;
  return untied;
}

export function noteVelocity(event: NoteEvent | undefined, pitch: number): number {
  return event?.velocities?.[event.pitches.indexOf(pitch)] ?? DEFAULT_VELOCITY;
}

export function withNoteVelocities(event: NoteEvent, velocities: number[]): NoteEvent {
  if (velocities.some(value => value !== DEFAULT_VELOCITY)) return { ...event, velocities };
  if (event.velocities === undefined) return event;
  const { velocities: _, ...standard } = event;
  return standard;
}

function noteAttack(score: Score, selection: Selection, pitch: number) {
  const track = selectionTrack(score, selection);
  const selected = eventAt(score, selection);
  if (!track || !selected || !selected.pitches.includes(pitch)) return;
  let event: NoteEvent = selected;
  let bar = selection.bar;
  while (event.tieFromPrevious?.includes(pitch)) {
    const previousBar = event.start > 0 ? bar : bar - 1;
    const end = event.start || barTicks(score.meter);
    const previous: NoteEvent | undefined = track.measures[previousBar]?.find(note =>
      noteVoice(note) === noteVoice(selection) && note.start + note.duration === end);
    if (!previous?.pitches.includes(pitch)) break;
    event = previous;
    bar = previousBar;
  }
  return { event, bar };
}

export function attackVelocity(score: Score, selection: Selection, pitch: number) {
  return noteVelocity(noteAttack(score, selection, pitch)?.event, pitch);
}

export function detachBarStart(score: Score, track: Track, bar: number) {
  const measure = track.measures[bar];
  if (!measure.some(note => note.start === 0 && note.tieFromPrevious)) return measure;
  return measure.map(note => {
    if (note.start !== 0 || !note.tieFromPrevious) return note;
    const { tieFromPrevious: _, ...untied } = note;
    const location = { trackId: track.id, bar, start: 0, voice: note.voice };
    return withNoteVelocities(untied, note.pitches.map(pitch => attackVelocity(score, location, pitch)));
  });
}

export function setNoteVelocity(score: Score, selection: Selection, pitch: number, velocity: number): Score {
  requireValid(Number.isInteger(velocity) && velocity >= 1 && velocity <= 127, '力度须介于 1–127');
  const attack = noteAttack(score, selection, pitch);
  requireValid(attack, '请选择要编辑的音符');
  if (noteVelocity(attack.event, pitch) === velocity) return score;
  const velocities = attack.event.pitches.map(value => value === pitch ? velocity : noteVelocity(attack.event, value));
  return updateTrack(score, selection.trackId, track => {
    const measures = [...track.measures];
    measures[attack.bar] = measures[attack.bar].map(event => event === attack.event ? withNoteVelocities(event, velocities) : event);
    return { ...track, measures };
  });
}

/** Converts the written fragments to one sounding note per attack. */
export function sustainedNotes(track: Track, capacity: number) {
  const notes: { tick: number; duration: number; pitch: number; velocity?: number }[] = [];
  const last = new Map<number, typeof notes[number]>();
  track.measures.forEach((events, bar) => {
    for (const event of events) {
      const tick = bar * capacity + event.start;
      for (const pitch of event.pitches) {
        const key = (noteVoice(event) - 1) * 128 + pitch;
        const previous = last.get(key);
        if (previous && previous.tick + previous.duration === tick && event.tieFromPrevious?.includes(pitch)) {
          previous.duration += event.duration;
        } else {
          const velocity = noteVelocity(event, pitch);
          const note = { tick, duration: event.duration, pitch, ...(velocity === DEFAULT_VELOCITY ? {} : { velocity }) };
          notes.push(note);
          last.set(key, note);
        }
      }
    }
  });
  return notes;
}
export function measureRange(score: Score, anchor: Selection, end: Selection): MeasureRange {
  return { trackIds: score.tracks.filter(track => track.id === anchor.trackId || track.id === end.trackId).map(track => track.id),
    startBar: Math.min(anchor.bar, end.bar), endBar: Math.max(anchor.bar, end.bar) };
}
export function trackLabel(track: Track, t: Translate = originalLabels) {
  const defaultName = defaultTrackNames.get(track.name);
  return defaultName === undefined ? track.name : t(defaultName);
}
export function scoreTitleLabel(title: string, t: Translate = originalLabels) {
  return title === '未命名乐谱' || title === englishLabels('未命名乐谱') ? t('未命名乐谱') : title;
}
export function rangeLabel(score: Score, range: MeasureRange, t: Translate = originalLabels) {
  const tracks = score.tracks.filter(track => range.trackIds.includes(track.id));
  const names = tracks.length > 1 && tracks.length === score.tracks.length ? t('全部音轨') : tracks.map(track => trackLabel(track, t)).join(t('、'));
  const measures = range.endBar === range.startBar ? t('第 {n} 小节', { n: range.startBar + 1 })
    : t('第 {start}–{end} 小节', { start: range.startBar + 1, end: range.endBar + 1 });
  return `${names} · ${measures}`;
}
export function inMeasureRange(range: MeasureRange, trackId: string, bar: number) {
  return range.trackIds.includes(trackId) && bar >= range.startBar && bar <= range.endBar;
}
export function pitchName(pitch: number, flats = false) {
  const spellings = flats ? ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B']
    : ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  return spellings[pitch % 12] + (Math.floor(pitch / 12) - 1);
}
export function pitchNameForKey(pitch: number, key: KeySignature) {
  const letters = 'CDEFGAB';
  const natural = [0, 2, 4, 5, 7, 9, 11];
  const spell = (letter: string, alter: number) => letter
    + (alter < 0 ? 'b'.repeat(-alter) : '#'.repeat(alter)) + (Math.floor((pitch - alter) / 12) - 1);
  for (let index = 0; index < letters.length; index++) {
    const alter = keyAccidental(key, letters[index]);
    if ((pitch - alter) % 12 === natural[index]) return spell(letters[index], alter);
  }
  // Spell a chromatic raised seventh as a leading tone in minor mode.
  if (key.endsWith('m')) {
    const tonic = letters.indexOf(key[0]);
    const leading = (tonic + 6) % 7;
    const pitchClass = (natural[tonic] + keyAccidental(key, key[0]) + 11) % 12;
    if (pitch % 12 === pitchClass) return spell(letters[leading], (pitchClass - natural[leading] + 18) % 12 - 6);
  }
  return pitchName(pitch, keyFifths(key) < 0);
}
export function noteLabel(track: Track, pitches: number[], t: Translate = originalLabels) {
  return pitches.length ? pitches.map(p => track.instrument === 'drums' ? t(drumKit[p].name) : pitchName(p)).join(' + ') : t('休止符');
}
export function pitchAllowed(instrument: Instrument, pitch: number) {
  if (!Number.isInteger(pitch)) return false;
  if (instrument === 'drums') return pitch in drumKit;
  const [low, high] = instrumentSettings[instrument].range;
  return pitch >= low && pitch <= high;
}
export function durationLabel(ticks: number) {
  return durations.find(duration => duration.ticks === ticks)?.label ?? '时值';
}

export function trackClef(track: Track): StaffClef {
  return track.instrument === 'drums' ? 'percussion' : track.clef ?? instrumentSettings[track.instrument].clef;
}
export function pianoHand(track: Track) {
  return track.pianoPair ? (trackClef(track) === 'bass' ? '左手' : '右手') : null;
}
export function staffTracks(score: Score, track: Track): Track[] {
  if (!track.pianoPair) return [track];
  return score.tracks.filter(item => item.pianoPair === track.pianoPair)
    .sort((a, b) => Number(trackClef(a) === 'bass') - Number(trackClef(b) === 'bass'));
}

export function newTrack(instrument: Instrument, count: number, name: string = instrumentSettings[instrument].name): Track {
  return { id: id(), name, instrument, muted: false, measures: Array.from({ length: count }, () => []) };
}
const defaultTrackNames = new Map([...instruments.map(instrument => instrumentSettings[instrument].name),
  '钢琴右手', '钢琴左手', '电钢琴右手', '电钢琴左手', '主旋律', '伴奏']
  .flatMap(name => [[name, name], [englishLabels(name), name]]));

export function newPianoTracks(count: number, t: Translate = originalLabels, instrument: KeyboardInstrument = 'piano'): [Track, Track] {
  const pianoPair = id();
  const name = t(instrumentSettings[instrument].name);
  return [
    { ...newTrack(instrument, count, t('{name}右手', { name })), clef: 'treble', pianoPair },
    { ...newTrack(instrument, count, t('{name}左手', { name })), clef: 'bass', pianoPair },
  ];
}
export function blankScore(t: Translate = originalLabels): Score {
  return { title: t('未命名乐谱'), composer: '', bpm: 96, meter: '4/4', key: 'C', tracks: newPianoTracks(4, t) };
}
function sequence(notes: Array<[number | number[], number]>): NoteEvent[] {
  let start = 0;
  return notes.map(([pitch, duration]) => {
    const note = { start, duration, pitches: Array.isArray(pitch) ? pitch : [pitch] };
    start += duration;
    return note;
  });
}

/** An original eight-bar sketch to demonstrate the editor on first launch. */
export function exampleScore(): Score {
  const score = blankScore();
  score.title = '晨光';
  score.bpm = 92;
  const piano = newTrack('piano', 8, '主旋律');
  piano.measures = [
    sequence([[64, 480], [67, 480], [69, 960]]),
    sequence([[67, 480], [64, 480], [62, 480], [60, 480]]),
    sequence([[62, 480], [65, 480], [67, 960]]),
    sequence([[64, 480], [62, 480], [60, 960]]),
    sequence([[64, 240], [65, 240], [67, 480], [72, 960]]),
    sequence([[71, 480], [69, 480], [67, 480], [64, 480]]),
    sequence([[65, 480], [69, 480], [67, 480], [62, 480]]),
    sequence([[64, 480], [62, 480], [60, 960]]),
  ];
  const guitar = newTrack('guitar', 8, '伴奏');
  const progression = [[48, 55, 64], [52, 55, 60], [50, 57, 65], [48, 55, 64], [53, 60, 65], [55, 59, 62], [50, 57, 65], [48, 55, 64]];
  guitar.measures = progression.map(([low, middle, top]) => sequence([[low, 480], [middle, 480], [top, 480], [middle, 480]]));
  const drums = newTrack('drums', 8);
  drums.muted = true;
  drums.measures = drums.measures.map(() => sequence([[[36, 42], 480], [[38, 42], 480], [[36, 42], 480], [[38, 42], 480]]));
  return { ...score, tracks: [piano, guitar, drums] };
}

function requireValid(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

/** The same validation serves project imports, local edits and model proposals. */
export function validateScore(value: unknown): Score {
  requireValid(!!value && typeof value === 'object', '乐谱格式无效');
  const score = value as Score;
  requireValid(typeof score.title === 'string' && score.title.trim().length > 0 && score.title.length <= 200, '作品名称无效');
  requireValid(typeof score.composer === 'string' && score.composer.length <= 200, '作者无效');
  requireValid(validBpm(score.bpm), '速度应介于 30–300 BPM');
  const volume = score.masterVolume;
  requireValid(volume === undefined || (typeof volume === 'number' && isMasterVolume(volume)), '总音量无效');
  requireValid(score.room === undefined || (Number.isInteger(score.room) && score.room >= 0 && score.room <= 100), '混响量无效');
  requireValid(meters.includes(score.meter) && keys.includes(score.key), '拍号或调号无效');
  requireValid(Array.isArray(score.tracks) && score.tracks.length > 0 && score.tracks.length <= MAX_TRACKS, '音轨数量无效');
  const count = score.tracks[0]?.measures?.length;
  requireValid(Number.isInteger(count) && count >= 1 && count <= MAX_BARS, '小节数量无效');
  const trackIds = new Set<string>();
  const pianoPairs = new Map<string, Track[]>();
  const capacity = barTicks(score.meter);
  if (score.tempoChanges !== undefined) {
    requireValid(Array.isArray(score.tempoChanges) && score.tempoChanges.every((mark, index, marks) =>
      mark && validBpm(mark.bpm) && Number.isInteger(mark.tick)
      && mark.tick > (marks[index - 1]?.tick ?? 0) && mark.tick < capacity * count), '速度标记无效');
  }
  let normalized: Track[] | undefined;
  for (const [trackIndex, track] of score.tracks.entries()) {
    requireValid(track && typeof track.id === 'string' && track.id.length > 0 && !trackIds.has(track.id), '音轨标识无效');
    trackIds.add(track.id);
    requireValid(typeof track.name === 'string' && !!track.name.trim() && track.name.length <= 80
      && instruments.includes(track.instrument) && typeof track.muted === 'boolean', '音轨属性无效');
    requireValid((track.volume === undefined || (Number.isInteger(track.volume) && track.volume >= 0 && track.volume <= 100))
      && (track.pan === undefined || (Number.isInteger(track.pan) && track.pan >= -100 && track.pan <= 100))
      && (track.solo === undefined || typeof track.solo === 'boolean'), '混音设置无效');
    requireValid(track.clef === undefined || (track.instrument !== 'drums'
      && (track.clef === 'treble' || track.clef === 'bass')), '谱号无效');
    if (track.pianoPair !== undefined) {
      requireValid(isKeyboardInstrument(track.instrument) && typeof track.pianoPair === 'string' && track.pianoPair.length > 0,
        '钢琴双手谱表关联无效');
      const pair = pianoPairs.get(track.pianoPair) ?? [];
      pair.push(track);
      pianoPairs.set(track.pianoPair, pair);
    }
    requireValid(Array.isArray(track.measures) && track.measures.length === count, '所有音轨须有相同的小节数量');
    requireValid(track.pedal === undefined || (isKeyboardInstrument(track.instrument) && validPedal(track.pedal, count * capacity)),
      '延音踏板标记无效');
    const previous: (NoteEvent | undefined)[] = [undefined, undefined];
    const previousBars = [0, 0];
    let measures: Track['measures'] | undefined;
    for (const [bar, events] of track.measures.entries()) {
      requireValid(Array.isArray(events), '小节格式无效');
      const ends = [0, 0];
      for (const [index, event] of events.entries()) {
        requireValid(event && (event.voice === undefined || staffVoices.includes(event.voice)), '乐谱声部无效');
        const voiceIndex = noteVoice(event) - 1;
        requireValid(Number.isInteger(event.start) && event.start >= ends[voiceIndex] && event.start % NOTE_GRID === 0
          && durations.some(duration => duration.ticks === event.duration), '音符时值无效或与下一音符重叠，请缩短时值或清理相邻位置');
        requireValid(Array.isArray(event.pitches) && event.pitches.length > 0 && event.pitches.length <= 6
          && new Set(event.pitches).size === event.pitches.length
          && event.pitches.every(pitch => pitchAllowed(track.instrument, pitch)), '音高超出音轨支持范围');
        if (event.velocities != null) {
          requireValid(Array.isArray(event.velocities) && event.velocities.length === event.pitches.length
            && Array.from(event.velocities).every(value => Number.isInteger(value) && value >= 1 && value <= 127),
          '每个音高须对应 1–127 的力度');
        }
        ends[voiceIndex] = event.start + event.duration;
        requireValid(ends[voiceIndex] <= capacity, '音符超出小节，请调整时值或拍号');
        if (event.tieFromPrevious !== undefined) {
          const ties = event.tieFromPrevious;
          requireValid(Array.isArray(ties) && (track.instrument !== 'drums' || ties.length === 0)
            && ties.length <= event.pitches.length && new Set(ties).size === ties.length
            && ties.every(pitch => event.pitches.includes(pitch)), '延音线音高无效');
          const connected = connectedPitches(previous[voiceIndex], event, (bar - previousBars[voiceIndex]) * capacity);
          // An edit can remove one end of a tie. Keep unaffected notes and
          // snapshots intact while removing the dangling continuation.
          if (!connected.length || connected.length !== ties.length) {
            measures ??= [...track.measures];
            if (measures[bar] === events) measures[bar] = [...events];
            measures[bar][index] = withTies(event, connected);
          }
        }
        previous[voiceIndex] = event;
        previousBars[voiceIndex] = bar;
      }
    }
    if (measures) {
      normalized ??= [...score.tracks];
      normalized[trackIndex] = { ...track, measures };
    }
  }
  for (const pair of pianoPairs.values()) {
    requireValid(pair.length === 2 && pair[0].instrument === pair[1].instrument && new Set(pair.map(trackClef)).size === 2,
      '钢琴大谱表须有一个高音谱表和一个低音谱表');
  }
  return normalized ? { ...score, tracks: normalized } : score;
}

export function updateTrack(score: Score, trackId: string, update: (track: Track) => Track): Score {
  return validateScore({ ...score, tracks: score.tracks.map(track => track.id === trackId ? update(track) : track) });
}
export function getTrack(score: Score, trackId: string): Track {
  return score.tracks.find(track => track.id === trackId) ?? score.tracks[0];
}
export function addPianoHand(score: Score, trackId: string, splitAtMiddleC = false, t: Translate = originalLabels): Score {
  const track = score.tracks.find(item => item.id === trackId);
  requireValid(track && isKeyboardInstrument(track.instrument) && !track.pianoPair, '请选择单谱表钢琴音轨');
  requireValid(score.tracks.length < MAX_TRACKS, '音轨数量已达上限');
  const pianoPair = id();
  const clef = trackClef(track) === 'bass' ? 'bass' : 'treble';
  const otherClef = clef === 'bass' ? 'treble' : 'bass';
  const original: Track = { ...track, clef, pianoPair };
  const other: Track = {
    ...newTrack(track.instrument, barCount(score), t(otherClef === 'bass' ? '{name}左手' : '{name}右手',
      { name: t(instrumentSettings[track.instrument].name) })),
    clef: otherClef, pianoPair, pedal: track.pedal,
  };
  const pair = clef === 'treble' ? [original, other] : [other, original];
  if (splitAtMiddleC) {
    for (const hand of pair) {
      const bass = trackClef(hand) === 'bass';
      hand.muted = track.muted;
      hand.volume = track.volume;
      hand.pan = track.pan;
      hand.solo = track.solo;
      hand.measures = track.measures.map(events => events.flatMap(event => {
        const pitches = event.pitches.filter(pitch => bass ? pitch < 60 : pitch >= 60);
        if (!pitches.length) return [];
        return [withNoteVelocities(withTies({ ...event, pitches }, event.tieFromPrevious),
          pitches.map(pitch => noteVelocity(event, pitch)))];
      }));
    }
  }
  return validateScore({ ...score, tracks: score.tracks.flatMap(item => item.id === trackId ? pair : [item]) });
}
export function removeTrack(score: Score, trackId: string): Score {
  const track = score.tracks.find(item => item.id === trackId);
  requireValid(track && score.tracks.length > 1, '至少保留一个音轨');
  const tracks = score.tracks.filter(item => item.id !== trackId)
    .map(item => track.pianoPair && item.pianoPair === track.pianoPair ? { ...item, pianoPair: undefined } : item);
  return validateScore({ ...score, tracks });
}
export function selectionTrack(score: Score, selection: Selection) {
  return score.tracks.find(track => track.id === selection.trackId);
}
function sameOnset(a: NoteEvent, b: Pick<Selection, 'start' | 'voice'>) {
  return a.start === b.start && noteVoice(a) === noteVoice(b);
}
export function eventAt(score: Score, selection: Selection) {
  return selectionTrack(score, selection)?.measures[selection.bar]?.find(note => sameOnset(note, selection));
}
export function slots(events: NoteEvent[], capacity: number, voice: StaffVoice = 1): Slot[] {
  const result: Slot[] = [];
  let beat = 0;
  const fillRest = (end: number) => {
    while (beat < end) {
      const duration = durations.find(item => item.ticks <= end - beat);
      if (!duration) throw new Error('小节包含无法表示的时值');
      const rest: Slot = { start: beat, duration: duration.ticks, pitches: [], rest: true };
      if (voice === 2) rest.voice = voice;
      result.push(rest);
      beat += duration.ticks;
    }
  };
  for (const note of events) {
    if (noteVoice(note) !== voice) continue;
    fillRest(note.start);
    result.push({ ...note, rest: false });
    beat = note.start + note.duration;
  }
  fillRest(capacity);
  return result;
}
export function selectedSlot(score: Score, selection: Selection): Slot | undefined {
  const events = selectionTrack(score, selection)?.measures[selection.bar];
  return events && slots(events, barTicks(score.meter), noteVoice(selection)).find(slot => slot.start === selection.start);
}
export function writeEvent(score: Score, selection: Selection, duration: number, pitches: number[]): Score {
  return updateTrack(score, selection.trackId, track => {
    if (!track.measures[selection.bar]) throw new Error('请选择一个小节');
    const measures = [...track.measures];
    const previous = measures[selection.bar].find(note => sameOnset(note, selection));
    const events = measures[selection.bar].filter(note => !sameOnset(note, selection));
    if (pitches.length) {
      const event: NoteEvent = { start: selection.start, duration, pitches: [...pitches].sort((a, b) => a - b) };
      if (selection.voice === 2) event.voice = 2;
      const sourcePitches = previous?.pitches.length === pitches.length ? previous.pitches : pitches;
      const velocities = event.pitches.map(pitch => attackVelocity(score, selection, sourcePitches[pitches.indexOf(pitch)]));
      events.push(withNoteVelocities(withTies(event, previous?.tieFromPrevious), velocities));
    }
    measures[selection.bar] = events.sort(compareNotes);
    return { ...track, measures };
  });
}
export function insertPitchAt(score: Score, selection: Selection, duration: number, pitch: number): Score {
  const track = selectionTrack(score, selection);
  requireValid(track && Number.isInteger(selection.bar) && selection.bar >= 0
    && selection.bar < track.measures.length, '请选择有效的小节');
  requireValid(Number.isInteger(selection.start) && selection.start >= 0 && selection.start % NOTE_GRID === 0,
    '目标节拍位置无效');
  requireValid(durations.some(value => value.ticks === duration), '请选择有效时值');
  requireValid(selection.start + duration <= barTicks(score.meter), '目标小节的剩余时值不足');
  requireValid(pitchAllowed(track.instrument, pitch), '音高超出音轨支持范围');
  const existing = eventAt(score, selection);
  if (existing) {
    requireValid(existing.duration === duration, '和弦中的音符须使用相同时值');
    requireValid(!existing.pitches.includes(pitch), '该位置已有此音高');
    requireValid(existing.pitches.length < 6, '和弦最多包含六个音符');
  } else {
    const end = selection.start + duration;
    requireValid(!track.measures[selection.bar].some(event => noteVoice(event) === noteVoice(selection)
      && event.start < end && event.start + event.duration > selection.start),
      '目标时段已被占用，请选择空拍位置');
  }
  return writeEvent(score, selection, duration, [...(existing?.pitches ?? []), pitch]);
}

// A rendered rest represents free time. A replacement may use neighboring
// consecutive rests, up to the next sounding event or the end of the bar.
export function restReplacementDuration(score: Score, selection: Selection, requested: number): number {
  if (!durations.some(duration => duration.ticks === requested) || !selectedSlot(score, selection)?.rest) return requested;
  const events = selectionTrack(score, selection)!.measures[selection.bar];
  const nextStart = events.find(event => noteVoice(event) === noteVoice(selection) && event.start > selection.start)?.start ?? barTicks(score.meter);
  const available = nextStart - selection.start;
  return durations.find(duration => duration.ticks <= requested && duration.ticks <= available)?.ticks ?? requested;
}

export function replacePitchAt(score: Score, selection: Selection, duration: number, pitch: number): Score {
  return eventAt(score, selection) ? writeEvent(score, selection, duration, [pitch])
    : insertPitchAt(score, selection, restReplacementDuration(score, selection, duration), pitch);
}

export function clearMeasureRange(score: Score, range: MeasureRange): Score {
  return validateScore({ ...score, tracks: score.tracks.map(track => {
    if (!range.trackIds.includes(track.id)) return track;
    const measures = track.measures.map((events, bar) => bar >= range.startBar && bar <= range.endBar ? [] : events);
    const next = range.endBar + 1;
    if (next < measures.length) measures[next] = detachBarStart(score, track, next);
    return { ...track, measures };
  }) });
}

export function transposeMeasureRange(score: Score, range: MeasureRange, amount: number): Score {
  if (!amount) return score;
  return mapPitchedMeasures(score, range, pitch => pitch + amount);
}

export class PitchTransformError extends Error {
  constructor(readonly kind: 'range' | 'unison', readonly track: Track, readonly bar: number, readonly pitch: number) {
    super(kind === 'range' ? '音高超出音轨支持范围' : '变调后和弦中有重复音高');
  }
}

export function mapPitchedMeasures(score: Score, range: MeasureRange, mapPitch: (pitch: number) => number): Score {
  const tracks = score.tracks.map(track => {
    if (!range.trackIds.includes(track.id) || track.instrument === 'drums') return track;
    const measures = track.measures.map((events, bar) => {
      if (bar === range.startBar || bar === range.endBar + 1) events = detachBarStart(score, track, bar);
      if (bar < range.startBar || bar > range.endBar || !events.length) return events;
      const shifted = events.map(event => {
        const pitches = event.pitches.map(mapPitch);
        if (pitches.every((pitch, index) => pitch === event.pitches[index])) return event;
        const outside = pitches.find(pitch => !pitchAllowed(track.instrument, pitch));
        if (outside !== undefined) throw new PitchTransformError('range', track, bar, outside);
        const duplicate = pitches.find((pitch, index) => pitches.indexOf(pitch) < index);
        if (duplicate !== undefined) throw new PitchTransformError('unison', track, bar, duplicate);
        return withTies({ ...event, pitches }, event.tieFromPrevious?.map(mapPitch));
      });
      return shifted.some((event, index) => event !== events[index]) ? shifted : events;
    });
    return measures.some((events, bar) => events !== track.measures[bar]) ? { ...track, measures } : track;
  });
  return tracks.some((track, index) => track !== score.tracks[index]) ? validateScore({ ...score, tracks }) : score;
}
export function moveEvent(score: Score, source: Selection, destination: Selection, pitches: number[]): Score {
  const note = eventAt(score, source);
  const track = selectionTrack(score, source);
  requireValid(note && track, '原音符已不存在，请重新选择');
  requireValid(destination.trackId === source.trackId && Number.isInteger(destination.bar)
    && destination.bar >= 0 && destination.bar < track.measures.length, '请选择同一音轨中的目标小节');
  requireValid(Number.isInteger(destination.start) && destination.start >= 0
    && destination.start % NOTE_GRID === 0, '目标节拍位置无效');
  requireValid(destination.start + note.duration <= barTicks(score.meter), '目标小节的剩余时值不足');
  requireValid(pitches.length === note.pitches.length && pitches.every(pitch => pitchAllowed(track.instrument, pitch)),
    '音高超出音轨支持范围');
  requireValid(new Set(pitches).size === pitches.length, '和弦中已有该音高');

  return updateTrack(score, track.id, current => {
    const measures = [...current.measures];
    measures[source.bar] = measures[source.bar].filter(event => !sameOnset(event, source));
    const target = measures[destination.bar];
    const end = destination.start + note.duration;
    requireValid(!target.some(event => noteVoice(event) === noteVoice(destination)
      && event.start < end && event.start + event.duration > destination.start),
      '目标时段已被占用，请移动到空拍位置');
    const replacement: NoteEvent = {
      start: destination.start,
      duration: note.duration,
      pitches: [...pitches].sort((a, b) => a - b),
    };
    if (destination.voice === 2) replacement.voice = 2;
    const ties = source.bar === destination.bar && sameOnset(note, destination) ? note.tieFromPrevious : undefined;
    const velocities = replacement.pitches.map(pitch => attackVelocity(score, source, note.pitches[pitches.indexOf(pitch)]));
    measures[destination.bar] = [...target, withNoteVelocities(withTies(replacement, ties), velocities)].sort(compareNotes);
    return { ...current, measures };
  });
}
export function changeBars(score: Score, index: number, insert: boolean): Score {
  if (insert && barCount(score) >= MAX_BARS) throw new Error('已达到小节数量上限');
  if (!insert && barCount(score) <= 1) throw new Error('至少保留一个小节');
  const order: (number | null)[] = score.tracks[0].measures.map((_, bar) => bar);
  if (insert) order.splice(index, 0, null);
  else order.splice(index, 1);
  const capacity = barTicks(score.meter);
  return validateScore({
    ...score,
    ...tempoForBarOrder(score, order),
    tracks: score.tracks.map(track => {
      const measures = [...track.measures];
      const next = insert ? index : index + 1;
      if (next < measures.length) measures[next] = detachBarStart(score, track, next);
      if (insert) measures.splice(index, 0, []);
      else measures.splice(index, 1);
      return { ...track, measures, pedal: pedalForBarOrder(track.pedal, capacity, order) };
    }),
  });
}
export function withInstrument(score: Score, trackId: string, instrument: Instrument): Score {
  const track = score.tracks.find(item => item.id === trackId);
  if (!track) return score;
  const keyboard = isKeyboardInstrument(instrument);
  const changing = keyboard ? staffTracks(score, track) : [track];
  if (changing.some(item => item.measures.some(events => events.some(event =>
    event.pitches.some(pitch => !pitchAllowed(instrument, pitch)))))) {
    throw new Error('此音轨已有不适用于新乐器的音符，请新建对应音轨');
  }
  if ((track.instrument === 'drums') !== (instrument === 'drums') && track.measures.some(events => events.length > 0)) {
    throw new Error('旋律音轨与鼓组采用各自的记谱方式，请新建对应音轨');
  }
  return validateScore({ ...score, tracks: score.tracks.map(current => {
    if (changing.includes(current)) return {
      ...current, instrument, clef: keyboard ? current.clef : undefined,
      pianoPair: keyboard ? current.pianoPair : undefined,
      pedal: keyboard ? current.pedal : undefined,
    };
    if (track.pianoPair && current.pianoPair === track.pianoPair) {
      return { ...current, pianoPair: undefined };
    }
    return current;
  }) });
}

export interface MeasureEdit { trackId: string; bar: number; events: NoteEvent[] }
export interface ScoreProposal {
  title: string | null;
  bpm: number | null;
  tempoChanges?: TempoChange[] | null;
  meter?: Meter | null;
  key?: KeySignature | null;
  appendBars: number;
  measures: MeasureEdit[];
}
export interface CodexReply { reply: string; proposal: ScoreProposal | null }
export function applyProposal(score: Score, proposal: ScoreProposal, range?: MeasureRange): Score {
  requireValid(proposal && typeof proposal === 'object' && Array.isArray(proposal.measures), 'Codex 返回了无效的乐谱提案');
  requireValid(Number.isInteger(proposal.appendBars) && proposal.appendBars >= 0
    && barCount(score) + proposal.appendBars <= MAX_BARS, 'Codex 提案的小节数量超出范围');
  requireValid(proposal.tempoChanges == null || Array.isArray(proposal.tempoChanges), '速度标记无效');
  if (range) {
    requireValid(proposal.appendBars === 0 && (proposal.title == null || proposal.title === score.title)
      && (proposal.bpm == null || proposal.bpm === score.bpm) && (proposal.meter == null || proposal.meter === score.meter)
      && (proposal.key == null || proposal.key === score.key) && proposal.tempoChanges == null
      && proposal.measures.every(edit => inMeasureRange(range, edit.trackId, edit.bar)), 'Codex 提案超出了已选小节范围');
  }
  const timing = changeMeter(proposal.tempoChanges == null ? score : { ...score, tempoChanges: undefined },
    proposal.meter ?? score.meter);
  let candidate: Score = {
    ...timing,
    title: proposal.title ?? score.title,
    bpm: proposal.bpm ?? score.bpm,
    tempoChanges: proposal.tempoChanges == null ? timing.tempoChanges : proposal.tempoChanges,
    key: proposal.key ?? score.key,
    tracks: timing.tracks.map(track => ({
      ...track,
      measures: [...track.measures, ...Array.from({ length: proposal.appendBars }, () => [] as NoteEvent[])],
    })),
  };
  const seen = new Set<string>();
  for (const edit of proposal.measures) {
    const track = candidate.tracks.find(track => track.id === edit.trackId);
    requireValid(track && Number.isInteger(edit.bar) && edit.bar >= 0 && edit.bar < track.measures.length
      && Array.isArray(edit.events), 'Codex 提案指向了不存在的音轨或小节');
    const key = edit.trackId + ':' + edit.bar;
    requireValid(!seen.has(key), 'Codex 提案重复修改同一小节');
    seen.add(key);
    const previous = track.measures[edit.bar];
    track.measures[edit.bar] = edit.events.map(note => {
      if (!note || !Array.isArray(note.pitches)) return note;
      const before = previous.find(event => sameOnset(event, note));
      const tied = note.tieFromPrevious === undefined ? withTies(note, before?.tieFromPrevious) : note;
      return note.velocities != null ? tied : withNoteVelocities(tied, note.pitches.map(pitch => noteVelocity(before, pitch)));
    });
  }
  candidate = validateScore(candidate);
  return candidate;
}
