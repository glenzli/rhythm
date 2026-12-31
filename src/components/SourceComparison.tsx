import { AudioWaveform, Loader2, Pause, Play, X } from 'lucide-react';
import { useEffect, useEffectEvent, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent, type PointerEvent } from 'react';
import type { SourceReference } from '../codex/client';
import type { Translate } from '../i18n';
import type { PlaybackPosition } from '../music/playback';
import type { BarSpan, PlaybackWindow } from '../music/playbackPlan';
import { barCount, barTicks, type Score } from '../music/score';
import { estimateSourceReference, moveSourceAnchor, sourceAlignment, sourceAnchors, sourceReferenceFor, toggleSourceAnchor } from '../music/sourceAlignment';
import { recordingWaveform, type RecordingWaveform } from '../project/recordingWaveform';
import type { Material } from '../project/storage';

export type ComparisonVariant = 'source' | 'score' | 'proposal';
export interface ComparisonSource { material: Material; reference: SourceReference }
interface Props {
  score: Score; span: BarSpan; selectedBar: number; materials: Material[]; references: SourceReference[];
  bounds: PlaybackWindow; noteSelection: boolean;
  initialMaterialId?: string;
  clock: PlaybackPosition; active: ComparisonVariant | null; proposalAvailable: boolean; t: Translate;
  onPlay: (variant: ComparisonVariant, source?: ComparisonSource) => void;
  onSeek: (tick: number) => void;
  onStop: () => void;
  onAlign: (reference: SourceReference) => void;
  onClose: () => void;
  onImport: () => void;
}

const variants: { kind: ComparisonVariant; label: string }[] = [
  { kind: 'source', label: '原录音' }, { kind: 'score', label: '当前谱' }, { kind: 'proposal', label: 'AI 提案' },
];
const plotWidth = 420;
const plotHeight = 44;
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

function spanLabel(span: BarSpan, t: Translate) {
  return span.startBar === span.endBar ? t('第 {n} 小节', { n: span.startBar + 1 })
    : t('第 {start}–{end} 小节', { start: span.startBar + 1, end: span.endBar + 1 });
}

function beatSpanLabel(score: Score, { start, end }: PlaybackWindow, t: Translate) {
  const capacity = barTicks(score.meter);
  const beatTicks = capacity / Number(score.meter.split('/')[0]);
  const firstBar = Math.floor(start / capacity);
  if (end % capacity === 0) return t('第 {first} 小节 {start} 拍至第 {last} 小节末', {
    first: firstBar + 1, start: 1 + start % capacity / beatTicks, last: end / capacity,
  });
  const lastBar = Math.floor(end / capacity);
  const beat = (tick: number) => 1 + tick % capacity / beatTicks;
  return firstBar === lastBar ? t('第 {bar} 小节 · {start}–{end} 拍', { bar: firstBar + 1, start: beat(start), end: beat(end) })
    : t('第 {first} 小节 {start} 拍至第 {last} 小节 {end} 拍', { first: firstBar + 1, last: lastBar + 1, start: beat(start), end: beat(end) });
}

function wavePath(peaks: Float32Array, duration: number, start: number, end: number) {
  const columns = [];
  let max = .01;
  for (let x = 0; x < plotWidth; x++) {
    const first = Math.floor((start + (end - start) * x / plotWidth) / duration * peaks.length);
    const last = Math.ceil((start + (end - start) * (x + 1) / plotWidth) / duration * peaks.length);
    let peak = 0;
    for (let at = first; at < Math.min(peaks.length, last); at++) peak = Math.max(peak, peaks[at]);
    columns.push(peak);
    max = Math.max(max, peak);
  }
  const middle = plotHeight / 2;
  return columns.map((peak, x) => {
    const half = Math.max(.35, peak / max * (middle - 2));
    return `M${x} ${(middle - half).toFixed(1)}v${(2 * half).toFixed(1)}`;
  }).join('');
}

function WaveCursor({ clock, map, start, end, clipStart, clipEnd, seek, t }: {
  clock: PlaybackPosition; map: ReturnType<typeof sourceAlignment>; start: number; end: number;
  clipStart: number; clipEnd: number; seek: (seconds: number) => void; t: Translate;
}) {
  const seconds = useSyncExternalStore(clock.subscribe, () => map.secondsAt(clock.position()));
  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    const step = event.shiftKey ? .5 : .05;
    const next = { ArrowLeft: seconds - step, ArrowRight: seconds + step, Home: clipStart, End: clipEnd }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    seek(next);
  }
  return <div className="source-review-seek" role="slider" tabIndex={0} aria-label={t('原录音定位')}
    aria-valuemin={clipStart} aria-valuemax={clipEnd} aria-valuenow={clamp(seconds, clipStart, clipEnd)}
    aria-valuetext={t('{time} 秒', { time: seconds.toFixed(2) })} onKeyDown={keyboard}>
    {seconds >= start && seconds <= end && <span className="source-review-cursor" aria-hidden="true"
      style={{ left: `${100 * (seconds - start) / (end - start)}%` }}/>}
  </div>;
}

export default function SourceComparison(props: Props) {
  const { score, span, bounds, noteSelection, selectedBar, materials, references, clock, active, proposalAvailable, t } = props;
  const [chosenId, setChosenId] = useState(props.initialMaterialId);
  const [overview, setOverview] = useState(false);
  const [loaded, setLoaded] = useState<{ material: Material; wave?: RecordingWaveform }>();
  const [scratch, setScratch] = useState<{ base: SourceReference; value: SourceReference }>();
  const plot = useRef<HTMLDivElement>(null);
  const drag = useRef<{ base: SourceReference; value: SourceReference; offset: number; pointer: number; delta: number } | null>(null);
  const suggested = sourceReferenceFor(references, span, score.meter);
  const material = materials.find(item => item.id === chosenId)
    ?? materials.find(item => item.id === suggested?.materialId) ?? materials[0];

  useEffect(() => {
    if (!material) return;
    let active = true;
    void recordingWaveform(material).then(wave => {
      if (active) setLoaded({ material, wave });
    }, () => {
      if (active) setLoaded({ material });
    });
    return () => { active = false; };
  }, [material]);

  const wave = loaded?.material === material ? loaded?.wave : undefined;
  const duration = wave?.duration ?? 0;
  const existing = material && duration > 0
    ? sourceReferenceFor(references.filter(reference => reference.sourceEndSeconds <= duration + .002
      && reference.startBar + reference.barCount <= barCount(score)), span, score.meter, material.id)
    : undefined;
  const base = useMemo(() => !material || !duration ? undefined
    : existing ?? estimateSourceReference(score, material.id, span, duration),
  [material, duration, existing, score, span.startBar, span.endBar]);
  const stopOnAlignmentChange = useEffectEvent(() => { if (props.active === 'source') props.onStop(); });
  useEffect(() => { stopOnAlignmentChange(); }, [base]);
  const reference = base && scratch?.base === base ? scratch.value : base;
  const anchors = reference ? sourceAnchors(reference) : [];
  const map = reference ? sourceAlignment(score, reference) : undefined;
  const clipStart = map?.secondsAt(bounds.start) ?? 0;
  const clipEnd = map?.secondsAt(bounds.end) ?? 0;
  const viewClipStart = noteSelection ? clipStart : base?.sourceStartSeconds ?? 0;
  const viewClipEnd = noteSelection ? clipEnd : base?.sourceEndSeconds ?? 0;
  const padding = Math.max(noteSelection ? .18 : .5, (viewClipEnd - viewClipStart) * .18);
  const viewStart = overview ? 0 : Math.max(0, viewClipStart - padding);
  const viewEnd = overview ? duration : Math.min(duration, viewClipEnd + padding);
  const waveform = useMemo(() => wave?.peaks && viewEnd > viewStart
    ? wavePath(wave.peaks, wave.duration, viewStart, viewEnd) : '', [wave, viewStart, viewEnd]);
  const selectedOffset = base ? selectedBar - base.startBar : 0;
  const interiorBar = base && selectedOffset > 0 && selectedOffset < base.barCount;
  const anchored = anchors.some(anchor => anchor.barOffset === selectedOffset);
  const ready = Boolean(map && reference && material && clipEnd > clipStart && viewEnd > viewStart);
  const source = ready && material && reference ? { material, reference } : undefined;
  const players = <div className="source-review-players" aria-label={t('对照试听来源')}>
    {variants.map(({ kind, label }) => {
      const playing = active === kind;
      const disabled = kind === 'source' ? !source : kind === 'proposal' && !proposalAvailable;
      const text = noteSelection && kind !== 'source' ? t(kind === 'score' ? '修改前' : '修改后') : t(label);
      return <button key={kind} type="button" className="text-button compact" aria-pressed={playing}
        disabled={disabled} title={kind === 'proposal' && disabled ? t('此段暂无可试听的提案') : undefined}
        onClick={() => props.onPlay(kind, source)}>
        {playing ? <Pause size={12} aria-hidden="true"/> : <Play size={12} aria-hidden="true"/>}{text}
      </button>;
    })}
  </div>;

  function percentage(seconds: number) { return clamp((seconds - viewStart) / (viewEnd - viewStart) * 100, 0, 100); }

  function pixelSeconds(clientX: number) {
    const rect = plot.current!.getBoundingClientRect();
    return viewStart + (viewEnd - viewStart) * clamp((clientX - rect.left) / rect.width, 0, 1);
  }

  function seek(seconds: number) {
    if (map) props.onSeek(clamp(map.tickAt(clamp(seconds, clipStart, clipEnd)), bounds.start, Math.max(bounds.start, bounds.end - 1)));
  }

  function save(next: SourceReference) {
    if (next === base) return;
    props.onStop();
    props.onAlign({ ...next, manual: true });
  }

  function startDrag(event: PointerEvent<HTMLButtonElement>, offset: number, seconds: number) {
    if (!base || !plot.current || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    props.onStop();
    event.currentTarget.focus({ preventScroll: true });
    event.currentTarget.setPointerCapture(event.pointerId);
    const rect = plot.current.getBoundingClientRect();
    const delta = event.clientX - (rect.left + percentage(seconds) * rect.width / 100);
    drag.current = { base, value: base, offset, pointer: event.pointerId, delta };
  }

  function updateDrag(event: PointerEvent<HTMLButtonElement>) {
    const gesture = drag.current;
    if (!gesture || gesture.base !== base || gesture.pointer !== event.pointerId || !plot.current) return;
    gesture.value = moveSourceAnchor(gesture.base, gesture.offset, pixelSeconds(event.clientX - gesture.delta), duration);
    setScratch({ base: gesture.base, value: gesture.value });
  }

  function finishDrag(event: PointerEvent<HTMLButtonElement>, apply: boolean) {
    const gesture = drag.current;
    if (!gesture || gesture.pointer !== event.pointerId) return;
    drag.current = null;
    setScratch(undefined);
    if (apply && gesture.base === base) save(gesture.value);
  }

  function adjustKey(event: KeyboardEvent<HTMLButtonElement>, offset: number, seconds: number) {
    if (!base) return;
    const step = event.shiftKey ? .5 : .05;
    const next = { ArrowLeft: seconds - step, ArrowRight: seconds + step, Home: 0, End: duration }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    save(moveSourceAnchor(base, offset, next, duration));
  }

  function boundaryInput(offset: number, seconds: number, label: string) {
    return <label className="source-review-boundary">{t(label)}
      <input key={seconds} type="number" step=".01" min="0" max={duration} defaultValue={Number(seconds.toFixed(3))}
        onBlur={event => {
          if (!base) return;
          const next = moveSourceAnchor(base, offset, event.currentTarget.valueAsNumber, duration);
          if (next === base) event.currentTarget.value = String(Number(seconds.toFixed(3)));
          else save(next);
        }}
        onKeyDown={event => {
          if (event.key === 'Enter') event.currentTarget.blur();
          if (event.key === 'Escape') {
            event.stopPropagation();
            event.currentTarget.value = String(Number(seconds.toFixed(3)));
            event.currentTarget.blur();
          }
        }}/></label>;
  }

  return <section className="source-review" aria-label={t('同步校谱')}>
    <div className="source-review-header">
      <strong><AudioWaveform size={16} aria-hidden="true"/> {t('同步校谱')}</strong>
      {material && <select aria-label={t('对照录音')} value={material.id} onChange={event => {
        props.onStop();
        setChosenId(event.target.value);
        setOverview(false);
      }}>{materials.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select>}
      <span className="source-review-span">{noteSelection ? beatSpanLabel(score, bounds, t) : spanLabel(span, t)}</span>
      <button type="button" className="icon-button" aria-label={t('关闭同步校谱')} title={t('关闭同步校谱')} onClick={props.onClose}>
        <X size={16}/>
      </button>
    </div>
    {!material ? <div className="source-review-empty">
      <span>{t(noteSelection ? '导入录音后可以对照试听圈选片段。' : '导入录音后可以在同一小节对照试听。')}</span>
      <button type="button" className="secondary-button" onClick={props.onImport}>{t('导入音频')}</button>
    </div> : !wave ? <div className="source-review-empty" role="status">
      {loaded?.material === material ? t('无法读取录音时长') : <><Loader2 size={15} className="spin"/> {t('正在读取录音波形…')}</>}
    </div> : ready && reference && map && base && <>
      <div ref={plot} className="source-review-wave" onPointerDown={event => {
        if (event.button === 0 && plot.current) seek(pixelSeconds(event.clientX));
      }}>
        <div className="source-review-highlight" style={{ left: `${percentage(clipStart)}%`, width: `${percentage(clipEnd) - percentage(clipStart)}%` }} />
        {waveform ? <svg viewBox={`0 0 ${plotWidth} ${plotHeight}`} preserveAspectRatio="none" aria-hidden="true" focusable="false"><path d={waveform}/></svg>
          : <span className="source-review-no-wave">{t('该格式仅提供时间轴')}</span>}
        <WaveCursor clock={clock} map={map} start={viewStart} end={viewEnd} clipStart={clipStart} clipEnd={clipEnd} seek={seek} t={t}/>
        {anchors.filter(anchor => !noteSelection || (anchor.seconds >= viewStart && anchor.seconds <= viewEnd)).map(anchor => {
          const label = anchor.barOffset === reference.barCount ? t('录音对齐终点')
            : t('第 {n} 小节的对齐点', { n: reference.startBar + anchor.barOffset + 1 });
          return <button key={anchor.barOffset} type="button" role="slider" className="source-review-anchor"
            aria-label={label} title={label} aria-valuemin={0} aria-valuemax={duration} aria-valuenow={anchor.seconds}
            aria-valuetext={t('{time} 秒', { time: anchor.seconds.toFixed(2) })}
            style={{ left: `${percentage(anchor.seconds)}%` }} onKeyDown={event => adjustKey(event, anchor.barOffset, anchor.seconds)}
            onPointerDown={event => startDrag(event, anchor.barOffset, anchor.seconds)} onPointerMove={updateDrag}
            onPointerUp={event => finishDrag(event, true)} onPointerCancel={event => finishDrag(event, false)}
            onLostPointerCapture={event => finishDrag(event, false)} />;
        })}
      </div>
      <div className="source-review-footer">
        {players}
        <div className="source-review-alignment">
          {(base.startBar !== span.startBar || base.startBar + base.barCount !== span.endBar + 1)
            && <span className="source-review-guide">{t('对齐 · {span}', {
              span: spanLabel({ startBar: base.startBar, endBar: base.startBar + base.barCount - 1 }, t),
            })}</span>}
          {boundaryInput(0, base.sourceStartSeconds, '录音起点（秒）')}
          {boundaryInput(base.barCount, base.sourceEndSeconds, '录音终点（秒）')}
          <button type="button" className="text-button compact" aria-pressed={overview} onClick={() => setOverview(!overview)}>{t('全录音')}</button>
          {interiorBar && <button type="button" className="text-button compact" onClick={() => save(toggleSourceAnchor(score, base, selectedBar))}>
            {t(anchored ? '移除第 {n} 小节对齐点' : '固定第 {n} 小节起点', { n: selectedBar + 1 })}
          </button>}
          {!existing?.manual && <button type="button" className="text-button compact" onClick={() => save({ ...base, manual: true })}>{t('确认对齐')}</button>}
        </div>
      </div>
    </>}
    {noteSelection && !source && <div className="source-review-footer">{players}</div>}
  </section>;
}
