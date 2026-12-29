import { Check, ChevronDown, ChevronRight, Play, Square, Target } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { ChatTurn } from '../codex/client';
import type { Translate } from '../i18n';
import type { BarSpan } from '../music/playbackPlan';
import { applyReviewedBars, measureNoteChanges, ProposalTieConflict, reviewProposal, type ProposalBar } from '../music/proposalReview';
import { durationLabel, noteLabel, noteVelocity, noteVoice, PPQ, trackLabel, type NoteEvent, type Score, type Selection, type Track } from '../music/score';
import type { ProposalAudition } from './CodexDock';

interface Props {
  turn: ChatTurn; score: Score; defaultOpen: boolean; t: Translate;
  audition: ProposalAudition | null;
  onAudition: (audition: ProposalAudition, score: Score, span: BarSpan) => void;
  onStopAudition: () => void;
  onApply: (score: Score) => void;
  onApplyWhole: (score: Score) => void;
  onDiscard: () => void;
  onRevise?: () => void;
  onLocate: (location: Selection) => void;
}

const stateLabel: Record<ProposalBar['state'], string> = {
  available: '', matching: '与当前谱一致', conflict: '这小节已有其他修改', structure: '随整份提案采纳',
};

function eventSummary(event: NoteEvent, track: Track, t: Translate, showVelocity: boolean) {
  const notes = noteLabel(track, event.pitches, t);
  const velocity = event.pitches.map(pitch => noteVelocity(event, pitch)).join(' / ');
  const tied = event.tieFromPrevious?.length ? t('延音 {notes}', { notes: noteLabel(track, event.tieFromPrevious, t) }) : '';
  return [notes, t(durationLabel(event.duration)), showVelocity ? t('力度 {values}', { values: velocity }) : '', tied].filter(Boolean).join(' · ');
}

function BarDifferences({ bar, score, t, onLocate }: { bar: ProposalBar; score: Score; t: Translate; onLocate: Props['onLocate'] }) {
  return <div className="proposal-note-changes">
    {!bar.measures.length && <p>{t('新增空小节')}</p>}
    {bar.measures.map(measure => {
      const track = trackLabel(measure.track, t);
      const changes = measureNoteChanges(measure.before, measure.after);
      const first = changes[0]?.before ?? changes[0]?.after;
      const location: Selection = { trackId: measure.track.id, bar: bar.bar, start: first?.start ?? 0, voice: first ? noteVoice(first) : 1 };
      const exists = score.tracks.some(staff => staff.id === location.trackId && bar.bar < staff.measures.length);
      return <div className="proposal-track-changes" key={measure.track.id}>
        <div className="proposal-track-heading"><strong>{track}</strong>
          {exists && <button type="button" className="text-button" onClick={() => onLocate(location)}
            aria-label={t('在谱面定位 {track} 第 {bar} 小节', { track, bar: bar.bar + 1 })}>
            <Target size={12}/> {t('在谱面定位')}
          </button>}
        </div>
        <ul>{changes.map(({ before, after }) => {
          const event = before ?? after!;
          const showVelocity = !!(before?.velocities || after?.velocities);
          return <li key={`${event.start}:${noteVoice(event)}`}>
            <span className="proposal-note-position">{t('拍位 {n} · 声部 {voice}', { n: 1 + event.start / PPQ, voice: noteVoice(event) })}</span>
            <span>
              {before && <span className="proposal-note-before">{eventSummary(before, measure.track, t, showVelocity)}</span>}
              {before && after && <span aria-hidden="true"> → </span>}
              {after && <span className="proposal-note-after">{eventSummary(after, measure.track, t, showVelocity)}</span>}
              {!before && <small> · {t('新增音符')}</small>}
              {!after && <small> · {t('移除音符')}</small>}
            </span>
          </li>;
        })}</ul>
      </div>;
    })}
  </div>;
}

export default function ProposalReview({ turn, score, defaultOpen, t, audition, onAudition, onStopAudition,
  onApply, onApplyWhole, onDiscard, onRevise, onLocate }: Props) {
  const [open, setOpen] = useState(defaultOpen);
  const [expanded, setExpanded] = useState<number | null | undefined>(undefined);
  const [checked, setChecked] = useState<number[]>([]);
  const [error, setError] = useState('');
  const [dependencies, setDependencies] = useState<number[]>([]);
  const analysis = useMemo(() => {
    if (!open) return null;
    try { return { review: reviewProposal(score, turn) }; }
    catch (failure) { return { error: failure instanceof Error ? failure.message : String(failure) }; }
  }, [open, score, turn]);
  const review = analysis?.review;
  const available = review?.bars.filter(bar => bar.state === 'available').map(bar => bar.bar) ?? [];
  const selected = available.filter(bar => checked.includes(bar));
  const expandedBar = expanded === undefined ? available[0] ?? review?.bars[0]?.bar : expanded;

  function apply() {
    if (!review || !selected.length) return;
    try {
      onApply(applyReviewedBars(score, review, selected));
      setChecked([]);
      setDependencies([]);
      setError('');
    } catch (failure) {
      if (failure instanceof ProposalTieConflict) {
        setDependencies(failure.bars);
        setError(t('请一起检查第 {bars} 小节的延音线', { bars: failure.bars.map(bar => bar + 1).join(t('、')) }));
      } else setError(t(failure instanceof Error ? failure.message : String(failure)));
    }
  }

  function listen(bar: number, variant: ProposalAudition['variant']) {
    if (!review) return;
    if (audition?.id === turn.id && audition.bar === bar && audition.variant === variant) { onStopAudition(); return; }
    onAudition({ id: turn.id, variant, bar }, variant === 'before' ? review.before : review.after, { startBar: bar, endBar: bar });
  }

  return <div className="proposal-review">
    <div className="proposal-review-controls">
      <button type="button" className="secondary-button" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <ChevronDown size={13}/> : <ChevronRight size={13}/>} {t('逐小节审阅')}
      </button>
      <button type="button" className="secondary-button" onClick={onDiscard}>{t('舍弃剩余提案')}</button>
    </div>
    {open && analysis?.error && <p role="alert">{t(analysis.error)}</p>}
    {open && review && <>
      <div className="proposal-actions">
        <button type="button" className="primary-button" disabled={!selected.length} onClick={apply}>
          {selected.length ? t('采纳所选 {n} 小节', { n: selected.length }) : t('采纳所选小节')}
        </button>
        {available.length > 1 && <button type="button" className="secondary-button" onClick={() => {
          setChecked(selected.length === available.length ? [] : available);
          setError('');
          setDependencies([]);
        }}>{t(selected.length === available.length ? '取消勾选' : '全选可采纳小节')}</button>}
        {dependencies.some(bar => available.includes(bar)) && <button type="button" className="secondary-button"
          onClick={() => { setChecked([...new Set([...selected, ...dependencies.filter(bar => available.includes(bar))])]); setDependencies([]); }}>
          {t('勾选相关小节')}
        </button>}
        {review.global && <button type="button" className="secondary-button" disabled={!review.wholeAvailable}
          title={review.wholeAvailable ? undefined : t('乐谱已经发生变化，请让 Codex 根据当前乐谱更新方案。')}
          onClick={() => onApplyWhole(review.after)}>{t('采纳整份提案')}</button>}
      </div>
      {onRevise && available.length > 0 && <button type="button" className="secondary-button resume-proposal-button"
        onClick={onRevise}>{t('继续修订剩余小节')}</button>}
      {review.global && <p className="muted">{t('整曲设置和新增小节随整份提案采纳。')}</p>}
      {error && <p className="error-text" role="alert">{error}</p>}
      {review.bars.length > 0 && <div className="proposal-review-list">
        {review.bars.map(bar => {
          const label = t('第 {n} 小节', { n: bar.bar + 1 });
          return <div className="proposal-review-bar" data-state={bar.state} key={bar.bar}>
            <div className="proposal-review-heading">
              <input type="checkbox" checked={selected.includes(bar.bar)} disabled={bar.state !== 'available'}
                aria-label={t('勾选第 {n} 小节', { n: bar.bar + 1 })}
                onChange={event => {
                  const enabled = event.target.checked;
                  setChecked(enabled ? [...selected, bar.bar] : selected.filter(value => value !== bar.bar));
                  setError('');
                  setDependencies([]);
                }}/>
              <button type="button" className="proposal-bar-toggle" aria-expanded={expandedBar === bar.bar}
                onClick={() => setExpanded(expandedBar === bar.bar ? null : bar.bar)}>
                {expandedBar === bar.bar ? <ChevronDown size={12}/> : <ChevronRight size={12}/>} {label}
              </button>
              {bar.state !== 'available' && <small className="proposal-bar-state">
                {bar.state === 'matching' && <Check size={12}/>} {t(stateLabel[bar.state])}
              </small>}
              <div className="proposal-bar-auditions">
                {(['before', 'after'] as const).map(variant => {
                  const playing = audition?.id === turn.id && audition.bar === bar.bar && audition.variant === variant;
                  const description = t(variant === 'before' ? '试听第 {n} 小节修改前' : '试听第 {n} 小节提案', { n: bar.bar + 1 });
                  return <button type="button" className="text-button" aria-label={description} title={description} aria-pressed={playing} key={variant}
                    disabled={variant === 'before' && bar.bar >= review.before.tracks[0].measures.length} onClick={() => listen(bar.bar, variant)}>
                    {playing ? <Square size={11}/> : <Play size={11}/>} {t(variant === 'before' ? '修改前' : '提案后')}
                  </button>;
                })}
              </div>
            </div>
            {expandedBar === bar.bar && <BarDifferences bar={bar} score={score} t={t} onLocate={onLocate}/>}
          </div>;
        })}
      </div>}
    </>}
  </div>;
}
