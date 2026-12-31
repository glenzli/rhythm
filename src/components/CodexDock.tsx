import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type FormEvent, type ReactNode, type SetStateAction } from 'react';
import { Activity, ArrowUp, AtSign, AudioLines, Check, ChevronDown, FileAudio, FileMusic, History, Layers, Loader2, Lock, MessageCircle, Mic,
  Music2, Play, Plus, RefreshCw, Square, SquareDashed, Target, X } from 'lucide-react';
import { applyProposal, barCount, barTicks, getTrack, id, noteVoice, rangeLabel, trackLabel, type MeasureRange, type Score, type Selection, type ScoreProposal } from '../music/score';
import { proposalBarSpan, type BarSpan } from '../music/playbackPlan';
import { remainingProposal, reviewProposal, validateProposalRevision } from '../music/proposalReview';
import { applyNoteEdits, isNoteProposal, noteSpan, selectedNoteAt, validateNoteScope, type NoteAddress, type NoteProposal, type NoteScope } from '../music/noteEdits';
import { capturePassage, passageScopeKey, passageVersionLabel, replacePassage, resolvePassage, samePassage,
  type PassageTrial, type PassageVersion, type PassageVersions } from '../music/passageVersions';
import { sourceAlignment, sourceReferenceFor } from '../music/sourceAlignment';
import { newCodexSession, type Material } from '../project/storage';
import type { CaptureStatus } from '../project/useMicrophoneCapture';
import type { ComposerRecording, FinishedRecording } from '../project/mixedRecording';
import { quantity } from '../i18n';
import { proposalModes, usePreferences, type CodexPreferences, type ProposalMode } from '../preferences';
import { askCodex, codexModelEffort, desktop, modelCatalog, onCodexProgress, preferredCodexModel, steerCodex, stopCodex, recoveryHistory, mergeSourceReferences,
  type CodexModel, type ChatTurn, type CodexToolActivity, type CodexSession, type SessionContinuity, type SourceReference } from '../codex/client';
import CodexModelPicker from './CodexModelPicker';
import NoteProposalReview from './NoteProposalReview';
import ProposalCard from './ProposalCard';
import ProposalReview from './ProposalReview';

type Tab = 'selection' | 'score' | 'materials' | 'versions' | 'history';
export interface ProposalAudition { id: string; variant: 'before' | 'after'; bar?: number }
interface Props {
  score: Score;
  selection: Selection;
  range: MeasureRange | null;
  pickingNotes: boolean;
  notes: NoteAddress[];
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
  onCompareReference: (materialId: string) => void;
  capture: CaptureStatus | null;
  onRecord: () => void;
  onContinuousVoice: (receive: (material: Material) => void) => void;
  voicePlaybackActive: boolean;
  recordingDraft: ComposerRecording | null;
  onRecordingUsed: (id: string) => void;
  onRecordingResults: (results: FinishedRecording[], originals?: Material[]) => void;
  onApply: (score: Score) => void;
  onAcceptProposal: (turn: ChatTurn, requestedStructureRevision?: number) => Promise<boolean>;
  structureRevision: number;
  undoableProposalId?: string;
  onUndoProposal: (id: string) => void;
  onLocate: (location: Selection) => void;
  onAudition: (audition: ProposalAudition, version: Score, span?: BarSpan) => void;
  activeAudition: ProposalAudition | null;
  onStopAudition: () => void;
  onNoteAudition: (variant: ProposalAudition['variant'], turn: ChatTurn, editIds?: number[]) => void;
  activeNoteAudition: ProposalAudition | null;
  onNoteReviewSelection: (turn: ChatTurn, editIds?: number[]) => void;
  passageTrial?: PassageTrial;
  trialRange?: MeasureRange;
  barIds: string[];
  passages: PassageVersions[];
  onSavePassage: (trial: PassageTrial, before: PassageVersion, after: PassageVersion) => void;
  onStopPassageTrial: () => void;
  onViewPassage: (selection: { passageId: string; versionId: string }) => void;
  passagePanel: ReactNode;
  selectionPanel: ReactNode;
  scorePanel: ReactNode;
  materialsPanel: ReactNode;
}
const tabs = [
  { id: 'selection', label: '选区', Icon: Target },
  { id: 'score', label: '乐谱', Icon: FileMusic },
  { id: 'materials', label: '素材', Icon: FileAudio },
  { id: 'versions', label: '版本', Icon: Layers },
  { id: 'history', label: '记录', Icon: History },
] as const;
function reason(error: unknown) { return error instanceof Error ? error.message : String(error); }
const sessionLabels: Record<SessionContinuity, string> = { started: '新会话', continued: '续接会话', restored: '从项目恢复会话' };

interface TurnFocus {
  label: string;
  selection: Selection;
  range?: MeasureRange;
  wholeScore: boolean;
  revisionId: string | null;
  noteScope?: NoteScope;
  passageTrial?: PassageTrial;
}

interface Outgoing {
  id: string;
  typed: string;
  message: string;
  recording?: Material;
  afterTurn?: string;
  focus?: TurnFocus;
}

interface ActiveTurn {
  id: string;
  focus: TurnFocus;
  firstMessage: string;
  additions: Outgoing[];
  recordings: Map<string, Material>;
  transcripts: Map<string, string>;
}

function turnText(turn: ActiveTurn) {
  return [turn.firstMessage, ...turn.additions.map(input => input.recording
    ? turn.transcripts.get(input.recording.id) || input.recording.name : input.message)].join('\n\n');
}

function sourceWindows(score: Score, scope: NoteScope, references: SourceReference[]) {
  if (!scope.referenceMaterialId) return;
  const capacity = barTicks(score.meter);
  const alignments = new Map<SourceReference, ReturnType<typeof sourceAlignment>>();
  const windows = scope.notes.flatMap((address, index) => {
    const reference = sourceReferenceFor(references, { startBar: address.bar, endBar: address.bar }, score.meter, scope.referenceMaterialId);
    const note = selectedNoteAt(score, address);
    if (!reference || !note) return [];
    const alignment = alignments.get(reference) ?? sourceAlignment(score, reference);
    alignments.set(reference, alignment);
    const start = address.bar * capacity + address.start;
    return [{ noteId: index + 1, startSeconds: alignment.secondsAt(start), endSeconds: alignment.secondsAt(start + note.duration) }];
  });
  return windows.length ? windows : undefined;
}

export default function CodexDock(props: Props) {
  const { language, t, codex, humKey, proposalMode, setProposalMode } = usePreferences();
  const { score, selection, range, pickingNotes, notes, materials, attached, turns, setTurns, session, sourceReferences,
    passageTrial, trialRange, passages, barIds } = props;
  const trialScope = passageTrial?.scope;
  const [tab, setTab] = useState<Tab>('history');
  const [draft, setDraft] = useState('');
  const [scope, setScope] = useState<'selection' | 'score'>('selection');
  const [revisionId, setRevisionId] = useState<string | null>(null);
  const [lockPitch, setLockPitch] = useState(false);
  const [lockRhythm, setLockRhythm] = useState(false);
  const [chosenReference, setChosenReference] = useState<string>();
  const [catalog, setCatalog] = useState<CodexModel[]>([]);
  const [pick, setPick] = useState<{ defaults: CodexPreferences; model: string; effort: string } | null>(null);
  const [connection, setConnection] = useState<'checking' | 'ready' | 'unavailable'>(desktop ? 'checking' : 'unavailable');
  const [connectedPath, setConnectedPath] = useState<string | null>(null);
  const [connectionError, setConnectionError] = useState('');
  const [requestId, setRequestId] = useState<string | null>(null);
  const [outbox, setOutbox] = useState<Outgoing[]>([]);
  const [outboxError, setOutboxError] = useState('');
  const [forwarding, setForwarding] = useState(false);
  const [phase, setPhase] = useState('正在连接 Codex');
  const [activeTools, setActiveTools] = useState<CodexToolActivity[]>([]);
  const [applyError, setApplyError] = useState('');
  const pending = useRef<ActiveTurn | null>(null);
  // Queued inputs keep the continuation they were sent from, even while a different version becomes active.
  const passageHeads = useRef(new WeakMap<PassageTrial, string>());
  const voicePassageFocus = useRef<TurnFocus | undefined>(undefined);
  const forwardingInput = useRef<string | null>(null);
  const mounted = useRef(false);
  const lookup = useRef(0);
  const toolTrace = useRef<CodexToolActivity[]>([]);
  const history = useRef<HTMLDivElement>(null);
  const composerInput = useRef<HTMLTextAreaElement>(null);
  const insertedRecording = useRef<string | null>(null);
  const selectionPreference = pick?.defaults === codex ? pick : codex;
  const currentModel = preferredCodexModel(catalog, selectionPreference.model);
  const effort = currentModel ? codexModelEffort(currentModel, selectionPreference.effort) : '';
  const connected = connection === 'ready' && connectedPath === codex.path;
  const attachedMaterials = materials.filter(material => attached.includes(material.id));
  const pickedSpan = noteSpan(notes);
  const alignedReference = pickedSpan && sourceReferenceFor(sourceReferences, pickedSpan, score.meter);
  const availableReference = alignedReference?.materialId ?? attachedMaterials.find(material => !material.mixedSource)?.id
    ?? (materials.length === 1 && !materials[0].mixedSource ? materials[0].id : undefined);
  const referenceId = chosenReference === '' ? undefined : materials.find(material => material.id === chosenReference)?.id ?? availableReference;
  const noteScope: NoteScope | undefined = !trialScope && notes.length ? { notes, lockPitch, lockRhythm, referenceMaterialId: referenceId } : undefined;
  const recordingIds = (referenceMaterialId?: string) => attachedMaterials.filter(material => material.mixedSource
    && material.id !== referenceMaterialId).map(material => material.id);
  const mixedRecordingIds = recordingIds(noteScope?.referenceMaterialId);
  const notesPrompt = t('按录音里的要求，只校正圈选的音符。');
  const supportsAudio = currentModel?.inputModalities?.includes('audio');
  const recordingDraft = props.recordingDraft;
  const melodyMaterialIds = recordingDraft?.melodyIds.filter(id => attachedMaterials.some(material => material.id === id)) ?? [];
  const humPrompt = melodyMaterialIds.length && !revisionId ? t('把刚录下的哼唱转成可编辑的旋律，从当前选区或小节开始。') : '';
  const recordingPrompt = mixedRecordingIds.length || humPrompt
    ? noteScope ? notesPrompt : mixedRecordingIds.length ? t('按录音里的要求继续。如果只有哼唱，请整理成可编辑的旋律。') : humPrompt : '';
  const recordingMixed = props.capture?.kind === 'mixed';
  const recordingMelody = props.capture?.kind === 'melody';
  const recordingForComposer = recordingMixed || recordingMelody;
  const continuousVoice = props.capture?.kind === 'continuous';
  const finishing = props.capture?.phase === 'finishing';
  const recordDisabled = props.capture ? !recordingForComposer || finishing : !!requestId;
  const wholeScore = !trialScope && !pickingNotes && scope === 'score';
  const activeRevisionId = pickingNotes || trialScope ? null : revisionId;
  const editRange = trialScope ? trialRange : wholeScore || activeRevisionId || pickingNotes ? undefined : range ?? undefined;
  const revisionTurn = turns.find(turn => turn.id === activeRevisionId);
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
  const trialGroup = trialScope && passages.find(group => group.id === passageScopeKey(trialScope));
  const passageTarget = (range: MeasureRange, group?: PassageVersions, versionId?: string) => t('试版本 · {version} · {range}', {
    version: passageVersionLabel(group?.versions.findIndex(version => version.id === versionId) ?? -1, t),
    range: rangeLabel(score, range, t),
  });
  const target = trialScope ? trialRange ? passageTarget(trialRange, trialGroup, trialGroup?.workingId) : t('试写乐段的位置已变化。')
    : pickingNotes ? t('已圈选 {n} 个音符', { n: notes.length })
    : activeRevisionId ? revisionTarget : wholeScore ? t('整份乐谱') : selectionTarget;
  const focus: TurnFocus = { label: target, selection, range: editRange, wholeScore, revisionId: activeRevisionId, noteScope, passageTrial };
  const appendingToTurn = !!requestId && (!passageTrial || passageTrial === pending.current?.focus.passageTrial);
  useLayoutEffect(() => { voicePassageFocus.current = passageTrial ? focus : undefined; });
  useEffect(() => {
    if (passageTrial?.initialVersionId) composerInput.current?.focus({ preventScroll: true });
  }, [passageTrial]);
  const needsSelection = trialScope ? !trialRange : pickingNotes && !noteScope;
  const runningTool = activeTools.find(activity => activity.status === 'running');
  const connect = useCallback(async () => {
    if (!desktop) return;
    const attempt = ++lookup.current;
    setConnection('checking');
    setConnectionError('');
    try {
      const { models } = await modelCatalog(codex.path);
      if (attempt !== lookup.current) return;
      if (!models.length) throw new Error('当前 Codex 账号没有可用模型');
      setCatalog(models);
      setConnectedPath(codex.path);
      setConnection('ready');
    } catch (error) {
      if (attempt !== lookup.current) return;
      setConnectionError(reason(error));
      setConnection('unavailable');
    }
  }, [codex.path]);
  useEffect(() => {
    void connect();
    return () => { lookup.current++; };
  }, [connect]);
  useEffect(() => {
    if (!desktop) return;
    const clean = onCodexProgress(event => {
      if (event.requestId !== pending.current?.id) return;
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
  useEffect(() => {
    if (!recordingDraft || insertedRecording.current === recordingDraft.id) return;
    insertedRecording.current = recordingDraft.id;
    if (recordingDraft.transcript) {
      setDraft(previous => previous.trimEnd() ? `${previous.trimEnd()}\n${recordingDraft.transcript}` : recordingDraft.transcript);
    }
    composerInput.current?.focus();
  }, [recordingDraft]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const request = pending.current;
      pending.current = null;
      if (request) void stopCodex(request.id).catch(() => {});
    };
  }, []);

  function submit(event: FormEvent) {
    event.preventDefault();
    const typed = draft.trim();
    const message = typed || (pending.current ? '' : recordingPrompt);
    if (!desktop || !connected || !currentModel || (props.capture && !continuousVoice) || !message || needsSelection
      || (!pending.current && activeRevisionId && !revisionDraft)) return;
    if (!outbox.length) setOutboxError('');
    setDraft('');
    const input = { id: id(), typed, message, focus: noteScope || trialScope ? focus : pending.current?.focus ?? focus };
    setOutbox(previous => [...previous, input]);
  }

  function toggleContinuousVoice() {
    if (!outbox.length) setOutboxError('');
    const captureFocus = noteScope || trialScope ? focus : pending.current?.focus ?? focus;
    props.onContinuousVoice(material => {
      if (!mounted.current) return;
      const phraseFocus = voicePassageFocus.current ?? captureFocus;
      const message = phraseFocus.noteScope ? notesPrompt : t('按录音里的要求继续。如果只有哼唱，请整理成可编辑的旋律。');
      const input = { id: id(), typed: '', message, recording: material, focus: phraseFocus };
      setOutbox(previous => [...previous, input]);
    });
  }

  const automaticallyAccept = useEffectEvent(async (turn: ChatTurn, revision: number): Promise<Partial<ChatTurn>> => {
    if (proposalMode !== 'automatic') return {};
    try {
      return await props.onAcceptProposal(turn, revision) ? { status: 'applied', acceptedAutomatically: true } : {};
    } catch (failure) { return { reviewNotice: reason(failure) }; }
  });

  async function startTurn(input: Outgoing) {
    if (!currentModel) return;
    const { id: turnId, typed, message, recording } = input;
    const chosen = input.focus ?? focus;
    const trial = chosen.passageTrial;
    const passage = trial?.scope;
    const passageId = passage && passageScopeKey(passage);
    const savedPassage = passages.find(group => group.id === passageId);
    const baseId = trial && (passageHeads.current.get(trial) ?? trial.initialVersionId);
    const workingVersion = savedPassage?.versions.find(version => version.id === baseId);
    const editRange = passage ? resolvePassage(score, barIds, passage) : chosen.range;
    const notes = chosen.noteScope;
    const referenceId = notes?.referenceMaterialId;
    let draftScore = score;
    try {
      if (passage && !editRange) throw new Error('试写乐段的位置已变化。');
      if (workingVersion && editRange) draftScore = replacePassage(score, editRange, workingVersion, true);
      if (notes) {
        validateNoteScope(score, notes);
        if (referenceId && !materials.some(material => material.id === referenceId)) throw new Error('原录音已移除，请重新选择参考。');
      }
    } catch (failure) {
      setOutboxError(reason(failure));
      setOutbox(previous => [input, ...previous]);
      return;
    }
    const targetLabel = trial && editRange ? passageTarget(editRange, savedPassage, baseId) : chosen.label;
    const revisionTurn = chosen.revisionId && (turns.find(turn => turn.id === input.afterTurn && turn.proposal)
      ?? turns.find(turn => turn.id === chosen.revisionId));
    let revisionDraft: ScoreProposal | undefined;
    if (revisionTurn) {
      try { revisionDraft = remainingProposal(score, revisionTurn, { measuresOnly: true }); }
      catch { /* A proposal may have become invalid during the previous turn. */ }
    }
    if (chosen.revisionId && !revisionDraft) {
      setOutboxError('没有可修订的小节');
      setOutbox(previous => [input, ...previous]);
      return;
    }
    const snapshot = passage ? undefined : JSON.stringify(score);
    const automaticRevision = !passage && proposalMode === 'automatic' ? props.structureRevision : undefined;
    const pendingProposals = turns.filter(turn => turn.proposal && !turn.status).slice(-8);
    if (revisionTurn && !pendingProposals.includes(revisionTurn)) pendingProposals.unshift(revisionTurn);
    let previousProposal: ScoreProposal | undefined = revisionDraft;
    const barStates = new Map<string, { matchedBars: number[]; conflictBars: number[] }>();
    for (const turn of notes || passage ? [] : pendingProposals.reverse()) {
      try {
        const review = reviewProposal(score, turn);
        barStates.set(turn.id, {
          matchedBars: review.bars.filter(bar => bar.state === 'matching').map(bar => bar.bar),
          conflictBars: review.bars.filter(bar => bar.state === 'conflict').map(bar => bar.bar),
        });
        if (!revisionDraft && turn === pendingProposals[0]) previousProposal = remainingProposal(score, turn, { range: editRange });
      } catch { /* Preserve the history even if an old proposal is no longer readable. */ }
    }
    setTab('history');
    setApplyError('');
    toolTrace.current = [];
    setActiveTools([]);
    const active: ActiveTurn = { id: turnId, focus: chosen, firstMessage: recording?.name ?? message,
      additions: [], recordings: new Map(), transcripts: new Map() };
    if (recording) active.recordings.set(recording.id, recording);
    const initialRecordings = recording ? [recording.id] : recordingIds(referenceId);
    setTurns(previous => [...previous.slice(-99), { id: turnId, user: active.firstMessage, target: targetLabel, range: editRange }]);
    pending.current = active;
    setRequestId(turnId);
    setPhase('正在准备会话');
    try {
      const response = await askCodex({
        requestId: turnId, conversationId: session.id,
        previousTurnId: [...turns].reverse().find(turn => turn.reply !== undefined)?.id,
        model: currentModel.model, effort: effort || undefined, codexPath: codex.path || undefined, message,
        context: {
          score: draftScore,
          interfaceLanguage: language,
          target: notes ? { scope: 'notes', noteScope: notes, sourceWindows: sourceWindows(score, notes, sourceReferences) }
            : revisionDraft ? { scope: 'revision', measures: revisionDraft.measures.map(({ trackId, bar }) => ({ trackId, bar })) }
            : chosen.wholeScore ? { scope: 'score' } : editRange ? { scope: 'range', ...editRange }
            : { scope: 'auto', trackId: chosen.selection.trackId, bar: chosen.selection.bar, start: chosen.selection.start, voice: noteVoice(chosen.selection) },
          previousDraftProposal: previousProposal ?? null,
          workingNotes: session.workingNotes,
          conversationHistory: recoveryHistory(turns),
          proposalStates: turns.filter(turn => turn.proposal).map(({ id, status }) => ({
            id, status: status ?? 'pending', ...barStates.get(id),
          })),
          sourceReferences,
          hummedMelodyMaterialIds: !recording && melodyMaterialIds.length ? melodyMaterialIds : undefined,
          mixedRecordingIds: initialRecordings.length ? initialRecordings : undefined,
        },
        audioAttachments: [...materials.filter(material => material.id === referenceId || (notes
          ? (recording ? !material.mixedSource && attached.includes(material.id) : attached.includes(material.id))
          : recording ? !material.mixedSource && material.id !== recording.id : !material.mixedSource || attached.includes(material.id)))
          .map(material => ({ ...material, selected: material.id === referenceId || attached.includes(material.id) })),
        ...(recording ? [{ ...recording, selected: true }] : [])],
      });
      if (pending.current !== active) return;
      let proposal: ScoreProposal | undefined;
      let noteProposal: NoteProposal | undefined;
      let passageAfter: Score | undefined;
      let error = response.proposalError;
      if (notes) {
        try {
          if (response.proposal) throw new Error('音符改动超出了已圈选的范围。');
          if (response.noteEdits?.length) {
            const candidate = { scope: notes, edits: response.noteEdits };
            if (!isNoteProposal(candidate)) throw new Error('Codex 返回了无效的会话结果');
            if (applyNoteEdits(score, notes, candidate.edits) !== score) noteProposal = candidate;
          }
        } catch (failure) { error = reason(failure); }
      } else if (response.proposal) {
        try {
          if (revisionDraft) validateProposalRevision(response.proposal, revisionDraft);
          const result = applyProposal(draftScore, response.proposal, editRange);
          if (passage) passageAfter = result;
          else proposal = response.proposal;
          if (revisionDraft) setRevisionId(current => current === chosen.revisionId ? null : current);
        }
        catch (failure) { error = reason(failure); }
      }
      if (typeof response.workingNotes === 'string') {
        props.setSession(previous => previous.id === session.id ? { ...previous, workingNotes: response.workingNotes ?? undefined } : previous);
      }
      if (response.sourceReferences?.length) {
        props.setSourceReferences(previous => mergeSourceReferences(previous, response.sourceReferences!));
      }
      const recordings = response.recordingResults ?? [];
      for (const result of recordings) active.transcripts.set(result.materialId, result.transcript);
      const originals = recordings.flatMap(result => {
        const original = active.recordings.get(result.materialId);
        const referenced = response.sourceReferences?.some(reference => reference.materialId === result.materialId);
        return original && (result.clips.length || result.warning || referenced) ? [original] : [];
      });
      if (recordings.length) props.onRecordingResults(recordings, originals);
      const spoken = initialRecordings.map(id => active.transcripts.get(id)).filter(Boolean).join('\n');
      if (spoken) active.firstMessage = [typed, spoken].filter(Boolean).join('\n');
      if (!recording && recordingDraft && !error) props.onRecordingUsed(recordingDraft.id);
      let passageVersion: ChatTurn['passageVersion'];
      if (trial && passageId && editRange && passageAfter && !error) {
        const after = capturePassage(passageAfter, editRange, turnId, turnText(active));
        if (!samePassage(capturePassage(draftScore, editRange, turnId), after)) {
          const original = capturePassage(score, editRange, `initial:${turnId}`);
          const match = savedPassage?.versions.find(version => samePassage(version, after));
          passageVersion = { passageId, versionId: match?.id ?? after.id };
          passageHeads.current.set(trial, passageVersion.versionId);
          props.onSavePassage(trial, original, after);
        }
      }
      const trace = response.tools ?? toolTrace.current;
      const result: ChatTurn = { id: turnId, user: turnText(active), target: targetLabel, range: editRange,
        reply: response.reply, error, proposal, noteProposal, passageVersion, base: proposal || noteProposal ? snapshot : undefined,
        tools: trace, sessionState: response.sessionState };
      const acceptance = automaticRevision !== undefined && !error && (proposal || noteProposal)
        ? await automaticallyAccept(result, automaticRevision) : {};
      if (pending.current !== active) return;
      setTurns(previous => previous.map(turn => turn.id === turnId
        ? { ...result, ...acceptance, user: turnText(active) } : turn));
    } catch (error) {
      if (pending.current !== active) return;
      if (typed) setDraft(previous => previous ? `${typed}\n${previous}` : typed);
      if (active.recordings.size) props.onRecordingResults([], [...active.recordings.values()]);
      setOutboxError(previous => previous || reason(error));
      if (recording) {
        const retry = { ...input, id: id() };
        setOutbox(previous => [retry, ...previous]);
      }
      const trace = toolTrace.current.map(item => item.status === 'running' ? { ...item, status: 'failed' as const, summary: reason(error) } : item);
      setTurns(previous => previous.map(turn => turn.id === turnId ? { ...turn, error: reason(error), tools: trace } : turn));
    } finally {
      if (pending.current === active) {
        pending.current = null;
        setRequestId(null);
      }
    }
  }

  const deliver = useEffectEvent(async (input: Outgoing) => {
    const active = pending.current;
    if (!active) {
      setOutbox(previous => previous.filter(item => item.id !== input.id));
      void startTurn(input);
      return;
    }
    if (input.afterTurn === active.id || forwardingInput.current) return;
    const trial = input.focus?.passageTrial;
    if (trial && trial !== active.focus.passageTrial
      || input.focus?.noteScope && JSON.stringify(input.focus.noteScope) !== JSON.stringify(active.focus.noteScope)) {
      setOutbox(previous => previous.map(item => item.id === input.id ? { ...item, afterTurn: active.id } : item));
      return;
    }
    setTab('history');
    forwardingInput.current = input.id;
    setForwarding(true);
    const recording = input.recording;
    if (recording) active.recordings.set(recording.id, recording);
    try {
      const accepted = await steerCodex(active.id, input.message, recording && { ...recording, selected: true });
      if (!mounted.current) return;
      if (accepted) {
        active.additions.push(input);
        setTurns(previous => previous.map(turn => turn.id === active.id ? { ...turn, user: turnText(active) } : turn));
        setOutbox(previous => previous.filter(item => item.id !== input.id));
        if (pending.current === active) setPhase('Codex 已收到追加要求');
      } else {
        if (recording) active.recordings.delete(recording.id);
        setOutbox(previous => previous.map(item => item.id === input.id
          ? { ...item, afterTurn: active.id, focus: active.focus } : item));
      }
    } catch (error) {
      if (mounted.current) setOutboxError(reason(error));
    } finally {
      forwardingInput.current = null;
      if (mounted.current) setForwarding(false);
    }
  });

  useEffect(() => {
    if (connected && currentModel && outbox[0] && !outboxError && !forwarding) void deliver(outbox[0]);
  }, [connected, currentModel, outbox, outboxError, forwarding, requestId]);

  const pauseFullOutbox = useEffectEvent(() => {
    setOutboxError(previous => previous || '有多段语音待处理，连续录音已暂停。');
    props.onContinuousVoice(() => {});
  });
  useEffect(() => {
    if (continuousVoice && props.capture?.phase === 'recording' && outbox.length >= 8) pauseFullOutbox();
  }, [continuousVoice, props.capture?.phase, outbox.length]);

  function recoverOutgoing() {
    const input = outbox[0];
    if (!input) return;
    if (input.recording) props.onRecordingResults([], [input.recording]);
    else setDraft(previous => [input.typed || input.message, previous].filter(Boolean).join('\n'));
    setOutbox(previous => previous.filter(item => item.id !== input.id));
    setOutboxError('');
  }

  function stopTurn() {
    if (!requestId) return;
    setOutboxError('待发消息已暂停。');
    if (continuousVoice && !finishing) props.onContinuousVoice(() => {});
    void stopCodex(requestId);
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
  async function applyWhole(turn: ChatTurn) {
    const applied = await props.onAcceptProposal(turn);
    if (applied) {
      setTurns(previous => previous.map(item => item.id === turn.id ? { ...item, status: 'applied', reviewNotice: undefined } : item));
      setApplyError('');
    }
    return applied;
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
    if (turn.noteProposal) props.onNoteReviewSelection(turn);
    if (props.activeAudition?.id === turn.id) props.onStopAudition();
    setTurns(previous => previous.map(item => item.id === turn.id ? { ...item, status: 'discarded', reviewNotice: undefined } : item));
    if (revisionId === turn.id) setRevisionId(null);
    setApplyError('');
  }

  const latestPending = turns.findLast(turn => (turn.proposal || turn.noteProposal) && !turn.status)?.id;
  const proposalModePicker = <select className="proposal-mode-picker" data-mode={proposalMode} aria-label={t('AI 回谱处理')} title={t('AI 回谱处理')}
    value={proposalMode} onChange={event => setProposalMode(event.target.value as ProposalMode)}>
    {Object.entries(proposalModes).map(([mode, label]) => <option value={mode} key={mode}>{t(label)}</option>)}
  </select>;

  function proposalSummary(turn: ChatTurn) {
    if (turn.noteProposal) return quantity(language, turn.noteProposal.edits.length, '处音符改动', 'note change');
    const proposal = turn.proposal!;
    return [proposal.measures.length ? quantity(language, new Set(proposal.measures.map(edit => edit.bar)).size,
      '个小节修改', 'measure edited', 'measures edited') : '',
    proposal.appendBars ? t('新增 {measures}', { measures: quantity(language, proposal.appendBars, '小节', 'measure') }) : '',
    proposal.bpm != null ? proposal.bpm + ' BPM' : '', proposal.tempoChanges != null ? t('更新速度标记') : '',
    proposal.meter || '', proposal.key ? t('调号 {key}', { key: proposal.key }) : '',
    proposal.title != null ? t('更新标题') : ''].filter(Boolean).join(' · ') || t('乐谱调整');
  }
  return <aside className="right-dock" aria-label={t('Codex 会话')}>
    <header className="dock-header"><span className="dock-title"><MessageCircle size={18} /> {t('会话')}</span>
      <div className="dock-actions">
        <span className={'connection-dot ' + connection} title={connection === 'ready' ? t('Codex 已连接') : t('Codex 连接状态')} />
        <button className="icon-button" aria-label={t('刷新 Codex 连接')} title={t('刷新 Codex 连接')} disabled={!desktop || connection === 'checking'} onClick={() => void connect()}><RefreshCw size={15}/></button>
        <button className="icon-button" disabled={!!requestId || !!outbox.length || continuousVoice || !turns.length} title={t('新会话')} aria-label={t('新会话')} onClick={() => {
          props.onStopAudition(); setTurns([]); props.setSession(newCodexSession()); setApplyError(''); setRevisionId(null); setPick(null);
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
      {tab === 'versions' && props.passagePanel}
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
            {turn.passageVersion && <button type="button" className="secondary-button saved-passage-version" onClick={() => {
              props.onViewPassage(turn.passageVersion!);
              setTab('versions');
            }}><Layers size={15}/> {t('查看这版候选')}</button>}
            {(turn.noteProposal || turn.proposal) && <ProposalCard turn={turn} t={t} summary={proposalSummary(turn)}
              heading={turn.noteProposal ? <><Music2 size={15}/> {t('音符校谱提案')}</> : <><FileMusic size={15}/> {t('乐谱修改方案')}</>}
              defaultOpen={!!turn.reviewNotice || proposalMode === 'review' && turn.id === latestPending}
              onAccept={() => applyWhole(turn)} onDiscard={() => discard(turn)}
              onUndo={props.undoableProposalId === turn.id ? () => props.onUndoProposal(turn.id) : undefined}>
              {turn.noteProposal ? <NoteProposalReview turn={turn} score={score} t={t}
                audition={props.activeNoteAudition} onAudition={props.onNoteAudition} onSelectionChange={props.onNoteReviewSelection}
                onApply={props.onApply}/>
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
                  <ProposalReview turn={turn} score={score} t={t}
                    audition={props.activeAudition} onAudition={props.onAudition} onStopAudition={props.onStopAudition}
                    onLocate={props.onLocate}
                    onApply={version => { props.onApply(version); setApplyError(''); }}
                    onRevise={desktop && !requestId ? () => revise(turn) : undefined}/>
                </>}
            </ProposalCard>}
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
              disabled={!!requestId} onClick={() => props.onToggleAttachment(material.id)}><X size={13}/></button></div>)}
          <small>
            {mixedRecordingIds.length
              ? t(supportsAudio ? '发送时会提交完整录音，哼唱另存为素材。' : '发送前在本机提取讲话和哼唱。')
              : supportsAudio
              ? attachedMaterials.length ? t('优先参考选中素材，按需分析原音频。') : t('项目素材可按需参考。')
              : t('当前模型可按需读取数值声学证据。')}
          </small>
        </div>}
        {trialScope ? <div className="composer-context passage-composer-context">
          <Layers size={14}/><span title={target}>{target}</span>
          <button type="button" className="icon-button" aria-label={t('结束试版本')} title={t('结束试版本')} onClick={props.onStopPassageTrial}><X size={13}/></button>
        </div> : pickingNotes ? <div className="note-scope-controls">
          <div className="note-scope-heading"><SquareDashed size={14}/><strong>{target}</strong>{proposalModePicker}</div>
          {noteScope ? <>
            <div className="note-scope-locks">
              <button type="button" className="text-button" aria-pressed={lockPitch} disabled={continuousVoice}
                onClick={() => setLockPitch(value => !value)}><Lock size={12}/> {t('锁定音高')}</button>
              <button type="button" className="text-button" aria-pressed={lockRhythm} disabled={continuousVoice}
                onClick={() => setLockRhythm(value => !value)}><Lock size={12}/> {t('锁定节奏')}</button>
            </div>
            <div className="note-scope-source">
              <select aria-label={t('校谱参考录音')} value={referenceId ?? ''} disabled={continuousVoice}
                onChange={event => setChosenReference(event.target.value)}>
                <option value="">{t('无参考录音')}</option>
                {materials.map(material => <option key={material.id} value={material.id}>{material.name}</option>)}
              </select>
              <button type="button" className="icon-button" disabled={!referenceId} title={t('对照录音')} aria-label={t('对照录音')}
                onClick={() => { if (referenceId) props.onCompareReference(referenceId); }}><AudioLines size={15}/></button>
            </div>
          </> : <small>{t('先在五线谱上圈选要校正的音符。')}</small>}
        </div> : <div className="composer-context">
          {activeRevisionId ? <div className="proposal-revision-scope"><Target size={14}/><span title={target}>{target}</span>
            <button className="icon-button" type="button" disabled={!!requestId} aria-label={t('清除提案修订范围')} onClick={() => setRevisionId(null)}>
              <X size={13}/>
            </button>
          </div> : <><div className="scope-picker"><AtSign size={15}/>
            <select aria-label={t('会话目标')} value={scope} disabled={!!requestId} onChange={event => setScope(event.target.value as typeof scope)}>
              <option value="selection">{t('自动')}</option><option value="score">{t('整份乐谱')}</option>
            </select>
          </div>
          <span>{pending.current?.focus.label ?? target}</span>
          </>}
          {proposalModePicker}
        </div>}
        <textarea ref={composerInput} value={draft} onChange={event => setDraft(event.target.value)} placeholder={appendingToTurn
          ? t('补充正在进行的修改…') : recordingPrompt || t(pickingNotes ? '告诉 Codex 要怎么校正这些音符…' : '让 Codex 帮你识谱或修改乐谱…')}
          aria-label={t('Codex 消息')} rows={3} onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}/>
        {recordingForComposer && <div className="composer-capture" role="status">
          {props.capture?.phase === 'starting' ? t('正在打开麦克风…') : finishing
            ? t(recordingMelody ? '正在保存哼唱…' : '正在保存原录音…')
            : t(recordingMelody ? '正在录制哼唱' : '正在录音，可以说话或哼唱')}
        </div>}
        {continuousVoice && <div className="composer-capture voice-listening" role="status">
          <span className="connection-dot ready"/>
          {props.capture?.phase === 'starting' ? t('正在打开麦克风…') : finishing ? t('正在处理最后一段语音…')
            : props.voicePlaybackActive ? t('试听中，暂缓收音') : t('连续语音 · 长停顿后自动发送')}
        </div>}
        {outbox.length > 0 && <div className="composer-capture voice-outbox" role="status">
          <span>{outboxError ? t(outboxError) : forwarding ? t('正在追加要求…')
            : outbox[0].afterTurn === requestId ? t('本轮结束后继续发送') : t('{n} 条消息待发送', { n: outbox.length })}</span>
          {outboxError && !forwarding && <>
            <button type="button" className="secondary-button" onClick={() => setOutboxError('')}>{t('重试发送')}</button>
            <button type="button" className="secondary-button" onClick={recoverOutgoing}>{t(outbox[0].recording ? '保存素材' : '取回草稿')}</button>
          </>}
        </div>}
        <div className="composer-footer">
          <button type="button" className="icon-button" title={t('添加音频素材')} aria-label={t('添加音频素材')} disabled={!!props.capture || !!requestId} onClick={props.onAttach}><Plus size={21}/></button>
          {desktop && <button type="button" className={'icon-button ' + (recordingForComposer ? 'recording' : '')}
            title={t(recordingForComposer ? '停止录音' : '录制语音和旋律')} aria-label={t(recordingForComposer ? '停止录音' : '录制语音和旋律')}
            aria-keyshortcuts={recordingForComposer ? undefined : `Alt+Shift+${humKey.slice(3)}`}
            aria-pressed={recordingForComposer} disabled={recordDisabled} onClick={props.onRecord}>
            {recordingForComposer ? <Square size={15}/> : <Mic size={17}/>}</button>}
          {desktop && <button type="button" className={'icon-button ' + (continuousVoice ? 'recording' : '')}
            title={t(continuousVoice ? '结束连续语音' : '连续语音')} aria-label={t(continuousVoice ? '结束连续语音' : '连续语音')}
            aria-pressed={continuousVoice} disabled={continuousVoice ? finishing : !connected || !!props.capture || needsSelection} onClick={toggleContinuousVoice}>
            {continuousVoice ? <Square size={15}/> : <AudioLines size={17}/>}</button>}
          <CodexModelPicker models={catalog} model={currentModel} effort={effort} disabled={!!requestId || !connected}
            onModel={option => setPick({ defaults: codex, model: option.model, effort: '' })}
            onEffort={next => { if (currentModel) setPick({ defaults: codex, model: currentModel.model, effort: next }); }}/>
          {requestId && <button type="button" className="icon-button" title={t('停止会话')} aria-label={t('停止会话')}
            onClick={stopTurn}><Square size={14} fill="currentColor"/></button>}
          <button type="submit" className="send-button" disabled={!connected || needsSelection || (!!props.capture && !continuousVoice)
            || !(draft.trim() || (!requestId && recordingPrompt)) || (!requestId && !!activeRevisionId && !revisionDraft)}
            aria-label={t(appendingToTurn ? '追加要求' : '发送给 Codex')}><ArrowUp size={20}/></button>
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
