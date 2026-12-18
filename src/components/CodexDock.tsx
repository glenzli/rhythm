import { useCallback, useEffect, useRef, useState, type Dispatch, type FormEvent, type ReactNode, type SetStateAction } from 'react';
import { Activity, ArrowUp, AtSign, Check, ChevronDown, FileAudio, FileMusic, History, Loader2, MessageCircle, Mic,
  Plus, RefreshCw, Square, Target, X } from 'lucide-react';
import { applyProposal, barCount, getTrack, id, rangeLabel, type MeasureRange, type Score, type Selection, type ScoreProposal } from '../music/score';
import { newCodexSession, type Material } from '../project/storage';
import { askCodex, desktop, modelCatalog, onCodexProgress, stopCodex, recoveryHistory, mergeSourceReferences,
  type CodexModel, type ChatTurn, type CodexToolActivity, type CodexSession, type SessionContinuity, type SourceReference } from '../codex/client';

type Tab = 'selection' | 'score' | 'materials' | 'history';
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
  const { score, selection, range, materials, attached, turns, setTurns, session, sourceReferences } = props;
  const [tab, setTab] = useState<Tab>('history');
  const [draft, setDraft] = useState('');
  const [scope, setScope] = useState<'selection' | 'score'>('selection');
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
  const currentModel = catalog.find(item => item.model === model);
  const attachedMaterials = materials.filter(material => attached.includes(material.id));
  const wholeScore = scope === 'score';
  const editRange = wholeScore ? undefined : range ?? undefined;
  const target = wholeScore ? '整份乐谱' : editRange ? rangeLabel(score, editRange)
    : getTrack(score, selection.trackId).name + ' · 第 ' + (selection.bar + 1) + ' 小节';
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
        setPhase(status === 'running' ? `正在${label}` : 'Codex 正在根据分析结果继续工作');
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
    if (!desktop || connection !== 'ready' || !model || pending.current || !message) return;
    const turnId = id();
    const snapshot = JSON.stringify(score);
    const previousProposal = [...turns].reverse().find(turn => turn.proposal && !turn.status && turn.base === snapshot)?.proposal;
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
          target: wholeScore ? { scope: 'score' } : editRange ? { scope: 'range', ...editRange }
            : { scope: 'auto', trackId: selection.trackId, bar: selection.bar, start: selection.start },
          previousDraftProposal: previousProposal ?? null,
          workingNotes: session.workingNotes,
          conversationHistory: recoveryHistory(turns),
          proposalStates: turns.filter(turn => turn.proposal).map(({ id, status }) => ({ id, status: status ?? 'pending' })),
          sourceReferences,
        },
        audioAttachments: materials.map(material => ({ ...material, selected: attached.includes(material.id) })),
      });
      if (pending.current !== turnId) return;
      let proposal: ScoreProposal | undefined;
      let error = response.proposalError;
      if (response.proposal) {
        try { applyProposal(score, response.proposal, editRange); proposal = response.proposal; }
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
  function apply(turn: ChatTurn) {
    if (!turn.proposal || turn.base !== JSON.stringify(score)) {
      setApplyError('乐谱已经发生变化，请让 Codex 根据当前乐谱更新方案。');
      return;
    }
    try {
      props.onApply(applyProposal(score, turn.proposal, turn.range));
      setTurns(previous => previous.map(item => item.id === turn.id ? { ...item, status: 'applied' } : item));
      setApplyError('');
    } catch (error) { setApplyError(reason(error)); }
  }

  return <aside className="right-dock" aria-label="Codex 会话">
    <header className="dock-header"><span className="dock-title"><MessageCircle size={18} /> 会话</span>
      <div className="dock-actions">
        <span className={'connection-dot ' + connection} title={connection === 'ready' ? 'Codex 已连接' : 'Codex 连接状态'} />
        <button className="icon-button" aria-label="刷新 Codex 连接" title="刷新 Codex 连接" disabled={!desktop || connection === 'checking'} onClick={() => void connect()}><RefreshCw size={15}/></button>
        <button className="icon-button" disabled={!!requestId || !turns.length} title="新会话" aria-label="新会话" onClick={() => { setTurns([]); props.setSession(newCodexSession()); }}><Plus size={18}/></button>
      </div>
    </header>
    <nav className="dock-tabs" aria-label="会话工作区">
      {tabs.map(({ id: key, Icon, label }) => <button key={key} type="button" className={tab === key ? 'active' : ''}
        aria-pressed={tab === key} onClick={() => setTab(key)}><Icon size={18}/><span>{label}</span></button>)}
    </nav>
    <div className="dock-body" ref={history}>
      {tab === 'selection' && props.selectionPanel}
      {tab === 'score' && props.scorePanel}
      {tab === 'materials' && props.materialsPanel}
      {tab === 'history' && <>
        {turns.length === 0 && <div className="chat-empty">
          <div className="assistant-icon"><MusicMark /></div>
          <h2>和 Codex 一起写音乐</h2>
          <p>选中乐句或小节，聊聊你想怎么修改。</p>
          <div className="prompt-suggestions">
            {['把当前乐句变得更轻快', '为这段旋律写一个新的结尾', '分析这首乐曲的旋律结构'].map(prompt =>
              <button key={prompt} onClick={() => setDraft(prompt)}>{prompt}<ChevronDown size={13} className="suggest-arrow"/></button>)}
          </div>
        </div>}
        {turns.map(turn => <article className="chat-turn" key={turn.id}>
          <div className="message-label">你 <span>{turn.target}</span></div>
          <div className="user-message">{turn.user}</div>
          {(turn.reply || turn.error || turn.id === requestId) && <div className="assistant-message">
            <div className="message-label">Codex {turn.sessionState && <span>{sessionLabels[turn.sessionState]}</span>}</div>
            <ToolTrace activities={turn.id === requestId ? activeTools : turn.tools ?? []} running={turn.id === requestId}/>
            {turn.reply && <p>{turn.reply}</p>}
            {turn.id === requestId && <div className="thinking"><Loader2 className="spin" size={14}/>{phase}</div>}
            {turn.error && <div className="error-text" role="alert">{turn.error}</div>}
            {turn.proposal && <div className="proposal">
              <div className="proposal-title"><FileMusic size={15}/> 乐谱修改方案</div>
              <p>{[turn.proposal.measures.length ? turn.proposal.measures.length + ' 个小节修改' : '',
                turn.proposal.appendBars ? '新增 ' + turn.proposal.appendBars + ' 小节' : '',
                turn.proposal.bpm !== null ? turn.proposal.bpm + ' BPM' : '',
                turn.proposal.meter || '', turn.proposal.key ? '调号 ' + turn.proposal.key : '',
                turn.proposal.title !== null ? '更新标题' : ''].filter(Boolean).join(' · ') || '乐谱调整'}</p>
              {turn.status === 'applied' ? <span className="applied"><Check size={14}/> 已应用修改</span>
                : turn.status === 'discarded' ? <span className="muted">已舍弃</span>
                : <div className="proposal-actions">
                  <button className="primary-button" onClick={() => apply(turn)}>应用修改</button>
                  <button className="secondary-button" onClick={() => setTurns(previous => previous.map(item => item.id === turn.id ? { ...item, status: 'discarded' } : item))}>舍弃</button>
                </div>}
            </div>}
          </div>}
        </article>)}
      </>}
    </div>
    <div className="composer-area">
      {applyError && <div className="composer-notice error-text">{applyError}</div>}
      {connection !== 'ready' && <div className="composer-notice" role="status">
        {connection === 'checking' ? '正在读取本机 Codex 模型目录…' : desktop ? connectionError || 'Codex 尚未连接' : '桌面应用中连接本机 Codex'}
      </div>}
      <form className="composer" onSubmit={submit}>
        {materials.length > 0 && <div className="composer-attachments">
          {attachedMaterials.map(material => <div key={material.id} className="attachment-chip"><FileAudio size={15}/>
            <span>{material.name}</span><button type="button" className="icon-button" aria-label={'移除附件 ' + material.name}
              onClick={() => props.onToggleAttachment(material.id)}><X size={13}/></button></div>)}
          <small>
            {currentModel?.inputModalities?.includes('audio')
              ? attachedMaterials.length ? '优先参考选中素材，按需分析原音频。' : '项目素材可按需参考。'
              : '当前模型可按需读取数值声学证据。'}
          </small>
        </div>}
        <div className="composer-context">
          <div className="scope-picker"><AtSign size={15}/>
            <select aria-label="会话目标" value={scope} onChange={event => setScope(event.target.value as typeof scope)}>
              <option value="selection">自动</option><option value="score">整份乐谱</option>
            </select>
          </div>
          <span>{target}</span>
        </div>
        <textarea value={draft} onChange={event => setDraft(event.target.value)} placeholder="让 Codex 帮你创作或修改乐谱..."
          aria-label="Codex 消息" rows={3} onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}/>
        <div className="composer-footer">
          <button type="button" className="icon-button" title="添加音频素材" aria-label="添加音频素材" onClick={props.onAttach}><Plus size={21}/></button>
          <button type="button" className={'icon-button ' + (props.recording ? 'recording' : '')} title={props.recording ? '停止录音' : '录音'}
            aria-label={props.recording ? '停止录音' : '录音'} onClick={props.onRecord}>{props.recording ? <Square size={15}/> : <Mic size={17}/>}</button>
          <div className="model-picker">
            {catalog.length ? <>
              <select aria-label="Codex 模型" value={model} disabled={!!requestId} onChange={event => {
                setModel(event.target.value);
                setEffort(catalog.find(item => item.model === event.target.value)?.defaultReasoningEffort ?? 'medium');
              }}>{catalog.map(item => <option key={item.id} value={item.model}>{item.displayName || item.model}</option>)}</select>
              {!!currentModel?.supportedReasoningEfforts?.length && <select aria-label="推理强度" value={effort} disabled={!!requestId}
                onChange={event => setEffort(event.target.value)}>
                {currentModel.supportedReasoningEfforts.map(item => <option key={item.reasoningEffort} value={item.reasoningEffort}>{item.reasoningEffort}</option>)}</select>}
            </> : <span>Codex <ChevronDown size={14}/></span>}
          </div>
          {requestId ? <button type="button" className="send-button" aria-label="停止会话" onClick={() => void stopCodex(requestId)}><Square size={15} fill="currentColor"/></button>
            : <button type="submit" className="send-button" disabled={connection !== 'ready' || !draft.trim()} aria-label="发送给 Codex"><ArrowUp size={20}/></button>}
        </div>
      </form>
      <div className="context-footer">{barCount(score)} 小节 · {score.tracks.length} 音轨</div>
    </div>
  </aside>;
}
function MusicMark() { return <img src="/icon.png" alt="" width={38} height={38}/>; }

function ToolTrace({ activities, running }: { activities: CodexToolActivity[]; running: boolean }) {
  if (!activities.length) return null;
  const completed = activities.filter(activity => activity.status === 'completed').length;
  return <details className="tool-trace" open={running || undefined}>
    <summary><Activity size={14}/><span>声学分析</span><small>{completed}/{activities.length} 次工具调用</small><ChevronDown size={13}/></summary>
    <ul>{activities.map(item => <li key={item.toolId}>
      <span className={'tool-status ' + item.status}>{item.status === 'running' ? <Loader2 size={13} className="spin"/>
        : item.status === 'completed' ? <Check size={13}/> : <X size={13}/>}</span>
      <div><strong>{item.label}</strong>{item.summary && <small>{item.summary}</small>}</div>
    </li>)}</ul>
  </details>;
}
