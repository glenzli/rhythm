import { describe, expect, it } from 'vitest';
import { notationKey, pitchAfterStaffMove, pitchAtStaffPosition, playheadAnchors, scoreTickPosition, staffDistance, staffPositionOfPitch, tickAtX, xAtTick } from './staffGeometry';

describe('Staff position mapping', () => {
  it('maps clicked lines, spaces and ledger lines to pitches in the current key', () => {
    expect(pitchAtStaffPosition(0, 'C', 'piano')).toBe(64);
    expect(pitchAtStaffPosition(1, 'G', 'piano')).toBe(66);
    expect(pitchAtStaffPosition(0, 'Bb', 'piano')).toBe(63);
    expect(pitchAtStaffPosition(8, 'C', 'piano')).toBe(77);
    expect(pitchAtStaffPosition(-2, 'C', 'piano')).toBe(60);
    expect(pitchAtStaffPosition(5, 'C', 'drums')).toBe(38);
    expect(staffPositionOfPitch(38, 'C', 'drums')).toBe(5);
  });
  it('maps bass-clef lines and spaces independently of the treble clef', () => {
    expect(pitchAtStaffPosition(0, 'C', 'piano', 'bass')).toBe(43);
    expect(pitchAtStaffPosition(1, 'C', 'piano', 'bass')).toBe(45);
    expect(pitchAtStaffPosition(8, 'C', 'piano', 'bass')).toBe(57);
    expect(pitchAtStaffPosition(10, 'C', 'piano', 'bass')).toBe(60);
    expect(pitchAtStaffPosition(2, 'F', 'piano', 'bass')).toBe(46);
    expect(staffPositionOfPitch(60, 'C', 'piano', 'bass')).toBe(10);
  });
  it('moves by lines and spaces using the score key signature', () => {
    expect(pitchAfterStaffMove(64, 1, 'C', 'piano')).toBe(65);
    expect(pitchAfterStaffMove(64, 1, 'G', 'piano')).toBe(66);
    expect(pitchAfterStaffMove(69, 1, 'F', 'guitar')).toBe(70);
    expect(pitchAfterStaffMove(71, 1, 'C', 'piano')).toBe(72);
    expect(pitchAfterStaffMove(61, 0, 'C', 'piano')).toBe(61);
    expect(pitchAfterStaffMove(60, -1, 'C', 'piano')).toBe(59);
  });

  it('spells extreme key signatures at the correct octave and retains the minor leading tone', () => {
    expect(notationKey(59, 'Cb', 'piano')).toBe('cb/4');
    expect(notationKey(60, 'C#', 'piano')).toBe('b#/3');
    expect(notationKey(67, 'G#m', 'piano')).toBe('f##/4');
    expect(pitchAtStaffPosition(-2, 'Cb', 'piano')).toBe(59);
    expect(staffPositionOfPitch(59, 'Cb', 'piano')).toBe(-2);
  });

  it('snaps percussion to a supported drum sound', () => {
    expect(pitchAfterStaffMove(36, 1, 'C', 'drums')).toBe(36);
    expect(pitchAfterStaffMove(36, 4, 'C', 'drums')).toBe(38);
    expect(pitchAfterStaffMove(42, 1, 'C', 'drums')).toBe(46);
    expect(staffDistance(36, 38, 'C', 'drums')).toBe(4);
  });

  it('gives toms and cymbals separate staff positions and the correct notehead shapes', () => {
    const pitches = [45, 50, 49, 51];
    expect(pitches.map(pitch => notationKey(pitch, 'C', 'drums'))).toEqual(['a/4', 'e/5', 'b/5/x', 'f/5/x']);
    const positions = pitches.map(pitch => staffPositionOfPitch(pitch, 'C', 'drums', 'percussion'));
    expect(new Set(positions).size).toBe(pitches.length);
    expect(positions.map(position => pitchAtStaffPosition(position, 'C', 'drums', 'percussion'))).toEqual(pitches);
  });

  it('snaps nonuniform VexFlow spacing to sixteenth-note positions', () => {
    const anchors = [{ x: 50, tick: 0 }, { x: 100, tick: 480 }, { x: 160, tick: 1440 }, { x: 200, tick: 1920 }];
    expect(tickAtX(anchors, 30)).toBe(0);
    expect(tickAtX(anchors, 76)).toBe(240);
    expect(tickAtX(anchors, 100)).toBe(480);
    expect(tickAtX(anchors, 130)).toBe(960);
    expect(xAtTick(anchors, 960)).toBe(130);
    expect(tickAtX(anchors, 205)).toBe(1800);
  });

  it('follows rhythmic positions across both hands without being displaced by a whole-bar rest', () => {
    const positions = [{ tick: 0, x: 145 }, { tick: 480, x: 110 }, { tick: 960, x: 163 }, { tick: 1920, x: 220 }];
    const upper = { notes: new Map([[480, { x: 110 }], [960, { x: 163 }]]), rests: new Map([[0, 60]]) };
    const lower = { notes: new Map<number, { x: number }>(), rests: new Map([[0, 230]]) };
    const anchors = playheadAnchors(positions, [upper, lower], 50, 220);
    expect(xAtTick(anchors, 0)).toBe(60);
    expect(xAtTick(anchors, 240.5)).toBeCloseTo(85.05208);
    expect(xAtTick(anchors, 480)).toBe(110);
    expect(xAtTick(anchors, 1920)).toBe(220);
  });

  it('moves through silent measures from their beginning to their barline', () => {
    const anchors = playheadAnchors([{ tick: 0, x: 150 }, { tick: 1920, x: 250 }],
      [{ notes: new Map(), rests: new Map([[0, 150]]) }], 50, 250);
    expect(xAtTick(anchors, 0)).toBe(50);
    expect(xAtTick(anchors, 960)).toBe(150);
    expect(xAtTick(anchors, 1920)).toBe(250);
  });

  it('keeps the playback cursor within the score at system boundaries and the end', () => {
    expect(scoreTickPosition(1919.5, 1920, 8)).toEqual({ bar: 0, tick: 1919.5 });
    expect(scoreTickPosition(1920, 1920, 8)).toEqual({ bar: 1, tick: 0 });
    expect(scoreTickPosition(7680, 1920, 8)).toEqual({ bar: 4, tick: 0 });
    expect(scoreTickPosition(15360, 1920, 8)).toEqual({ bar: 7, tick: 1920 });
  });
});
