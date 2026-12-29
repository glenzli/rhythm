import { barTicks, compareNotes, DEFAULT_VELOCITY, drumKit, id, durations, instrumentForMidi, isKeyboardInstrument, mappedDrumPitch, meters, newPianoTracks, NOTE_GRID, pitchAllowed, PPQ, signatureForFifths, staffVoices, validBpm, validateScore,
  type KeySignature, type Meter, type NoteEvent, type Score, type StaffVoice, type Track, type TrackMix } from './score';
import { translator, type Translate } from '../i18n';
import { pedalFromChanges, type PedalChange } from './pedal';

const originalLabels = translator('zh-CN');

function child(element: Element, name: string) { return Array.from(element.children).find(item => item.localName === name); }
function text(element: Element | undefined, name: string) { return element && child(element, name)?.textContent?.trim(); }
function number(element: Element | undefined, name: string, fallback: number) {
  const result = text(element, name);
  return result === undefined ? fallback : Number(result);
}
function requireXml(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}
const pitchClass: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const drumPositions = new Map(Object.entries(drumKit).map(([pitch, { step, octave }]) => [step + octave, Number(pitch)]));

function midiPitch(element: Element | undefined) {
  const step = text(element, 'step') ?? '';
  const octave = number(element, 'octave', -10);
  return (octave + 1) * 12 + pitchClass[step] + number(element, 'alter', 0);
}

function instrumentMix(instrument: Element | undefined): TrackMix {
  const volume = Math.round(number(instrument, 'volume', 100));
  const pan = Math.round(number(instrument, 'pan', 0) * 100 / 90);
  return {
    volume: Number.isFinite(volume) && volume >= 0 && volume < 100 ? volume : undefined,
    pan: Number.isFinite(pan) && pan !== 0 ? Math.max(-100, Math.min(100, pan)) : undefined,
  };
}

/** Imports single-staff parts and piano grand staves with up to two voices per staff. */
export function importMusicXml(source: string, t: Translate = originalLabels): Score {
  requireXml(source.length <= 10_000_000, 'MusicXML 文件过大');
  const xml = new DOMParser().parseFromString(source, 'application/xml');
  const root = xml.documentElement;
  requireXml(!xml.querySelector('parsererror') && root.localName === 'score-partwise', '需要有效的 MusicXML score-partwise 文件');
  const work = child(root, 'work');
  const title = text(work, 'work-title') || text(root, 'movement-title') || t('导入乐谱');
  const creator = xml.querySelector('identification > creator[type="composer"]')?.textContent?.trim() ?? '';
  let meter: Meter | undefined;
  let key: KeySignature | undefined;
  const tempos = new Map<string, { bar: number; offset: number; bpm: number }>();
  const tracks: Track[] = [];
  for (const part of Array.from(root.children).filter(item => item.localName === 'part')) {
    const sourceId = part.getAttribute('id');
    const listPart = Array.from(child(root, 'part-list')?.children ?? [])
      .find(item => item.localName === 'score-part' && item.getAttribute('id') === sourceId);
    const midi = Array.from(listPart?.children ?? []).filter(item => item.localName === 'midi-instrument');
    const mixById = new Map(midi.map(instrument => [instrument.getAttribute('id'), instrumentMix(instrument)]));
    const channel = number(midi[0], 'midi-channel', 1);
    const program = number(midi[0], 'midi-program', 1);
    const drumMidi = new Map<string, number>();
    for (const definition of midi) {
      const id = definition.getAttribute('id');
      const oneBasedPitch = number(definition, 'midi-unpitched', NaN);
      if (id && Number.isInteger(oneBasedPitch)) drumMidi.set(id, oneBasedPitch - 1);
    }
    let instrument = part.querySelector('note > unpitched') ? 'drums' : instrumentForMidi(channel - 1, program - 1);
    const measures = Array.from(part.children).filter(item => item.localName === 'measure');
    const staffNumbers = Array.from(part.querySelectorAll('measure > attributes > staves, measure > note > staff'), element => Number(element.textContent));
    requireXml(staffNumbers.every(staff => Number.isInteger(staff) && staff >= 1 && staff <= 2), '当前版本支持最多两个钢琴谱表');
    const paired = staffNumbers.includes(2);
    if (instrument !== 'piano' && instrument !== 'guitar' && instrument !== 'drums'
      && ((paired && !isKeyboardInstrument(instrument))
        || Array.from(part.querySelectorAll('measure > note > pitch')).some(pitch => !pitchAllowed(instrument, midiPitch(pitch))))) {
      instrument = 'piano';
    }
    requireXml(!paired || isKeyboardInstrument(instrument), '当前版本支持钢琴双手谱表');
    const name = text(listPart, 'part-name') || t('音轨 {n}', { n: tracks.length + 1 });
    const initialClef = text(child(child(measures[0] ?? part, 'attributes') ?? part, 'clef'), 'sign');
    const partTracks: Track[] = paired && isKeyboardInstrument(instrument) ? newPianoTracks(0, t, instrument) : [{
      id: id(), name, instrument, muted: false, measures: [],
      clef: instrument === 'drums' ? undefined : initialClef === 'F' ? 'bass' : initialClef === 'G' ? 'treble' : undefined,
    }];
    if (paired) {
      const hands = [t('{name}右手', { name: '' }), t('{name}左手', { name: '' })];
      for (const [index, suffix] of hands.entries()) partTracks[index].name = name.slice(0, 80 - suffix.length) + suffix;
    }
    for (const track of partTracks) Object.assign(track, instrumentMix(midi[0]));
    const staffWithMix = new Set<number>();
    let divisions = 1;
    const voiceNumbers = partTracks.map(() => new Map<string, StaffVoice>());
    const tieEnds = partTracks.map(() => staffVoices.map(() => new Map<number, number>()));
    const pedal: PedalChange[] = [];
    for (const [bar, measure] of measures.entries()) {
      const attributes = child(measure, 'attributes');
      if (attributes) {
        divisions = number(attributes, 'divisions', divisions);
        requireXml(Number.isFinite(divisions) && divisions > 0, 'MusicXML 的 divisions 无效');
        const time = child(attributes, 'time');
        if (time) {
          const signature = (text(time, 'beats') + '/' + text(time, 'beat-type')) as Meter;
          requireXml(meters.includes(signature), '当前版本支持 2/4、3/4、4/4 和 6/8 拍号');
          requireXml(meter === undefined || meter === signature, '当前版本支持全曲固定拍号');
          meter = signature;
        }
        const keyElement = child(attributes, 'key');
        if (keyElement && instrument !== 'drums') {
          const fifths = number(keyElement, 'fifths', 0);
          const mode = text(keyElement, 'mode');
          const signature = signatureForFifths(fifths, mode === 'minor');
          requireXml(signature && (!mode || mode === 'major' || mode === 'minor'), '此 MusicXML 使用了当前版本未支持的调号');
          requireXml(key === undefined || key === signature, '当前版本支持全曲固定调号');
          key = signature;
        }
        requireXml(!child(attributes, 'transpose'), '当前版本暂不支持移调乐器的 MusicXML 导入');
      }
      const staffEvents: NoteEvent[][] = partTracks.map(() => []);
      let cursor = 0;
      let lastNote: { staff: number; voiceLabel: string; event: NoteEvent } | null = null;
      for (const item of Array.from(measure.children)) {
        if (item.localName === 'direction' || item.localName === 'sound') {
          const sound = item.localName === 'sound' ? item : child(item, 'sound');
          const offset = cursor + number(sound, 'offset', number(item, 'offset', 0)) * PPQ / divisions;
          const value = sound?.getAttribute('tempo');
          if (value != null && Number(value) !== 0) {
            const bpm = Math.round(Number(value));
            requireXml(validBpm(bpm) && Number.isInteger(offset), 'MusicXML 包含无效的速度标记');
            const key = bar + ':' + offset;
            requireXml(!tempos.has(key) || tempos.get(key)?.bpm === bpm, 'MusicXML 在同一拍位包含不同的速度');
            tempos.set(key, { bar, offset, bpm });
          }
          if (isKeyboardInstrument(instrument)) {
            const mark = item.querySelector('direction-type > pedal')?.getAttribute('type');
            const damper = sound?.getAttribute('damper-pedal');
            const tick = bar * barTicks(meter ?? '4/4') + offset;
            if (mark === 'change') pedal.push({ tick, down: false }, { tick, down: true });
            else if (mark === 'start' || mark === 'stop') pedal.push({ tick, down: mark === 'start' });
            else if (damper != null && (damper === 'yes' || damper === 'no' || Number.isFinite(Number(damper)))) {
              pedal.push({ tick, down: damper === 'yes' || Number(damper) >= 50 });
            }
          }
          continue;
        }
        if (item.localName === 'backup' || item.localName === 'forward') {
          const ticks = number(item, 'duration', 0) * PPQ / divisions;
          requireXml(Number.isInteger(ticks) && ticks > 0 && ticks % NOTE_GRID === 0, 'MusicXML 包含无法表示的拍位');
          cursor += item.localName === 'backup' ? -ticks : ticks;
          requireXml(cursor >= 0, 'MusicXML 的拍位无法解析');
          lastNote = null;
          continue;
        }
        if (item.localName !== 'note') continue;
        const chord = !!child(item, 'chord');
        const staff = number(item, 'staff', chord ? lastNote?.staff ?? 1 : 1);
        requireXml(Number.isInteger(staff) && staff >= 1 && staff <= partTracks.length, 'MusicXML 谱表编号无效');
        const events = staffEvents[staff - 1];
        const voiceLabel: string = text(item, 'voice') || (chord ? lastNote?.voiceLabel : undefined) || '1';
        const knownVoices = voiceNumbers[staff - 1];
        const voice = knownVoices.get(voiceLabel) ?? staffVoices[knownVoices.size];
        requireXml(voice, '每个谱表最多支持两个声部');
        knownVoices.set(voiceLabel, voice);
        requireXml(!child(item, 'grace') && !item.querySelector('time-modification'), '当前版本暂不支持倚音和连音组');
        const ticks = number(item, 'duration', 0) * PPQ / divisions;
        requireXml(Number.isInteger(ticks) && durations.some(duration => duration.ticks === ticks), 'MusicXML 包含当前版本未支持的时值');
        if (child(item, 'rest')) { cursor += ticks; lastNote = null; continue; }
        let pitch: number;
        const unpitched = child(item, 'unpitched');
        const instrumentId = child(item, 'instrument')?.getAttribute('id') ?? '';
        const mix = mixById.get(instrumentId);
        if (mix && !staffWithMix.has(staff)) {
          Object.assign(partTracks[staff - 1], mix);
          staffWithMix.add(staff);
        }
        if (unpitched) {
          const percussionKey = drumMidi.get(instrumentId);
          const drum = percussionKey === undefined
            ? drumPositions.get(String(text(unpitched, 'display-step')) + String(text(unpitched, 'display-octave')))
            : mappedDrumPitch(percussionKey);
          requireXml(drum !== undefined, '当前鼓组没有这个打击乐音色');
          pitch = drum;
        } else {
          pitch = midiPitch(child(item, 'pitch'));
          requireXml(Number.isInteger(pitch), 'MusicXML 音高格式无效');
        }
        let event: NoteEvent;
        if (chord) {
          requireXml(lastNote && lastNote.staff === staff && lastNote.voiceLabel === voiceLabel
            && lastNote.event.duration === ticks && cursor === lastNote.event.start + ticks, 'MusicXML 和弦的时间无法解析');
          event = lastNote.event;
          event.pitches.push(pitch);
        } else {
          event = { start: cursor, duration: ticks, pitches: [pitch] };
          if (voice === 2) event.voice = 2;
          events.push(event);
          lastNote = { staff, voiceLabel, event };
          cursor += ticks;
        }
        const dynamics = item.getAttribute('dynamics');
        const percentage = dynamics?.trim() ? Number(dynamics) : NaN;
        const velocity = Number.isFinite(percentage) && percentage >= 0
          ? Math.max(1, Math.min(127, Math.round(percentage * 90 / 100))) : DEFAULT_VELOCITY;
        if (event.velocities) event.velocities.push(velocity);
        else if (velocity !== DEFAULT_VELOCITY) {
          event.velocities = [...Array<number>(event.pitches.length - 1).fill(DEFAULT_VELOCITY), velocity];
        }
        const ties = new Set(Array.from(item.querySelectorAll('tie, notations > tied'), tie => tie.getAttribute('type')));
        requireXml(instrument !== 'drums' || !ties.size, '鼓组暂不支持延音线');
        if (instrument !== 'drums') {
          const ends = tieEnds[staff - 1][voice - 1];
          const start = bar * barTicks(meter ?? '4/4') + event.start;
          if ((ties.has('stop') || ties.has('continue')) && ends.get(pitch) === start) (event.tieFromPrevious ??= []).push(pitch);
          if (ties.has('start') || ties.has('continue')) ends.set(pitch, start + ticks);
          else ends.delete(pitch);
        }
      }
      partTracks.forEach((track, staff) => track.measures.push(staffEvents[staff].sort(compareNotes)));
    }
    if (pedal.length) {
      const end = measures.length * barTicks(meter ?? '4/4');
      requireXml(pedal.every(change => Number.isInteger(change.tick) && change.tick >= 0 && change.tick <= end), '延音踏板标记无效');
      const spans = pedalFromChanges(pedal, end);
      if (spans.length) for (const track of partTracks) track.pedal = spans;
    }
    tracks.push(...partTracks);
  }
  const signature = meter ?? '4/4';
  const capacity = barTicks(signature);
  const marks = new Map<number, number>();
  const end = capacity * (tracks[0]?.measures.length ?? 0);
  for (const { bar, offset, bpm } of tempos.values()) {
    const tick = bar * capacity + offset;
    requireXml(tick >= 0 && tick <= end, 'MusicXML 速度标记超出乐谱范围');
    requireXml(!marks.has(tick) || marks.get(tick) === bpm, 'MusicXML 在同一拍位包含不同的速度');
    if (tick < end) marks.set(tick, bpm);
  }
  const bpm = marks.get(0) ?? 96;
  const tempoChanges = [...marks].filter(([tick]) => tick > 0).sort(([a], [b]) => a - b).map(([tick, bpm]) => ({ tick, bpm }));
  return validateScore({ title, composer: creator, bpm, tempoChanges: tempoChanges.length ? tempoChanges : undefined,
    meter: signature, key: key ?? 'C', tracks });
}
