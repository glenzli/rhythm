import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore, type RefObject } from 'react';
import { Accidental, Beam, Dot, Formatter, Renderer, Stave, StaveConnector, StaveNote, StaveTie, Stem, Voice } from 'vexflow/bravura';
import { barTicks, connectedPitches, drumKit, durations, inMeasureRange, measureVoices, NOTE_GRID, noteLabel, noteVoice, pianoHand, slots,
  staffVoices, trackClef, type MeasureRange, type Score, type Selection, type Slot, type StaffVoice, type Track } from './score';
import { notationKey, playheadAnchors, scoreTickPosition, staffPositionOfPitch, xAtTick } from './staffGeometry';
import type { PlaybackPosition } from './playback';
import { unionPedal } from './pedal';
import { measureLayoutKey, useStaffInteraction, type StaffPreview, type StaffMeasureLayout, type StaffVoiceLayout } from './useStaffInteraction';
import { usePreferences } from '../preferences';
import { noteAddressKey, type NoteAddress } from './noteEdits';
import type { PassageNoteChanges } from './passageVersions';

const WIDTH = 776;
const HEIGHT = 136;
const STAFF_SPACING = 100;
const PEDAL_SPACE = 18;

interface Props {
  score: Score;
  tracks: Track[];
  selection: Selection;
  range: MeasureRange | null;
  clock: PlaybackPosition;
  playing: boolean;
  loading: boolean;
  showPlayhead: boolean;
  zoom: number;
  editable: boolean;
  entryDuration: number | null;
  draggedDuration: number | null;
  pickingNotes: boolean;
  selectedNotes: readonly NoteAddress[];
  passageChanges?: PassageNoteChanges;
  onSelect: (selection: Selection, extend?: boolean) => void;
  onSelectRange: (anchor: Selection, end: Selection) => void;
  onPickNotes: (notes: NoteAddress[], action: 'replace' | 'add' | 'toggle') => void;
  onMove: (source: Selection, destination: Selection, pitches: number[]) => void;
  onInsert: (destination: Selection, duration: number, pitch: number, replace?: boolean) => void;
  barsPerSystem: number;
}

function NotePreview({ preview, instrument, height }: { preview: StaffPreview; instrument: Track['instrument']; height: number }) {
  const { x, duration, topLine, bottomLine, stepHeight } = preview;
  const ys = preview.ys.map(y => preview.error ? Math.max(-12, Math.min(height + 12, y)) : y);
  const high = Math.min(...ys);
  const low = Math.max(...ys);
  const stemUp = (high + low) / 2 > (topLine + bottomLine) / 2;
  const stemX = x + (stemUp ? 4.6 : -4.6);
  const stemEnd = stemUp ? high - 28 : low + 28;
  const flagDirection = stemUp ? 1 : -1;
  const flagCount = duration === 120 ? 2 : duration <= 360 ? 1 : 0;
  const spacing = stepHeight * 2;
  const ledgerLines = new Set<number>();
  for (const y of ys) {
    for (let line = topLine - spacing; line >= y; line -= spacing) ledgerLines.add(line);
    for (let line = bottomLine + spacing; line <= y; line += spacing) ledgerLines.add(line);
  }
  const labelX = Math.max(104, Math.min(WIDTH - 104, x));
  const labelY = preview.axis === 'pitch'
    ? Math.max(12, Math.min(height - 8, high - (stemUp && duration !== 1920 ? 34 : 16)))
    : topLine - 12;
  return <svg className={'staff-note-preview' + (preview.error ? ' invalid' : '')} viewBox={`0 0 ${WIDTH} ${height}`} aria-hidden="true">
    {preview.axis !== 'pitch' && <line className="staff-preview-guide" x1={x} x2={x} y1={topLine - 46} y2={bottomLine + 21}/>}
    {Array.from(ledgerLines, y => <line key={y} x1={x - 9} x2={x + 9} y1={y} y2={y} stroke="currentColor" strokeWidth="1.3"/>)}
    {duration !== 1920 && <line x1={stemX} x2={stemX}
      y1={stemUp ? low : high} y2={stemEnd} stroke="currentColor" strokeWidth="1.5"/>}
    {Array.from({ length: flagCount }, (_, index) => <path key={index}
      d={`M${stemX} ${stemEnd + index * flagDirection * 6}q0 ${4 * flagDirection} 5 ${7 * flagDirection}t1 ${9 * flagDirection}`}
      fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round"/>)}
    {ys.map((y, index) => instrument === 'drums' && drumKit[preview.pitches[index]].cymbal
      ? <path key={index} d={`M${x - 4} ${y - 3.5}l8 7m0 -7l-8 7`} fill="none" stroke="currentColor" strokeWidth="1.6"/>
      : <ellipse key={index} cx={x} cy={y} rx={duration === 1920 ? 6.5 : 5.5} ry={3.6}
        transform={duration === 1920 ? undefined : `rotate(-21 ${x} ${y})`}
        fill={duration >= 960 ? 'var(--paper)' : 'currentColor'} stroke="currentColor" strokeWidth="1.3"/>)}
    {[1440, 720, 360].includes(duration) && ys.map((y, index) => <circle key={index}
      cx={x + 10} cy={(bottomLine - y) % spacing === 0 ? y - stepHeight : y} r={1.5} fill="currentColor"/>)}
    <text className="staff-preview-label" x={labelX} y={labelY} textAnchor="middle">{preview.label}</text>
  </svg>;
}

interface SystemChanges { changed: Set<string>; removed: NoteAddress[] }
interface DrawingProps extends Pick<Props, 'score' | 'tracks'> {
  first: number;
  count: number;
  layouts: Map<string, StaffMeasureLayout>;
  changes?: SystemChanges;
}

function sameDrawing(a: DrawingProps, b: DrawingProps) {
  if (a.first !== b.first || a.count !== b.count || a.layouts !== b.layouts || a.changes !== b.changes
    || a.score.key !== b.score.key || a.score.meter !== b.score.meter || a.tracks.length !== b.tracks.length) return false;
  if (a.score.tempoChanges !== b.score.tempoChanges) {
    const capacity = barTicks(a.score.meter);
    const includes = ({ tick }: { tick: number }) => tick >= a.first * capacity && tick < (a.first + a.count) * capacity;
    const before = a.score.tempoChanges?.filter(includes) ?? [];
    const after = b.score.tempoChanges?.filter(includes) ?? [];
    if (before.length !== after.length || before.some((mark, index) =>
      mark.tick !== after[index].tick || mark.bpm !== after[index].bpm)) return false;
  }
  return a.tracks.every((track, row) => {
    const next = b.tracks[row];
    if (track === next) return true;
    if (track.id !== next.id || track.instrument !== next.instrument || trackClef(track) !== trackClef(next)
      || pianoHand(track) !== pianoHand(next) || track.pedal !== next.pedal) return false;
    const end = a.first + a.count;
    for (let bar = a.first; bar < end; bar++) {
      if (track.measures[bar] !== next.measures[bar]) return false;
    }
    if (track.measures[end] !== next.measures[end]) {
      const outgoing = track.measures[end]?.filter(note => note.start === 0 && note.tieFromPrevious) ?? [];
      const updated = next.measures[end]?.filter(note => note.start === 0 && note.tieFromPrevious) ?? [];
      if (outgoing.length !== updated.length || outgoing.some((note, index) => note !== updated[index])) return false;
      if (outgoing.length && measureVoices(track.measures[end]).length !== measureVoices(next.measures[end]).length) return false;
    }
    if (track.measures[a.first].some(note => note.start === 0 && note.tieFromPrevious)
      && track.measures[a.first - 1] !== next.measures[a.first - 1]) return false;
    return true;
  });
}

function systemPedal(tracks: Track[], first: number, count: number, capacity: number) {
  return unionPedal(tracks.flatMap(track => track.pedal?.filter(span =>
    span.start < (first + count) * capacity && span.end > first * capacity) ?? []));
}

interface SystemProps extends DrawingProps, Pick<Props, 'range' | 'editable' | 'entryDuration' | 'pickingNotes'> {
  selection: Selection | null;
  pickedKeys?: ReadonlySet<string>;
  dragSource: Selection | null;
  preview: StaffPreview | null;
  soundingTick: number | null;
  forceVisible: boolean;
}

// The engraving has its own memo boundary. A new track array or a move of the
// playhead should not replace SVG for bars whose note data stayed the same.
const StaffDrawing = memo(function StaffDrawing({ score, tracks, first, count, layouts, changes, root }: DrawingProps & { root: RefObject<HTMLDivElement | null> }) {
  const { t } = usePreferences();
  const capacity = barTicks(score.meter);
  const [upperTrack, lowerTrack] = tracks;
  const pedals = systemPedal(tracks, first, count, capacity);
  const height = HEIGHT + (lowerTrack ? STAFF_SPACING : 0) + (pedals.length ? PEDAL_SPACE : 0);
  useEffect(() => {
    if (!root.current) return;
    const container = root.current;
    container.replaceChildren();
    const renderer = new Renderer(container, Renderer.Backends.SVG);
    renderer.resize(WIDTH, height);
    const context = renderer.getContext();
    context.setFillStyle('var(--score-ink)').setStrokeStyle('var(--score-ink)').setBackgroundFillStyle('var(--paper)');
    const svg = container.querySelector('svg');
    if (!svg) return;
    svg.setAttribute('viewBox', `0 0 ${WIDTH} ${height}`);
    svg.setAttribute('aria-label', t('第 {start} 至 {end} 小节', { start: first + 1, end: first + count }));
    svg.style.width = '100%';
    svg.style.height = 'auto';
    const [numBeats, beatValue] = score.meter.split('/').map(Number);
    const rows = lowerTrack ? [upperTrack, lowerTrack] : [upperTrack];
    let x = lowerTrack ? 24 : 6;
    const area = WIDTH - x - 6;
    const leading = 45;
    const normalWidth = (area - leading) / count;
    const backgrounds: SVGRectElement[] = [];
    const renderedMeasures = new Map<string, StaffMeasureLayout>();
    const lastNotes = new Map<string, { bar: number; slot: Slot; symbol: StaveNote }>();
    const ties: StaveTie[] = [];
    function queueTie(tie: StaveTie, track: Track, voice: StaffVoice, from: number, to: number) {
      const polyphonic = measureVoices(track.measures[from]).length > 1 || measureVoices(track.measures[to]).length > 1;
      // Keep the arc out of the space shared by the two voices.
      if (voice === 2) tie.setDirection(Stem.UP);
      else if (polyphonic) tie.setDirection(Stem.DOWN);
      ties.push(tie);
    }
    for (let index = 0; index < count; index++) {
      const bar = first + index;
      const width = normalWidth + (index === 0 ? leading : 0);
      const staves = rows.map((track, row) => {
        const clef = trackClef(track);
        const stave = new Stave(x, 24 + row * STAFF_SPACING, width);
        if (index === 0) {
          stave.addClef(clef);
          if (clef !== 'percussion') stave.addKeySignature(score.key);
          if (first === 0) stave.addTimeSignature(score.meter);
        }
        return stave;
      });
      Stave.formatBegModifiers(staves);
      const measures = rows.map((track, row) => {
        const clef = trackClef(track);
        const stave = staves[row];
        const background = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
        background.setAttribute('x', String(x + 1));
        background.setAttribute('y', String(18 + row * STAFF_SPACING));
        background.setAttribute('width', String(width - 2));
        background.setAttribute('height', String(lowerTrack ? STAFF_SPACING : 107));
        background.setAttribute('rx', '3');
        background.setAttribute('class', 'bar-area');
        background.setAttribute('stroke', 'none');
        background.dataset.bar = String(bar);
        background.dataset.trackId = track.id;
        backgrounds.push(background);
        stave.setContext(context).draw();
        const events = track.measures[bar];
        const numbers = measureVoices(events);
        const polyphonic = numbers.length > 1 && events.some(event => noteVoice(event) === 1);
        const visible = numbers.length > 1 && !polyphonic ? [2] as const : numbers;
        const layers = visible.map(number => {
          const contents = slots(events, capacity, number);
          const restKey = clef === 'bass'
            ? polyphonic ? (number === 1 ? 'f/3' : 'b/2') : 'd/3'
            : polyphonic ? (number === 1 ? 'd/5' : 'g/4') : 'b/4';
          const symbols = contents.map(slot => {
            const descriptor = durations.find(value => value.ticks === slot.duration)!;
            const duration = descriptor.notation + (slot.rest ? 'r' : '');
            const note = new StaveNote({
              clef,
              keys: slot.rest ? [restKey] : slot.pitches.map(pitch => notationKey(pitch, score.key, track.instrument)),
              duration,
              autoStem: !polyphonic,
              stemDirection: polyphonic ? (number === 1 ? Stem.UP : Stem.DOWN) : undefined,
            });
            if (descriptor.notation.includes('d')) Dot.buildAndAttach([note], { all: true });
            return note;
          });
          const voice = new Voice({ numBeats, beatValue }).setStave(stave).addTickables(symbols);
          const beams = Beam.generateBeams(symbols, { maintainStemDirections: polyphonic });
          return { number, contents, symbols, voice, beams };
        });
        const voices = layers.map(layer => layer.voice);
        if (clef !== 'percussion') Accidental.applyAccidentals(voices, score.key);
        return { track, row, stave, layers, voices, polyphonic };
      });
      // Join each hand's modifiers separately, then format the voices on one timeline.
      const formatter = new Formatter();
      measures.forEach(({ voices }) => formatter.joinVoices(voices));
      formatter.formatToStave(measures.flatMap(({ voices }) => voices), staves[0]);
      if (staves.length === 2) {
        const connector = new StaveConnector(staves[0], staves[1]);
        if (index === 0) {
          connector.setType('brace').setContext(context).draw();
          connector.setType('singleLeft').setContext(context).draw();
        }
        connector.setType('singleRight').setContext(context).draw();
      }
      const measureLabel = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      measureLabel.textContent = String(bar + 1);
      measureLabel.setAttribute('x', String(x + (index === 0 ? 4 : 7)));
      measureLabel.setAttribute('y', '18');
      measureLabel.setAttribute('class', 'bar-number');
      measureLabel.setAttribute('stroke', 'none');
      svg.append(measureLabel);
      const geometries: StaffMeasureLayout[] = [];
      const positions = new Map<number, number[]>();
      for (const { track, row, stave, layers, polyphonic } of measures) {
        const geometry: StaffMeasureLayout = {
          trackId: track.id, bar, svg, left: x, right: x + width,
          noteStart: stave.getNoteStartX(), noteEnd: stave.getNoteEndX(),
          topLine: stave.getYForLine(0), bottomLine: stave.getYForLine(4),
          stepHeight: stave.getSpacingBetweenLines() / 2, anchors: [], playheadAnchors: [], voices: new Map(),
        };
        const hand = pianoHand(track);
        for (const { number, contents, symbols, voice, beams } of layers) {
          voice.draw(context, stave);
          beams.forEach(beam => beam.setContext(context).draw());
          const voiceKey = track.id + ':' + number;
          const layout: StaffVoiceLayout = { notes: new Map(), rests: new Map() };
          geometry.voices.set(number, layout);
          symbols.forEach((symbol, i) => {
            const group = symbol.getSVGElement();
            const slot = contents[i];
            const headX = (symbol.getNoteHeadBeginX() + symbol.getNoteHeadEndX()) / 2;
            const ys = symbol.getYs();
            const xs = positions.get(slot.start) ?? [];
            xs.push(headX);
            positions.set(slot.start, xs);
            let changed = false;
            if (slot.rest) layout.rests.set(slot.start, headX);
            else {
              const heads = slot.pitches.map((pitch, i) => {
                const head = symbol.noteHeads[i];
                return { pitch, x: head ? head.getAbsoluteX() + head.getWidth() / 2 : headX, y: ys[i] };
              });
              layout.notes.set(slot.start, { x: headX, ys: ys.slice(), heads });
              if (group) for (const head of heads) {
                const key = noteAddressKey({ trackId: track.id, bar, start: slot.start, voice: number, pitch: head.pitch });
                const marked = changes?.changed.has(key);
                changed ||= !!marked;
                const marker = document.createElementNS('http://www.w3.org/2000/svg', 'ellipse');
                marker.setAttribute('class', 'staff-note-pick-marker' + (marked ? ' passage-changed' : ''));
                marker.setAttribute('aria-hidden', 'true');
                marker.setAttribute('data-note-key', key);
                marker.setAttribute('cx', String(head.x));
                marker.setAttribute('cy', String(head.y));
                marker.setAttribute('rx', '8');
                marker.setAttribute('ry', '5.5');
                group.append(marker);
              }
              if (slot.tieFromPrevious) {
                const drawn = lastNotes.get(voiceKey);
                const previousBar = drawn?.bar ?? bar - 1;
                const previous = drawn?.slot ?? track.measures[previousBar]?.filter(note => noteVoice(note) === number).at(-1);
                const pitches = connectedPitches(previous, slot, (bar - previousBar) * capacity);
                if (pitches.length && previous) queueTie(new StaveTie({
                  firstNote: drawn?.symbol, lastNote: symbol,
                  firstIndexes: pitches.map(pitch => previous.pitches.indexOf(pitch)),
                  lastIndexes: pitches.map(pitch => slot.pitches.indexOf(pitch)),
                }), track, number, previousBar, bar);
              }
              lastNotes.set(voiceKey, { bar, slot, symbol });
            }
            group?.setAttribute('data-track-id', track.id);
            group?.setAttribute('data-bar', String(bar));
            group?.setAttribute('data-start', String(slot.start));
            group?.setAttribute('data-voice', String(number));
            group?.setAttribute('data-duration', String(slot.duration));
            group?.setAttribute('data-rest', String(slot.rest));
            group?.setAttribute('class', (group.getAttribute('class') || '') + ' staff-symbol');
            group?.setAttribute('role', 'button');
            group?.setAttribute('tabindex', '0');
            const description = [hand ? t(hand) : undefined, t('第 {n} 小节', { n: bar + 1 }),
              polyphonic || number === 2 ? t('声部 {n}', { n: number }) : undefined,
              noteLabel(track, slot.pitches, t), t(durations.find(value => value.ticks === slot.duration)?.label ?? '时值'),
              slot.tieFromPrevious?.length ? t('延音延续') : undefined, changed ? t('候选音符改动') : undefined];
            group?.setAttribute('aria-label', description.filter(Boolean).join(t('，')));
            // Compact hit targets keep simultaneous notes independently selectable.
            if (group) {
              const top = polyphonic ? ys.map(y => y - 7) : [27 + row * STAFF_SPACING];
              for (const y of top) {
                const target = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
                target.setAttribute('x', String(headX - 10));
                target.setAttribute('y', String(y));
                target.setAttribute('width', '20');
                target.setAttribute('height', polyphonic ? '14' : '94');
                target.setAttribute('fill', 'transparent');
                target.setAttribute('stroke', 'none');
                target.setAttribute('class', 'symbol-hit');
                group.insertBefore(target, group.firstChild);
              }
            }
          });
        }
        geometries.push(geometry);
      }
      const anchors = Array.from(positions, ([tick, xs]) => ({ tick, x: xs.reduce((sum, value) => sum + value, 0) / xs.length }))
        .sort((a, b) => a.tick - b.tick);
      anchors.push({ tick: capacity, x: Math.max(staves[0].getNoteEndX(), anchors[anchors.length - 1].x + 1) });
      const cursorAnchors = playheadAnchors(anchors, geometries.flatMap(geometry => [...geometry.voices.values()]),
        staves[0].getNoteStartX(), staves[0].getNoteEndX());
      let nextTempoX = x + 38;
      for (const mark of score.tempoChanges ?? []) {
        if (mark.tick < bar * capacity || mark.tick >= (bar + 1) * capacity) continue;
        const markX = Math.max(nextTempoX, Math.min(x + width - 45, xAtTick(cursorAnchors, mark.tick % capacity)));
        if (markX > x + width - 38) continue;
        const label = document.createElementNS('http://www.w3.org/2000/svg', 'text');
        label.textContent = '♩ = ' + mark.bpm;
        label.setAttribute('x', String(markX));
        label.setAttribute('y', '18');
        label.setAttribute('class', 'staff-tempo');
        label.setAttribute('data-tempo-bpm', String(mark.bpm));
        svg.append(label);
        nextTempoX = markX + 48;
      }
      for (const geometry of geometries) {
        geometry.anchors = anchors;
        geometry.playheadAnchors = cursorAnchors;
        const key = measureLayoutKey(geometry.trackId, bar);
        renderedMeasures.set(key, geometry);
        layouts.set(key, geometry);
      }
      x += width;
    }
    const nextBar = first + count;
    for (const track of rows) {
      for (const number of staffVoices) {
        const previous = lastNotes.get(track.id + ':' + number);
        if (!previous) continue;
        const following = track.measures[nextBar]?.find(note => noteVoice(note) === number);
        const pitches = connectedPitches(previous.slot, following, (nextBar - previous.bar) * capacity);
        if (pitches.length) queueTie(new StaveTie({ firstNote: previous.symbol,
          firstIndexes: pitches.map(pitch => previous.slot.pitches.indexOf(pitch)) }), track, number, previous.bar, nextBar);
      }
    }
    for (const tie of ties) {
      const group = context.openGroup();
      group.classList.add('rhythm-tie');
      group.setAttribute('aria-hidden', 'true');
      group.setAttribute('pointer-events', 'none');
      tie.setContext(context).draw();
      context.closeGroup();
    }
    const systemStart = first * capacity;
    const systemEnd = (first + count) * capacity;
    const pedalTrack = lowerTrack ?? upperTrack;
    const ns = 'http://www.w3.org/2000/svg';
    for (const note of changes?.removed ?? []) {
      const geometry = renderedMeasures.get(measureLayoutKey(note.trackId, note.bar));
      const track = rows.find(track => track.id === note.trackId);
      if (!geometry || !track) continue;
      const coincident = geometry.voices.get(note.voice)?.notes.get(note.start);
      const x = Math.max(geometry.left + 9, coincident ? coincident.x - 11 : xAtTick(geometry.playheadAnchors, note.start));
      const step = staffPositionOfPitch(note.pitch, score.key, track.instrument, trackClef(track));
      const y = Math.max(8, Math.min(height - 8, geometry.bottomLine - step * geometry.stepHeight));
      const ghost = document.createElementNS(ns, 'path');
      ghost.setAttribute('class', 'staff-passage-removed');
      ghost.setAttribute('data-note-key', noteAddressKey(note));
      ghost.setAttribute('transform', `translate(${x} ${y})`);
      ghost.setAttribute('d', 'M-5.5 0a5.5 3.5 0 1 0 11 0a5.5 3.5 0 1 0-11 0M-5 4 5-4');
      ghost.setAttribute('role', 'img');
      ghost.setAttribute('aria-label', t('原谱音符 {note}，当前候选已移除', { note: noteLabel(track, [note.pitch], t) }));
      svg.append(ghost);
    }
    const pedalY = height - 9;
    for (const span of pedals) {
      const start = Math.max(span.start, systemStart);
      const end = Math.min(span.end, systemEnd);
      const lastBar = Math.ceil(end / capacity) - 1;
      const leading = renderedMeasures.get(measureLayoutKey(pedalTrack.id, Math.floor(start / capacity)))!;
      const trailing = renderedMeasures.get(measureLayoutKey(pedalTrack.id, lastBar))!;
      const x1 = xAtTick(leading.playheadAnchors, start % capacity);
      const x2 = xAtTick(trailing.playheadAnchors, end - lastBar * capacity);
      const group = document.createElementNS(ns, 'g');
      group.setAttribute('class', 'staff-pedal');
      group.setAttribute('role', 'img');
      group.setAttribute('aria-label', t('延音踏板'));
      group.dataset.pedalStart = String(span.start);
      let baselineStart = x1;
      if (span.start >= systemStart) {
        const label = document.createElementNS(ns, 'text');
        label.textContent = 'Ped.';
        label.setAttribute('x', String(x1));
        label.setAttribute('y', String(pedalY + 1));
        group.append(label);
        baselineStart += 24;
      }
      if (span.end <= systemEnd || x2 > baselineStart) {
        const path = document.createElementNS(ns, 'path');
        path.setAttribute('d', `M ${Math.min(x2, baselineStart)} ${pedalY} H ${x2}${span.end <= systemEnd ? ' v -5' : ''}`);
        group.append(path);
      }
      svg.append(group);
    }
    for (const background of backgrounds.reverse()) svg.insertBefore(background, svg.firstChild);
    return () => {
      for (const [bar, geometry] of renderedMeasures) {
        if (layouts.get(bar) === geometry) layouts.delete(bar);
      }
    };
  }, [score.key, score.meter, score.tempoChanges, upperTrack, lowerTrack, height, first, count, capacity, layouts, changes, root, t]);

  return <div className="staff-render" ref={root}/>;
}, sameDrawing);

const StaffSystem = memo(function StaffSystem({ selection, range, pickingNotes, pickedKeys, soundingTick, editable,
  entryDuration, preview, dragSource, forceVisible, ...drawing }: SystemProps) {
  const { t } = usePreferences();
  const root = useRef<HTMLDivElement>(null);
  const shell = useRef<HTMLDivElement>(null);
  const [visited, setVisited] = useState(false);
  const shown = visited || forceVisible || !!selection;
  const { score, tracks, first, count, changes } = drawing;
  const [upperTrack, lowerTrack] = tracks;
  const capacity = barTicks(score.meter);
  const height = HEIGHT + (lowerTrack ? STAFF_SPACING : 0) + (systemPedal(tracks, first, count, capacity).length ? PEDAL_SPACE : 0);

  useEffect(() => {
    if (visited || !shell.current) return;
    if (shown || typeof IntersectionObserver === 'undefined') { setVisited(true); return; }
    const viewport = shell.current.closest('.score-scroll');
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setVisited(true);
    }, { root: viewport, rootMargin: '240px 0px' });
    observer.observe(shell.current);
    return () => observer.disconnect();
  }, [shown, visited]);

  useEffect(() => {
    const container = root.current;
    if (!container) return;
    for (const element of container.querySelectorAll<SVGElement>('[data-bar]')) {
      const bar = Number(element.dataset.bar);
      const start = Number(element.dataset.start);
      const voice = Number(element.dataset.voice);
      const selected = selection?.trackId === element.dataset.trackId && selection?.bar === bar;
      const inRange = !!range && inMeasureRange(range, element.dataset.trackId ?? '', bar);
      element.classList.toggle('bar-selected', !pickingNotes && (range ? inRange : selected) && element.classList.contains('bar-area'));
      element.classList.toggle('symbol-selected', !pickingNotes && (range ? inRange && element.classList.contains('staff-symbol')
        : selected && !!selection && selection.start === start && noteVoice(selection) === voice));
      element.classList.toggle('symbol-drag-origin', !!dragSource && dragSource.trackId === element.dataset.trackId
        && dragSource.bar === bar && dragSource.start === start && noteVoice(dragSource) === voice);
      if (element.classList.contains('staff-symbol')) {
        if (pickingNotes && element.dataset.rest === 'false') element.setAttribute('aria-description', t('点击加选或取消，拖框圈选音符'));
        else if (editable && entryDuration !== null) element.setAttribute('aria-description', t('点击谱面写入当前时值的音符'));
        else if (editable && element.dataset.rest === 'false') element.setAttribute('aria-description', t('R 转为休止符，上下拖动调整音高，左右拖动调整拍位，Shift 点击扩展选区'));
        else if (editable) element.setAttribute('aria-description', t('R 转为同时值音符，也可拖入音符替换休止符，拖动空白处选择小节'));
        else element.removeAttribute('aria-description');
      }
    }
    for (const marker of container.querySelectorAll<SVGElement>('.staff-note-pick-marker')) {
      marker.classList.toggle('picked', !!pickedKeys?.has(marker.dataset.noteKey!));
    }
  }, [shown, selection, range, score.key, score.meter, score.tempoChanges, upperTrack, lowerTrack, capacity, first, count,
    dragSource, editable, entryDuration, pickingNotes, pickedKeys, changes, t]);

  useEffect(() => {
    const container = root.current;
    if (!container) return;
    const playingBar = soundingTick === null ? -1 : Math.floor(soundingTick / capacity);
    const tick = soundingTick === null ? -1 : soundingTick - playingBar * capacity;
    for (const element of container.querySelectorAll<SVGElement>('[data-bar]')) {
      const playing = Number(element.dataset.bar) === playingBar;
      const start = Number(element.dataset.start);
      const notePlaying = playing && tick >= start && tick < start + Number(element.dataset.duration);
      element.classList.toggle('bar-playing', playing && element.classList.contains('bar-area'));
      element.classList.toggle('symbol-playing', notePlaying);
    }
  }, [shown, soundingTick, score.key, score.meter, score.tempoChanges, upperTrack, lowerTrack, capacity, first, count, changes, t]);

  return <div className="staff-system" style={{ aspectRatio: WIDTH + ' / ' + height }} ref={shell}>
    {shown && <StaffDrawing {...drawing} root={root}/>}
    {preview && <NotePreview preview={preview} instrument={upperTrack.instrument} height={height}/>}
  </div>;
}, (a, b) => sameDrawing(a, b) && a.selection === b.selection && a.range === b.range && a.dragSource === b.dragSource
  && a.soundingTick === b.soundingTick && a.preview === b.preview && a.editable === b.editable && a.entryDuration === b.entryDuration
  && a.forceVisible === b.forceVisible && a.pickingNotes === b.pickingNotes && a.pickedKeys === b.pickedKeys);

interface Playhead { group: SVGGElement; line: SVGLineElement; system?: number }

function createPlayhead(): Playhead {
  const ns = 'http://www.w3.org/2000/svg';
  const group = document.createElementNS(ns, 'g');
  group.setAttribute('class', 'staff-playhead');
  group.setAttribute('aria-hidden', 'true');
  const line = document.createElementNS(ns, 'line');
  line.setAttribute('x1', '0');
  line.setAttribute('x2', '0');
  line.setAttribute('y1', '0');
  const cap = document.createElementNS(ns, 'path');
  cap.setAttribute('d', 'M-4 -7H4L0 0Z');
  group.append(line, cap);
  return { group, line };
}

function followPlayhead(svg: SVGSVGElement, x: number, followSystem: boolean, followHorizontal: boolean) {
  if (!followSystem && !followHorizontal) return;
  const scroll = svg.closest<HTMLElement>('.score-scroll');
  if (!scroll) return;
  const overflow = scroll.scrollWidth - scroll.clientWidth;
  if (!followSystem && overflow <= 1) return;
  const viewport = scroll.getBoundingClientRect();
  const staff = svg.getBoundingClientRect();
  const margin = 16;
  let top = scroll.scrollTop;
  let left = scroll.scrollLeft;
  if (followSystem && (staff.top < viewport.top + margin || staff.bottom > viewport.bottom - margin)) {
    top = Math.max(0, Math.min(scroll.scrollHeight - scroll.clientHeight,
      top + staff.top - viewport.top - margin));
  }
  if (overflow > 1) {
    const cursorX = staff.left + staff.width * x / svg.viewBox.baseVal.width;
    const right = viewport.left + scroll.clientWidth;
    if (cursorX < viewport.left + margin || cursorX > right - margin) {
      left = Math.max(0, Math.min(overflow, left + cursorX - viewport.left - scroll.clientWidth / 2));
    }
  }
  if (Math.abs(top - scroll.scrollTop) <= 1 && Math.abs(left - scroll.scrollLeft) <= 1) return;
  // At high zoom, follow both axes together so a horizontal correction cannot
  // cancel an in-flight vertical scroll.
  const behavior = overflow <= 1 && !window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'auto';
  scroll.scrollTo({ top, left, behavior });
}

export default function Staff(props: Props) {
  const { t } = usePreferences();
  const layouts = useRef(new Map<string, StaffMeasureLayout>());
  const playhead = useRef<Playhead | null>(null);
  const wasPlaying = useRef(false);
  const { root, preview, noteBox, ...pointerHandlers } = useStaffInteraction({ ...props, layouts: layouts.current });
  const capacity = barTicks(props.score.meter);
  const { clock, playing, loading, showPlayhead, zoom, tracks, barsPerSystem, passageChanges } = props;
  const changesBySystem = useMemo(() => {
    const systems = new Map<number, SystemChanges>();
    if (!passageChanges) return systems;
    const visible = new Set(tracks.map(track => track.id));
    for (const kind of ['changed', 'removed'] as const) {
      for (const note of passageChanges[kind]) {
        if (!visible.has(note.trackId)) continue;
        const index = Math.floor(note.bar / barsPerSystem);
        const marks = systems.get(index) ?? { changed: new Set<string>(), removed: [] };
        if (kind === 'changed') marks.changed.add(noteAddressKey(note));
        else marks.removed.push(note);
        systems.set(index, marks);
      }
    }
    return systems;
  }, [passageChanges, barsPerSystem, tracks]);
  const picksBySystem = useMemo(() => {
    const systems = new Map<number, Set<string>>();
    for (const note of props.selectedNotes) {
      const index = Math.floor(note.bar / barsPerSystem);
      const keys = systems.get(index) ?? new Set<string>();
      keys.add(noteAddressKey(note));
      systems.set(index, keys);
    }
    return systems;
  }, [props.selectedNotes, barsPerSystem]);
  const highlightTick = useSyncExternalStore(clock.subscribe, () =>
    playing ? Math.floor((clock.position() + 1e-7) / NOTE_GRID) * NOTE_GRID : null);
  const playingBar = highlightTick === null ? -1 : Math.floor(highlightTick / capacity);
  const cursorSystem = useSyncExternalStore(clock.subscribe, () => {
    const tick = clock.position();
    if (!showPlayhead || (!playing && !loading && !passageChanges && tick === 0)) return -1;
    return Math.floor(scoreTickPosition(tick, capacity, tracks[0].measures.length).bar / barsPerSystem);
  });

  useEffect(() => {
    function updateCursor() {
      const position = clock.position();
      if (!showPlayhead || (!playing && !loading && !passageChanges && position === 0)) {
        playhead.current?.group.remove();
        wasPlaying.current = false;
        return;
      }
      const { bar, tick } = scoreTickPosition(position, capacity, tracks[0].measures.length);
      const upper = layouts.current.get(measureLayoutKey(tracks[0].id, bar));
      if (!upper) return;
      const lower = tracks[1] && layouts.current.get(measureLayoutKey(tracks[1].id, bar));
      const x = xAtTick(upper.playheadAnchors, tick);
      const top = Math.max(14, upper.topLine - 12);
      const bottom = Math.min(upper.svg.viewBox.baseVal.height - 4, (lower?.bottomLine ?? upper.bottomLine) + 12);
      const cursor = playhead.current ??= createPlayhead();
      const system = Math.floor(bar / barsPerSystem);
      followPlayhead(upper.svg, x, cursor.system !== system || (playing && !wasPlaying.current), zoom > 100);
      if (cursor.group.parentNode !== upper.svg) upper.svg.append(cursor.group);
      cursor.system = system;
      cursor.group.setAttribute('transform', `translate(${x} ${top})`);
      cursor.group.classList.toggle('paused', !playing);
      cursor.line.setAttribute('y2', String(bottom - top));
      wasPlaying.current = playing;
    }
    updateCursor();
    return clock.subscribe(updateCursor);
  }, [clock, cursorSystem, playing, loading, showPlayhead, tracks, props.score.key, props.score.meter, props.score.tempoChanges,
    barsPerSystem, capacity, zoom, passageChanges, t]);

  useEffect(() => () => { playhead.current?.group.remove(); }, []);

  const entering = props.editable && props.entryDuration !== null;
  const dragging = preview && preview.axis !== 'entry';
  return <div className={'systems' + (props.editable ? ' staff-editable' : '') + (entering ? ' staff-entering' : '')
    + (dragging ? ' staff-dragging' : '') + (props.pickingNotes ? ' staff-picking-notes' : '')}
    ref={root} tabIndex={-1} {...pointerHandlers} onDragStart={event => event.preventDefault()}>
    {noteBox && <div className="staff-note-box" style={noteBox} aria-hidden="true"/>}
    {Array.from({ length: Math.ceil(props.tracks[0].measures.length / props.barsPerSystem) }, (_, index) => {
      const first = index * props.barsPerSystem;
      const count = Math.min(props.barsPerSystem, props.tracks[0].measures.length - first);
      const end = first + count;
      const within = (bar: number) => first <= bar && bar < end;
      const range = props.range && props.range.startBar < end && props.range.endBar >= first ? props.range : null;
      return <StaffSystem key={first} score={props.score} tracks={props.tracks} changes={changesBySystem.get(index)}
        selection={!passageChanges && within(props.selection.bar) ? props.selection : null}
        range={range} editable={props.editable} entryDuration={props.entryDuration} pickingNotes={props.pickingNotes} pickedKeys={picksBySystem.get(index)}
        soundingTick={within(playingBar) ? highlightTick : null} layouts={layouts.current} forceVisible={index === cursorSystem}
        dragSource={preview?.source && within(preview.source.bar) ? preview.source : null}
        preview={preview && within(preview.destination.bar) ? preview : null} first={first} count={count}/>;
    })}
  </div>;
}
