import { describe, expect, it } from 'vitest';
import { translator } from '../i18n';
import { applyMidiTake, midiAction, MidiCapture, type MidiMessage } from './midiCapture';
import { scoreSounds } from './playback';
import { barTicks, blankScore, sustainedNotes } from './score';

const t = translator('en');
const input = (status: number, data1: number, data2: number, group = 0): MidiMessage =>
  ({ kind: 'midi', timeMs: 0, group, status, data1, data2 });
const note = (kind: 'on' | 'off', pitch: number, velocity = 0, channel = 0) => ({ kind, channel, pitch, velocity });

describe('live MIDI recording', () => {
  it('decodes velocity-zero releases and ignores pitches outside the piano', () => {
    expect(midiAction(input(0x94, 60, 0, 1))).toEqual(note('off', 60, 0, 20));
    expect(midiAction(input(0x94, 60, 115))).toEqual(note('on', 60, 115, 4));
    expect(midiAction(input(0x90, 20, 100))).toBeUndefined();
    expect(midiAction(input(0xb4, 64, 63))).toEqual({ kind: 'pedal', channel: 4, down: false });
    expect(midiAction(input(0xb4, 64, 64))).toEqual({ kind: 'pedal', channel: 4, down: true });
    expect(midiAction(input(0xb4, 121, 0))).toEqual({ kind: 'pedal', channel: 4, down: false });
  });

  it('closes retriggers and held keys and carries a pedal that is down at the first attack', () => {
    const capture = new MidiCapture(true, 4000);
    capture.keys(note('off', 48), 800);
    capture.keys(note('on', 60, 22), 1000);
    capture.keys(note('on', 60, 113), 1200);
    capture.keys(note('on', 60, 74, 2), 1240);
    capture.keys({ kind: 'release', channel: 2, immediate: false }, 1375);
    capture.sustain(false, 1450);
    const take = capture.finish(1580);
    expect(take).toEqual({
      end: 580,
      notes: [
        { start: 0, end: 200, pitch: 60, velocity: 22 },
        { start: 240, end: 375, pitch: 60, velocity: 74 },
        { start: 200, end: 580, pitch: 60, velocity: 113 },
      ],
      pedal: [{ time: 0, down: true }, { time: 450, down: false }],
    });
  });

  it('writes an editable paired score at the selection with ties, velocity and precise pedal timing', () => {
    const score = { ...blankScore(t), bpm: 120 };
    const take = new MidiCapture(false, 30_000);
    take.keys(note('on', 48, 46), 1000);
    take.keys(note('on', 60, 22), 1000);
    take.sustain(true, 1075);
    take.keys(note('off', 60), 1125);
    take.keys(note('on', 64, 113), 1500);
    take.keys(note('off', 64), 1625);
    take.sustain(false, 1885);
    take.keys(note('off', 48), 3125);
    const result = applyMidiTake(score, score.tracks[1].id, 1, 60, take.finish(4000), t);
    const [right, left] = result.score.tracks;
    expect(right.id).toBe(score.tracks[0].id);
    expect(left.pianoPair).toBe(right.pianoPair);
    expect(right.measures[0]).toEqual([]);
    expect(right.measures[1]).toEqual([
      { start: 0, duration: 120, pitches: [60], velocities: [22] },
      { start: 480, duration: 120, pitches: [64], velocities: [113] },
    ]);
    expect(left.measures[2][0].tieFromPrevious).toEqual([48]);
    expect(sustainedNotes(left, barTicks(score.meter))).toEqual([
      expect.objectContaining({ pitch: 48, tick: 1920, duration: 2040, velocity: 46 }),
    ]);
    expect(right.pedal).toEqual([{ start: 1992, end: 2770 }]);
    expect(left.pedal).toEqual(right.pedal);
    expect(scoreSounds(result.score).find(event => event.pitch === 60)?.duration).toBe(850);
    expect(score.tracks[0].measures[1]).toEqual([]);
  });

  it('adds a pair without altering existing notes and follows the score tempo across bars', () => {
    const base = blankScore(t);
    const score = { ...base, bpm: 120, tempoChanges: [{ tick: 1920, bpm: 60 }] };
    const existing = score.tracks[0];
    existing.measures[0].push({ start: 0, duration: 480, pitches: [64] });
    const take = new MidiCapture(false, 30_000);
    take.keys(note('on', 62, 78), 1000);
    take.keys(note('off', 62), 1250);
    take.keys(note('on', 59, 97), 3250);
    take.keys(note('off', 59), 3500);
    const result = applyMidiTake(score, existing.id, 0, 62, take.finish(3700), t);
    const [original, , right, left] = result.score.tracks;
    expect(original).toBe(existing);
    expect(right.measures[0][0]).toMatchObject({ start: 0, duration: 240, pitches: [62] });
    expect(left.measures[1][0]).toMatchObject({ start: 120, duration: 120, pitches: [59] });
  });
});
