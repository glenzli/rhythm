import { describe, expect, it } from 'vitest';
import { copyMeasureRange, pasteMeasureRange } from './measureClipboard';
import { blankScore, newTrack, writeEvent } from './score';

describe('the measure clipboard', () => {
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
    expect(() => pasteMeasureRange(source, copied, { ...destination, bar: 63 })).toThrow('粘贴后将超过 64 小节');
  });
});
