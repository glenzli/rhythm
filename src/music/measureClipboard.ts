import { barCount, MAX_BARS, pitchAllowed, validateScore, type Instrument, type MeasureRange, type Meter,
  type NoteEvent, type Score, type Selection } from './score';

interface CopiedTrack { id: string; instrument: Instrument; measures: NoteEvent[][] }
export interface MeasureClipboard { meter: Meter; barCount: number; tracks: CopiedTrack[] }

export function copyMeasureRange(score: Score, range: MeasureRange): MeasureClipboard {
  return {
    meter: score.meter,
    barCount: range.endBar - range.startBar + 1,
    tracks: score.tracks.filter(track => range.trackIds.includes(track.id)).map(track => ({
      id: track.id, instrument: track.instrument, measures: track.measures.slice(range.startBar, range.endBar + 1),
    })),
  };
}

export function pasteMeasureRange(score: Score, copied: MeasureClipboard, destination: Selection) {
  if (copied.meter !== score.meter) throw new Error('粘贴需要与复制时相同的拍号');
  const startBar = destination.bar;
  const endBar = startBar + copied.barCount - 1;
  if (endBar >= MAX_BARS) throw new Error('粘贴后将超过 64 小节');
  const byTrackId = new Map(copied.tracks.map(track => [
    copied.tracks.length === 1 ? destination.trackId : track.id, track,
  ]));
  for (const [id, source] of byTrackId) {
    const target = score.tracks.find(track => track.id === id);
    if (!target) throw new Error('粘贴所需的音轨已不存在');
    if ((target.instrument === 'drums') !== (source.instrument === 'drums') || source.measures.some(
      notes => notes.some(note => note.pitches.some(pitch => !pitchAllowed(target.instrument, pitch))),
    )) throw new Error('复制的音高与目标音轨不兼容');
  }

  const count = Math.max(barCount(score), endBar + 1);
  const tracks = score.tracks.map(track => {
    const replacement = byTrackId.get(track.id);
    if (!replacement && count === track.measures.length) return track;
    const measures = Array.from({ length: count }, (_, bar) =>
      replacement?.measures[bar - startBar] ?? track.measures[bar] ?? []);
    return { ...track, measures };
  });
  return {
    score: validateScore({ ...score, tracks }),
    range: { trackIds: [...byTrackId.keys()], startBar, endBar },
  };
}
