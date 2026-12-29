import type { Translate } from '../i18n';
import { midiGridNotes, writeMidiLane, type MidiPerformanceNote } from './midiImport';
import { pedalFromChanges } from './pedal';
import { barCount, barTicks, MAX_BARS, MAX_TRACKS, newPianoTracks, pitchAllowed, PPQ, staffTracks, validateScore, type Score } from './score';
import { tempoTimeline } from './tempo';

export interface MidiMessage {
  kind: 'midi'; timeMs: number; group: number; status: number; data1: number; data2: number;
}
export type MidiInputEvent = MidiMessage | { kind: 'stop'; timeMs: number } | { kind: 'interrupted'; timeMs: number };
export type MidiAction =
  | { kind: 'on' | 'off'; channel: number; pitch: number; velocity: number }
  | { kind: 'pedal'; channel: number; down: boolean }
  | { kind: 'release'; channel: number; immediate: boolean };

export function midiAction(message: MidiMessage): MidiAction | undefined {
  const channel = 16 * message.group + (message.status & 15);
  const command = message.status >> 4;
  if (command === 8 || command === 9) {
    if (!pitchAllowed('piano', message.data1)) return;
    return { kind: command === 9 && message.data2 > 0 ? 'on' : 'off',
      channel, pitch: message.data1, velocity: message.data2 };
  }
  if (command !== 11) return;
  if (message.data1 === 64 || message.data1 === 121) {
    return { kind: 'pedal', channel, down: message.data1 === 64 && message.data2 >= 64 };
  }
  if (message.data1 === 120 || message.data1 === 123) {
    return { kind: 'release', channel, immediate: message.data1 === 120 };
  }
}

interface MidiTake {
  notes: MidiPerformanceNote[];
  pedal: { time: number; down: boolean }[];
  end: number;
}

/** Captured positions are milliseconds from the first played key. */
export class MidiCapture {
  startedAt: number | undefined;
  private last = 0;
  private pedalDown: boolean;
  private readonly notes: MidiTake['notes'] = [];
  private readonly pedal: MidiTake['pedal'] = [];
  private readonly held = new Map<number, Omit<MidiPerformanceNote, 'end'>>();

  constructor(pedalDown: boolean, private readonly limitMs: number) { this.pedalDown = pedalDown; }

  get noteCount() { return this.notes.length + this.held.size; }

  private position(timeMs: number) {
    if (this.startedAt === undefined) return 0;
    this.last = Math.min(this.limitMs, Math.max(this.last, timeMs - this.startedAt));
    return this.last;
  }

  keys(action: Exclude<MidiAction, { kind: 'pedal' }>, timeMs: number) {
    if (this.startedAt === undefined) {
      if (action.kind !== 'on') return;
      this.startedAt = timeMs;
      if (this.pedalDown) this.pedal.push({ time: 0, down: true });
    }
    const time = this.position(timeMs);
    const finish = (key: number) => {
      const note = this.held.get(key);
      if (!note) return;
      this.notes.push({ ...note, end: time });
      this.held.delete(key);
    };
    if (action.kind === 'release') {
      for (const key of this.held.keys()) if (Math.floor(key / 128) === action.channel) finish(key);
      return;
    }
    const key = action.channel * 128 + action.pitch;
    finish(key);
    if (action.kind === 'on' && time < this.limitMs) {
      this.held.set(key, { start: time, pitch: action.pitch, velocity: action.velocity });
    }
  }

  sustain(down: boolean, timeMs: number) {
    if (down === this.pedalDown) return;
    this.pedalDown = down;
    if (this.startedAt !== undefined) this.pedal.push({ time: this.position(timeMs), down });
  }

  finish(timeMs: number): MidiTake {
    const end = this.position(timeMs);
    return { end, pedal: [...this.pedal],
      notes: [...this.notes, ...Array.from(this.held.values(), note => ({ ...note, end }))] };
  }
}

export function midiRecordingTarget(score: Score, trackId: string, bar: number) {
  const selected = score.tracks.find(track => track.id === trackId);
  const pair = selected?.pianoPair && selected.instrument === 'piano' ? staffTracks(score, selected) : [];
  const emptyPair = pair.length === 2 && pair.every(track => !track.pedal?.length && track.measures.every(measure => !measure.length))
    ? pair : null;
  const timeline = tempoTimeline(score);
  const capacity = barTicks(score.meter);
  const startTick = bar * capacity;
  const startSeconds = timeline.secondsAt(startTick);
  return {
    emptyPair, available: Boolean(emptyPair) || score.tracks.length <= MAX_TRACKS - 2,
    bpm: timeline.bpmAt(startTick),
    limitMs: 1000 * (timeline.secondsAt(MAX_BARS * capacity) - startSeconds),
  };
}

export function applyMidiTake(score: Score, trackId: string, bar: number, split: number, take: MidiTake, t: Translate) {
  const target = midiRecordingTarget(score, trackId, bar);
  if (!target.available) throw new Error(t('需要两个空余谱表才能录制钢琴'));
  const timeline = tempoTimeline(score);
  const capacity = barTicks(score.meter);
  const firstTick = bar * capacity;
  const firstSeconds = timeline.secondsAt(firstTick);
  const endTick = MAX_BARS * capacity;
  const tickAt = (ms: number) => Math.min(endTick, timeline.tickAt(firstSeconds + ms / 1000));
  const warnings = new Set<string>();
  const notes = midiGridNotes(take.notes.map(note => ({
    ...note, start: tickAt(note.start), end: tickAt(note.end),
  })), 'piano', PPQ, new Set(), endTick);
  if (!notes.length) throw new Error(t('这次没有录到音符'));
  const pedal = pedalFromChanges(take.pedal.map(change => ({
    tick: Math.round(tickAt(change.time)), down: change.down,
  })), Math.round(tickAt(take.end)));
  const count = Math.max(barCount(score), Math.ceil(Math.max(
    notes.reduce((end, note) => Math.max(end, note.end), 0), pedal.at(-1)?.end ?? 0,
  ) / capacity));
  const piano = target.emptyPair ?? newPianoTracks(count, t);
  const hands = piano.map((track, index) => {
    const hand = { ...track, measures: Array.from({ length: count }, () => [] as typeof track.measures[number]),
      pedal: pedal.length ? pedal : undefined };
    writeMidiLane(hand, notes.filter(note => (note.pitch < split) === (index === 1)), capacity, warnings);
    return hand;
  });
  const tracks = score.tracks.map(track => {
    const hand = target.emptyPair && hands.find(hand => hand.id === track.id);
    if (hand) return hand;
    const extra = count - track.measures.length;
    return extra ? { ...track, measures: [...track.measures, ...Array.from({ length: extra }, () => [])] } : track;
  });
  if (!target.emptyPair) tracks.push(...hands);
  return { score: validateScore({ ...score, tracks }), trackId: hands[0].id, warnings: [...warnings] };
}
