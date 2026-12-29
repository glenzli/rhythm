import { describe, expect, it } from 'vitest';
import { clearPedal, holdPedaledNotes, pedalAt, pedalForBarOrder, pedalFromChanges, setPedalAt } from './pedal';
import { blankScore, changeBars, changeMeter, validateScore } from './score';
import { copyMeasureRange, pasteMeasureRange, repeatSection } from './measureClipboard';
import { scoreSounds } from './playback';

describe('damper pedal timing', () => {
  it('holds released notes up to a pedal lift or a new attack of the same key', () => {
    const notes = [
      { tick: 0, duration: 120, pitch: 60 },
      { tick: 240, duration: 120, pitch: 64 },
      { tick: 480, duration: 120, pitch: 60 },
      { tick: 840, duration: 120, pitch: 67 },
    ];
    expect(holdPedaledNotes(notes, [{ start: 60, end: 960 }]).map(note => note.duration)).toEqual([480, 720, 480, 120]);
    expect(notes.every(note => note.duration === 120)).toBe(true);
  });

  it('ends tied notes at the lifted pedal without changing the score duration', () => {
    const score = blankScore();
    const track = score.tracks[0];
    track.measures[0].push({ start: 1440, duration: 480, pitches: [60] });
    track.measures[1].push({ start: 0, duration: 240, pitches: [60], tieFromPrevious: [60] });
    track.pedal = [{ start: 1440, end: 2520 }];
    expect(scoreSounds(score).map(({ tick, duration }) => ({ tick, duration }))).toEqual([{ tick: 1440, duration: 1080 }]);
    expect(track.measures[1][0].duration).toBe(240);
  });

  it('lets the user lift partway through a pedal span and splits marks when clearing a passage', () => {
    const spans = setPedalAt([], 480, true, 3840);
    const lifted = setPedalAt(spans, 2400, false, 3840);
    expect(lifted).toEqual([{ start: 480, end: 2400 }]);
    expect(pedalAt(lifted, 2399)).toBeTruthy();
    expect(pedalAt(lifted, 2400)).toBeUndefined();
    expect(clearPedal(lifted, 960, 1920)).toEqual([{ start: 480, end: 960 }, { start: 1920, end: 2400 }]);
    expect(pedalFromChanges([{ tick: 0, down: true }, { tick: 240, down: false }, { tick: 240, down: true }], 480))
      .toEqual([{ start: 0, end: 240 }, { start: 240, end: 480 }]);
  });

  it('moves pedal with structural edits and keeps repedals at copied boundaries', () => {
    const score = blankScore();
    const track = score.tracks[0];
    track.pedal = [{ start: 480, end: 2400 }];
    expect(changeBars(score, 1, true).tracks[0].pedal).toEqual([{ start: 480, end: 1920 }, { start: 3840, end: 4320 }]);
    expect(changeMeter(score, '3/4').tracks[0].pedal).toEqual([{ start: 480, end: 1920 }]);
    const range = { startBar: 0, endBar: 0, trackIds: [track.id] };
    const repeated = repeatSection(score, range).score;
    expect(repeated.tracks[0].pedal).toEqual([{ start: 480, end: 1920 }, { start: 2400, end: 4320 }]);
    const target = { trackId: track.id, bar: 1, start: 0 };
    const paste = pasteMeasureRange(score, copyMeasureRange(score, range), target).score;
    expect(paste.tracks[0].pedal).toEqual([{ start: 480, end: 1920 }, { start: 2400, end: 3840 }]);
    expect(pedalForBarOrder(track.pedal, 1920, [2, 0, 1, 3])).toEqual([{ start: 2400, end: 4320 }]);
  });

  it('rejects overlapping spans and pedal markings on a non-keyboard track', () => {
    const score = blankScore();
    const track = score.tracks[0];
    track.pedal = [{ start: 0, end: 480 }, { start: 240, end: 960 }];
    expect(() => validateScore(score)).toThrow('延音踏板标记无效');
    expect(() => validateScore({ ...score, tracks: [{ ...track, pianoPair: undefined, instrument: 'guitar',
      pedal: [{ start: 0, end: 480 }] }] })).toThrow('延音踏板标记无效');
  });
});
