import type { SourceAnchor, SourceReference } from '../codex/client';
import type { BarSpan } from './playbackPlan';
import { barTicks, type Score } from './score';
import { tempoTimeline } from './tempo';

export function sourceAnchors(reference: SourceReference): SourceAnchor[] {
  return [
    { barOffset: 0, seconds: reference.sourceStartSeconds },
    ...(reference.anchors ?? []),
    { barOffset: reference.barCount, seconds: reference.sourceEndSeconds },
  ];
}

export function validSourceAnchors(reference: SourceReference) {
  if (reference.anchors === undefined) return true;
  if (reference.manual !== true || !Array.isArray(reference.anchors) || reference.anchors.length >= reference.barCount) return false;
  let bar = 0;
  let seconds = reference.sourceStartSeconds;
  for (const marker of reference.anchors) {
    if (!marker || !Number.isInteger(marker.barOffset) || marker.barOffset <= bar || marker.barOffset >= reference.barCount
      || !Number.isFinite(marker.seconds) || marker.seconds <= seconds || marker.seconds >= reference.sourceEndSeconds) return false;
    bar = marker.barOffset;
    seconds = marker.seconds;
  }
  return true;
}

export function sourceReferenceFor(references: readonly SourceReference[], span: BarSpan, meter: Score['meter'], materialId?: string) {
  return [...references].reverse().filter(reference =>
    (materialId === undefined || reference.materialId === materialId)
    && (reference.manual || reference.meter === meter)
    && reference.startBar <= span.startBar && reference.startBar + reference.barCount > span.endBar)
    .sort((a, b) => Number(!!b.manual) - Number(!!a.manual) || a.barCount - b.barCount)[0];
}

export function estimateSourceReference(score: Score, materialId: string, span: BarSpan, duration: number): SourceReference {
  const capacity = barTicks(score.meter);
  const timeline = tempoTimeline(score);
  const first = timeline.secondsAt(span.startBar * capacity);
  const last = timeline.secondsAt((span.endBar + 1) * capacity);
  const length = Math.min(last - first, duration);
  const start = Math.min(first, duration - length);
  return {
    materialId, startBar: span.startBar, barCount: span.endBar - span.startBar + 1,
    sourceStartSeconds: start, sourceEndSeconds: start + length, bpm: timeline.bpmAt(span.startBar * capacity),
    meter: score.meter, manual: true,
  };
}

interface TimingAnchor { score: number; source: number }

function interpolate(points: TimingAnchor[], value: number, input: keyof TimingAnchor, output: keyof TimingAnchor) {
  if (value <= points[0][input]) return points[0][output];
  for (let i = 1; i < points.length; i++) {
    const next = points[i];
    if (value > next[input]) continue;
    const previous = points[i - 1];
    const fraction = (value - previous[input]) / (next[input] - previous[input]);
    return previous[output] + fraction * (next[output] - previous[output]);
  }
  return points.at(-1)![output];
}

/** In between alignment points, follow the score's tempo changes. */
export function sourceAlignment(score: Score, reference: SourceReference) {
  const capacity = barTicks(score.meter);
  const timeline = tempoTimeline(score);
  const points = sourceAnchors(reference).map(marker => ({
    score: timeline.secondsAt((reference.startBar + marker.barOffset) * capacity), source: marker.seconds,
  }));
  return {
    secondsAt: (tick: number) => interpolate(points, timeline.secondsAt(tick), 'score', 'source'),
    tickAt: (seconds: number) => timeline.tickAt(interpolate(points, seconds, 'source', 'score')),
  };
}

export function moveSourceAnchor(reference: SourceReference, barOffset: number, seconds: number, duration: number) {
  const markers = sourceAnchors(reference);
  const index = markers.findIndex(marker => marker.barOffset === barOffset);
  if (index < 0 || !Number.isFinite(seconds)) return reference;
  const before = markers[index - 1];
  const after = markers[index + 1];
  const low = before?.seconds ?? 0;
  const high = Math.min(duration, after?.seconds ?? duration);
  const gap = Math.min(.01, (high - low) / 3);
  const lower = before ? low + gap : low;
  const upper = after ? high - gap : high;
  const at = Math.max(lower, Math.min(upper, seconds));
  if (at === markers[index].seconds) return reference;
  markers[index] = { barOffset, seconds: at };
  return {
    ...reference, manual: true as const, sourceStartSeconds: markers[0].seconds,
    sourceEndSeconds: markers.at(-1)!.seconds, anchors: markers.slice(1, -1),
  };
}

export function toggleSourceAnchor(score: Score, reference: SourceReference, bar: number): SourceReference {
  const barOffset = bar - reference.startBar;
  if (barOffset <= 0 || barOffset >= reference.barCount) return reference;
  const anchors = reference.anchors ?? [];
  if (anchors.some(marker => marker.barOffset === barOffset)) {
    return { ...reference, manual: true, anchors: anchors.filter(marker => marker.barOffset !== barOffset) };
  }
  const seconds = sourceAlignment(score, reference).secondsAt(bar * barTicks(score.meter));
  return { ...reference, manual: true, anchors: [...anchors, { barOffset, seconds }].sort((a, b) => a.barOffset - b.barOffset) };
}
