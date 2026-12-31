import { describe, expect, it } from 'vitest';
import { blankScore, type Instrument, type ScoreProposal } from './score';
import { PlaybackPlan, playbackStart, playbackTick, playbackWindow, proposalBarSpan } from './playbackPlan';
import { tempoTimeline } from './tempo';

function sample(tick: number, duration = 120, instrument: Instrument = 'piano') {
  return { event: { tick, duration, instrument } };
}

describe('playback windows and scheduling', () => {
  it('uses absolute score ticks and clamps a passage to the available bars', () => {
    expect(playbackWindow(blankScore(), { startBar: 1, endBar: 8 })).toEqual({ start: 1920, end: 7680 });
    expect(playbackWindow(blankScore())).toEqual({ start: 0, end: 7680 });
  });

  it('preserves a fractional position when switching playback inside a note loop', () => {
    const window = { start: 1080, end: 1800 };
    expect(playbackStart(window, 1371.5)).toBe(1371.5);
    expect(playbackStart(window, 1800)).toBe(1080);
    expect(playbackStart(window, 1079)).toBe(1080);
  });

  it('schedules only the lookahead, resumes sustaining notes and clips the selection end', () => {
    const sustain = sample(150, 300);
    const hit = sample(280, 120, 'drums');
    const last = sample(540, 240);
    const plan = new PlaybackPlan([last, hit, sustain, sample(700)], { start: 240, end: 600 }, 300, false);
    expect(plan.take(59, -15)).toEqual([{ sample: sustain, at: 0, elapsed: 150, remaining: 150, passEnd: 300 }]);
    expect(plan.take(239, 80)).toEqual([]);
    expect(plan.take(260, 100)).toEqual([{ sample: last, at: 240, elapsed: 0, remaining: 60, passEnd: 300 }]);
    expect(plan.take(900, 100)).toEqual([]);
  });

  it('queues the next loop before the boundary and skips missed passes without replaying them', () => {
    const first = sample(200, 60);
    const next = sample(250, 40);
    const window = { start: 200, end: 300 };
    const plan = new PlaybackPlan([first, next], window, 240, true);
    expect(plan.take(60, -10).map(note => note.at)).toEqual([0, 10, 60]);
    expect(plan.take(80, 5)).toEqual([]);
    expect(plan.take(465, 464).map(note => note.at)).toEqual([464]);
    expect(playbackTick(window, 240, 60, true)).toBe(200);
    expect(playbackTick(window, 240, 490, true)).toBe(230);
    expect(playbackTick(window, 240, 61, false)).toBe(300);
  });

  it('schedules a loop in elapsed audio time when its two bars have different tempos', () => {
    const tempo = tempoTimeline({ bpm: 120, tempoChanges: [{ tick: 1920, bpm: 60 }] });
    const held = sample(1440, 960);
    const next = sample(1920, 480);
    const plan = new PlaybackPlan([held, next], { start: 0, end: 3840 }, 1680, true, tempo.secondsAt);
    expect(plan.take(1, -.01)).toEqual([
      { sample: held, at: 0, elapsed: .25, remaining: 1.25, passEnd: 4.25 },
      { sample: next, at: .25, elapsed: 0, remaining: 1, passEnd: 4.25 },
    ]);
    expect(plan.take(6, 3).map(note => note.at)).toEqual([5.75]);
  });

  it('includes the last original bar with a new ending and uses the entire score for global changes', () => {
    const score = blankScore();
    const proposal: ScoreProposal = { title: null, bpm: null, appendBars: 2, measures: [] };
    const span = proposalBarSpan(score, proposal);
    expect(span).toEqual({ startBar: 3, endBar: 5 });
    expect(playbackWindow(score, span)).toEqual({ start: 5760, end: 7680 });
    expect(proposalBarSpan(score, { ...proposal, bpm: 120 })).toBeUndefined();
  });
});
