import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Play, Square, X } from 'lucide-react';
import type { Translate } from '../i18n';
import type { BarSpan } from '../music/playbackPlan';
import { getTrack, keys, pitchNameForKey, PitchTransformError, rangeLabel, trackLabel, transposeMeasureRange,
  type KeySignature, type MeasureRange, type Score, type Selection } from '../music/score';
import { parallelKey, tonicInterval, transposeScoreKey, wholeScoreRange, type TransposeDirection } from '../music/transposition';

type Scope = 'selection' | 'track' | 'score';
type Operation = 'pitch' | 'key';

interface Props {
  score: Score;
  selection: Selection;
  range: MeasureRange | null;
  auditioning: boolean;
  playbackError: string;
  onAudition: (score: Score, span: BarSpan) => void;
  onStop: () => void;
  onApply: (score: Score) => void;
  onClose: () => void;
  t: Translate;
}

function keyLabel(key: KeySignature, t: Translate) {
  const tonic = key.replace(/m$/, '').replace('#', '♯').replace('b', '♭');
  return t(key.endsWith('m') ? '{key} 小调' : '{key} 大调', { key: tonic });
}

function auditionSpan(score: Score, range: MeasureRange, from: number): BarSpan | undefined {
  const tracks = score.tracks.filter(track => range.trackIds.includes(track.id) && track.instrument !== 'drums');
  const nextNoteBar = (start: number, end: number) => {
    for (let bar = start; bar <= end; bar++) {
      if (tracks.some(track => track.measures[bar]?.length)) return bar;
    }
    return undefined;
  };
  const startBar = nextNoteBar(from, range.endBar) ?? nextNoteBar(range.startBar, from - 1);
  return startBar === undefined ? undefined : { startBar, endBar: Math.min(range.endBar, startBar + 3) };
}

export default function TransposeDialog({ score, selection, range, auditioning, playbackError, onAudition, onStop, onApply, onClose, t }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const [operation, setOperation] = useState<Operation>('pitch');
  const [scope, setScope] = useState<Scope>(range ? 'selection' : 'score');
  const [semitones, setSemitones] = useState('0');
  const [key, setKey] = useState<KeySignature>(score.key);
  const [direction, setDirection] = useState<TransposeDirection>('closest');
  const track = getTrack(score, selection.trackId);
  const whole = useMemo(() => wholeScoreRange(score), [score]);
  const affected = useMemo(() => {
    if (operation === 'key' || scope === 'score') return whole;
    if (scope === 'selection' && range) return range;
    return { ...whole, trackIds: [track.id] };
  }, [operation, scope, whole, range, track.id]);
  const previewFrom = operation === 'pitch' && scope === 'selection' && range ? range.startBar : selection.bar;
  const preview = useMemo(() => auditionSpan(score, affected, previewFrom), [score, affected, previewFrom]);
  const differentMode = key.endsWith('m') !== score.key.endsWith('m');
  const parallel = parallelKey(score.key);
  const amount = Number(semitones);
  const validAmount = !!semitones.trim() && Number.isInteger(amount) && Math.abs(amount) <= 24;
  const result = useMemo(() => {
    try {
      const candidate = operation === 'key' ? transposeScoreKey(score, key, direction)
        : validAmount ? transposeMeasureRange(score, affected, amount) : score;
      return { candidate };
    } catch (error) {
      if (error instanceof PitchTransformError) {
        const signature = operation === 'key' ? key : score.key;
        const pitch = error.pitch < 0 ? String(error.pitch) : pitchNameForKey(error.pitch, signature);
        return { error: t(error.kind === 'range' ? '{track}第 {bar} 小节的 {pitch} 超出乐器音域。'
          : '{track}第 {bar} 小节的和弦有两个音会同时落在 {pitch}。', {
          track: trackLabel(error.track, t), bar: error.bar + 1, pitch,
        }) };
      }
      return { error: t(error instanceof Error ? error.message : String(error)) };
    }
  }, [operation, score, affected, amount, validAmount, key, direction, t]);
  const candidate = result.candidate;
  const canApply = !!candidate && candidate !== score;

  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  function change(update: () => void) {
    if (auditioning) onStop();
    update();
  }

  return <dialog ref={dialog} className="clipping-dialog transpose-dialog" aria-labelledby={title}
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <header className="transpose-heading">
      <h2 id={title}>{t('移调')}</h2>
      <button type="button" className="icon-button" aria-label={t('关闭移调窗口')} onClick={onClose}><X size={16}/></button>
    </header>
    <form className="transpose-form" onSubmit={event => {
      event.preventDefault();
      if (canApply && candidate) onApply(candidate);
    }}>
      <div className="transpose-modes" role="group" aria-label={t('移调方式')}>
        <button type="button" aria-pressed={operation === 'pitch'} onClick={() => change(() => setOperation('pitch'))}>{t('升降音高')}</button>
        <button type="button" aria-pressed={operation === 'key'} onClick={() => change(() => setOperation('key'))}>{t('整曲换调')}</button>
      </div>
      {operation === 'pitch' ? <>
        <div className="field-grid">
          <label>{t('作用范围')}<select value={scope} onChange={event => change(() => setScope(event.target.value as Scope))}>
            {range && <option value="selection">{t('所选小节')}</option>}
            <option value="track" disabled={track.instrument === 'drums'}>{t('当前音轨 · {name}', { name: trackLabel(track, t) })}</option>
            <option value="score">{t('整份乐谱')}</option>
          </select></label>
          <label>{t('半音')}<input type="number" min={-24} max={24} step={1} required value={semitones}
            onChange={event => change(() => setSemitones(event.target.value))}/></label>
        </div>
        <div className="transpose-presets">
          <button type="button" className="secondary-button" aria-pressed={amount === -12}
            onClick={() => change(() => setSemitones('-12'))}><ArrowDown size={14}/> {t('降八度')}</button>
          <button type="button" className="secondary-button" aria-pressed={amount === 12}
            onClick={() => change(() => setSemitones('12'))}><ArrowUp size={14}/> {t('升八度')}</button>
        </div>
        {scope === 'selection' && range && <small className="transpose-note">{rangeLabel(score, range, t)}</small>}
      </> : <>
        <div className="field-grid">
          <label>{t('目标调')}<select value={key} onChange={event => change(() => setKey(event.target.value as KeySignature))}>
            {keys.map(target => <option key={target} value={target}>{keyLabel(target, t)}</option>)}
          </select></label>
          <label>{t('移调方向')}<select value={direction} disabled={tonicInterval(score.key, key, 'closest') === 0}
            onChange={event => change(() => setDirection(event.target.value as TransposeDirection))}>
            <option value="closest">{t('就近')}</option>
            <option value="up">{t('向上移调')}</option>
            <option value="down">{t('向下移调')}</option>
          </select></label>
        </div>
        <div className="transpose-presets">
          <button type="button" className="secondary-button" aria-pressed={key === parallel}
            onClick={() => change(() => setKey(parallel))}>{t(parallel.endsWith('m') ? '转同主音小调' : '转同主音大调')}</button>
          <small className="transpose-note">{t('当前调 {key}', { key: keyLabel(score.key, t) })}</small>
        </div>
        {differentMode && <small className="transpose-note">{t('按自然大小调调整第 3、6、7 级，调外音随主音等距移动。')}</small>}
      </>}
      {result.error ? <div className="error-text" role="alert">{result.error}</div>
        : playbackError ? <div className="error-text" role="alert">{t(playbackError)}</div>
        : operation === 'pitch' && !preview ? <small className="transpose-note">{t('此范围没有可移调的音符。')}</small> : null}
      <div className="transpose-actions">
        <button type="button" className="secondary-button" aria-pressed={auditioning} disabled={!canApply || !preview}
          onClick={() => {
            if (auditioning) onStop();
            else if (candidate && preview) onAudition(candidate, preview);
          }}>{auditioning ? <Square size={14}/> : <Play size={14}/>} {t(auditioning ? '停止试听' : '试听')}</button>
        <button type="button" className="secondary-button" onClick={onClose}>{t('取消')}</button>
        <button type="submit" className="primary-button" disabled={!canApply}>{t('应用移调')}</button>
      </div>
    </form>
  </dialog>;
}
