import { barCount, barTicks, type Instrument, type Score, type ScoreProposal } from './score';

export interface BarSpan { startBar: number; endBar: number }
export interface PlaybackWindow { start: number; end: number }

export function playbackStart({ start, end }: PlaybackWindow, position: number) {
  return position >= start && position < end ? position : start;
}

export function proposalBarSpan(score: Score, proposal: ScoreProposal): BarSpan | undefined {
  if ((proposal.bpm != null && proposal.bpm !== score.bpm)
    || proposal.tempoChanges != null
    || (proposal.meter != null && proposal.meter !== score.meter)
    || (proposal.key != null && proposal.key !== score.key)) return;
  const bars = proposal.measures.map(edit => edit.bar);
  const count = barCount(score);
  if (proposal.appendBars) bars.push(count - 1, count + proposal.appendBars - 1);
  if (bars.length) return { startBar: Math.min(...bars), endBar: Math.max(...bars) };
}

export function playbackWindow(score: Score, span?: BarSpan): PlaybackWindow {
  const bars = barCount(score);
  const first = Math.max(0, Math.min(bars - 1, span?.startBar ?? 0));
  const last = Math.max(first + 1, Math.min(bars, (span?.endBar ?? bars - 1) + 1));
  const ticks = barTicks(score.meter);
  return { start: first * ticks, end: last * ticks };
}

export function playbackTick(window: PlaybackWindow, from: number, elapsed: number, loop: boolean) {
  const tick = from + Math.max(0, elapsed);
  if (tick < window.end) return tick;
  return loop ? window.start + (tick - window.end) % (window.end - window.start) : window.end;
}

interface TimedSample { event: { tick: number; duration: number; instrument: Instrument } }
interface QueuedSample<T> { sample: T; at: number; remaining: number; elapsed: number; passEnd: number }

/** A cursor through sorted note events on the audio clock, including the next loop before it starts. */
export class PlaybackPlan<T extends TimedSample> {
  private readonly events: { sample: T; start: number; end: number }[];
  private readonly window: PlaybackWindow;
  private index = 0;
  private origin = 0;
  private from: number;

  constructor(samples: T[], window: PlaybackWindow, from: number, private readonly loop: boolean,
    timeAtTick = (tick: number) => tick) {
    this.window = { start: timeAtTick(window.start), end: timeAtTick(window.end) };
    this.from = timeAtTick(from);
    this.events = samples.filter(({ event }) => event.tick < window.end && event.tick + event.duration > window.start)
      .map(sample => ({ sample, start: timeAtTick(sample.event.tick), end: timeAtTick(sample.event.tick + sample.event.duration) }))
      .sort((a, b) => a.start - b.start);
  }

  take(until: number, now: number): QueuedSample<T>[] {
    const queued: QueuedSample<T>[] = [];
    while (true) {
      const passEnd = this.origin + this.window.end - this.from;
      const event = this.events[this.index];
      if (!event) {
        if (!this.loop || passEnd > until) return queued;
        const span = this.window.end - this.window.start;
        // A suspended window can miss multiple loops. Resume on the current pass.
        this.origin = passEnd + Math.max(0, Math.floor((now - passEnd) / span)) * span;
        this.from = this.window.start;
        this.index = 0;
        continue;
      }

      const { sample, start: tick, end } = event;
      const start = Math.max(tick, this.from);
      const due = this.origin + start - this.from;
      if (due > until) return queued;
      this.index++;
      if (sample.event.instrument === 'drums' && tick < this.from) continue;
      const at = Math.max(due, now);
      const elapsed = start - tick + at - due;
      const remaining = Math.min(end, this.window.end) - tick - elapsed;
      if (remaining > 0) queued.push({ sample, at, remaining, elapsed, passEnd });
    }
  }
}
