import { describe, expect, it } from 'vitest';
import type { ChatTurn } from '../codex/client';
import { applyProposal, blankScore, type NoteEvent, type Score, type ScoreProposal } from './score';
import {
  applyReviewedBars, comparisonProposalScore, measureNoteChanges, ProposalTieConflict, remainingProposal, reviewProposal, validateProposalRevision,
} from './proposalReview';

function note(pitch: number, extras: Partial<NoteEvent> = {}): NoteEvent {
  return { start: 0, duration: 480, pitches: [pitch], ...extras };
}

function turnFor(score: Score, measures: ScoreProposal['measures'], settings: Partial<ScoreProposal> = {}): ChatTurn {
  return { id: 'proposal', user: 'Test draft', target: 'Score', reply: 'Draft ready',
    base: JSON.stringify(score), proposal: { title: null, bpm: null, appendBars: 0, measures, ...settings } };
}

function editBar(score: Score, trackIndex: number, bar: number, events: NoteEvent[]): Score {
  return { ...score, tracks: score.tracks.map((track, index) => index === trackIndex
    ? { ...track, measures: track.measures.map((earlier, measure) => measure === bar ? events : earlier) } : track) };
}

describe('measure-by-measure proposal review', () => {
  it('shows added, removed and modified notes with voice, duration, velocity and tie data', () => {
    const before = [note(60), note(66, { start: 480 }), note(44, { voice: 2 })];
    const after = [note(62, { duration: 960, velocities: [105], tieFromPrevious: [62] }),
      note(68, { start: 960 }), note(44, { voice: 2, velocities: [84] })];
    expect(measureNoteChanges(before, after)).toEqual([
      { before: before[0], after: after[0] }, { before: before[1] }, { after: after[1] },
    ]);
  });

  it('applies only selected bars across staffs and leaves independent manual edits intact', () => {
    const base = blankScore();
    const [right, left] = base.tracks;
    const turn = turnFor(base, [
      { bar: 0, trackId: right.id, events: [note(62)] },
      { bar: 0, trackId: left.id, events: [note(45)] },
      { bar: 2, trackId: right.id, events: [note(64)] },
    ]);
    const score = editBar(base, 0, 1, [note(70)]);
    const review = reviewProposal(score, turn);
    expect(review.bars.map(bar => [bar.bar, bar.state])).toEqual([[0, 'available'], [2, 'available']]);
    const result = applyReviewedBars(score, review, [0]);
    expect(result.tracks[0].measures).toEqual([[note(62)], [note(70)], [], []]);
    expect(result.tracks[1].measures[0]).toEqual([note(45)]);
    expect(reviewProposal(result, turn).bars.map(bar => bar.state)).toEqual(['matching', 'available']);
    expect(reviewProposal(score, turn).bars[0].state).toBe('available');
    expect(remainingProposal(result, turn)?.measures.map(edit => edit.bar)).toEqual([2]);
    const compared = comparisonProposalScore(result, turn, { startBar: 2, endBar: 2 });
    expect(compared?.tracks[0].measures).toEqual([[note(62)], [note(70)], [note(64)], []]);
  });

  it('detects a conflict in the edited target staff while allowing other measures', () => {
    const base = blankScore();
    const id = base.tracks[0].id;
    const turn = turnFor(base, [{ trackId: id, bar: 0, events: [note(62)] }, { trackId: id, bar: 1, events: [note(64)] }]);
    const score = editBar(base, 0, 0, [note(65)]);
    const review = reviewProposal(score, turn);
    expect(review.bars.map(bar => bar.state)).toEqual(['conflict', 'available']);
    expect(() => applyReviewedBars(score, review, [0])).toThrow('请重新选择仍可采纳的小节');
    expect(applyReviewedBars(score, review, [1]).tracks[0].measures[0]).toEqual([note(65)]);
    expect(remainingProposal(score, turn)?.measures.map(edit => edit.bar)).toEqual([1]);
  });

  it('shows implicit changes in adjacent tied bars and never unlinks an unchecked bar', () => {
    const first = editBar(blankScore(), 0, 0, [note(60, { start: 1440 })]);
    const base = editBar(first, 0, 1, [note(60, { tieFromPrevious: [60] })]);
    const turn = turnFor(base, [{ trackId: base.tracks[0].id, bar: 0, events: [] }]);
    const review = reviewProposal(base, turn);
    expect(review.bars.map(bar => bar.bar)).toEqual([0, 1]);
    try { applyReviewedBars(base, review, [0]); throw new Error('Expected a tie conflict'); }
    catch (error) {
      expect(error).toBeInstanceOf(ProposalTieConflict);
      expect((error as ProposalTieConflict).bars).toEqual([1]);
    }
    const both = applyReviewedBars(base, review, [0, 1]);
    expect(both.tracks[0].measures.slice(0, 2)).toEqual([[], [note(60)]]);
  });

  it('requires the attack measure when accepting a new tied continuation', () => {
    const base = blankScore();
    const trackId = base.tracks[0].id;
    const turn = turnFor(base, [
      { trackId, bar: 0, events: [note(60, { start: 1440 })] },
      { trackId, bar: 1, events: [note(60, { tieFromPrevious: [60] })] },
    ]);
    const review = reviewProposal(base, turn);
    expect(() => applyReviewedBars(base, review, [1])).toThrow(ProposalTieConflict);
    expect(applyReviewedBars(base, review, [0, 1]).tracks[0].measures[1][0].tieFromPrevious).toEqual([60]);
  });

  it('keeps title and appending separate from selected existing measure edits', () => {
    const base = blankScore();
    const trackId = base.tracks[0].id;
    const turn = turnFor(base, [{ trackId, bar: 0, events: [note(62)] }, { trackId, bar: 4, events: [note(65)] }],
      { title: 'Proposed title', bpm: 112, appendBars: 1 });
    const review = reviewProposal(base, turn);
    expect(review.wholeAvailable).toBe(true);
    expect(review.bars.map(bar => bar.state)).toEqual(['available', 'structure']);
    const selected = applyReviewedBars(base, review, [0]);
    expect(selected.title).toBe(base.title);
    expect(selected.bpm).toBe(base.bpm);
    expect(selected.tracks[0].measures).toHaveLength(4);
    const remainder = remainingProposal(selected, turn)!;
    expect(remainder.measures.map(edit => edit.bar)).toEqual([4]);
    expect(applyProposal(selected, remainder)).toEqual(review.after);
    expect(reviewProposal(selected, turn).wholeAvailable).toBe(true);
  });

  it('does not apply notes with a proposed meter against another meter', () => {
    const base = blankScore();
    const turn = turnFor(base, [{ trackId: base.tracks[0].id, bar: 0, events: [note(62)] }], { meter: '3/4' });
    const review = reviewProposal(base, turn);
    expect(review.bars[0].state).toBe('structure');
    expect(review.after.meter).toBe('3/4');
    expect(() => applyReviewedBars(base, review, [0])).toThrow();
  });

  it('limits revisions to remaining staff and bar pairs, with no global edits', () => {
    const base = blankScore();
    const [right, left] = base.tracks;
    const turn = turnFor(base, [
      { trackId: right.id, bar: 0, events: [note(60)] },
      { trackId: right.id, bar: 1, events: [note(62)] },
      { trackId: left.id, bar: 2, events: [note(48)] },
    ], { bpm: 110 });
    const score = applyReviewedBars(base, reviewProposal(base, turn), [1]);
    const pending = remainingProposal(score, turn, { measuresOnly: true })!;
    expect(pending.bpm).toBeNull();
    expect(pending.measures.map(({ trackId, bar }) => [trackId, bar])).toEqual([[right.id, 0], [left.id, 2]]);
    expect(() => validateProposalRevision(pending, pending)).not.toThrow();
    expect(() => validateProposalRevision({ ...pending, bpm: 111 }, pending)).toThrow('提案超出了待修订的谱表和小节');
    expect(() => validateProposalRevision({ ...pending, measures: [{ trackId: right.id, bar: 1, events: [] }] }, pending)).toThrow();
    expect(() => validateProposalRevision({ ...pending, measures: [{ trackId: left.id, bar: 0, events: [] }] }, pending)).toThrow();
  });
});
