import { describe, expect, it } from 'vitest';
import { barIdsAfterEdit, capturePassage, passageNoteChanges, passageScope, replacePassage, resolvePassage, samePassage, storePassageVersion,
  validatePassageVersions } from './passageVersions';
import { blankScore, type NoteEvent, type Score } from './score';

function note(pitch: number, start = 0, ties?: number[]): NoteEvent {
  return { start, duration: 480, pitches: [pitch], ...(ties ? { tieFromPrevious: ties } : {}) };
}

function writeBar(score: Score, track: number, bar: number, events: NoteEvent[]): Score {
  return { ...score, tracks: score.tracks.map((item, index) => index === track ? {
    ...item, measures: item.measures.map((before, position) => position === bar ? events : before),
  } : item) };
}

describe('passage versions', () => {
  it('stores full versions including the untouched measures and keeps all candidates after changing the working take', () => {
    let score = writeBar(blankScore(), 0, 1, [note(62)]);
    score = writeBar(score, 0, 2, [note(65)]);
    const range = { startBar: 1, endBar: 2, trackIds: [score.tracks[0].id] };
    const scope = passageScope(score, ['a', 'b', 'c', 'd'], range);
    const original = capturePassage(score, range, 'starting');
    const v1 = capturePassage(writeBar(score, 0, 1, [note(63)]), range, 'first', 'First');
    const firstGroup = storePassageVersion([], scope, original, v1);
    const draft = replacePassage(score, range, v1);
    const v2 = capturePassage(writeBar(draft, 0, 2, [note(67)]), range, 'second', 'Second');
    const versions = storePassageVersion(firstGroup, scope, original, v2);
    expect(versions[0].versions.map(take => take.tracks[0].measures.flatMap(notes => notes[0].pitches)))
      .toEqual([[62, 65], [63, 65], [63, 67]]);
    expect(versions[0].workingId).toBe(v2.id);
    const returned = storePassageVersion(versions, scope, original, { ...v1, id: 'duplicate' });
    expect(returned[0].versions).toBe(versions[0].versions);
    expect(returned[0].workingId).toBe(v1.id);
    expect(samePassage(v1, v2)).toBe(false);
  });

  it('follows the same measures through insertion and refuses to target an interrupted or missing passage', () => {
    const score = blankScore();
    const original = ['a', 'b', 'c', 'd'];
    const scope = passageScope(score, original, { startBar: 1, endBar: 2, trackIds: [score.tracks[0].id] });
    const remapped = barIdsAfterEdit(original, 4, 'new', [null, 0, 1, 2]);
    expect(resolvePassage(score, remapped, scope)).toMatchObject({ startBar: 2, endBar: 3 });
    const separated = barIdsAfterEdit(original, 4, 'new', [0, 1, null, 2]);
    expect(resolvePassage(score, separated, scope)).toBeUndefined();
    expect(resolvePassage(score, original, scope)).toMatchObject({ startBar: 1, endBar: 2 });
    expect(resolvePassage({ ...score, meter: '3/4' }, original, scope)).toBeUndefined();
    expect(resolvePassage({ ...score, tracks: [score.tracks[1]] }, original, scope)).toBeUndefined();
  });

  it('keeps a late result as a candidate without changing the chosen continuation', () => {
    const score = writeBar(blankScore(), 0, 0, [note(60)]);
    const range = { startBar: 0, endBar: 0, trackIds: [score.tracks[0].id] };
    const scope = passageScope(score, ['a', 'b', 'c', 'd'], range);
    const original = capturePassage(score, range, 'original');
    const chosen = capturePassage(writeBar(score, 0, 0, [note(64)]), range, 'chosen');
    const earlier = capturePassage(writeBar(score, 0, 0, [note(67)]), range, 'late');
    const groups = storePassageVersion([], scope, original, chosen);
    const result = storePassageVersion(groups, scope, original, earlier, false);
    expect(result[0].versions).toEqual([original, chosen, earlier]);
    expect(result[0].workingId).toBe(chosen.id);
    expect(storePassageVersion(result, scope, original, earlier, false)).toBe(result);
  });

  it('marks changed chord heads, new attacks and removed pitches within the previewed scope', () => {
    const chord = { start: 0, duration: 480, pitches: [60, 64, 67] };
    const before = writeBar(blankScore(), 0, 0, [chord, note(62, 480), note(59, 960)]);
    const after = writeBar(writeBar(before, 0, 0, [
      { ...chord, pitches: [60, 65, 67] }, { ...note(62, 480), duration: 240 }, { ...note(59, 1200), voice: 2 },
    ]), 1, 0, [note(48)]);
    const trackId = before.tracks[0].id;
    const address = (pitch: number, start: number, voice = 1) => ({ trackId, bar: 0, start, voice, pitch });
    expect(passageNoteChanges(before, after, { startBar: 0, endBar: 0, trackIds: [trackId] })).toEqual({
      changed: [address(65, 0), address(62, 480), address(59, 1200, 2)],
      removed: [address(64, 0), address(59, 960)],
    });
  });

  it('uses current accompaniment and timing, replacing notes only on the captured track and measures', () => {
    const base = writeBar(blankScore(), 0, 1, [note(62)]);
    const range = { startBar: 1, endBar: 1, trackIds: [base.tracks[0].id] };
    const take = capturePassage(writeBar(base, 0, 1, [note(69)]), range, 'take');
    const withLead = writeBar(base, 0, 3, [note(72)]);
    const live = { ...writeBar(withLead, 1, 1, [note(48)]), bpm: 136 };
    const result = replacePassage(live, range, take);
    expect(result.tracks[0].measures).toEqual([[], [note(69)], [], [note(72)]]);
    expect(result.tracks[1]).toBe(live.tracks[1]);
    expect(result.bpm).toBe(136);
  });

  it('can audition a changed edge without applying a change to the next measure’s tie', () => {
    const base = writeBar(writeBar(blankScore(), 0, 0, [note(60, 1440)]), 0, 1, [note(60, 0, [60])]);
    const range = { startBar: 0, endBar: 0, trackIds: [base.tracks[0].id] };
    const take = capturePassage(writeBar(base, 0, 0, [note(61, 1440)]), range, 'take');
    expect(() => replacePassage(base, range, take)).toThrow('乐段边界的延音线需要一起调整');
    expect(replacePassage(base, range, take, true).tracks[0].measures[1][0].tieFromPrevious).toBeUndefined();
    expect(base.tracks[0].measures[1][0].tieFromPrevious).toEqual([60]);
  });

  it('round-trips saved versions and checks measure and track coordinates', () => {
    const score = blankScore();
    const barIds = ['a', 'b', 'c', 'd'];
    const range = { startBar: 0, endBar: 0, trackIds: [score.tracks[0].id] };
    const scope = passageScope(score, barIds, range);
    const groups = storePassageVersion([], scope, capturePassage(score, range, 'original'),
      capturePassage(writeBar(score, 0, 0, [note(60)]), range, 'new'));
    expect(validatePassageVersions(JSON.parse(JSON.stringify(groups)), barIds, score).passages).toEqual(groups);
    expect(() => validatePassageVersions(groups, ['a', 'a', 'c', 'd'], score)).toThrow();
    expect(() => validatePassageVersions([{ ...groups[0], workingId: 'missing' }], barIds, score)).toThrow();
  });
});
