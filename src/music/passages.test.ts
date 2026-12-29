import { describe, expect, it } from 'vitest';
import { blankScore, sustainedNotes, transposeMeasureRange } from './score';
import { shapePassageVelocity, toggleTie } from './passages';

describe('expressive passage editing', () => {
  it('connects only contiguous shared pitches within a voice and restores the inherited velocity on unlink', () => {
    const score = blankScore();
    const track = score.tracks[0];
    track.measures[0] = [{ start: 1440, duration: 480, pitches: [60, 67], velocities: [49, 66] }];
    track.measures[1] = [{ start: 0, duration: 480, pitches: [62, 67], velocities: [53, 90] }];
    const selection = { trackId: track.id, bar: 1, start: 0 };
    const linked = toggleTie(score, selection);
    expect(linked.tracks[0].measures[1][0].tieFromPrevious).toEqual([67]);
    expect(sustainedNotes(linked.tracks[0], 1920).find(note => note.pitch === 67)?.duration).toBe(960);
    expect(toggleTie(linked, selection).tracks[0].measures[1][0]).toMatchObject({ pitches: [62, 67], velocities: [53, 66] });
  });

  it('interpolates new attacks across selected tracks without rewriting an earlier tied attack', () => {
    const score = blankScore();
    const [right, left] = score.tracks;
    right.measures[0] = [{ start: 1440, duration: 480, pitches: [60], velocities: [44] }];
    right.measures[1] = [{ start: 0, duration: 480, pitches: [60, 67], tieFromPrevious: [60] }];
    left.measures[1] = [{ start: 480, duration: 480, pitches: [40] }, { start: 960, duration: 480, pitches: [45] }];
    const updated = shapePassageVelocity(score, { trackIds: [right.id, left.id], startBar: 1, endBar: 1 }, 50, 110);
    expect(updated.tracks[0].measures[0]).toBe(right.measures[0]);
    expect(sustainedNotes(updated.tracks[0], 1920).map(note => note.velocity)).toEqual([44, 50]);
    expect(sustainedNotes(updated.tracks[1], 1920).map(note => note.velocity)).toEqual([80, 110]);
  });

  it('does not retie a transposed selection to a coincident pitch outside its boundary', () => {
    const score = blankScore();
    const track = score.tracks[0];
    track.measures[0] = [{ start: 1440, duration: 480, pitches: [60, 62], velocities: [43, 80] }];
    track.measures[1] = [{ start: 0, duration: 480, pitches: [60], tieFromPrevious: [60] }];
    const transposed = transposeMeasureRange(score, { trackIds: [track.id], startBar: 1, endBar: 1 }, 2);
    expect(transposed.tracks[0].measures[1][0]).toEqual({ start: 0, duration: 480, pitches: [62], velocities: [43] });
    expect(transposed.tracks[0].measures[0]).toBe(track.measures[0]);
  });
});
