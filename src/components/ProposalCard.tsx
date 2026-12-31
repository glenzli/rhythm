import { Check, ChevronDown, ChevronRight } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { ChatTurn } from '../codex/client';
import type { Translate } from '../i18n';

interface Props {
  turn: ChatTurn;
  heading: ReactNode;
  summary: string;
  defaultOpen: boolean;
  t: Translate;
  onAccept: () => Promise<boolean>;
  onUndo?: () => void;
  onDiscard: () => void;
  children: ReactNode;
}

export default function ProposalCard({ turn, heading, summary, defaultOpen, t, onAccept, onUndo, onDiscard, children }: Props) {
  const [review, setReview] = useState<'ready' | 'open' | 'collapsed'>(defaultOpen ? 'open' : 'ready');
  const [applying, setApplying] = useState(false);
  const [notice, setNotice] = useState('');
  const open = review === 'open';

  async function accept() {
    setApplying(true);
    setNotice('');
    try {
      if (!await onAccept()) setNotice('提案与当前谱一致');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : String(error));
      setReview('open');
    } finally { setApplying(false); }
  }

  return <div className={'proposal' + (turn.noteProposal ? ' note-proposal' : '')}>
    <div className="proposal-title">{heading}</div>
    <p>{summary}</p>
    {turn.status === 'applied' ? <div className="proposal-actions">
      <span className="applied" role="status"><Check size={14}/> {t(turn.acceptedAutomatically ? '已自动采纳' : '已应用修改')}</span>
      {onUndo && <button type="button" className="text-button" onClick={onUndo}>{t('撤销此次采纳')}</button>}
    </div> : turn.status === 'discarded' ? <span className="muted">{t('剩余提案已舍弃')}</span> : <>
      <div className="proposal-actions">
        <button type="button" className="primary-button" disabled={applying} onClick={() => void accept()}>{t('采纳提案')}</button>
        <button type="button" className="secondary-button" aria-expanded={open} onClick={() => setReview(open ? 'collapsed' : 'open')}>
          {open ? <ChevronDown size={13}/> : <ChevronRight size={13}/>} {t('审阅与试听')}
        </button>
      </div>
      {(notice || turn.reviewNotice) && <p className="proposal-acceptance-notice" role="status">{t(notice || turn.reviewNotice!)}</p>}
      {review !== 'ready' && <div className="proposal-details" hidden={!open}>
        {children}
        <button type="button" className="text-button" disabled={applying} onClick={() => { setNotice(''); onDiscard(); }}>{t('舍弃剩余提案')}</button>
      </div>}
    </>}
  </div>;
}
