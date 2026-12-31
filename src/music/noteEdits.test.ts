import { describe, expect, it } from 'vitest';
import type { ChatTurn } from '../codex/client';
import { blankScore, validateScore, type NoteEvent } from './score';
import { applyNoteEdits, applyReviewedNotes, notePlaybackWindow, reviewNoteProposal, type NoteProposal, type NoteScope } from './noteEdits';
import { comparisonProposalScore } from './proposalReview';

function example() {
  const score = blankScore();
  const [right, left] = score.tracks;
  right.measures[0] = [
    { start: 0, duration: 480, pitches: [60, 64, 67], velocities: [61, 72, 83] },
    { start: 0, duration: 1920, pitches: [48], voice: 2 },
    { start: 960, duration: 480, pitches: [72] },
  ];
  left.measures[0] = [{ start: 0, duration: 1920, pitches: [40] }];
  const scope: NoteScope = { lockPitch: false, lockRhythm: true, notes: [
    { trackId: right.id, bar: 0, start: 0, voice: 1, pitch: 64 },
    { trackId: right.id, bar: 0, start: 960, voice: 1, pitch: 72 },
  ] };
  const proposal: NoteProposal = { scope, edits: [
    { noteId: 1, pitch: 65, start: 0, duration: 480 },
    { noteId: 2, pitch: 74, start: 960, duration: 480 },
  ] };
  validateScore(score);
  const turn: ChatTurn = { id: 'notes', user: 'Check notes', target: 'Selection', base: JSON.stringify(score), noteProposal: proposal };
  return { score, turn, scope, edits: proposal.edits };
}

describe('note-level correction', () => {
  it('uses exact selected attacks and tails, including both positions of a moved note', () => {
    const { score, scope } = example();
    const [, second] = scope.notes;
    expect(notePlaybackWindow(score, [second])).toEqual({ start: 960, end: 1440 });
    expect(notePlaybackWindow(score, scope.notes)).toEqual({ start: 0, end: 1440 });
    expect(notePlaybackWindow(score, [second], [{ address: second, edit: { noteId: 2, pitch: 72, start: 840, duration: 720 } }]))
      .toEqual({ start: 840, end: 1560 });
    score.tracks[0].measures[1] = [{ start: 240, duration: 240, pitches: [72] }];
    expect(notePlaybackWindow(score, [second, { ...second, bar: 1, start: 240 }])).toEqual({ start: 960, end: 2400 });
    expect(notePlaybackWindow(score, [{ ...second, start: 720 }])).toBeUndefined();
  });

  it('changes only the chosen notehead, preserving chord pitches, voice, velocities and the other staff', () => {
    const { score, turn } = example();
    const measure = score.tracks[0].measures[0];
    const version = applyReviewedNotes(score, reviewNoteProposal(score, turn), [1]);
    expect(version.tracks[0].measures[0]).toEqual([
      { ...measure[0], pitches: [60, 65, 67] }, measure[1], measure[2],
    ]);
    expect(version.tracks[1]).toBe(score.tracks[1]);
    expect(reviewNoteProposal(version, turn).changes.map(change => change.state)).toEqual(['matching', 'available']);
    expect(comparisonProposalScore(version, turn, { startBar: 0, endBar: 0 })?.tracks[0].measures[0][2].pitches).toEqual([74]);
    expect(reviewNoteProposal(version, JSON.parse(JSON.stringify(turn))).changes[0].state).toBe('matching');
  });

  it('honors both locks and rejects targets outside the ordered selection', () => {
    const { score, scope, edits } = example();
    expect(() => applyNoteEdits(score, { ...scope, lockPitch: true }, edits)).toThrow('已锁定这些音符的音高。');
    const rhythm = { ...edits[1], start: 1080, pitch: 72, duration: 240 };
    expect(() => applyNoteEdits(score, scope, [rhythm])).toThrow('已锁定这些音符的节奏。');
    const moved = applyNoteEdits(score, { ...scope, lockPitch: true, lockRhythm: false }, [rhythm]);
    expect(moved.tracks[0].measures[0][2]).toEqual({ start: 1080, duration: 240, pitches: [72] });
    expect(() => applyNoteEdits(score, scope, [{ ...edits[0], noteId: 3 }])).toThrow('音符改动超出了已圈选的范围。');
  });

  it('retains manual edits to surrounding notes and detects a stale selected tone', () => {
    const { score, turn } = example();
    score.tracks[0].measures[0][0] = { ...score.tracks[0].measures[0][0], pitches: [61, 64, 67] };
    score.tracks[0].measures[0][2] = { ...score.tracks[0].measures[0][2], pitches: [73] };
    const review = reviewNoteProposal(score, turn);
    expect(review.changes.map(change => change.state)).toEqual(['available', 'conflict']);
    expect(() => applyReviewedNotes(score, review, [2])).toThrow('请重新勾选仍可采纳的音符改动。');
    expect(applyReviewedNotes(score, review, [1]).tracks[0].measures[0].map(note => note.pitches)).toEqual([[61, 65, 67], [48], [73]]);
  });

  it('requires both changes when a tie joins consecutive selected notes', () => {
    const { score } = example();
    const [right] = score.tracks;
    const attack: NoteEvent = { start: 1440, duration: 480, pitches: [72] };
    right.measures[0] = [attack];
    right.measures[1] = [{ ...attack, start: 0, tieFromPrevious: [72] }];
    const scope: NoteScope = { lockPitch: false, lockRhythm: true, notes: [
      { trackId: right.id, bar: 0, start: 1440, voice: 1, pitch: 72 },
      { trackId: right.id, bar: 1, start: 0, voice: 1, pitch: 72 },
    ] };
    const edits = scope.notes.map(({ start }, index) => ({ noteId: index + 1, start, duration: 480, pitch: 74 }));
    expect(() => applyNoteEdits(score, scope, [edits[0]])).toThrow('改动会断开延音线，请一起处理相连的音符。');
    expect(applyNoteEdits(score, scope, edits).tracks[0].measures[1][0].tieFromPrevious).toEqual([74]);
  });
});
