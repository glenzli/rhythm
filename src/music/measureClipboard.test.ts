import { describe, expect, it } from 'vitest';
import { copyMeasureRange, moveMeasureRange, moveSection, pasteMeasureRange, repeatSection } from './measureClipboard';
import { blankScore, MAX_BARS, newTrack, writeEvent } from './score';

describe('the measure clipboard', () => {
  it('keeps ties inside the copied passage and detaches a tie entering the first bar', () => {
    const score = blankScore();
    const [right] = score.tracks;
    right.measures[0] = [{ start: 1440, duration: 480, pitches: [64] },
      { start: 1440, duration: 480, pitches: [55], voice: 2 }];
    right.measures[1] = [{ start: 0, duration: 480, pitches: [64], tieFromPrevious: [64] },
      { start: 0, duration: 480, pitches: [55], voice: 2, tieFromPrevious: [55] }];
    const copied = copyMeasureRange(score, { trackIds: [right.id], startBar: 0, endBar: 1 });
    expect(pasteMeasureRange(score, copied, { trackId: right.id, bar: 2, start: 0 }).score.tracks[0].measures[3])
      .toEqual(right.measures[1]);
    const clipped = copyMeasureRange(score, { trackIds: [right.id], startBar: 1, endBar: 1 });
    expect(clipped.tracks[0].measures[0].map(note => note.tieFromPrevious)).toEqual([undefined, undefined]);
    expect(right.measures[1][0].tieFromPrevious).toEqual([64]);
  });

  it('copies notes and silence onto another compatible staff and extends the score together', () => {
    const empty = blankScore();
    const [right, left] = empty.tracks;
    const source = { trackId: right.id, bar: 0, start: 0 };
    const destination = { trackId: left.id, bar: 3, start: 0 };
    let score = writeEvent(empty, source, 480, [60, 64]);
    score = writeEvent(score, destination, 240, [50]);
    const copied = copyMeasureRange(score, { trackIds: [right.id], startBar: 0, endBar: 1 });
    const revised = writeEvent(score, source, 960, [69]);
    const pasted = pasteMeasureRange(revised, copied, destination);
    expect(pasted.range).toEqual({ startBar: 3, endBar: 4, trackIds: [left.id] });
    expect(pasted.score.tracks[0].measures[0]).toEqual([{ start: 0, duration: 960, pitches: [69] }]);
    expect(pasted.score.tracks.map(track => track.measures.length)).toEqual([5, 5]);
    expect(pasted.score.tracks[1].measures.slice(3)).toEqual([[{ start: 0, duration: 480, pitches: [60, 64] }], []]);
    expect(revised.tracks[1].measures[3][0].pitches).toEqual([50]);
  });

  it('pastes multiple staves onto their original tracks in one edit', () => {
    let score = blankScore();
    const [right, left] = score.tracks;
    const guitar = newTrack('guitar', 4);
    score = { ...score, tracks: [...score.tracks, guitar] };
    score = writeEvent(score, { trackId: right.id, bar: 0, start: 120 }, 240, [67]);
    score = writeEvent(score, { trackId: left.id, bar: 0, start: 0 }, 960, [48]);
    const copied = copyMeasureRange(score, { trackIds: [right.id, left.id], startBar: 0, endBar: 0 });
    const result = pasteMeasureRange(score, copied, { trackId: left.id, bar: 2, start: 0 });
    expect(result.score.tracks[0].measures[2]).toEqual(score.tracks[0].measures[0]);
    expect(result.score.tracks[1].measures[2]).toEqual(score.tracks[1].measures[0]);
    expect(result.score.tracks[2]).toBe(guitar);
  });

  it('rejects an incompatible instrument, time signature, and passage length before replacing notes', () => {
    const score = blankScore();
    const [right] = score.tracks;
    const guitar = newTrack('guitar', 4);
    const source = writeEvent({ ...score, tracks: [...score.tracks, guitar] }, { trackId: right.id, bar: 0, start: 0 }, 480, [94]);
    const copied = copyMeasureRange(source, { trackIds: [right.id], startBar: 0, endBar: 1 });
    const destination = { trackId: guitar.id, bar: 0, start: 0 };
    expect(() => pasteMeasureRange(source, copied, destination)).toThrow('复制的音高与目标音轨不兼容');
    expect(() => pasteMeasureRange({ ...source, meter: '3/4' }, copied, destination)).toThrow('粘贴需要与复制时相同的拍号');
    expect(() => pasteMeasureRange(source, copied, { ...destination, bar: MAX_BARS - 1 })).toThrow('粘贴后将超过小节上限');
  });

  it('repeats and reorders a whole section while keeping the timing, internal ties and velocity', () => {
    const score = blankScore();
    const [right, left] = score.tracks;
    right.measures[0] = [{ start: 1440, duration: 480, pitches: [64], velocities: [59] }];
    right.measures[1] = [{ start: 0, duration: 1920, pitches: [64], tieFromPrevious: [64] }];
    right.measures[2] = [{ start: 0, duration: 480, pitches: [64], tieFromPrevious: [64] }];
    left.measures[1] = [{ start: 480, duration: 480, pitches: [43] }];
    const section = { startBar: 0, endBar: 1, trackIds: [right.id, left.id] };
    const repeated = repeatSection(score, section);
    expect(repeated.order).toEqual([0, 1, null, null, 2, 3]);
    expect(repeated.score.tracks[0].measures[3][0].tieFromPrevious).toEqual([64]);
    expect(repeated.score.tracks[0].measures[4][0]).toEqual({ start: 0, duration: 480, pitches: [64], velocities: [59] });
    const moved = moveSection(score, section, 4);
    expect(moved.order).toEqual([2, 3, 0, 1]);
    expect(moved.range.startBar).toBe(2);
    expect(moved.score.tracks[0].measures[0][0]).toEqual({ start: 0, duration: 480, pitches: [64], velocities: [59] });
    expect(moved.score.tracks[1].measures[3]).toEqual(left.measures[1]);
  });

  it('moves selected lanes through an overlapping source and rejects an occupied destination', () => {
    const score = blankScore();
    const [right, left] = score.tracks;
    right.measures[0] = [{ start: 0, duration: 480, pitches: [64], velocities: [71] }];
    right.measures[1] = [{ start: 0, duration: 480, pitches: [65] }];
    left.measures[2] = [{ start: 0, duration: 480, pitches: [45] }];
    const moved = moveMeasureRange(score, { startBar: 0, endBar: 1, trackIds: [right.id] }, 1);
    expect(moved.score.tracks[0].measures.slice(0, 3)).toEqual([[], right.measures[0], right.measures[1]]);
    expect(moved.score.tracks[1]).toBe(left);
    expect(() => moveMeasureRange(score, { startBar: 0, endBar: 0, trackIds: [right.id] }, 1)).toThrow('目标小节已有音符');
  });

  it('keeps the attack velocity of a sustain left behind when a passage is moved', () => {
    const score = blankScore();
    const [right] = score.tracks;
    right.measures[0] = [{ start: 1440, duration: 480, pitches: [64], velocities: [41] }];
    right.measures[1] = [{ start: 0, duration: 480, pitches: [64, 67], velocities: [84, 99], tieFromPrevious: [64] }];
    const moved = moveMeasureRange(score, { startBar: 0, endBar: 0, trackIds: [right.id] }, 3);
    expect(moved.score.tracks[0].measures[1][0]).toEqual({ start: 0, duration: 480, pitches: [64, 67], velocities: [41, 99] });
    expect(moved.score.tracks[0].measures[3]).toEqual(right.measures[0]);
  });
});
