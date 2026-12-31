import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type MouseEvent, type KeyboardEvent, type DragEvent, type FocusEvent } from 'react';
import type { Translate } from '../i18n';
import { usePreferences } from '../preferences';
import { eventAt, getTrack, insertPitchAt, replacePitchAt, restReplacementDuration, selectedSlot, durationLabel, moveEvent, noteLabel, noteVoice,
  PPQ, trackClef, type NoteEvent, type Score, type Selection, type StaffVoice, type Track } from './score';
import { pitchAfterStaffMove, pitchAtStaffPosition, staffDistance, staffPositionOfPitch, tickAtX, xAtTick, type TimeAnchor } from './staffGeometry';
import type { NoteAddress } from './noteEdits';

interface SymbolLayout { x: number; ys: number[]; heads: { x: number; y: number; pitch: number }[] }
export interface StaffVoiceLayout {
  notes: Map<number, SymbolLayout>;
  rests: Map<number, number>;
}
export interface StaffMeasureLayout {
  trackId: string;
  bar: number;
  svg: SVGSVGElement;
  left: number;
  right: number;
  noteStart: number;
  noteEnd: number;
  topLine: number;
  bottomLine: number;
  stepHeight: number;
  anchors: TimeAnchor[];
  playheadAnchors: TimeAnchor[];
  voices: Map<StaffVoice, StaffVoiceLayout>;
}

type DragAxis = 'pitch' | 'time';

export interface StaffPreview {
  source?: Selection;
  destination: Selection;
  axis: DragAxis | 'entry';
  x: number;
  ys: number[];
  topLine: number;
  bottomLine: number;
  stepHeight: number;
  pitches: number[];
  duration: number;
  label: string;
  error: string | null;
  replace?: boolean;
  requestedDuration?: number;
}

interface DragSession {
  pointerId: number;
  score: Score;
  origin: Selection;
  note: NoteEvent;
  measure: StaffMeasureLayout;
  symbol: SymbolLayout;
  pitchIndex: number;
  clientX: number;
  clientY: number;
  grabX: number;
  grabY: number;
  threshold: number;
  axis: DragAxis | null;
  preview: StaffPreview | null;
}

interface Options {
  score: Score;
  tracks: Track[];
  selection: Selection;
  editable: boolean;
  entryDuration: number | null;
  draggedDuration: number | null;
  pickingNotes: boolean;
  layouts: Map<string, StaffMeasureLayout>;
  onSelect: (selection: Selection, extend?: boolean) => void;
  onSelectRange: (anchor: Selection, end: Selection) => void;
  onPickNotes: (notes: NoteAddress[], action: 'replace' | 'add' | 'toggle') => void;
  onMove: (source: Selection, destination: Selection, pitches: number[]) => void;
  onInsert: (destination: Selection, duration: number, pitch: number, replace?: boolean) => void;
}

export function measureLayoutKey(trackId: string, bar: number) { return `${trackId}:${bar}`; }

function selectionFrom(target: EventTarget | null, defaultVoice: StaffVoice): Selection | null {
  if (!(target instanceof Element)) return null;
  const element = target.closest<SVGElement>('[data-track-id][data-bar]');
  if (!element?.dataset.trackId) return null;
  const voice = element.dataset.voice === undefined ? defaultVoice : element.dataset.voice === '2' ? 2 : 1;
  return { trackId: element.dataset.trackId, bar: Number(element.dataset.bar), start: Number(element.dataset.start ?? 0), voice };
}

function svgPoint(svg: SVGSVGElement, clientX: number, clientY: number, rect = svg.getBoundingClientRect()) {
  const viewBox = svg.viewBox.baseVal;
  return {
    x: viewBox.x + (clientX - rect.left) * viewBox.width / rect.width,
    y: viewBox.y + (clientY - rect.top) * viewBox.height / rect.height,
  };
}

function measureUnderPointer(layouts: Map<string, StaffMeasureLayout>, clientX: number, clientY: number, offsetX: number, trackId?: string) {
  const rectangles = new Map<SVGSVGElement, DOMRect>();
  let best: { measure: StaffMeasureLayout; x: number; rowDistance: number; columnDistance: number } | null = null;
  for (const measure of layouts.values()) {
    if (trackId && measure.trackId !== trackId) continue;
    let rect = rectangles.get(measure.svg);
    if (!rect) {
      rect = measure.svg.getBoundingClientRect();
      rectangles.set(measure.svg, rect);
    }
    rectangles.set(measure.svg, rect);
    if (!rect.width || !rect.height || clientX < rect.left - 15 || clientX > rect.right + 15) continue;
    if (Math.max(0, rect.top - clientY, clientY - rect.bottom) > 24) continue;
    const point = svgPoint(measure.svg, clientX, clientY, rect);
    const rowDistance = Math.abs(point.y - (measure.topLine + measure.bottomLine) / 2) * rect.height / measure.svg.viewBox.baseVal.height;
    const x = point.x - offsetX;
    const columnDistance = Math.max(0, measure.left - x, x - measure.right);
    if (!best || rowDistance < best.rowDistance || (rowDistance === best.rowDistance && columnDistance < best.columnDistance)) {
      best = { measure, x, rowDistance, columnDistance };
    }
  }
  return best;
}

function restAtX(layout: StaffVoiceLayout | undefined, x: number) {
  if (!layout) return null;
  let start: number | null = null;
  let distance = 11;
  for (const [tick, restX] of layout.rests) {
    const gap = Math.abs(restX - x);
    if (gap <= distance) { start = tick; distance = gap; }
  }
  // Neighboring noteheads can be very close in dense measures.
  if ([...layout.notes.values()].some(note => Math.abs(note.x - x) < distance)) return null;
  return start;
}

function sameEdit(a: Selection, aPitches: number[], b: Selection, bPitches: number[]) {
  return a.trackId === b.trackId && a.bar === b.bar && a.start === b.start && noteVoice(a) === noteVoice(b)
    && aPitches.length === bPitches.length && aPitches.every((pitch, index) => pitch === bPitches[index]);
}

function locationLabel(selection: Selection, meter: Score['meter'], t: Translate) {
  const denominator = Number(meter.split('/')[1]);
  const beat = 1 + selection.start / (PPQ * 4 / denominator);
  return t('第 {n} 小节', { n: selection.bar + 1 }) + ' · ' + t('{n} 拍', { n: beat });
}

export function useStaffInteraction({ score, tracks, selection, editable, entryDuration, draggedDuration, pickingNotes, layouts,
  onSelect, onSelectRange, onPickNotes, onMove, onInsert }: Options) {
  const { t } = usePreferences();
  const root = useRef<HTMLDivElement>(null);
  const session = useRef<DragSession | null>(null);
  const hover = useRef<StaffPreview | null>(null);
  const entryPress = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const rangePress = useRef<{ pointerId: number; origin: Selection; x: number; y: number; extend: boolean; dragging: boolean } | null>(null);
  const notePress = useRef<{ pointerId: number; x: number; y: number; add: boolean; origin: Selection | null } | null>(null);
  const ignoreClick = useRef(false);
  const [preview, setPreview] = useState<StaffPreview | null>(null);
  const [noteBox, setNoteBox] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const visibleStaffIds = JSON.stringify(tracks.map(track => track.id));
  const entryVoice = noteVoice(selection);

  function clearHover() {
    if (!hover.current) return;
    hover.current = null;
    setPreview(null);
  }

  function finish() {
    const drag = session.current;
    session.current = null;
    setPreview(null);
    if (drag && root.current?.hasPointerCapture(drag.pointerId)) {
      root.current.releasePointerCapture(drag.pointerId);
    }
  }

  function finishRange() {
    const press = rangePress.current;
    rangePress.current = null;
    if (press && root.current?.hasPointerCapture(press.pointerId)) root.current.releasePointerCapture(press.pointerId);
  }

  function finishNoteBox() {
    const press = notePress.current;
    notePress.current = null;
    setNoteBox(null);
    if (press && root.current?.hasPointerCapture(press.pointerId)) root.current.releasePointerCapture(press.pointerId);
  }

  function noteAddresses(origin: Selection): NoteAddress[] {
    const measure = layouts.get(measureLayoutKey(origin.trackId, origin.bar));
    const voice = noteVoice(origin);
    const heads = measure?.voices.get(voice)?.notes.get(origin.start)?.heads;
    return heads?.map(head => ({ ...origin, voice, pitch: head.pitch })) ?? [];
  }

  function noteAtPoint(origin: Selection | null, clientX: number, clientY: number): NoteAddress | undefined {
    const measure = origin && layouts.get(measureLayoutKey(origin.trackId, origin.bar));
    if (!measure) return;
    const point = svgPoint(measure.svg, clientX, clientY);
    let closest: NoteAddress | undefined;
    let distance = 1;
    // The SVG hit boxes of two voices can overlap, so use the drawn noteheads across both voices.
    for (const [voice, layout] of measure.voices) for (const [start, symbol] of layout.notes) {
      for (const head of symbol.heads) {
        const offset = Math.hypot((head.x - point.x) / 11, (head.y - point.y) / 7);
        if (offset >= distance) continue;
        closest = { trackId: measure.trackId, bar: measure.bar, start, voice, pitch: head.pitch };
        distance = offset;
      }
    }
    return closest;
  }

  function noteRectangle(x1: number, y1: number, x2: number, y2: number) {
    return { left: Math.min(x1, x2), top: Math.min(y1, y2), width: Math.abs(x1 - x2), height: Math.abs(y1 - y2) };
  }

  function notesInBox(box: NonNullable<typeof noteBox>) {
    const notes: NoteAddress[] = [];
    const rectangles = new Map<SVGSVGElement, DOMRect>();
    for (const measure of layouts.values()) {
      const rect = rectangles.get(measure.svg) ?? measure.svg.getBoundingClientRect();
      rectangles.set(measure.svg, rect);
      if (!rect.width || !rect.height || rect.right < box.left || rect.left > box.left + box.width
        || rect.bottom < box.top || rect.top > box.top + box.height) continue;
      const from = svgPoint(measure.svg, box.left, box.top, rect);
      const to = svgPoint(measure.svg, box.left + box.width, box.top + box.height, rect);
      if (measure.right < from.x || measure.left > to.x) continue;
      for (const [voice, layout] of measure.voices) for (const [start, symbol] of layout.notes) {
        for (const head of symbol.heads) {
          if (head.x >= from.x && head.x <= to.x && head.y >= from.y && head.y <= to.y) {
            notes.push({ trackId: measure.trackId, bar: measure.bar, start, voice, pitch: head.pitch });
          }
        }
      }
    }
    return notes;
  }

  function selectionAt(clientX: number, clientY: number) {
    const target = measureUnderPointer(layouts, clientX, clientY, 0);
    if (!target) return null;
    const { measure } = target;
    const hit = selectionFrom(document.elementFromPoint(clientX, clientY), entryVoice);
    return hit && hit.trackId === measure.trackId && hit.bar === measure.bar ? hit
      : { trackId: measure.trackId, bar: measure.bar, start: 0, voice: entryVoice };
  }

  useEffect(() => {
    function cancel() {
      if (session.current) finish();
      if (rangePress.current) finishRange();
      if (notePress.current) finishNoteBox();
      entryPress.current = null;
      clearHover();
    }
    function onEscape(event: globalThis.KeyboardEvent) {
      if (event.key === 'Escape' && (session.current || hover.current || rangePress.current || notePress.current)) {
        event.preventDefault();
        cancel();
      }
    }
    window.addEventListener('blur', cancel);
    window.addEventListener('keydown', onEscape);
    return () => {
      window.removeEventListener('blur', cancel);
      window.removeEventListener('keydown', onEscape);
    };
  }, []);

  useEffect(() => {
    const drag = session.current;
    if (drag && (drag.score !== score || !tracks.some(track => track.id === drag.origin.trackId) || !editable || entryDuration !== null)) finish();
    entryPress.current = null;
    clearHover();
  }, [score, visibleStaffIds, editable, entryDuration, draggedDuration, entryVoice]);

  function updateEntryPreview(clientX: number, clientY: number, duration = entryDuration, replace = false) {
    if (duration === null || !editable) return null;
    const hit = document.elementFromPoint(clientX, clientY)?.closest<SVGElement>('.staff-symbol');
    const hitSelection = hit && selectionFrom(hit, entryVoice);
    const measure = (hitSelection && layouts.get(measureLayoutKey(hitSelection.trackId, hitSelection.bar)))
      || measureUnderPointer(layouts, clientX, clientY, 0)?.measure;
    if (!measure) {
      clearHover();
      return null;
    }
    const track = getTrack(score, measure.trackId);
    const point = svgPoint(measure.svg, clientX, clientY);
    const voiceLayout = measure.voices.get(entryVoice);
    const direct = hitSelection && hitSelection.trackId === track.id && hitSelection.bar === measure.bar
      && (replace || hit?.dataset.rest === 'true' || noteVoice(hitSelection) !== entryVoice) ? hitSelection.start : null;
    const snapped = direct ?? restAtX(voiceLayout, point.x);
    const upper = Math.max(20, measure.topLine - 8 * measure.stepHeight);
    const lower = Math.min(measure.svg.viewBox.baseVal.height, measure.bottomLine + 8 * measure.stepHeight);
    if ((snapped === null && (point.x < measure.noteStart || point.x > measure.noteEnd)) || point.y < upper || point.y > lower) {
      clearHover();
      return null;
    }

    const step = Math.round((measure.bottomLine - point.y) / measure.stepHeight);
    const pitch = pitchAtStaffPosition(step, score.key, track.instrument, trackClef(track));
    const pitches = [pitch];
    const destination = { trackId: track.id, bar: measure.bar, start: snapped ?? tickAtX(measure.anchors, point.x), voice: entryVoice };
    const replacingRest = selectedSlot(score, destination)?.rest === true;
    const replacing = replace || replacingRest;
    const actualDuration = replacingRest ? restReplacementDuration(score, destination, duration) : duration;
    if (hover.current && hover.current.requestedDuration === duration && hover.current.replace === replacing
      && sameEdit(hover.current.destination, hover.current.pitches, destination, pitches)) return hover.current;

    let error: string | null = null;
    try {
      (replacing ? replacePitchAt : insertPitchAt)(score, destination, actualDuration, pitch);
    } catch (failure) {
      error = failure instanceof Error ? failure.message : String(failure);
    }
    const position = track.instrument === 'drums' ? staffPositionOfPitch(pitch, score.key, track.instrument, trackClef(track)) : step;
    hover.current = {
      destination, axis: 'entry', pitches, duration: actualDuration, requestedDuration: duration, replace: replacing,
      x: voiceLayout?.rests.get(destination.start) ?? xAtTick(measure.anchors, destination.start), ys: [measure.bottomLine - position * measure.stepHeight],
      topLine: measure.topLine, bottomLine: measure.bottomLine, stepHeight: measure.stepHeight,
      label: error ? t(error) : [noteLabel(track, pitches, t), t(durationLabel(actualDuration)),
        replacingRest ? t('替换休止符') : locationLabel(destination, score.meter, t)].join(' · '),
      error,
    };
    setPreview(hover.current);
    return hover.current;
  }

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0 || session.current || rangePress.current || notePress.current) return;
    ignoreClick.current = false;
    const origin = selectionFrom(event.target, entryVoice) ?? selectionAt(event.clientX, event.clientY);
    const hitSymbol = event.target instanceof Element ? event.target.closest<SVGElement>('.staff-symbol') : null;
    const noteGlyph = hitSymbol?.dataset.rest === 'false';
    if (editable && (pickingNotes || (entryDuration === null && (event.metaKey || event.ctrlKey)))) {
      notePress.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY,
        add: event.shiftKey || event.metaKey || event.ctrlKey, origin };
      ignoreClick.current = true;
      event.preventDefault();
      event.currentTarget.focus({ preventScroll: true });
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    if (editable && origin && (event.shiftKey || (entryDuration === null && !noteGlyph))) {
      rangePress.current = { pointerId: event.pointerId, origin, x: event.clientX, y: event.clientY,
        extend: event.shiftKey, dragging: false };
      ignoreClick.current = true;
      event.preventDefault();
      (hitSymbol ?? event.currentTarget).focus({ preventScroll: true });
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    if (editable && entryDuration !== null) {
      entryPress.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
      return;
    }
    if (!editable || !(event.target instanceof Element)) return;
    const group = event.target.closest<SVGElement>('.staff-symbol');
    if (!group) return;
    const noteOrigin = selectionFrom(group, entryVoice);
    if (!noteOrigin) return;
    const note = eventAt(score, noteOrigin);
    const measure = layouts.get(measureLayoutKey(noteOrigin.trackId, noteOrigin.bar));
    const symbol = measure?.voices.get(noteVoice(noteOrigin))?.notes.get(noteOrigin.start);
    if (!note || !measure || !symbol) return;

    const rect = measure.svg.getBoundingClientRect();
    const point = svgPoint(measure.svg, event.clientX, event.clientY, rect);
    const stepInPixels = measure.stepHeight * rect.height / measure.svg.viewBox.baseVal.height;
    const pitchIndex = symbol.ys.reduce((nearest, y, index) =>
      Math.abs(y - point.y) < Math.abs(symbol.ys[nearest] - point.y) ? index : nearest, 0);
    session.current = {
      pointerId: event.pointerId, score, origin: noteOrigin, note, measure, symbol, pitchIndex,
      clientX: event.clientX, clientY: event.clientY, grabX: point.x, grabY: point.y,
      threshold: Math.max(1.5, Math.min(4, stepInPixels * .7)),
      axis: null, preview: null,
    };
    ignoreClick.current = true;
    event.preventDefault();
    group.focus({ preventScroll: true });
    onSelect(noteOrigin);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function updateDragPreview(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = session.current;
    if (!drag || drag.pointerId !== event.pointerId) return null;
    if (drag.score !== score || !tracks.some(track => track.id === drag.origin.trackId) || !editable || entryDuration !== null) {
      finish();
      return null;
    }
    const track = getTrack(score, drag.origin.trackId);
    if (!drag.axis) {
      const dx = Math.abs(event.clientX - drag.clientX);
      const dy = Math.abs(event.clientY - drag.clientY);
      if (Math.hypot(dx, dy) < drag.threshold) return null;
      drag.axis = dx >= dy ? 'time' : 'pitch';
    }

    let measure = drag.measure;
    let destination = drag.origin;
    let pitches = drag.note.pitches;
    let x = drag.symbol.x;
    let ys = drag.symbol.ys;
    if (drag.axis === 'pitch') {
      const point = svgPoint(measure.svg, event.clientX, event.clientY);
      const steps = Math.round((drag.grabY - point.y) / measure.stepHeight);
      const sourcePitch = pitches[drag.pitchIndex];
      const targetPitch = pitchAfterStaffMove(sourcePitch, steps, score.key, track.instrument);
      const displacement = track.instrument === 'drums' ? staffDistance(sourcePitch, targetPitch, score.key, track.instrument) : steps;
      pitches = pitches.map((pitch, index) => index === drag.pitchIndex ? targetPitch : pitch);
      ys = ys.map((y, index) => index === drag.pitchIndex ? y - displacement * measure.stepHeight : y);
    } else {
      const target = measureUnderPointer(layouts, event.clientX, event.clientY, drag.grabX - drag.symbol.x, track.id);
      if (!target) {
        drag.preview = null;
        setPreview(null);
        return null;
      }
      measure = target.measure;
      const rest = document.elementFromPoint(event.clientX, event.clientY)?.closest<SVGElement>('.staff-symbol[data-rest="true"]');
      const voice = noteVoice(drag.origin);
      const start = rest && rest.dataset.trackId === track.id && Number(rest.dataset.bar) === measure.bar && Number(rest.dataset.voice) === voice
        ? Number(rest.dataset.start) : tickAtX(measure.anchors, target.x);
      destination = { trackId: track.id, bar: measure.bar, start, voice };
      x = xAtTick(measure.anchors, start);
      ys = ys.map(y => y + measure.topLine - drag.measure.topLine);
    }

    if (drag.preview && sameEdit(drag.preview.destination, drag.preview.pitches, destination, pitches)) return drag.preview;
    let error: string | null = null;
    try {
      moveEvent(score, drag.origin, destination, pitches);
    } catch (failure) {
      error = failure instanceof Error ? failure.message : String(failure);
    }
    const label = error ? t(error) : (drag.axis === 'pitch'
      ? noteLabel(track, [pitches[drag.pitchIndex]], t)
      : locationLabel(destination, score.meter, t));
    drag.preview = {
      source: drag.origin, destination, axis: drag.axis, x, ys, pitches, duration: drag.note.duration,
      topLine: measure.topLine, bottomLine: measure.bottomLine, stepHeight: measure.stepHeight, label, error,
    };
    setPreview(drag.preview);
    return drag.preview;
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const picked = notePress.current;
    if (picked?.pointerId === event.pointerId) {
      setNoteBox(Math.hypot(event.clientX - picked.x, event.clientY - picked.y) > 5
        ? noteRectangle(picked.x, picked.y, event.clientX, event.clientY) : null);
      return;
    }
    const range = rangePress.current;
    if (range?.pointerId === event.pointerId) {
      if (Math.hypot(event.clientX - range.x, event.clientY - range.y) > 5) range.dragging = true;
      if (range.dragging) {
        const end = selectionAt(event.clientX, event.clientY);
        if (end) onSelectRange(range.origin, end);
      }
      return;
    }
    if (editable && entryDuration !== null) {
      const press = entryPress.current;
      if (press?.pointerId === event.pointerId && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 5) {
        ignoreClick.current = true;
      }
      updateEntryPreview(event.clientX, event.clientY);
    } else {
      updateDragPreview(event);
    }
  }

  function onPointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    const picked = notePress.current;
    if (picked?.pointerId === event.pointerId) {
      finishNoteBox();
      if (Math.hypot(event.clientX - picked.x, event.clientY - picked.y) > 5) {
        onPickNotes(notesInBox(noteRectangle(picked.x, picked.y, event.clientX, event.clientY)), picked.add ? 'add' : 'replace');
      } else {
        const note = noteAtPoint(picked.origin, event.clientX, event.clientY);
        if (note) onPickNotes([note], 'toggle');
        else if (!picked.add) onPickNotes([], 'replace');
      }
      return;
    }
    const range = rangePress.current;
    if (range?.pointerId === event.pointerId) {
      finishRange();
      if (range.dragging) {
        const end = selectionAt(event.clientX, event.clientY);
        if (end) onSelectRange(range.origin, end);
      } else onSelect(range.origin, range.extend);
      return;
    }
    const press = entryPress.current;
    if (press?.pointerId === event.pointerId) {
      if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > 5) ignoreClick.current = true;
      entryPress.current = null;
      return;
    }
    const drag = session.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const target = updateDragPreview(event);
    finish();
    if (target && !sameEdit(drag.origin, drag.note.pitches, target.destination, target.pitches)) {
      onMove(drag.origin, target.destination, target.pitches);
    }
  }

  function onPointerCancel(event: ReactPointerEvent<HTMLDivElement>) {
    if (notePress.current?.pointerId === event.pointerId) finishNoteBox();
    if (session.current?.pointerId === event.pointerId) finish();
    if (rangePress.current?.pointerId === event.pointerId) finishRange();
    if (entryPress.current?.pointerId === event.pointerId) {
      entryPress.current = null;
      ignoreClick.current = true;
      clearHover();
    }
  }

  function onPointerLeave() {
    if (entryPress.current) ignoreClick.current = true;
    clearHover();
  }

  function onClick(event: MouseEvent<HTMLDivElement>) {
    if (ignoreClick.current) {
      ignoreClick.current = false;
      return;
    }
    if (editable && entryDuration !== null && event.detail > 0) {
      const target = updateEntryPreview(event.clientX, event.clientY);
      if (target) onInsert(target.destination, target.requestedDuration ?? target.duration, target.pitches[0], target.replace);
      return;
    }
    const next = selectionFrom(event.target, entryVoice);
    if (next && pickingNotes) { onPickNotes(noteAddresses(next), 'toggle'); return; }
    if (next) onSelect(next, event.shiftKey);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const next = selectionFrom(event.target, entryVoice);
    if (next) {
      event.preventDefault();
      if (pickingNotes) onPickNotes(noteAddresses(next), 'toggle');
      else onSelect(next, event.shiftKey);
    }
  }

  function onFocus(event: FocusEvent<HTMLDivElement>) {
    if (!editable || pickingNotes || entryDuration !== null || !event.target.matches('.staff-symbol:focus-visible')) return;
    const next = selectionFrom(event.target, entryVoice);
    if (next) onSelect(next);
  }

  function onDragOver(event: DragEvent<HTMLDivElement>) {
    if (!editable || draggedDuration === null) return;
    event.preventDefault();
    const target = updateEntryPreview(event.clientX, event.clientY, draggedDuration, true);
    event.dataTransfer.dropEffect = target && !target.error ? 'copy' : 'none';
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    if (!editable || draggedDuration === null) return;
    event.preventDefault();
    const target = updateEntryPreview(event.clientX, event.clientY, draggedDuration, true);
    clearHover();
    if (target) onInsert(target.destination, target.requestedDuration ?? target.duration, target.pitches[0], true);
  }

  function onDragLeave(event: DragEvent<HTMLDivElement>) {
    if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) clearHover();
  }

  return {
    root, preview, noteBox, onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onPointerLeave,
    onLostPointerCapture: onPointerCancel, onClick, onKeyDown, onFocus, onDragOver, onDrop, onDragLeave,
  };
}
