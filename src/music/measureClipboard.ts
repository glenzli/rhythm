import { barCount, barTicks, clearMeasureRange, detachBarStart, isKeyboardInstrument, MAX_BARS, pitchAllowed, tempoForBarOrder, validateScore, type Instrument,
  type MeasureRange, type Meter, type NoteEvent, type Score, type Selection } from './score';
import { clearPedal, pedalForBarOrder, pedalIn, type PedalSpan } from './pedal';

interface CopiedTrack { id: string; instrument: Instrument; measures: NoteEvent[][]; pedal?: PedalSpan[] }
export interface MeasureClipboard { meter: Meter; barCount: number; tracks: CopiedTrack[] }

export function copyMeasureRange(score: Score, range: MeasureRange): MeasureClipboard {
  const capacity = barTicks(score.meter);
  const from = range.startBar * capacity;
  const to = (range.endBar + 1) * capacity;
  return {
    meter: score.meter,
    barCount: range.endBar - range.startBar + 1,
    tracks: score.tracks.filter(track => range.trackIds.includes(track.id)).map(track => {
      const measures = track.measures.slice(range.startBar, range.endBar + 1);
      // A tie entering the copied selection starts outside the clipboard.
      if (measures[0]?.some(note => note.start === 0 && note.tieFromPrevious)) {
        measures[0] = detachBarStart(score, track, range.startBar);
      }
      return { id: track.id, instrument: track.instrument, measures,
        pedal: track.pedal && pedalIn(track.pedal, from, to, -from) };
    }),
  };
}

export function pasteMeasureRange(score: Score, copied: MeasureClipboard, destination: Selection, targetIds?: readonly string[]) {
  if (copied.meter !== score.meter) throw new Error('粘贴需要与复制时相同的拍号');
  const startBar = destination.bar;
  const endBar = startBar + copied.barCount - 1;
  if (endBar >= MAX_BARS) throw new Error('粘贴后将超过小节上限');
  if (!Number.isInteger(startBar) || startBar < 0) throw new Error('请选择有效的小节');
  if (targetIds && (targetIds.length !== copied.tracks.length || new Set(targetIds).size !== targetIds.length)) {
    throw new Error('目标音轨数不足');
  }
  const byTrackId = new Map(copied.tracks.map((track, index) => [
    targetIds?.[index] ?? (copied.tracks.length === 1 ? destination.trackId : track.id), track,
  ]));
  for (const [id, source] of byTrackId) {
    const target = score.tracks.find(track => track.id === id);
    if (!target) throw new Error('粘贴所需的音轨已不存在');
    if ((target.instrument === 'drums') !== (source.instrument === 'drums') || source.measures.some(
      notes => notes.some(note => note.pitches.some(pitch => !pitchAllowed(target.instrument, pitch))),
    )) throw new Error('复制的音高与目标音轨不兼容');
  }

  const count = Math.max(barCount(score), endBar + 1);
  const capacity = barTicks(score.meter);
  const from = startBar * capacity;
  const to = (endBar + 1) * capacity;
  const tracks = score.tracks.map(track => {
    const replacement = byTrackId.get(track.id);
    if (!replacement && count === track.measures.length) return track;
    const measures = Array.from({ length: count }, (_, bar) =>
      replacement?.measures[bar - startBar] ?? track.measures[bar] ?? []);
    if (replacement && endBar + 1 < track.measures.length) {
      measures[endBar + 1] = detachBarStart(score, track, endBar + 1);
    }
    let pedal = track.pedal;
    if (replacement && isKeyboardInstrument(track.instrument) && isKeyboardInstrument(replacement.instrument)) {
      const inserted = (replacement.pedal ?? []).map(span => ({ start: span.start + from, end: span.end + from }));
      pedal = [...clearPedal(pedal ?? [], from, to), ...inserted].sort((a, b) => a.start - b.start);
    }
    return { ...track, measures, pedal: pedal?.length ? pedal : undefined };
  });
  return {
    score: validateScore({ ...score, tracks }),
    range: { trackIds: [...byTrackId.keys()], startBar, endBar },
  };
}

type BarOrder = (number | null)[];
interface PassageEdit { score: Score; range: MeasureRange; order?: BarOrder }

export function repeatSection(score: Score, range: MeasureRange) {
  const { startBar, endBar } = range;
  const count = endBar - startBar + 1;
  const capacity = barTicks(score.meter);
  if (barCount(score) + count > MAX_BARS) throw new Error('重复后将超过小节上限');
  const order: BarOrder = score.tracks[0].measures.map((_, index) => index);
  const timingOrder = [...order];
  timingOrder.splice(endBar + 1, 0, ...order.slice(startBar, endBar + 1));
  order.splice(endBar + 1, 0, ...Array<null>(count).fill(null));
  const tracks = score.tracks.map(track => {
    const measures = [...track.measures];
    const repeated = track.measures.slice(startBar, endBar + 1);
    repeated[0] = detachBarStart(score, track, startBar);
    if (endBar + 1 < measures.length) measures[endBar + 1] = detachBarStart(score, track, endBar + 1);
    measures.splice(endBar + 1, 0, ...repeated);
    return { ...track, measures, pedal: pedalForBarOrder(track.pedal, capacity, timingOrder) };
  });
  return { score: validateScore({ ...score, ...tempoForBarOrder(score, timingOrder), tracks }), order,
    range: { trackIds: tracks.map(track => track.id), startBar: endBar + 1, endBar: endBar + count } };
}

export function moveSection(score: Score, range: MeasureRange, beforeBar: number): PassageEdit {
  const { startBar, endBar } = range;
  if (!Number.isInteger(beforeBar) || beforeBar < 0 || beforeBar > barCount(score)) throw new Error('请选择有效的小节');
  if (beforeBar >= startBar && beforeBar <= endBar + 1) return { score, range };
  const count = endBar - startBar + 1;
  const destination = beforeBar > endBar ? beforeBar - count : beforeBar;
  const order = score.tracks[0].measures.map((_, index) => index);
  const moved = order.splice(startBar, count);
  order.splice(destination, 0, ...moved);
  const boundaries = new Set([startBar, endBar + 1, beforeBar]);
  const capacity = barTicks(score.meter);
  const tracks = score.tracks.map(track => ({ ...track, pedal: pedalForBarOrder(track.pedal, capacity, order),
    measures: order.map(bar => boundaries.has(bar) ? detachBarStart(score, track, bar) : track.measures[bar]) }));
  return { score: validateScore({ ...score, ...tempoForBarOrder(score, order), tracks }), order,
    range: { trackIds: tracks.map(track => track.id), startBar: destination, endBar: destination + count - 1 } };
}

export function moveMeasureRange(score: Score, range: MeasureRange, startBar: number): PassageEdit {
  if (startBar === range.startBar) return { score, range };
  const copy = copyMeasureRange(score, range);
  const notesCleared = clearMeasureRange(score, range);
  const capacity = barTicks(score.meter);
  const cleared = { ...notesCleared, tracks: notesCleared.tracks.map(track => {
    if (!track.pedal || !range.trackIds.includes(track.id)) return track;
    return { ...track, pedal: clearPedal(track.pedal, range.startBar * capacity, (range.endBar + 1) * capacity) };
  }) };
  const endBar = startBar + copy.barCount;
  const occupied = cleared.tracks.some(track => range.trackIds.includes(track.id)
    && track.measures.slice(startBar, endBar).some(events => events.length));
  if (occupied) throw new Error('目标小节已有音符，请选择空白小节');
  return pasteMeasureRange(cleared, copy, { trackId: range.trackIds[0], bar: startBar, start: 0 });
}
