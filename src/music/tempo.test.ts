import { describe, expect, it } from 'vitest';
import { applyProposal, blankScore, changeBars, changeMeter, validateScore } from './score';
import { changeTempo, tempoTimeline } from './tempo';
import { moveSection, repeatSection } from './measureClipboard';
import { waveBarRange } from '../project/waveAudio';

describe('score tempo marks', () => {
  it('maps clicks and sustains in both directions across timing changes', () => {
    const tempo = tempoTimeline({ bpm: 120, tempoChanges: [{ tick: 1920, bpm: 60 }, { tick: 2400, bpm: 120 }] });
    expect(tempo.secondsAt(1920)).toBe(2);
    expect(tempo.secondsAt(2640)).toBe(3.25);
    expect(tempo.tickAt(2.25)).toBe(2040);
    expect(tempo.tickAt(3.25)).toBe(2640);
    expect(tempo.bpmAt(2400)).toBe(120);
  });

  it('computes audio frames from the tempo in effect within the selected range', () => {
    const score = { ...blankScore(), bpm: 120, tempoChanges: [{ tick: 1920, bpm: 60 }] };
    expect(waveBarRange(score, { startBar: 1, endBar: 1, trackIds: [] }).frames).toBe(192000);
    expect(waveBarRange(score, null).frames).toBe(672000);
  });

  it('moves, deletes and repeats tempo marks with the bars they describe', () => {
    const score = { ...blankScore(), bpm: 120, tempoChanges: [{ tick: 2400, bpm: 60 }, { tick: 5760, bpm: 96 }] };
    const range = { startBar: 1, endBar: 1, trackIds: score.tracks.map(track => track.id) };
    const moved = moveSection(score, range, 0).score;
    expect(moved.tempoChanges).toEqual([{ tick: 480, bpm: 60 }, { tick: 1920, bpm: 120 }, { tick: 3840, bpm: 60 }, { tick: 5760, bpm: 96 }]);
    const deleted = changeBars(score, 1, false);
    expect(deleted.tempoChanges).toEqual([{ tick: 1920, bpm: 60 }, { tick: 3840, bpm: 96 }]);
    const repeated = repeatSection(score, range).score;
    expect(repeated.tempoChanges).toEqual([{ tick: 2400, bpm: 60 }, { tick: 3840, bpm: 120 }, { tick: 4320, bpm: 60 }, { tick: 7680, bpm: 96 }]);
    expect(changeMeter(score, '3/4').tempoChanges).toEqual([{ tick: 1920, bpm: 60 }, { tick: 4320, bpm: 96 }]);
  });

  it('validates stored timing and supports editing a single mark without replacing others', () => {
    const score = changeTempo(changeTempo(blankScore(), 1920, 88), 3120, 114);
    expect(changeTempo(score, 1920, null).tempoChanges).toEqual([{ tick: 3120, bpm: 114 }]);
    expect(validateScore(score)).toBe(score);
    expect(() => validateScore({ ...score, tempoChanges: [...score.tempoChanges!, { tick: 3100, bpm: 80 }] })).toThrow('速度标记无效');
  });

  it('stages global timing edits through the same validation and preserves selected edit scope', () => {
    const score = changeTempo(blankScore(), 1920, 90);
    const proposal = { title: null, bpm: null, appendBars: 0, measures: [], tempoChanges: [{ tick: 2400, bpm: 115 }] };
    expect(applyProposal(score, proposal).tempoChanges).toEqual(proposal.tempoChanges);
    expect(applyProposal(score, { ...proposal, tempoChanges: null }).tempoChanges).toEqual(score.tempoChanges);
    expect(() => applyProposal(score, proposal, { trackIds: [score.tracks[0].id], startBar: 0, endBar: 1 })).toThrow('Codex 提案超出了已选小节范围');
  });
});
