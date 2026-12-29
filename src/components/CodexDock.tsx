import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type FormEvent, type ReactNode, type SetStateAction } from 'react';
import { Activity, ArrowUp, AtSign, Check, ChevronDown, FileAudio, FileMusic, History, Loader2, MessageCircle, Mic,
  Play, Plus, RefreshCw, Square, Target, X } from 'lucide-react';
import { applyProposal, barCount, getTrack, id, noteVoice, rangeLabel, trackLabel, type MeasureRange, type Score, type Selection, type ScoreProposal } from '../music/score';
import { proposalBarSpan, type BarSpan } from '../music/playbackPlan';
import { remainingProposal, reviewProposal, validateProposalRevision } from '../music/proposalReview';
import { newCodexSession, type Material } from '../project/storage';
import { quantity } from '../i18n';
import { usePreferences } from '../preferences';
import { askCodex, desktop, modelCatalog, onCodexProgress, stopCodex, recoveryHistory, mergeSourceReferences,
  type CodexModel, type ChatTurn, type CodexToolActivity, type CodexSession, type SessionContinuity, type SourceReference } from '../codex/client';
import ProposalReview from './ProposalReview';

type Tab = 'selection' | 'score' | 'materials' | 'history';
export interface ProposalAudition { id: string; variant: 'before' | 'after'; bar?: number }
interface Props {
  score: Score;
  selection: Selection;
  range: MeasureRange | null;
  turns: ChatTurn[];
  setTurns: Dispatch<SetStateAction<ChatTurn[]>>;
  session: CodexSession;
  setSession: Dispatch<SetStateAction<CodexSession>>;
  sourceReferences: SourceReference[];
  setSourceReferences: Dispatch<SetStateAction<SourceReference[]>>;
  materials: Material[];
  attached: string[];
  onAttach: () => void;
  onToggleAttachment: (id: string) => void;
  onRecord: () => void;
  recording: boolean;
  onApply: (score: Score) => void;
  onLocate: (location: Selection) => void;
  onAudition: (audition: ProposalAudition, version: Score, span?: BarSpan) => void;
  activeAudition: ProposalAudition | null;
  onStopAudition: () => void;
  selectionPanel: ReactNode;
  scorePanel: ReactNode;
  materialsPanel: ReactNode;
}
const tabs = [
  { id: 'selection', label: '选区', Icon: Target },
  { id: 'score', label: '乐谱', Icon: FileMusic },
  { id: 'materials', label: '素材', Icon: FileAudio },
  { id: 'history', label: '记录', Icon: History },
] as const;
function reason(error: unknown) { return error instanceof Error ? error.message : String(error); }
const sessionLabels: Record<SessionContinuity, string> = { started: '新会话', continued: '续接会话', restored: '从项目恢复会话' };

export default function CodexDock(props: Props) {
  const { language, t } = usePreferences();
  const { score, selection, range, materials, attached, turns, setTurns, session, sourceReferences } = props;
  const [tab, setTab] = useState<Tab>('history');
  const [draft, setDraft] = useState('');
  const [scope, setScope] = useState<'selection' | 'score'>('selection');
  const [revisionId, setRevisionId] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<CodexModel[]>([]);
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState('');
  const [connection, setConnection] = useState<'checking' | 'ready' | 'unavailable'>(desktop ? 'checking' : 'unavailable');
  const [connectionError, setConnectionError] = useState('');
  const [requestId, setRequestId] = useState<string | null>(null);
  const [phase, setPhase] = useState('正在连接 Codex');
  const [activeTools, setActiveTools] = useState<CodexToolActivity[]>([]);
  const [applyError, setApplyError] = useState('');
  const pending = useRef<string | null>(null);
  const toolTrace = useRef<CodexToolActivity[]>([]);
  const history = useRef<HTMLDivElement>(null);
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const currentModel = catalog.find(item => item.model === model);
  const attachedMaterials = materials.filter(material => attached.includes(material.id));
  const wholeScore = scope === 'score';
  const editRange = wholeScore || revisionId ? undefined : range ?? undefined;
  const revisionTurn = turns.find(turn => turn.id === revisionId);
  const revisionDraft = useMemo(() => {
    if (!revisionTurn) return;
    try { return remainingProposal(score, revisionTurn, { measuresOnly: true }); }
    catch { return undefined; }
  }, [score, revisionTurn]);
  const revisionTarget = revisionDraft ? t('修订第 {bars} 小节', {
    bars: [...new Set(revisionDraft.measures.map(edit => edit.bar + 1))].join(t('、')),
  }) : t('没有可修订的小节');
  const selectionTarget = editRange ? rangeLabel(score, editRange, t)
    : trackLabel(getTrack(score, selection.trackId), t) + ' · ' + t('第 {n} 小节', { n: selection.bar + 1 });
  const target = revisionId ? revisionTarget : wholeScore ? t('整份乐谱') : selectionTarget;
  const runningTool = activeTools.find(activity => activity.status === 'running');
  const connect = useCallback(async () => {
    if (!desktop) return;
    setConnection('checking');
    setConnectionError('');
    try {
      const models = await modelCatalog();
      if (!models.length) throw new Error('当前 Codex 账号没有可用模型');
      setCatalog(models);
      const preferred = models.find(item => item.model === 'gpt-6.3-astra')
        ?? models.find(item => item.isDefault) ?? models[0];
      setModel(previous => models.some(item => item.model === previous) ? previous : preferred.model);
      setEffort(preferred.defaultReasoningEffort);
      setConnection('ready');
    } catch (error) {
      setConnectionError(reason(error));
      setConnection('unavailable');
    }
  }, []);
  useEffect(() => { void connect(); }, [connect]);
  useEffect(() => {
    if (!desktop) return;
    const clean = onCodexProgress(event => {
      if (event.requestId !== pending.current) return;
      if (event.phase === 'session') setPhase(sessionLabels[event.state]);
      else if (event.phase === 'audio') setPhase('Codex 正在分析音频和乐谱');
      else if (event.phase === 'thinking') setPhase('Codex 正在理解乐谱');
      else if (event.phase === 'tool') {
        const { toolId, tool, label, status, summary } = event;
        const activity = { toolId, tool, label, status, summary };
        const previous = toolTrace.current;
        const next = previous.some(item => item.toolId === toolId)
          ? previous.map(item => item.toolId === toolId ? activity : item) : [...previous, activity];
        toolTrace.current = next;
        setActiveTools(next);
        setPhase('Codex 正在根据分析结果继续工作');
      }
    });
    return () => { void clean.then(unlisten => unlisten()); };
  }, []);
  useEffect(() => {
    if (tab === 'history' && history.current) history.current.scrollTop = history.current.scrollHeight;
  }, [turns, tab, phase, activeTools]);
  useEffect(() => () => {
    const request = pending.current;
    pending.current = null;
    if (request) void stopCodex(request).catch(() => {});
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const message = draft.trim();
    if (!desktop || connection !== 'ready' || !model || pending.current || !message || (revisionId && !revisionDraft)) return;
    const turnId = id();
    const snapshot = JSON.stringify(score);
    const pendingProposals = turns.filter(turn => turn.proposal && !turn.status).slice(-8);
    if (revisionTurn && !pendingProposals.includes(revisionTurn)) pendingProposals.unshift(revisionTurn);
    let previousProposal: ScoreProposal | undefined = revisionDraft;
    const barStates = new Map<string, { matchedBars: number[]; conflictBars: number[] }>();
    for (const turn of pendingProposals.reverse()) {
      try {
        const review = reviewProposal(score, turn);
        barStates.set(turn.id, {
          matchedBars: review.bars.filter(bar => bar.state === 'matching').map(bar => bar.bar),
          conflictBars: review.bars.filter(bar => bar.state === 'conflict').map(bar => bar.bar),
        });
        if (!revisionDraft && turn === pendingProposals[0]) previousProposal = remainingProposal(score, turn, { range: editRange });
      } catch { /* Preserve the history even if an old proposal is no longer readable. */ }
    }
    setDraft('');
    setTab('history');
    setApplyError('');
    toolTrace.current = [];
    setActiveTools([]);
    setTurns(previous => [...previous.slice(-99), { id: turnId, user: message, target, range: editRange }]);
    pending.current = turnId;
    setRequestId(turnId);
    setPhase('正在准备会话');
    try {
      const response = await askCodex({
        requestId: turnId, conversationId: session.id,
        previousTurnId: [...turns].reverse().find(turn => turn.reply !== undefined)?.id,
        model, effort: effort || currentModel?.defaultReasoningEffort || 'medium', message,
        context: {
          score,
          interfaceLanguage: language,
          target: revisionDraft ? { scope: 'revision', measures: revisionDraft.measures.map(({ trackId, bar }) => ({ trackId, bar })) }
            : wholeScore ? { scope: 'score' } : editRange ? { scope: 'range', ...editRange }
            : { scope: 'auto', trackId: selection.trackId, bar: selection.bar, start: selection.start, voice: noteVoice(selection) },
          previousDraftProposal: previousProposal ?? null,
          workingNotes: session.workingNotes,
          conversationHistory: recoveryHistory(turns),
          proposalStates: turns.filter(turn => turn.proposal).map(({ id, status }) => ({
            id, status: status ?? 'pending', ...barStates.get(id),
          })),
          sourceReferences,
        },
        audioAttachments: materials.map(material => ({ ...material, selected: attached.includes(material.id) })),
      });
      if (pending.current !== turnId) return;
      let proposal: ScoreProposal | undefined;
      let error = response.proposalError;
      if (response.proposal) {
        try {
          if (revisionDraft) validateProposalRevision(response.proposal, revisionDraft);
          applyProposal(score, response.proposal, editRange);
          proposal = response.proposal;
          if (revisionDraft) setRevisionId(current => current === revisionId ? null : current);
        }
        catch (failure) { error = reason(failure); }
      }
      if (typeof response.workingNotes === 'string') {
        props.setSession(previous => previous.id === session.id ? { ...previous, workingNotes: response.workingNotes ?? undefined } : previous);
      }
      if (response.sourceReferences?.length) {
        props.setSourceReferences(previous => mergeSourceReferences(previous, response.sourceReferences!));
      }
      const trace = response.tools ?? toolTrace.current;
      setTurns(previous => previous.map(turn => turn.id === turnId
        ? { ...turn, reply: response.reply, error, proposal, base: proposal ? snapshot : undefined,
          tools: trace, sessionState: response.sessionState } : turn));
    } catch (error) {
      if (pending.current !== turnId) return;
      const trace = toolTrace.current.map(item => item.status === 'running' ? { ...item, status: 'failed' as const, summary: reason(error) } : item);
      setTurns(previous => previous.map(turn => turn.id === turnId ? { ...turn, error: reason(error), tools: trace } : turn));
    } finally {
      if (pending.current === turnId) {
        pending.current = null;
        setRequestId(null);
      }
    }
  }
  function revise(turn: ChatTurn) {
    if (pending.current) return;
    try {
      if (!remainingProposal(score, turn, { measuresOnly: true })) {
        setApplyError('没有可修订的小节');
        return;
      }
      setRevisionId(turn.id);
      setApplyError('');
      composerInput.current?.focus();
    } catch (failure) { setApplyError(reason(failure)); }
  }

  function applyWhole(turn: ChatTurn, version: Score) {
    try {
      props.onApply(version);
      setTurns(previous => previous.map(item => item.id === turn.id ? { ...item, status: 'applied' } : item));
      setApplyError('');
    } catch (error) { setApplyError(reason(error)); }
  }
  function auditionProposal(turn: ChatTurn, variant: ProposalAudition['variant']) {
    if (!turn.proposal) return;
    if (props.activeAudition?.id === turn.id && props.activeAudition.variant === variant && props.activeAudition.bar === undefined) {
      props.onStopAudition();
      return;
    }
    try {
      const review = reviewProposal(score, turn);
      const span = turn.range ?? proposalBarSpan(review.before, turn.proposal);
      props.onAudition({ id: turn.id, variant }, variant === 'before' ? review.before : review.after, span);
      setApplyError('');
    } catch (error) { setApplyError(reason(error)); }
  }
  function discard(turn: ChatTurn) {
    if (props.activeAudition?.id === turn.id) props.onStopAudition();
    setTurns(previous => previous.map(item => item.id === turn.id ? { ...item, status: 'discarded' } : item));
    if (revisionId === turn.id) setRevisionId(null);
    setApplyError('');
  }

  const latestPending = turns.findLast(turn => turn.proposal && !turn.status)?.id;
  return <aside className="right-dock" aria-label={t('Codex 会话')}>
    <header className="dock-header"><span className="dock-title"><MessageCircle size={18} /> {t('会话')}</span>
      <div className="dock-actions">
        <span className={'connection-dot ' + connection} title={connection === 'ready' ? t('Codex 已连接') : t('Codex 连接状态')} />
        <button className="icon-button" aria-label={t('刷新 Codex 连接')} title={t('刷新 Codex 连接')} disabled={!desktop || connection === 'checking'} onClick={() => void connect()}><RefreshCw size={15}/></button>
        <button className="icon-button" disabled={!!requestId || !turns.length} title={t('新会话')} aria-label={t('新会话')} onClick={() => {
          props.onStopAudition(); setTurns([]); props.setSession(newCodexSession()); setApplyError(''); setRevisionId(null);
        }}><Plus size={18}/></button>
      </div>
    </header>
    <nav className="dock-tabs" aria-label={t('会话工作区')}>
      {tabs.map(({ id: key, Icon, label }) => <button key={key} type="button" className={tab === key ? 'active' : ''}
        aria-pressed={tab === key} onClick={() => setTab(key)}><Icon size={18}/><span>{t(label)}</span></button>)}
    </nav>
    <div className="dock-body" ref={history}>
      {tab === 'selection' && props.selectionPanel}
      {tab === 'score' && props.scorePanel}
      {tab === 'materials' && props.materialsPanel}
      {tab === 'history' && <>
        {turns.length === 0 && <div className="chat-empty">
          <div className="assistant-icon"><MusicMark /></div>
          <h2>{t('和 Codex 一起写音乐')}</h2>
          <p>{t('选中乐句或小节，聊聊你想怎么修改。')}</p>
          <div className="prompt-suggestions">
            {['把当前乐句变得更轻快', '调整这段旋律的结尾', '分析这首乐曲的旋律结构'].map(prompt =>
              <button key={prompt} onClick={() => setDraft(t(prompt))}>{t(prompt)}<ChevronDown size={13} className="suggest-arrow"/></button>)}
          </div>
        </div>}
        {turns.map(turn => <article className="chat-turn" key={turn.id}>
          <div className="message-label">{t('你')} <span>{t(turn.target)}</span></div>
          <div className="user-message">{turn.user}</div>
          {(turn.reply || turn.error || turn.id === requestId) && <div className="assistant-message">
            <div className="message-label">Codex {turn.sessionState && <span>{t(sessionLabels[turn.sessionState])}</span>}</div>
            <ToolTrace activities={turn.id === requestId ? activeTools : turn.tools ?? []} running={turn.id === requestId}/>
            {turn.reply && <p>{turn.reply}</p>}
            {turn.id === requestId && <div className="thinking"><Loader2 className="spin" size={14}/>{runningTool ? t('调用工具：{name}', { name: t(runningTool.label) }) : t(phase)}</div>}
            {turn.error && <div className="error-text" role="alert">{t(turn.error)}</div>}
            {turn.proposal && <div className="proposal">
              <div className="proposal-title"><FileMusic size={15}/> {t('乐谱修改方案')}</div>
              <p>{[turn.proposal.measures.length ? quantity(language,
                new Set(turn.proposal.measures.map(edit => edit.bar)).size, '个小节修改', 'measure edited', 'measures edited') : '',
                turn.proposal.appendBars ? t('新增 {measures}', { measures: quantity(language, turn.proposal.appendBars, '小节', 'measure') }) : '',
                turn.proposal.bpm != null ? turn.proposal.bpm + ' BPM' : '',
                turn.proposal.tempoChanges != null ? t('更新速度标记') : '',
                turn.proposal.meter || '', turn.proposal.key ? t('调号 {key}', { key: turn.proposal.key }) : '',
                turn.proposal.title != null ? t('更新标题') : ''].filter(Boolean).join(' · ') || t('乐谱调整')}</p>
              {turn.status === 'applied' ? <span className="applied"><Check size={14}/> {t('已应用修改')}</span>
                : turn.status === 'discarded' ? <span className="muted">{t('剩余提案已舍弃')}</span>
                : <>
                  <div className="proposal-actions proposal-audition">
                    {(['before', 'after'] as const).map(variant => {
                      const playing = props.activeAudition?.id === turn.id && props.activeAudition.variant === variant
                        && props.activeAudition.bar === undefined;
                      return <button key={variant} className="secondary-button" aria-pressed={playing}
                        onClick={() => auditionProposal(turn, variant)}>
                        {playing ? <Square size={12}/> : <Play size={12}/>}
                        {t(variant === 'before' ? '试听原谱' : '试听提案')}
                      </button>;
                    })}
                  </div>
                  <ProposalReview turn={turn} score={score} defaultOpen={turn.id === latestPending} t={t}
                    audition={props.activeAudition} onAudition={props.onAudition} onStopAudition={props.onStopAudition}
                    onLocate={props.onLocate}
                    onApply={version => { props.onApply(version); setApplyError(''); }}
                    onApplyWhole={version => applyWhole(turn, version)} onDiscard={() => discard(turn)}
                    onRevise={desktop && !requestId ? () => revise(turn) : undefined}/>
                </>}
            </div>}
          </div>}
        </article>)}
      </>}
    </div>
    <div className="composer-area">
      {applyError && <div className="composer-notice error-text">{t(applyError)}</div>}
      {connection !== 'ready' && <div className="composer-notice" role="status">
        {connection === 'checking' ? t('正在读取本机 Codex 模型目录…') : desktop ? t(connectionError || 'Codex 尚未连接') : t('桌面应用中连接本机 Codex')}
      </div>}
      <form className="composer" onSubmit={submit}>
        {materials.length > 0 && <div className="composer-attachments">
          {attachedMaterials.map(material => <div key={material.id} className="attachment-chip"><FileAudio size={15}/>
            <span>{material.name}</span><button type="button" className="icon-button" aria-label={t('移除附件 {name}', { name: material.name })}
              onClick={() => props.onToggleAttachment(material.id)}><X size={13}/></button></div>)}
          <small>
            {currentModel?.inputModalities?.includes('audio')
              ? attachedMaterials.length ? t('优先参考选中素材，按需分析原音频。') : t('项目素材可按需参考。')
              : t('当前模型可按需读取数值声学证据。')}
          </small>
        </div>}
        <div className="composer-context">
          {revisionId ? <div className="proposal-revision-scope"><Target size={14}/><span title={target}>{target}</span>
            <button className="icon-button" type="button" aria-label={t('清除提案修订范围')} onClick={() => setRevisionId(null)}>
              <X size={13}/>
            </button>
          </div> : <><div className="scope-picker"><AtSign size={15}/>
            <select aria-label={t('会话目标')} value={scope} onChange={event => setScope(event.target.value as typeof scope)}>
              <option value="selection">{t('自动')}</option><option value="score">{t('整份乐谱')}</option>
            </select>
          </div>
          <span>{target}</span>
          </>}
        </div>
        <textarea ref={composerInput} value={draft} onChange={event => setDraft(event.target.value)} placeholder={t('让 Codex 帮你识谱或修改乐谱…')}
          aria-label={t('Codex 消息')} rows={3} onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}/>
        <div className="composer-footer">
          <button type="button" className="icon-button" title={t('添加音频素材')} aria-label={t('添加音频素材')} onClick={props.onAttach}><Plus size={21}/></button>
          <button type="button" className={'icon-button ' + (props.recording ? 'recording' : '')} title={props.recording ? t('停止录音') : t('录音')}
            aria-label={props.recording ? t('停止录音') : t('录音')} onClick={props.onRecord}>{props.recording ? <Square size={15}/> : <Mic size={17}/>}</button>
          <div className="model-picker">
            {catalog.length ? <>
              <select aria-label={t('Codex 模型')} value={model} disabled={!!requestId} onChange={event => {
                setModel(event.target.value);
                setEffort(catalog.find(item => item.model === event.target.value)?.defaultReasoningEffort ?? 'medium');
              }}>{catalog.map(item => <option key={item.id} value={item.model}>{item.displayName || item.model}</option>)}</select>
              {!!currentModel?.supportedReasoningEfforts?.length && <select aria-label={t('推理强度')} value={effort} disabled={!!requestId}
                onChange={event => setEffort(event.target.value)}>
                {currentModel.supportedReasoningEfforts.map(item => <option key={item.reasoningEffort} value={item.reasoningEffort}>{item.reasoningEffort}</option>)}</select>}
            </> : <span>Codex <ChevronDown size={14}/></span>}
          </div>
          {requestId ? <button type="button" className="send-button" aria-label={t('停止会话')} onClick={() => void stopCodex(requestId)}><Square size={15} fill="currentColor"/></button>
            : <button type="submit" className="send-button" disabled={connection !== 'ready' || !draft.trim() || (!!revisionId && !revisionDraft)}
              aria-label={t('发送给 Codex')}><ArrowUp size={20}/></button>}
        </div>
      </form>
      <div className="context-footer">{quantity(language, barCount(score), '小节', 'measure')} · {quantity(language, score.tracks.length, '音轨', 'track')}</div>
    </div>
  </aside>;
}
function MusicMark() { return <img src="/icon.png" alt="" width={38} height={38}/>; }

function ToolTrace({ activities, running }: { activities: CodexToolActivity[]; running: boolean }) {
  const { t } = usePreferences();
  if (!activities.length) return null;
  const completed = activities.filter(activity => activity.status === 'completed').length;
  return <details className="tool-trace" open={running || undefined}>
    <summary><Activity size={14}/><span>{t('声学分析')}</span><small>{t('{completed}/{total} 次工具调用', { completed, total: activities.length })}</small><ChevronDown size={13}/></summary>
    <ul>{activities.map(item => <li key={item.toolId}>
      <span className={'tool-status ' + item.status}>{item.status === 'running' ? <Loader2 size={13} className="spin"/>
        : item.status === 'completed' ? <Check size={13}/> : <X size={13}/>}</span>
      <div><strong>{t(item.label)}</strong>{item.summary && <small>{t(item.summary)}</small>}</div>
    </li>)}</ul>
  </details>;
}
