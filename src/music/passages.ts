import { attackVelocity, barTicks, connectedPitches, eventAt, noteVelocity, noteVoice, selectionTrack, updateTrack,
  withNoteVelocities, type MeasureRange, type Score, type Selection } from './score';

export function tieCandidate(score: Score, selection: Selection) {
  const track = selectionTrack(score, selection);
  const event = eventAt(score, selection);
  if (!track || !event || track.instrument === 'drums') return null;
  const capacity = barTicks(score.meter);
  const offset = event.start === 0 ? capacity : 0;
  const previousBar = selection.bar - Number(offset > 0);
  const previous = track.measures[previousBar]?.find(note =>
    noteVoice(note) === noteVoice(event) && note.start + note.duration === event.start + offset);
  const pitches = connectedPitches(previous, { ...event, tieFromPrevious: event.pitches }, offset);
  return pitches.length ? { track, event, pitches, linked: pitches.every(pitch => event.tieFromPrevious?.includes(pitch)) } : null;
}

export function toggleTie(score: Score, selection: Selection): Score {
  const candidate = tieCandidate(score, selection);
  if (!candidate) return score;
  const { track, event, pitches, linked } = candidate;
  const next = linked
    ? withNoteVelocities({ ...event, tieFromPrevious: undefined },
      event.pitches.map(pitch => attackVelocity(score, selection, pitch)))
    : { ...event, tieFromPrevious: pitches };
  return updateTrack(score, track.id, current => {
    const measures = [...current.measures];
    measures[selection.bar] = measures[selection.bar].map(note => note === event ? next : note);
    return { ...current, measures };
  });
}

export function shapePassageVelocity(score: Score, range: MeasureRange, from: number, to: number): Score {
  if ([from, to].some(value => !Number.isInteger(value) || value < 1 || value > 127)) throw new Error('力度须介于 1–127');
  const capacity = barTicks(score.meter);
  const selected = score.tracks.filter(track => range.trackIds.includes(track.id));
  let first = Infinity;
  let last = -Infinity;
  for (const track of selected) {
    for (let bar = range.startBar; bar <= range.endBar; bar++) {
      for (const note of track.measures[bar]) {
        if (note.tieFromPrevious?.length === note.pitches.length) continue;
        const tick = bar * capacity + note.start;
        first = Math.min(first, tick);
        last = Math.max(last, tick);
      }
    }
  }
  if (!Number.isFinite(first)) return score;
  const tracks = score.tracks.map(track => {
    if (!selected.includes(track)) return track;
    const measures = track.measures.map((events, bar) => {
      if (bar < range.startBar || bar > range.endBar || !events.length) return events;
      return events.map(note => {
        const fraction = last === first ? 0 : (bar * capacity + note.start - first) / (last - first);
        const level = Math.round(from + (to - from) * fraction);
        const velocities = note.pitches.map(pitch => note.tieFromPrevious?.includes(pitch) ? noteVelocity(note, pitch) : level);
        return velocities.every((velocity, index) => velocity === noteVelocity(note, note.pitches[index]))
          ? note : withNoteVelocities(note, velocities);
      });
    });
    return { ...track, measures };
  });
  return { ...score, tracks };
}
