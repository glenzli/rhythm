import { useMemo, useState } from 'react';
import { ArrowRight, Check, Play, Square } from 'lucide-react';
import type { ChatTurn } from '../codex/client';
import type { Translate } from '../i18n';
import { applyReviewedNotes, reviewNoteProposal } from '../music/noteEdits';
import { durationLabel, noteLabel, PPQ, trackLabel, type Score } from '../music/score';
import type { ProposalAudition } from './CodexDock';

interface Props {
  turn: ChatTurn;
  score: Score;
  t: Translate;
  audition: ProposalAudition | null;
  onAudition: (variant: ProposalAudition['variant'], turn: ChatTurn, editIds?: number[]) => void;
  onSelectionChange: (turn: ChatTurn, editIds?: number[]) => void;
  onApply: (score: Score) => void;
}

export default function NoteProposalReview({ turn, score, t, audition, onAudition, onSelectionChange, onApply }: Props) {
  const [checked, setChecked] = useState<number[]>([]);
  const [error, setError] = useState('');
  const analysis = useMemo(() => {
    try { return { review: reviewNoteProposal(score, turn) }; }
    catch (failure) { return { error: failure instanceof Error ? failure.message : String(failure) }; }
  }, [score, turn]);
  const { review } = analysis;
  const available = review?.changes.filter(change => change.state === 'available') ?? [];
  const selected = available.filter(change => checked.includes(change.edit.noteId));

  function listen(variant: ProposalAudition['variant']) {
    if (!review) return;
    try {
      onAudition(variant, turn, selected.length ? selected.map(change => change.edit.noteId) : undefined);
      setError('');
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
  }

  function apply() {
    if (!review || !selected.length) return;
    try {
      onApply(applyReviewedNotes(score, review, selected.map(change => change.edit.noteId)));
      setChecked([]);
      setError('');
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
  }

  return <>
      {available.length > 0 && <div className="proposal-actions note-proposal-auditions proposal-audition">
        {(['before', 'after'] as const).map(variant => {
          const playing = audition?.id === turn.id && audition.variant === variant;
          return <button key={variant} type="button" className="secondary-button" aria-pressed={playing} onClick={() => listen(variant)}>
            {playing ? <Square size={12}/> : <Play size={12}/>}
            {t(variant === 'before' ? '试听修改前' : '试听修改后')}
          </button>;
        })}
      </div>}
      <div className="proposal-review-list">
        {review?.changes.map(({ address, edit, track, duration, state }) => {
          const place = `${trackLabel(track, t)} · ${t('第 {n} 小节', { n: address.bar + 1 })}`;
          const beforeBeat = t('拍位 {n} · 声部 {voice}', { n: 1 + address.start / PPQ, voice: address.voice });
          const label = `${place} · ${beforeBeat} · ${noteLabel(track, [address.pitch], t)}`;
          return <label key={edit.noteId} className="proposal-review-bar note-proposal-row" data-state={state}>
            <input type="checkbox" aria-label={t('勾选音符改动 {location}', { location: label })}
              checked={state === 'available' && checked.includes(edit.noteId)} disabled={state !== 'available'}
              onChange={event => {
                const ids = selected.map(change => change.edit.noteId);
                const next = event.target.checked ? [...ids, edit.noteId] : ids.filter(id => id !== edit.noteId);
                setChecked(next);
                onSelectionChange(turn, next.length ? next : undefined);
                setError('');
              }}/>
            <div>
              <div className="proposal-note-position">{place} · {beforeBeat}</div>
              <div className="note-proposal-difference">
                <span className="proposal-note-before">{noteLabel(track, [address.pitch], t)} · {t(durationLabel(duration))}</span>
                <ArrowRight size={12} aria-hidden="true"/>
                <span className="proposal-note-after">{noteLabel(track, [edit.pitch], t)} · {t(durationLabel(edit.duration))}</span>
              </div>
              {edit.start !== address.start && <small>{t('移到第 {n} 拍', { n: 1 + edit.start / PPQ })}</small>}
              {state !== 'available' && <small className="proposal-bar-state">
                {state === 'matching' && <Check size={12}/>}
                {t(state === 'matching' ? '与当前谱一致' : '音符已有其他修改')}
              </small>}
            </div>
          </label>;
        })}
      </div>
      {(error || analysis.error) && <p className="note-proposal-error" role="alert">{t(error || analysis.error!)}</p>}
      {available.length > 0 && <div className="proposal-actions">
        <button type="button" className="primary-button" disabled={!selected.length} onClick={apply}>
          {selected.length ? t('采纳所选 {n} 处改动', { n: selected.length }) : t('采纳所选改动')}
        </button>
      </div>}
  </>;
}
