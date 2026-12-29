export interface PedalSpan { start: number; end: number }
export interface PedalChange { tick: number; down: boolean }

export function validPedal(spans: PedalSpan[], end: number) {
  return Array.isArray(spans) && spans.every((span, index) => span && Number.isInteger(span.start)
    && Number.isInteger(span.end) && span.start >= (spans[index - 1]?.end ?? 0)
    && span.end > span.start && span.end <= end);
}

function firstEndingAfter(spans: readonly PedalSpan[], tick: number) {
  let low = 0;
  let high = spans.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (spans[middle].end <= tick) low = middle + 1;
    else high = middle;
  }
  return low;
}

export function pedalAt(spans: readonly PedalSpan[], tick: number) {
  const span = spans[firstEndingAfter(spans, tick)];
  return span && span.start <= tick ? span : undefined;
}

export function pedalIn(spans: readonly PedalSpan[], from: number, to: number, shift = 0): PedalSpan[] {
  const result: PedalSpan[] = [];
  for (let index = firstEndingAfter(spans, from); index < spans.length && spans[index].start < to; index++) {
    const span = spans[index];
    result.push({ start: Math.max(span.start, from) + shift, end: Math.min(span.end, to) + shift });
  }
  return result;
}

export function unionPedal(spans: readonly PedalSpan[]): PedalSpan[] {
  const merged: PedalSpan[] = [];
  for (const span of [...spans].sort((a, b) => a.start - b.start)) {
    const previous = merged.at(-1);
    if (previous && span.start < previous.end) previous.end = Math.max(previous.end, span.end);
    else merged.push({ ...span });
  }
  return merged;
}

export function clearPedal(spans: readonly PedalSpan[], from: number, to: number) {
  return spans.flatMap(span => {
    if (span.end <= from || span.start >= to) return [span];
    const remaining: PedalSpan[] = [];
    if (span.start < from) remaining.push({ start: span.start, end: from });
    if (span.end > to) remaining.push({ start: to, end: span.end });
    return remaining;
  });
}

export function setPedalAt(spans: PedalSpan[], tick: number, down: boolean, end: number): PedalSpan[] {
  const index = firstEndingAfter(spans, tick);
  const next = spans[index];
  const active = next && next.start <= tick;
  if (down) {
    if (active || tick >= end) return spans;
    return [...spans.slice(0, index), { start: tick, end: next?.start ?? end }, ...spans.slice(index)];
  }
  if (!active) return spans;
  const before = next.start < tick ? [{ start: next.start, end: tick }] : [];
  return [...spans.slice(0, index), ...before, ...spans.slice(index + 1)];
}

export function pedalFromChanges(changes: PedalChange[], end: number): PedalSpan[] {
  const spans: PedalSpan[] = [];
  let pressed: number | undefined;
  for (const change of [...changes].sort((a, b) => a.tick - b.tick)) {
    if (change.tick > end) break;
    if (change.down) pressed ??= change.tick;
    else if (pressed !== undefined) {
      if (pressed < change.tick) spans.push({ start: pressed, end: change.tick });
      pressed = undefined;
    }
  }
  if (pressed !== undefined && pressed < end) spans.push({ start: pressed, end });
  return spans;
}

export function pedalForBarOrder(spans: PedalSpan[] | undefined, capacity: number, order: readonly (number | null)[]) {
  if (!spans?.length) return spans;
  const result: PedalSpan[] = [];
  for (let bar = 0; bar < order.length; bar++) {
    const source = order[bar];
    if (source === null) continue;
    let count = 1;
    while (order[bar + count] === source + count) count++;
    result.push(...pedalIn(spans, source * capacity, (source + count) * capacity, (bar - source) * capacity));
    bar += count - 1;
  }
  return result.length ? result : undefined;
}

export function pedalForMeter(spans: PedalSpan[], previous: number, next: number) {
  function move(tick: number) {
    const offset = tick % previous;
    if (offset >= next) throw new Error('新拍号容纳不下现有踏板标记');
    return Math.floor(tick / previous) * next + offset;
  }
  return spans.map(span => ({ start: move(span.start), end: move(span.end) }));
}

/** Pedal holds a released key until lift or the next attack of that pitch. */
export function holdPedaledNotes<T extends { tick: number; duration: number; pitch: number }>(notes: T[], spans?: PedalSpan[]): T[] {
  if (!spans?.length) return notes;
  const attacks = new Map<number, number>();
  const sustained = [...notes];
  for (let index = notes.length - 1; index >= 0; index--) {
    const note = notes[index];
    const released = note.tick + note.duration;
    const span = pedalAt(spans, released);
    if (span) {
      const end = Math.min(span.end, attacks.get(note.pitch) ?? Infinity);
      if (end > released) sustained[index] = { ...note, duration: end - note.tick };
    }
    attacks.set(note.pitch, note.tick);
  }
  return sustained;
}
