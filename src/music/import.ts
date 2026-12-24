import { id, durations, keys, meters, newPianoTracks, NOTE_GRID, PPQ, validateScore, type Instrument, type KeySignature,
  type Meter, type NoteEvent, type Score, type Track } from './score';
import { translator, type Translate } from '../i18n';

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
const signatureByFifths: Record<number, KeySignature> = { 0:'C', 1:'G', 2:'D', 3:'A', '-1':'F', '-2':'Bb', '-3':'Eb' };
const minorSignatureByFifths: Record<number, KeySignature> = { 0:'Am', '-2':'Gm' };
const pitchClass: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const percussion: Record<string, number> = { F4: 36, C5: 38, G5: 42, A5: 46 };

/** Imports single-staff parts and piano grand staves with one editable voice per staff. */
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
  let bpm: number | undefined;
  const tracks: Track[] = [];
  for (const part of Array.from(root.children).filter(item => item.localName === 'part')) {
    const sourceId = part.getAttribute('id');
    const listPart = Array.from(child(root, 'part-list')?.children ?? [])
      .find(item => item.localName === 'score-part' && item.getAttribute('id') === sourceId);
    const channel = number(listPart && child(listPart, 'midi-instrument'), 'midi-channel', 1);
    const program = number(listPart && child(listPart, 'midi-instrument'), 'midi-program', 1);
    const instrument: Instrument = channel === 10 || part.querySelector('note > unpitched') ? 'drums'
      : program >= 25 && program <= 32 ? 'guitar' : 'piano';
    const measures = Array.from(part.children).filter(item => item.localName === 'measure');
    const staffNumbers = Array.from(part.querySelectorAll('measure > attributes > staves, measure > note > staff'), element => Number(element.textContent));
    requireXml(staffNumbers.every(staff => Number.isInteger(staff) && staff >= 1 && staff <= 2), '当前版本支持最多两个钢琴谱表');
    const paired = staffNumbers.includes(2);
    requireXml(!paired || instrument === 'piano', '当前版本支持钢琴双手谱表');
    const name = text(listPart, 'part-name') || t('音轨 {n}', { n: tracks.length + 1 });
    const initialClef = text(child(child(measures[0] ?? part, 'attributes') ?? part, 'clef'), 'sign');
    const partTracks: Track[] = paired ? newPianoTracks(0) : [{
      id: id(), name, instrument, muted: false, measures: [],
      clef: instrument !== 'drums' && initialClef === 'F' ? 'bass' : undefined,
    }];
    if (paired) {
      const hands = [t('{name}右手', { name: '' }), t('{name}左手', { name: '' })];
      for (const [index, suffix] of hands.entries()) partTracks[index].name = name.slice(0, 80 - suffix.length) + suffix;
    }
    let divisions = 1;
    for (const measure of measures) {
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
          const signature = mode === 'minor' ? minorSignatureByFifths[fifths] : signatureByFifths[fifths];
          requireXml(signature && (!mode || mode === 'major' || mode === 'minor') && keys.includes(signature), '此 MusicXML 使用了当前版本未支持的调号');
          requireXml(key === undefined || key === signature, '当前版本支持全曲固定调号');
          key = signature;
        }
        requireXml(!child(attributes, 'transpose'), '当前版本暂不支持移调乐器的 MusicXML 导入');
      }
      for (const sound of Array.from(measure.querySelectorAll('sound[tempo]'))) {
        const tempo = Number(sound.getAttribute('tempo'));
        if (Number.isFinite(tempo) && tempo > 0) {
          requireXml(bpm === undefined || bpm === Math.round(tempo), '当前版本支持全曲固定速度');
          bpm = Math.round(tempo);
        }
      }
      const staffEvents: NoteEvent[][] = partTracks.map(() => []);
      let cursor = 0;
      let lastNote: { start: number; duration: number } | null = null;
      for (const item of Array.from(measure.children)) {
        if (item.localName === 'backup' || item.localName === 'forward') {
          requireXml(paired, '当前版本导入每个谱表的单声部乐谱');
          const ticks = number(item, 'duration', 0) * PPQ / divisions;
          requireXml(Number.isInteger(ticks) && ticks > 0 && ticks % NOTE_GRID === 0, 'MusicXML 包含无法表示的拍位');
          cursor += item.localName === 'backup' ? -ticks : ticks;
          requireXml(cursor >= 0, 'MusicXML 的拍位无法解析');
          lastNote = null;
          continue;
        }
        if (item.localName !== 'note') continue;
        const staff = number(item, 'staff', 1);
        requireXml(Number.isInteger(staff) && staff >= 1 && staff <= partTracks.length, 'MusicXML 谱表编号无效');
        const events = staffEvents[staff - 1];
        requireXml(!child(item, 'grace') && !child(item, 'tie') && !item.querySelector('tied, time-modification'), '当前版本暂不支持倚音、延音连线和连音组');
        const ticks = number(item, 'duration', 0) * PPQ / divisions;
        requireXml(Number.isInteger(ticks) && durations.some(duration => duration.ticks === ticks), 'MusicXML 包含当前版本未支持的时值');
        if (child(item, 'rest')) { cursor += ticks; lastNote = null; continue; }
        let pitch: number;
        const unpitched = child(item, 'unpitched');
        if (unpitched) {
          pitch = percussion[String(text(unpitched, 'display-step')) + String(text(unpitched, 'display-octave'))];
          requireXml(pitch !== undefined, '当前鼓组支持底鼓、军鼓和开闭镲');
        } else {
          const pitchElement = child(item, 'pitch');
          const step = text(pitchElement, 'step') ?? '';
          const octave = number(pitchElement, 'octave', -10);
          pitch = (octave + 1) * 12 + pitchClass[step] + number(pitchElement, 'alter', 0);
          requireXml(Number.isInteger(pitch), 'MusicXML 音高格式无效');
        }
        if (child(item, 'chord')) {
          requireXml(lastNote && lastNote.duration === ticks && cursor === lastNote.start + ticks, 'MusicXML 和弦的时间无法解析');
          const previous = events.find(event => event.start === lastNote!.start);
          if (previous) {
            requireXml(previous.duration === ticks, 'MusicXML 和弦的时间无法解析');
            previous.pitches.push(pitch);
          } else events.push({ ...lastNote, pitches: [pitch] });
        } else {
          events.push({ start: cursor, duration: ticks, pitches: [pitch] });
          lastNote = { start: cursor, duration: ticks };
          cursor += ticks;
        }
      }
      partTracks.forEach((track, staff) => track.measures.push(staffEvents[staff].sort((a, b) => a.start - b.start)));
    }
    tracks.push(...partTracks);
  }
  return validateScore({ title, composer: creator, bpm: bpm ?? 96, meter: meter ?? '4/4', key: key ?? 'C', tracks });
}
