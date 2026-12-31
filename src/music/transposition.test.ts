import { describe, expect, it } from 'vitest';
import { blankScore, keys, newTrack, PitchTransformError, sustainedNotes, transposeMeasureRange } from './score';
import { parallelKey, tonicInterval, transposeScoreKey, wholeScoreRange } from './transposition';

describe('score transposition', () => {
  it('shifts both piano hands an octave while preserving voice, velocity, ties, pedal, and drums', () => {
    const score = blankScore();
    const [right, left] = score.tracks;
    right.measures[0] = [
      { start: 0, duration: 480, pitches: [64, 67], velocities: [62, 93], voice: 2 },
      { start: 1440, duration: 480, pitches: [60], velocities: [49] },
    ];
    right.measures[1] = [{ start: 0, duration: 960, pitches: [60], tieFromPrevious: [60] }];
    left.measures[0] = [{ start: 0, duration: 1920, pitches: [45] }];
    left.pedal = [{ start: 0, end: 1920 }];
    const drums = newTrack('drums', 4);
    drums.measures[0] = [{ start: 0, duration: 480, pitches: [36, 42] }];
    score.tracks.push(drums);

    const shifted = transposeMeasureRange(score, wholeScoreRange(score), 12);
    expect(shifted.key).toBe('C');
    expect(shifted.tracks[0].measures[0][0]).toEqual({ start: 0, duration: 480, pitches: [76, 79], velocities: [62, 93], voice: 2 });
    expect(sustainedNotes(shifted.tracks[0], 1920)).toContainEqual({ tick: 1440, duration: 1440, pitch: 72, velocity: 49 });
    expect(shifted.tracks[0].pianoPair).toBe(right.pianoPair);
    expect(shifted.tracks[1].measures[0][0].pitches).toEqual([57]);
    expect(shifted.tracks[1].pedal).toBe(left.pedal);
    expect(shifted.tracks[2]).toBe(drums);
    expect(transposeMeasureRange(shifted, wholeScoreRange(shifted), -12)).toEqual(score);
  });

  it('changes the key signature and transposes chromatic pitches in either direction', () => {
    const score = blankScore();
    score.tracks[0].measures[0] = [{ start: 0, duration: 480, pitches: [60, 61, 67] }];
    const up = transposeScoreKey(score, 'Eb', 'closest');
    const down = transposeScoreKey(score, 'Eb', 'down');
    expect(up.key).toBe('Eb');
    expect(up.tracks[0].measures[0][0].pitches).toEqual([63, 64, 70]);
    expect(down.tracks[0].measures[0][0].pitches).toEqual([51, 52, 58]);
    expect(transposeScoreKey(up, 'C', 'closest')).toEqual(score);
    const sharp = { ...up, key: 'C#' as const };
    expect(transposeScoreKey(sharp, 'Db', 'closest').tracks).toBe(sharp.tracks);
  });

  it('maps the diatonic degrees between major and natural minor and carries chromatic notes', () => {
    const score = blankScore();
    score.tracks[0].measures[0] = [{ start: 0, duration: 960, pitches: [60, 64, 66, 69, 71], velocities: [70, 71, 72, 73, 74] }];
    const minor = transposeScoreKey(score, 'Cm', 'closest');
    expect(minor.key).toBe('Cm');
    expect(minor.tracks[0].measures[0][0]).toEqual({ start: 0, duration: 960, pitches: [60, 63, 66, 68, 70], velocities: [70, 71, 72, 73, 74] });
    expect(transposeScoreKey(minor, 'C', 'closest')).toEqual(score);
    minor.tracks[1].measures[0] = [{ start: 0, duration: 480, pitches: [47] }];
    expect(transposeScoreKey(minor, 'C', 'closest').tracks[1].measures[0][0].pitches).toEqual([47]);
  });

  it('finds a supported spelling when the parallel key is enharmonic', () => {
    expect(parallelKey('Gb')).toBe('F#m');
    expect(parallelKey('A#m')).toBe('Bb');
    for (const key of keys) {
      const parallel = parallelKey(key);
      expect(parallel.endsWith('m')).not.toBe(key.endsWith('m'));
      expect(tonicInterval(key, parallel, 'closest')).toBe(0);
    }
  });

  it('blocks chord collisions and out-of-range pitches without making a partial edit', () => {
    const score = blankScore();
    const [right] = score.tracks;
    right.measures[0] = [{ start: 0, duration: 480, pitches: [60, 63, 64] }];
    expect(() => transposeScoreKey(score, 'Cm', 'closest')).toThrow(PitchTransformError);
    const flute = newTrack('flute', 4);
    flute.measures[2] = [{ start: 0, duration: 480, pitches: [95] }];
    score.tracks.push(flute);
    const original = structuredClone(score);
    expect(() => transposeMeasureRange(score, wholeScoreRange(score), 12)).toThrow(PitchTransformError);
    expect(score).toEqual(original);
  });
});
