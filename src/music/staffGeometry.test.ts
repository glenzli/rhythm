import { describe, expect, it } from 'vitest';
import { pitchAfterStaffMove, pitchAtStaffPosition, staffDistance, staffPositionOfPitch, tickAtX, xAtTick } from './staffGeometry';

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

  it('snaps percussion to a supported drum sound', () => {
    expect(pitchAfterStaffMove(36, 1, 'C', 'drums')).toBe(36);
    expect(pitchAfterStaffMove(36, 4, 'C', 'drums')).toBe(38);
    expect(pitchAfterStaffMove(42, 1, 'C', 'drums')).toBe(46);
    expect(staffDistance(36, 38, 'C', 'drums')).toBe(4);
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
});
