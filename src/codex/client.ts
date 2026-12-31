import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { CodexReply, Meter, MeasureRange, ScoreProposal } from '../music/score';
import type { NoteEdit, NoteProposal } from '../music/noteEdits';
import type { FinishedRecording } from '../project/mixedRecording';

export interface CodexToolActivity {
  toolId: string;
  tool: string;
  label: string;
  status: 'running' | 'completed' | 'failed';
  summary?: string;
}
export type SessionContinuity = 'started' | 'continued' | 'restored';
export type CodexProgress = { requestId: string; phase: 'audio' | 'thinking' }
  | { requestId: string; phase: 'session'; state: SessionContinuity }
  | ({ requestId: string; phase: 'tool' } & CodexToolActivity);

export interface ChatTurn {
  id: string;
  user: string;
  target: string;
  reply?: string;
  error?: string;
  proposal?: ScoreProposal;
  noteProposal?: NoteProposal;
  passageVersion?: { passageId: string; versionId: string };
  base?: string;
  status?: 'applied' | 'discarded';
  acceptedAutomatically?: true;
  reviewNotice?: string;
  tools?: CodexToolActivity[];
  sessionState?: SessionContinuity;
  range?: MeasureRange;
}

export interface CodexSession {
  id: string;
  workingNotes?: string;
}

export interface SourceReference {
  materialId: string;
  sourceFingerprint?: string;
  startBar: number;
  barCount: number;
  sourceStartSeconds: number;
  sourceEndSeconds: number;
  bpm: number;
  meter: Meter;
  manual?: true;
  anchors?: SourceAnchor[];
}

export interface SourceAnchor { barOffset: number; seconds: number }

// Recovery context is portable with the project. The current score and pending
// proposal are transmitted separately, so old score snapshots would be redundant.
export function recoveryHistory(turns: ChatTurn[]) {
  const history = [];
  let remaining = 140_000;
  for (const turn of [...turns].reverse()) {
    const entry = { id: turn.id, user: turn.user, reply: turn.reply, status: turn.status, error: turn.error,
      target: turn.target, acousticSummary: turn.tools?.filter(tool => tool.status === 'completed' &&
        ['rhythm_audio_overview', 'rhythm_analyze_segment', 'rhythm_compare_draft'].includes(tool.tool))
        .map(({ tool, summary }) => ({ tool, summary })) };
    remaining -= JSON.stringify(entry).length;
    if (remaining < 0) break;
    history.unshift(entry);
  }
  return history;
}

export function mergeSourceReferences(previous: SourceReference[], incoming: SourceReference[]) {
  const merged = new Map<string, SourceReference>();
  for (const reference of [...previous, ...incoming]) {
    const key = JSON.stringify(reference.manual
      ? ['manual', reference.materialId, reference.startBar, reference.barCount]
      : [reference.materialId, reference.sourceFingerprint, reference.startBar, reference.barCount, reference.bpm, reference.meter]);
    merged.delete(key);
    merged.set(key, reference);
  }
  const all = [...merged.values()];
  const manual = all.filter(reference => reference.manual).slice(-256);
  const automatic = all.filter(reference => !reference.manual);
  return [...automatic.slice(Math.max(0, automatic.length - (256 - manual.length))), ...manual];
}

export interface CodexModel {
  id: string;
  model: string;
  displayName: string;
  isDefault: boolean;
  hidden: boolean;
  defaultReasoningEffort: string;
  inputModalities?: ('text' | 'image' | 'audio')[];
  supportedReasoningEfforts: { reasoningEffort: string; description?: string }[];
}

export function preferredCodexModel(models: CodexModel[], preferred = '') {
  return models.find(model => model.model === preferred) ?? models.find(model => model.model === 'gpt-6.3-astra')
    ?? models.find(model => model.isDefault) ?? models[0];
}

export function codexModelEffort(model: CodexModel, preferred = ''): string {
  const { defaultReasoningEffort, supportedReasoningEfforts } = model;
  if (supportedReasoningEfforts.some(item => item.reasoningEffort === preferred)) return preferred;
  if (!supportedReasoningEfforts.length || supportedReasoningEfforts.some(item => item.reasoningEffort === defaultReasoningEffort)) {
    return defaultReasoningEffort;
  }
  return supportedReasoningEfforts[0].reasoningEffort;
}

export function codexModelLabel(model: CodexModel) {
  return (model.displayName || model.model).replace(/^(GPT-\d+(?:\.\d+)*)-(Sol|Astra|Carbon|Terra|Luna)$/, '$1 $2');
}

const effortLabels = new Map([
  ['none', 'None'], ['minimal', 'Minimal'], ['low', 'Low'], ['medium', 'Medium'],
  ['high', 'High'], ['xhigh', 'XHigh'], ['max', 'Max'], ['ultra', 'Ultra'], ['persistent', 'Persistent'],
]);
export const codexEffortLabel = (effort: string) => effortLabels.get(effort) ?? effort;

export interface CodexCatalog { models: CodexModel[]; executablePath: string }

export interface CodexAudioAttachment {
  id: string;
  name: string;
  mime: string;
  size: number;
  dataUrl: string;
  selected: boolean;
}
export const desktop = isTauri();
export async function modelCatalog(codexPath = '') {
  const catalog = await invoke<CodexCatalog>('codex_models', { codexPath: codexPath || undefined });
  return { ...catalog, models: catalog.models.filter(model => !model.hidden && model.model) };
}
export async function askCodex(request: {
  requestId: string; conversationId: string; previousTurnId?: string; model: string; effort?: string; codexPath?: string; context: unknown; message: string;
  audioAttachments: CodexAudioAttachment[];
}) {
  const reply = await invoke<CodexReply & { tools?: CodexToolActivity[]; workingNotes?: string | null;
    sourceReferences?: SourceReference[]; sessionState?: SessionContinuity; proposalError?: string;
    recordingResults?: FinishedRecording[]; noteEdits?: NoteEdit[] }>('codex_chat', { request });
  if (!reply || typeof reply.reply !== 'string' || !Object.hasOwn(reply, 'proposal')) {
    throw new Error('Codex 返回了无效的会话结果');
  }
  return reply;
}
export const stopCodex = (requestId: string) => invoke('cancel_codex', { requestId });
export function steerCodex(requestId: string, message: string, recording?: CodexAudioAttachment) {
  return invoke<boolean>('steer_codex', { request: { requestId, message, recording } });
}
export function onCodexProgress(callback: (payload: CodexProgress) => void) {
  return listen<CodexProgress>('codex-progress', event => callback(event.payload));
}
