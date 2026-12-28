import { memo, useEffect, useRef, type RefObject } from 'react';
import { Accidental, Beam, Dot, Formatter, Renderer, Stave, StaveConnector, StaveNote, Voice } from 'vexflow/bravura';
import { barTicks, durations, inMeasureRange, NOTE_GRID, noteLabel, pianoHand, slots, trackClef, type MeasureRange, type Score, type Selection, type Track } from './score';
import { notationKey, playheadAnchors, scoreTickPosition, xAtTick } from './staffGeometry';
import { measureLayoutKey, useStaffInteraction, type StaffPreview, type StaffMeasureLayout } from './useStaffInteraction';
import { usePreferences } from '../preferences';

const WIDTH = 776;
const HEIGHT = 136;
const STAFF_SPACING = 100;

interface Props {
  score: Score;
  tracks: Track[];
  selection: Selection;
  range: MeasureRange | null;
  soundingTick: number | null;
  playheadTick: number | null;
  editable: boolean;
  entryDuration: number | null;
  draggedDuration: number | null;
  onSelect: (selection: Selection, extend?: boolean) => void;
  onSelectRange: (anchor: Selection, end: Selection) => void;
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
    {ys.map((y, index) => instrument === 'drums' && preview.pitches[index] >= 42
      ? <path key={index} d={`M${x - 4} ${y - 3.5}l8 7m0 -7l-8 7`} fill="none" stroke="currentColor" strokeWidth="1.6"/>
      : <ellipse key={index} cx={x} cy={y} rx={duration === 1920 ? 6.5 : 5.5} ry={3.6}
        transform={duration === 1920 ? undefined : `rotate(-21 ${x} ${y})`}
        fill={duration >= 960 ? 'var(--paper)' : 'currentColor'} stroke="currentColor" strokeWidth="1.3"/>)}
    {[1440, 720, 360].includes(duration) && ys.map((y, index) => <circle key={index}
      cx={x + 10} cy={(bottomLine - y) % spacing === 0 ? y - stepHeight : y} r={1.5} fill="currentColor"/>)}
    <text className="staff-preview-label" x={labelX} y={labelY} textAnchor="middle">{preview.label}</text>
  </svg>;
}

interface DrawingProps extends Pick<Props, 'score' | 'tracks'> {
  first: number;
  count: number;
  layouts: Map<string, StaffMeasureLayout>;
}

function sameDrawing(a: DrawingProps, b: DrawingProps) {
  if (a.first !== b.first || a.count !== b.count || a.layouts !== b.layouts
    || a.score.key !== b.score.key || a.score.meter !== b.score.meter || a.tracks.length !== b.tracks.length) return false;
  return a.tracks.every((track, row) => {
    const next = b.tracks[row];
    if (track === next) return true;
    if (track.id !== next.id || track.instrument !== next.instrument || trackClef(track) !== trackClef(next)
      || pianoHand(track) !== pianoHand(next)) return false;
    for (let bar = a.first; bar < a.first + a.count; bar++) {
      if (track.measures[bar] !== next.measures[bar]) return false;
    }
    return true;
  });
}

interface SystemProps extends DrawingProps, Pick<Props, 'range' | 'soundingTick' | 'editable' | 'entryDuration'> {
  selection: Selection | null;
  dragSource: Selection | null;
  preview: StaffPreview | null;
}

// The engraving has its own memo boundary. A new track array or a move of the
// playhead should not replace SVG for bars whose note data stayed the same.
const StaffDrawing = memo(function StaffDrawing({ score, tracks, first, count, layouts, root }: DrawingProps & { root: RefObject<HTMLDivElement | null> }) {
  const { t } = usePreferences();
  const capacity = barTicks(score.meter);
  const [upperTrack, lowerTrack] = tracks;
  const height = HEIGHT + (lowerTrack ? STAFF_SPACING : 0);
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
      const staffVoices = rows.map((track, row) => {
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
        const contents = slots(track.measures[bar], capacity);
        const symbols = contents.map(slot => {
          const descriptor = durations.find(value => value.ticks === slot.duration)!;
          const duration = descriptor.notation + (slot.rest ? 'r' : '');
          const note = new StaveNote({
            clef,
            keys: slot.rest ? [clef === 'bass' ? 'd/3' : 'b/4'] : slot.pitches.map(pitch => notationKey(pitch, score.key, track.instrument)),
            duration,
            autoStem: true,
          });
          if (descriptor.notation.includes('d')) Dot.buildAndAttach([note], { all: true });
          return note;
        });
        const voice = new Voice({ numBeats, beatValue }).setStave(stave).addTickables(symbols);
        if (clef !== 'percussion') Accidental.applyAccidentals([voice], score.key);
        return { track, row, stave, contents, symbols, voice, beams: Beam.generateBeams(symbols) };
      });
      // Join each hand's modifiers separately, then format the voices on one timeline.
      const formatter = new Formatter();
      staffVoices.forEach(({ voice }) => formatter.joinVoices([voice]));
      formatter.formatToStave(staffVoices.map(({ voice }) => voice), staves[0]);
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
      for (const { track, row, stave, contents, symbols, voice, beams } of staffVoices) {
        voice.draw(context, stave);
        beams.forEach(beam => beam.setContext(context).draw());
        const geometry: StaffMeasureLayout = {
          trackId: track.id, bar, svg, left: x, right: x + width,
          noteStart: stave.getNoteStartX(), noteEnd: stave.getNoteEndX(),
          topLine: stave.getYForLine(0), bottomLine: stave.getYForLine(4),
          stepHeight: stave.getSpacingBetweenLines() / 2, anchors: [], playheadAnchors: [], notes: new Map(), rests: new Map(),
        };
        const hand = pianoHand(track);
        symbols.forEach((symbol, i) => {
          const group = symbol.getSVGElement();
          const slot = contents[i];
          const headX = (symbol.getNoteHeadBeginX() + symbol.getNoteHeadEndX()) / 2;
          const xs = positions.get(slot.start) ?? [];
          xs.push(headX);
          positions.set(slot.start, xs);
          if (slot.rest) geometry.rests.set(slot.start, headX);
          else geometry.notes.set(slot.start, { x: headX, ys: symbol.getYs().slice() });
          group?.setAttribute('data-track-id', track.id);
          group?.setAttribute('data-bar', String(bar));
          group?.setAttribute('data-start', String(slot.start));
          group?.setAttribute('data-duration', String(slot.duration));
          group?.setAttribute('data-rest', String(slot.rest));
          group?.setAttribute('class', (group.getAttribute('class') || '') + ' staff-symbol');
          group?.setAttribute('role', 'button');
          group?.setAttribute('tabindex', '0');
          const description = [hand ? t(hand) : undefined, t('第 {n} 小节', { n: bar + 1 }),
            noteLabel(track, slot.pitches, t), t(durations.find(value => value.ticks === slot.duration)?.label ?? '时值')];
          group?.setAttribute('aria-label', description.filter(Boolean).join(t('，')));
          // Keep the note's click target usable even for a tiny notehead.
          if (group) {
            const target = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
            target.setAttribute('x', String(headX - 11));
            target.setAttribute('y', String(27 + row * STAFF_SPACING));
            target.setAttribute('width', '22');
            target.setAttribute('height', '94');
            target.setAttribute('fill', 'transparent');
            target.setAttribute('stroke', 'none');
            target.setAttribute('class', 'symbol-hit');
            group.insertBefore(target, group.firstChild);
          }
        });
        geometries.push(geometry);
      }
      const anchors = Array.from(positions, ([tick, xs]) => ({ tick, x: xs.reduce((sum, value) => sum + value, 0) / xs.length }))
        .sort((a, b) => a.tick - b.tick);
      anchors.push({ tick: capacity, x: Math.max(staves[0].getNoteEndX(), anchors[anchors.length - 1].x + 1) });
      const cursorAnchors = playheadAnchors(anchors, geometries,
        staves[0].getNoteStartX(), staves[0].getNoteEndX());
      for (const geometry of geometries) {
        geometry.anchors = anchors;
        geometry.playheadAnchors = cursorAnchors;
        const key = measureLayoutKey(geometry.trackId, bar);
        renderedMeasures.set(key, geometry);
        layouts.set(key, geometry);
      }
      x += width;
    }
    for (const background of backgrounds.reverse()) svg.insertBefore(background, svg.firstChild);
    return () => {
      for (const [bar, geometry] of renderedMeasures) {
        if (layouts.get(bar) === geometry) layouts.delete(bar);
      }
    };
  }, [score.key, score.meter, upperTrack, lowerTrack, height, first, count, capacity, layouts, root, t]);

  return <div className="staff-render" ref={root}/>;
}, sameDrawing);

const StaffSystem = memo(function StaffSystem({ selection, range, soundingTick, editable, entryDuration, preview, dragSource, ...drawing }: SystemProps) {
  const { t } = usePreferences();
  const root = useRef<HTMLDivElement>(null);
  const { score, tracks, first, count } = drawing;
  const [upperTrack, lowerTrack] = tracks;
  const height = HEIGHT + (lowerTrack ? STAFF_SPACING : 0);
  const capacity = barTicks(score.meter);

  useEffect(() => {
    const container = root.current;
    if (!container) return;
    for (const element of container.querySelectorAll<SVGElement>('[data-bar]')) {
      const bar = Number(element.dataset.bar);
      const start = Number(element.dataset.start);
      const selected = selection?.trackId === element.dataset.trackId && selection?.bar === bar;
      const inRange = !!range && inMeasureRange(range, element.dataset.trackId ?? '', bar);
      element.classList.toggle('bar-selected', (range ? inRange : selected) && element.classList.contains('bar-area'));
      element.classList.toggle('symbol-selected', range ? inRange && element.classList.contains('staff-symbol') : selected && selection?.start === start);
      element.classList.toggle('symbol-drag-origin', !!dragSource && dragSource.trackId === element.dataset.trackId
        && dragSource.bar === bar && dragSource.start === start);
      if (element.classList.contains('staff-symbol')) {
        if (editable && entryDuration !== null) element.setAttribute('aria-description', t('点击谱面写入当前时值的音符'));
        else if (editable && element.dataset.rest === 'false') element.setAttribute('aria-description', t('R 转为休止符，上下拖动调整音高，左右拖动调整拍位，Shift 点击扩展选区'));
        else if (editable) element.setAttribute('aria-description', t('R 转为同时值音符，也可拖入音符替换休止符，拖动空白处选择小节'));
        else element.removeAttribute('aria-description');
      }
    }
  }, [selection, range, score.key, score.meter, upperTrack, lowerTrack, capacity, first, count, dragSource, editable, entryDuration, t]);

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
  }, [soundingTick, score.key, score.meter, upperTrack, lowerTrack, capacity, first, count, t]);

  return <div className="staff-system">
    <StaffDrawing {...drawing} root={root}/>
    {preview && <NotePreview preview={preview} instrument={upperTrack.instrument} height={height}/>}
  </div>;
}, (a, b) => sameDrawing(a, b) && a.selection === b.selection && a.range === b.range && a.dragSource === b.dragSource
  && a.soundingTick === b.soundingTick && a.preview === b.preview && a.editable === b.editable && a.entryDuration === b.entryDuration);

interface Playhead { group: SVGGElement; line: SVGLineElement }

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

function followPlayhead(svg: SVGSVGElement, x: number, followSystem: boolean) {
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
  const { root, preview, ...pointerHandlers } = useStaffInteraction({ ...props, layouts: layouts.current });
  const capacity = barTicks(props.score.meter);
  const playing = props.soundingTick !== null;
  const highlightTick = props.soundingTick === null ? null : Math.floor(props.soundingTick / NOTE_GRID) * NOTE_GRID;
  const playingBar = highlightTick === null ? -1 : Math.floor(highlightTick / capacity);

  useEffect(() => {
    if (props.playheadTick === null) {
      playhead.current?.group.remove();
      wasPlaying.current = false;
      return;
    }
    const { bar, tick } = scoreTickPosition(props.playheadTick, capacity, props.tracks[0].measures.length);
    const upper = layouts.current.get(measureLayoutKey(props.tracks[0].id, bar));
    if (!upper) {
      playhead.current?.group.remove();
      wasPlaying.current = false;
      return;
    }
    const lower = props.tracks[1] && layouts.current.get(measureLayoutKey(props.tracks[1].id, bar));
    const x = xAtTick(upper.playheadAnchors, tick);
    const top = Math.max(14, upper.topLine - 12);
    const bottom = Math.min(upper.svg.viewBox.baseVal.height - 4, (lower?.bottomLine ?? upper.bottomLine) + 12);
    const cursor = playhead.current ??= createPlayhead();
    const nextSystem = cursor.group.parentNode !== upper.svg;
    if (nextSystem) upper.svg.append(cursor.group);
    cursor.group.setAttribute('transform', `translate(${x} ${top})`);
    cursor.group.classList.toggle('paused', !playing);
    cursor.line.setAttribute('y2', String(bottom - top));
    followPlayhead(upper.svg, x, nextSystem || (playing && !wasPlaying.current));
    wasPlaying.current = playing;
  }, [props.playheadTick, playing, props.tracks, props.score.key, props.score.meter, props.barsPerSystem, capacity, t]);

  useEffect(() => () => { playhead.current?.group.remove(); }, []);

  const entering = props.editable && props.entryDuration !== null;
  const dragging = preview && preview.axis !== 'entry';
  return <div className={'systems' + (props.editable ? ' staff-editable' : '') + (entering ? ' staff-entering' : '') + (dragging ? ' staff-dragging' : '')}
    ref={root} tabIndex={-1} {...pointerHandlers} onDragStart={event => event.preventDefault()}>
    {Array.from({ length: Math.ceil(props.tracks[0].measures.length / props.barsPerSystem) }, (_, index) => {
      const first = index * props.barsPerSystem;
      const count = Math.min(props.barsPerSystem, props.tracks[0].measures.length - first);
      const end = first + count;
      const within = (bar: number) => first <= bar && bar < end;
      const range = props.range && props.range.startBar < end && props.range.endBar >= first ? props.range : null;
      return <StaffSystem key={first} score={props.score} tracks={props.tracks} selection={within(props.selection.bar) ? props.selection : null}
        range={range} editable={props.editable} entryDuration={props.entryDuration}
        soundingTick={within(playingBar) ? highlightTick : null} layouts={layouts.current}
        dragSource={preview?.source && within(preview.source.bar) ? preview.source : null}
        preview={preview && within(preview.destination.bar) ? preview : null} first={first} count={count}/>;
    })}
  </div>;
}
