import { translator, type Translate } from '../i18n';

const originalLabels = translator('zh-CN');
const englishLabels = translator('en');
export const PPQ = 480;
export const NOTE_GRID = PPQ / 4;
export const MAX_BARS = 64;
export const MAX_TRACKS = 12;

export const instruments = ['piano', 'guitar', 'drums'] as const;
export type Instrument = typeof instruments[number];
export type PitchedClef = 'treble' | 'bass';
export type StaffClef = PitchedClef | 'percussion';
export const instrumentNames: Record<Instrument, string> = {
  piano: '钢琴', guitar: '尼龙弦吉他', drums: '鼓组',
};
export const drumNames: Record<number, string> = {
  36: '底鼓', 38: '军鼓', 42: '闭镲', 46: '开镲',
};
export const meters = ['4/4', '3/4', '2/4', '6/8'] as const;
export type Meter = typeof meters[number];
export const keys = ['C', 'G', 'D', 'A', 'F', 'Bb', 'Eb', 'Am', 'Gm'] as const;
export type KeySignature = typeof keys[number];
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

export interface NoteEvent {
  start: number;
  duration: number;
  pitches: number[];
}
export interface Track {
  id: string;
  name: string;
  instrument: Instrument;
  clef?: PitchedClef;
  pianoPair?: string;
  muted: boolean;
  measures: NoteEvent[][];
}
export interface Score {
  title: string;
  composer: string;
  bpm: number;
  meter: Meter;
  key: KeySignature;
  tracks: Track[];
}
export interface Selection { trackId: string; bar: number; start: number }
export interface MeasureRange { trackIds: string[]; startBar: number; endBar: number }
export interface Slot extends NoteEvent { rest: boolean }

export function id() { return crypto.randomUUID(); }
export function barTicks(meter: Meter) {
  const [numerator, denominator] = meter.split('/').map(Number);
  return numerator * PPQ * 4 / denominator;
}
export function barCount(score: Score) { return score.tracks[0].measures.length; }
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
  const names = score.tracks.filter(track => range.trackIds.includes(track.id)).map(track => trackLabel(track, t)).join(t('、'));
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
  // F-sharp is the raised leading tone in G minor.
  const flats = ['F', 'Bb', 'Eb', 'Gm'].includes(key) && !(key === 'Gm' && pitch % 12 === 6);
  return pitchName(pitch, flats);
}
export function noteLabel(track: Track, pitches: number[], t: Translate = originalLabels) {
  return pitches.length ? pitches.map(p => track.instrument === 'drums' ? t(drumNames[p]) : pitchName(p)).join(' + ') : t('休止符');
}
export function pitchAllowed(instrument: Instrument, pitch: number) {
  if (!Number.isInteger(pitch)) return false;
  if (instrument === 'drums') return pitch in drumNames;
  if (instrument === 'guitar') return pitch >= 40 && pitch <= 83;
  return pitch >= 21 && pitch <= 108;
}
export function durationLabel(ticks: number) {
  return durations.find(duration => duration.ticks === ticks)?.label ?? '时值';
}

export function trackClef(track: Track): StaffClef {
  return track.instrument === 'drums' ? 'percussion' : track.clef ?? 'treble';
}
export function pianoHand(track: Track) {
  return track.pianoPair ? (trackClef(track) === 'bass' ? '左手' : '右手') : null;
}
export function staffTracks(score: Score, track: Track): Track[] {
  if (!track.pianoPair) return [track];
  return score.tracks.filter(item => item.pianoPair === track.pianoPair)
    .sort((a, b) => Number(trackClef(a) === 'bass') - Number(trackClef(b) === 'bass'));
}

export function newTrack(instrument: Instrument, count: number, name = instrumentNames[instrument]): Track {
  return { id: id(), name, instrument, muted: false, measures: Array.from({ length: count }, () => []) };
}
const defaultTrackNames = new Map([...Object.values(instrumentNames), '钢琴右手', '钢琴左手', '主旋律', '伴奏']
  .flatMap(name => [[name, name], [englishLabels(name), name]]));

export function newPianoTracks(count: number, t: Translate = originalLabels): [Track, Track] {
  const pianoPair = id();
  return [
    { ...newTrack('piano', count, t('钢琴右手')), clef: 'treble', pianoPair },
    { ...newTrack('piano', count, t('钢琴左手')), clef: 'bass', pianoPair },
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
  requireValid(Number.isInteger(score.bpm) && score.bpm >= 30 && score.bpm <= 300, '速度应介于 30–300 BPM');
  requireValid(meters.includes(score.meter) && keys.includes(score.key), '拍号或调号无效');
  requireValid(Array.isArray(score.tracks) && score.tracks.length > 0 && score.tracks.length <= MAX_TRACKS, '音轨数量无效');
  const count = score.tracks[0]?.measures?.length;
  requireValid(Number.isInteger(count) && count >= 1 && count <= MAX_BARS, '小节数量无效');
  const trackIds = new Set<string>();
  const pianoPairs = new Map<string, Track[]>();
  for (const track of score.tracks) {
    requireValid(track && typeof track.id === 'string' && track.id.length > 0 && !trackIds.has(track.id), '音轨标识无效');
    trackIds.add(track.id);
    requireValid(typeof track.name === 'string' && !!track.name.trim() && track.name.length <= 80
      && instruments.includes(track.instrument) && typeof track.muted === 'boolean', '音轨属性无效');
    requireValid(track.clef === undefined || (track.instrument !== 'drums'
      && (track.clef === 'treble' || track.clef === 'bass')), '谱号无效');
    if (track.pianoPair !== undefined) {
      requireValid(track.instrument === 'piano' && typeof track.pianoPair === 'string' && track.pianoPair.length > 0,
        '钢琴双手谱表关联无效');
      const pair = pianoPairs.get(track.pianoPair) ?? [];
      pair.push(track);
      pianoPairs.set(track.pianoPair, pair);
    }
    requireValid(Array.isArray(track.measures) && track.measures.length === count, '所有音轨须有相同的小节数量');
    for (const events of track.measures) {
      requireValid(Array.isArray(events), '小节格式无效');
      let end = 0;
      for (const event of events) {
        requireValid(event && Number.isInteger(event.start) && event.start >= end && event.start % NOTE_GRID === 0
          && durations.some(duration => duration.ticks === event.duration), '音符时值无效或与下一音符重叠，请缩短时值或清理相邻位置');
        requireValid(Array.isArray(event.pitches) && event.pitches.length > 0 && event.pitches.length <= 6
          && new Set(event.pitches).size === event.pitches.length
          && event.pitches.every(pitch => pitchAllowed(track.instrument, pitch)), '音高超出音轨支持范围');
        end = event.start + event.duration;
        requireValid(end <= barTicks(score.meter), '音符超出小节，请调整时值或拍号');
      }
    }
  }
  for (const pair of pianoPairs.values()) {
    requireValid(pair.length === 2 && new Set(pair.map(trackClef)).size === 2,
      '钢琴大谱表须有一个高音谱表和一个低音谱表');
  }
  return score;
}

export function updateTrack(score: Score, trackId: string, update: (track: Track) => Track): Score {
  return validateScore({ ...score, tracks: score.tracks.map(track => track.id === trackId ? update(track) : track) });
}
export function getTrack(score: Score, trackId: string): Track {
  return score.tracks.find(track => track.id === trackId) ?? score.tracks[0];
}
export function addPianoHand(score: Score, trackId: string, splitAtMiddleC = false, t: Translate = originalLabels): Score {
  const track = score.tracks.find(item => item.id === trackId);
  requireValid(track?.instrument === 'piano' && !track.pianoPair, '请选择单谱表钢琴音轨');
  requireValid(score.tracks.length < MAX_TRACKS, '音轨数量已达上限');
  const pianoPair = id();
  const clef = trackClef(track) === 'bass' ? 'bass' : 'treble';
  const otherClef = clef === 'bass' ? 'treble' : 'bass';
  const original: Track = { ...track, clef, pianoPair };
  const other: Track = {
    ...newTrack('piano', barCount(score), t(otherClef === 'bass' ? '钢琴左手' : '钢琴右手')),
    clef: otherClef, pianoPair,
  };
  const pair = clef === 'treble' ? [original, other] : [other, original];
  if (splitAtMiddleC) {
    for (const hand of pair) {
      const bass = trackClef(hand) === 'bass';
      hand.muted = track.muted;
      hand.measures = track.measures.map(events => events.flatMap(event => {
        const pitches = event.pitches.filter(pitch => bass ? pitch < 60 : pitch >= 60);
        return pitches.length ? [{ ...event, pitches }] : [];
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
export function eventAt(score: Score, selection: Selection) {
  return selectionTrack(score, selection)?.measures[selection.bar]?.find(note => note.start === selection.start);
}
export function slots(events: NoteEvent[], capacity: number): Slot[] {
  const result: Slot[] = [];
  let beat = 0;
  const fillRest = (end: number) => {
    while (beat < end) {
      const duration = durations.find(item => item.ticks <= end - beat);
      if (!duration) throw new Error('小节包含无法表示的时值');
      result.push({ start: beat, duration: duration.ticks, pitches: [], rest: true });
      beat += duration.ticks;
    }
  };
  for (const note of events) {
    fillRest(note.start);
    result.push({ ...note, rest: false });
    beat = note.start + note.duration;
  }
  fillRest(capacity);
  return result;
}
export function selectedSlot(score: Score, selection: Selection): Slot | undefined {
  const events = selectionTrack(score, selection)?.measures[selection.bar];
  return events && slots(events, barTicks(score.meter)).find(slot => slot.start === selection.start);
}
export function writeEvent(score: Score, selection: Selection, duration: number, pitches: number[]): Score {
  return updateTrack(score, selection.trackId, track => {
    if (!track.measures[selection.bar]) throw new Error('请选择一个小节');
    const measures = [...track.measures];
    const events = measures[selection.bar].filter(note => note.start !== selection.start);
    if (pitches.length) events.push({ start: selection.start, duration, pitches: [...pitches].sort((a, b) => a - b) });
    measures[selection.bar] = events.sort((a, b) => a.start - b.start);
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
    requireValid(!track.measures[selection.bar].some(event => event.start < end && event.start + event.duration > selection.start),
      '目标时段已被占用，请选择空拍位置');
  }
  return writeEvent(score, selection, duration, [...(existing?.pitches ?? []), pitch]);
}

// A rendered rest represents free time. A replacement may use neighboring
// consecutive rests, up to the next sounding event or the end of the bar.
export function restReplacementDuration(score: Score, selection: Selection, requested: number): number {
  if (!durations.some(duration => duration.ticks === requested) || !selectedSlot(score, selection)?.rest) return requested;
  const events = selectionTrack(score, selection)!.measures[selection.bar];
  const nextStart = events.find(event => event.start > selection.start)?.start ?? barTicks(score.meter);
  const available = nextStart - selection.start;
  return durations.find(duration => duration.ticks <= requested && duration.ticks <= available)?.ticks ?? requested;
}

export function replacePitchAt(score: Score, selection: Selection, duration: number, pitch: number): Score {
  return eventAt(score, selection) ? writeEvent(score, selection, duration, [pitch])
    : insertPitchAt(score, selection, restReplacementDuration(score, selection, duration), pitch);
}

export function clearMeasureRange(score: Score, range: MeasureRange): Score {
  return validateScore({ ...score, tracks: score.tracks.map(track => range.trackIds.includes(track.id)
    ? { ...track, measures: track.measures.map((events, bar) => inMeasureRange(range, track.id, bar) ? [] : events) }
    : track) });
}

export function transposeMeasureRange(score: Score, range: MeasureRange, amount: number): Score {
  return validateScore({ ...score, tracks: score.tracks.map(track => range.trackIds.includes(track.id) && track.instrument !== 'drums'
    ? { ...track, measures: track.measures.map((events, bar) => inMeasureRange(range, track.id, bar)
      ? events.map(event => ({ ...event, pitches: event.pitches.map(pitch => pitch + amount) })) : events) }
    : track) });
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
    measures[source.bar] = measures[source.bar].filter(event => event.start !== source.start);
    const target = measures[destination.bar];
    const end = destination.start + note.duration;
    requireValid(!target.some(event => event.start < end && event.start + event.duration > destination.start),
      '目标时段已被占用，请移动到空拍位置');
    measures[destination.bar] = [...target, {
      start: destination.start,
      duration: note.duration,
      pitches: [...pitches].sort((a, b) => a - b),
    }].sort((a, b) => a.start - b.start);
    return { ...current, measures };
  });
}
export function changeBars(score: Score, index: number, insert: boolean): Score {
  if (insert && barCount(score) >= MAX_BARS) throw new Error('已达到小节数量上限');
  if (!insert && barCount(score) <= 1) throw new Error('至少保留一个小节');
  return validateScore({
    ...score,
    tracks: score.tracks.map(track => {
      const measures = [...track.measures];
      if (insert) measures.splice(index, 0, []);
      else measures.splice(index, 1);
      return { ...track, measures };
    }),
  });
}
export function withInstrument(score: Score, trackId: string, instrument: Instrument): Score {
  const track = getTrack(score, trackId);
  if (track.measures.some(events => events.some(event => event.pitches.some(pitch => !pitchAllowed(instrument, pitch))))) {
    throw new Error('此音轨已有不适用于新乐器的音符，请新建对应音轨');
  }
  if ((track.instrument === 'drums') !== (instrument === 'drums') && track.measures.some(events => events.length > 0)) {
    throw new Error('旋律音轨与鼓组采用各自的记谱方式，请新建对应音轨');
  }
  return validateScore({ ...score, tracks: score.tracks.map(current => {
    if (current.id === trackId) return {
      ...current, instrument, clef: instrument === 'piano' ? current.clef : undefined,
      pianoPair: instrument === 'piano' ? current.pianoPair : undefined,
    };
    if (instrument !== 'piano' && track.pianoPair && current.pianoPair === track.pianoPair) {
      return { ...current, pianoPair: undefined };
    }
    return current;
  }) });
}

export interface MeasureEdit { trackId: string; bar: number; events: NoteEvent[] }
export interface ScoreProposal {
  title: string | null;
  bpm: number | null;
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
  if (range) {
    requireValid(proposal.appendBars === 0 && (proposal.title == null || proposal.title === score.title)
      && (proposal.bpm == null || proposal.bpm === score.bpm) && (proposal.meter == null || proposal.meter === score.meter)
      && (proposal.key == null || proposal.key === score.key)
      && proposal.measures.every(edit => inMeasureRange(range, edit.trackId, edit.bar)), 'Codex 提案超出了已选小节范围');
  }
  let candidate: Score = {
    ...score,
    title: proposal.title ?? score.title,
    bpm: proposal.bpm ?? score.bpm,
    meter: proposal.meter ?? score.meter,
    key: proposal.key ?? score.key,
    tracks: score.tracks.map(track => ({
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
    track.measures[edit.bar] = edit.events;
  }
  candidate = validateScore(candidate);
  return candidate;
}
