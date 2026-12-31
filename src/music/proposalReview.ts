import type { ChatTurn } from '../codex/client';
import {
  applyProposal, barCount, compareNotes, inMeasureRange, noteVelocity, noteVoice, validateScore,
  type MeasureEdit, type MeasureRange, type NoteEvent, type Score, type ScoreProposal, type Track,
} from './score';
import type { BarSpan } from './playbackPlan';
import { applyReviewedNotes, reviewNoteProposal } from './noteEdits';

export interface ChangedMeasure {
  track: Track;
  before: NoteEvent[];
  after: NoteEvent[];
}

export interface ProposalBar {
  bar: number;
  measures: ChangedMeasure[];
  state: 'available' | 'matching' | 'conflict' | 'structure';
}

interface ProposalSnapshot {
  before: Score;
  after: Score;
  bars: Pick<ProposalBar, 'bar' | 'measures'>[];
  global: boolean;
}

export interface ProposalReview extends ProposalSnapshot {
  bars: ProposalBar[];
  wholeAvailable: boolean;
}

const snapshots = new WeakMap<ChatTurn, ProposalSnapshot>();
const stale = '乐谱已经发生变化，请让 Codex 根据当前乐谱更新方案。';

export function sameProposalNote(a: NoteEvent, b: NoteEvent) {
  if (a === b) return true;
  return a.start === b.start && a.duration === b.duration && noteVoice(a) === noteVoice(b)
    && a.pitches.length === b.pitches.length && a.pitches.every(pitch => b.pitches.includes(pitch)
      && noteVelocity(a, pitch) === noteVelocity(b, pitch)
      && Boolean(a.tieFromPrevious?.includes(pitch)) === Boolean(b.tieFromPrevious?.includes(pitch)));
}

function sameMeasure(a: NoteEvent[], b: NoteEvent[]) {
  return a === b || (a.length === b.length && a.every(note => b.some(other => sameProposalNote(note, other))));
}

export function measureNoteChanges(before: NoteEvent[], after: NoteEvent[]) {
  const key = (note: NoteEvent) => note.start * 2 + noteVoice(note) - 1;
  const changes = new Map<number, { before?: NoteEvent; after?: NoteEvent }>();
  for (const note of before) changes.set(key(note), { before: note });
  for (const note of after) {
    const previous = changes.get(key(note))?.before;
    if (previous && sameProposalNote(previous, note)) changes.delete(key(note));
    else changes.set(key(note), { before: previous, after: note });
  }
  return [...changes.values()].sort((a, b) => compareNotes(a.before ?? a.after!, b.before ?? b.after!));
}

function snapshot(turn: ChatTurn): ProposalSnapshot {
  const cached = snapshots.get(turn);
  if (cached) return cached;
  if (!turn.proposal || !turn.base) throw new Error(stale);
  const before = validateScore(JSON.parse(turn.base));
  const after = applyProposal(before, turn.proposal, turn.range);
  const bars: ProposalSnapshot['bars'] = [];
  const existingBars = barCount(before);
  for (let bar = 0; bar < barCount(after); bar++) {
    const measures = after.tracks.flatMap((track, index) => {
      const earlier = before.tracks[index].measures[bar] ?? [];
      const later = track.measures[bar];
      return sameMeasure(earlier, later) ? [] : [{ track, before: earlier, after: later }];
    });
    if (measures.length || bar >= existingBars) bars.push({ bar, measures });
  }
  const value = {
    before, after, bars,
    global: existingBars !== barCount(after) || before.title !== after.title || before.bpm !== after.bpm
      || before.meter !== after.meter || before.key !== after.key
      || JSON.stringify(before.tempoChanges ?? []) !== JSON.stringify(after.tempoChanges ?? []),
  };
  snapshots.set(turn, value);
  return value;
}

export function reviewProposal(score: Score, turn: ChatTurn): ProposalReview {
  const original = snapshot(turn);
  const meterCompatible = score.meter === original.before.meter && score.meter === original.after.meter;
  const sameLength = barCount(score) === barCount(original.before);
  const tracks = new Map(score.tracks.map(track => [track.id, track]));
  const bars = original.bars.map((entry): ProposalBar => {
    const matched = entry.measures.every(change => {
      const current = tracks.get(change.track.id);
      return current?.instrument === change.track.instrument
        && current.measures[entry.bar] && sameMeasure(current.measures[entry.bar], change.after);
    });
    if (entry.measures.length && entry.bar < barCount(score) && score.meter === original.after.meter && matched) {
      return { ...entry, state: 'matching' };
    }
    if (entry.bar >= barCount(original.before) || original.before.meter !== original.after.meter) {
      return { ...entry, state: 'structure' };
    }
    if (!meterCompatible || !sameLength || entry.measures.some(change => {
      const current = tracks.get(change.track.id);
      return current?.instrument !== change.track.instrument || !current.measures[entry.bar]
        || (!sameMeasure(current.measures[entry.bar], change.before) && !sameMeasure(current.measures[entry.bar], change.after));
    })) return { ...entry, state: 'conflict' };
    return { ...entry, state: 'available' };
  });

  let wholeAvailable = original.global && turn.base === JSON.stringify(score);
  if (original.global && !wholeAvailable && meterCompatible && sameLength
    && bars.some(bar => bar.state === 'matching') && !bars.some(bar => bar.state === 'conflict')) {
    // Whole-score settings are still safe after accepting just some of the proposal's own measures.
    const proposedChanges = new Map(original.bars.flatMap(bar => bar.measures.map(change => [`${change.track.id}:${bar.bar}`, change] as const)));
    const restored = { ...score, tracks: score.tracks.map(track => ({ ...track,
      measures: track.measures.map((events, bar) => {
        const change = proposedChanges.get(`${track.id}:${bar}`);
        return change && sameMeasure(events, change.after) ? change.before : events;
      }),
    })) };
    wholeAvailable = turn.base === JSON.stringify(restored);
  }
  return { ...original, bars, wholeAvailable };
}

export function applyReviewedBars(score: Score, review: ProposalReview, selected: readonly number[]) {
  const picks = review.bars.filter(bar => selected.includes(bar.bar));
  if (!picks.length || picks.length !== new Set(selected).size || picks.some(bar => bar.state !== 'available')) {
    throw new Error('请重新选择仍可采纳的小节');
  }
  const replacements = new Map<string, NoteEvent[]>(picks.flatMap(bar =>
    bar.measures.map(change => [`${change.track.id}:${bar.bar}`, change.after] as const)));
  const candidate = validateScore({
    ...score, tracks: score.tracks.map(track => {
      const measures = track.measures.map((events, bar) => replacements.get(`${track.id}:${bar}`) ?? events);
      return measures.every((events, bar) => events === track.measures[bar]) ? track : { ...track, measures };
    }),
  });
  const affected = new Set<number>();
  for (const [index, track] of candidate.tracks.entries()) {
    track.measures.forEach((events, bar) => {
      const key = `${track.id}:${bar}`;
      const replacement = replacements.get(key);
      const expected = replacement ?? score.tracks[index].measures[bar];
      if (sameMeasure(events, expected)) return;
      if (replacement) {
        // A tie entering a selected measure still needs its attack in the previous measure.
        if (bar > 0 && !selected.includes(bar - 1)) affected.add(bar - 1);
        else affected.add(bar);
      } else affected.add(bar);
    });
  }
  if (affected.size) throw new ProposalTieConflict([...affected].sort((a, b) => a - b));
  return candidate;
}

export class ProposalTieConflict extends Error {
  constructor(readonly bars: number[]) { super('相邻小节的延音线需要一起核对'); }
}

export function acceptProposal(score: Score, turn: ChatTurn): Score | undefined {
  if (turn.status) return;
  const conflict = '提案与当前谱有冲突，请选择要采纳的改动。';
  if (turn.noteProposal) {
    const review = reviewNoteProposal(score, turn);
    if (review.changes.some(change => change.state === 'conflict')) throw new Error(conflict);
    const selected = review.changes.filter(change => change.state === 'available').map(change => change.edit.noteId);
    return selected.length ? applyReviewedNotes(score, review, selected) : undefined;
  }
  const review = reviewProposal(score, turn);
  if (review.global) {
    if (!review.wholeAvailable) throw new Error(conflict);
    return review.after;
  }
  if (review.before.key !== score.key || review.bars.some(bar => bar.state === 'conflict')) throw new Error(conflict);
  const scope = turn.range;
  if (scope && review.bars.some(bar => bar.state === 'available'
    && bar.measures.some(change => !inMeasureRange(scope, change.track.id, bar.bar)))) {
    throw new ProposalTieConflict(review.bars.filter(bar => bar.measures.some(change => !inMeasureRange(scope, change.track.id, bar.bar)))
      .map(bar => bar.bar));
  }
  const selected = review.bars.filter(bar => bar.state === 'available').map(bar => bar.bar);
  return selected.length ? applyReviewedBars(score, review, selected) : undefined;
}

export function remainingProposal(score: Score, turn: ChatTurn,
  { range, measuresOnly = false }: { range?: MeasureRange; measuresOnly?: boolean } = {}): ScoreProposal | undefined {
  if (!turn.proposal || turn.status) return;
  const review = reviewProposal(score, turn);
  if (review.wholeAvailable && !range && !measuresOnly) {
    const matching = new Set(review.bars.filter(bar => bar.state === 'matching').map(bar => bar.bar));
    return { ...turn.proposal, measures: turn.proposal.measures.filter(edit => !matching.has(edit.bar)) };
  }
  const selected = review.bars.filter(bar => bar.state === 'available' && (!range
    || (bar.bar >= range.startBar && bar.bar <= range.endBar && bar.measures.every(change => range.trackIds.includes(change.track.id)))));
  if (!selected.length) return;
  try { applyReviewedBars(score, review, selected.map(bar => bar.bar)); }
  catch { return; }
  const measures: MeasureEdit[] = selected.flatMap(bar => bar.measures.map(change => ({
    trackId: change.track.id, bar: bar.bar,
    events: change.after.map(note => ({
      ...note, tieFromPrevious: note.tieFromPrevious ?? [],
      velocities: note.pitches.map(pitch => noteVelocity(note, pitch)),
    })),
  })));
  return { title: null, bpm: null, appendBars: 0, measures };
}

export function validateProposalRevision(proposal: ScoreProposal, pending: ScoreProposal) {
  if (proposal.appendBars !== 0 || proposal.title != null || proposal.bpm != null || proposal.tempoChanges != null
    || proposal.meter != null || proposal.key != null || proposal.measures.some(edit =>
      !pending.measures.some(measure => measure.trackId === edit.trackId && measure.bar === edit.bar))) {
    throw new Error('提案超出了待修订的谱表和小节');
  }
}

export function comparisonProposalScore(score: Score, turn: ChatTurn, span: BarSpan): Score | undefined {
  if (turn.status) return;
  if (turn.noteProposal) {
    const review = reviewNoteProposal(score, turn);
    const inSpan = review.changes.filter(change => change.state === 'available'
      && change.address.bar >= span.startBar && change.address.bar <= span.endBar);
    return inSpan.length ? applyReviewedNotes(score, review, inSpan.map(change => change.edit.noteId)) : undefined;
  }
  if (!turn.proposal) return;
  const review = reviewProposal(score, turn);
  if (review.wholeAvailable) return review.after;
  const available = review.bars.filter(bar => bar.state === 'available');
  const selected = available.filter(bar => bar.bar >= span.startBar && bar.bar <= span.endBar);
  if (!selected.length) return;
  try { return applyReviewedBars(score, review, selected.map(bar => bar.bar)); }
  catch (failure) {
    if (!(failure instanceof ProposalTieConflict)) throw failure;
    return applyReviewedBars(score, review, available.map(bar => bar.bar));
  }
}
