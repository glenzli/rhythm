import { invoke, isTauri } from '@tauri-apps/api/core';
import { open, save } from '@tauri-apps/plugin-dialog';
import { exampleScore, id, MAX_BARS, meters, validateScore, type Score } from '../music/score';
import type { ChatTurn, CodexSession, SourceReference } from '../codex/client';
import { importMusicXml } from '../music/import';
import { importMidi, isMidiFile, MAX_MIDI_BYTES } from '../music/midiImport';
import { validSourceAnchors } from '../music/sourceAlignment';
import { isNoteProposal } from '../music/noteEdits';
import { validatePassageVersions, type PassageVersions } from '../music/passageVersions';
import { translator, type Translate } from '../i18n';

const originalLabels = translator('zh-CN');

export interface Material {
  id: string;
  name: string;
  mime: string;
  size: number;
  dataUrl: string;
  mixedSource?: true;
  recordingSource?: { materialId: string; startMs: number; endMs: number };
}
export interface Project {
  version: 1;
  score: Score;
  materials: Material[];
  conversation?: ChatTurn[];
  codexSession?: CodexSession;
  sourceReferences?: SourceReference[];
  barIds?: string[];
  passages?: PassageVersions[];
}
export interface ProjectFile { path: string; revision: string }
export interface ProjectWorkspace { project: Project; file: ProjectFile | null; dirty: boolean; notice?: string }
export interface RecentProject { path: string; name: string; lastOpened: number }
export interface RecoveryInfo { name: string; file: ProjectFile | null; dirty: boolean }
export interface WelcomeState { recentProjects: RecentProject[]; recovery: RecoveryInfo | null; warning?: string }
interface NativeDocument { file: ProjectFile; content: string }
export const newCodexSession = (): CodexSession => ({ id: id() });
export const initialProject = (): Project => ({ version: 1, score: exampleScore(), materials: [], conversation: [], codexSession: newCodexSession(), sourceReferences: [] });
export function validateProject(value: unknown): Project {
  if (!value || typeof value !== 'object') throw new Error('项目文件无效');
  const project = value as Project;
  if (project.version !== 1 || !Array.isArray(project.materials) || project.materials.length > 20) {
    throw new Error('无法识别此项目文件');
  }
  for (const material of project.materials) {
    if (typeof material?.id !== 'string' || typeof material.name !== 'string' || typeof material.mime !== 'string'
      || !Number.isInteger(material.size) || material.size < 0 || material.size > 32 * 1024 * 1024
      || typeof material.dataUrl !== 'string' || !/^data:(audio\/[\w.+-]+|video\/webm|application\/octet-stream);base64,/.test(material.dataUrl)
      || material.dataUrl.length > 46 * 1024 * 1024) throw new Error('项目素材格式无效');
  }
  const conversation = project.conversation ?? [];
  if (!Array.isArray(conversation) || conversation.length > 100 || conversation.some(turn =>
    !turn || typeof turn.id !== 'string' || typeof turn.user !== 'string' || typeof turn.target !== 'string'
    || (turn.reply !== undefined && typeof turn.reply !== 'string')
    || (turn.error !== undefined && typeof turn.error !== 'string')
    || (turn.base !== undefined && typeof turn.base !== 'string')
    || (turn.acceptedAutomatically !== undefined && (turn.acceptedAutomatically !== true || turn.status !== 'applied'))
    || (turn.reviewNotice !== undefined && typeof turn.reviewNotice !== 'string')
    || (turn.noteProposal !== undefined && (!turn.base || !isNoteProposal(turn.noteProposal)))
    || (turn.passageVersion !== undefined && (!turn.passageVersion || typeof turn.passageVersion.passageId !== 'string'
      || typeof turn.passageVersion.versionId !== 'string'))
    || (turn.tools !== undefined && (!Array.isArray(turn.tools) || turn.tools.some(activity =>
      !activity || typeof activity.toolId !== 'string' || typeof activity.tool !== 'string' || typeof activity.label !== 'string'
      || !['running', 'completed', 'failed'].includes(activity.status)
      || (activity.summary !== undefined && typeof activity.summary !== 'string')))))) throw new Error('项目会话记录无效');
  const session = project.codexSession;
  const codexSession = session && typeof session.id === 'string' && session.id.length > 0 && session.id.length <= 100
    ? { id: session.id, workingNotes: typeof session.workingNotes === 'string' ? session.workingNotes.slice(0, 6000) : undefined }
    : newCodexSession();
  const sourceReferences = Array.isArray(project.sourceReferences) ? project.sourceReferences.filter(reference =>
    reference && project.materials.some(material => material.id === reference.materialId)
    && (reference.manual === true || (reference.manual === undefined && typeof reference.sourceFingerprint === 'string'
      && /^[0-9a-f]{64}$/.test(reference.sourceFingerprint)))
    && Number.isInteger(reference.startBar) && reference.startBar >= 0 && reference.startBar < MAX_BARS
    && Number.isInteger(reference.barCount) && reference.barCount > 0 && reference.startBar + reference.barCount <= MAX_BARS
    && Number.isFinite(reference.sourceStartSeconds) && reference.sourceStartSeconds >= 0
    && Number.isFinite(reference.sourceEndSeconds) && reference.sourceEndSeconds > reference.sourceStartSeconds
    && Number.isFinite(reference.bpm) && reference.bpm > 0 && meters.includes(reference.meter)
    && validSourceAnchors(reference)).slice(-256) : [];
  const score = validateScore(project.score);
  const versions = project.passages === undefined ? undefined : validatePassageVersions(project.passages, project.barIds, score);
  return { version: 1, score, materials: project.materials, codexSession, sourceReferences, ...versions,
    conversation: conversation.map(turn => turn.reply || turn.error ? turn : { ...turn, error: '此轮会话在关闭项目时未完成' }) };
}
function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('rhythm', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('projects');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
interface RecoveryRecord {
  project: Omit<Project, 'materials'>;
  materialKeys: string[];
  file: ProjectFile | null;
  dirty: boolean;
}
const recoveryKey = 'workspace';
const recentKey = 'recent-projects';
const materialKeys = new WeakMap<Material, string>();

function validFile(value: unknown): ProjectFile | null {
  const file = value as ProjectFile | null;
  return file && typeof file.path === 'string' && typeof file.revision === 'string' ? file : null;
}

function validateRecentProjects(value: unknown): RecentProject[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  return value.filter((entry): entry is RecentProject => {
    if (!entry || typeof entry.path !== 'string' || !entry.path || typeof entry.name !== 'string'
      || !Number.isFinite(entry.lastOpened) || seen.has(entry.path)) return false;
    seen.add(entry.path);
    return true;
  }).slice(0, 10);
}

export function withRecentProject(projects: RecentProject[], path: string, name: string, lastOpened = Date.now()): RecentProject[] {
  return [{ path, name, lastOpened }, ...projects.filter(project => project.path !== path)].slice(0, 10);
}

async function changeRecentProjects(change: (projects: RecentProject[]) => RecentProject[]): Promise<RecentProject[]> {
  const db = await database();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('projects', 'readwrite');
      const store = tx.objectStore('projects');
      const read = store.get(recentKey);
      let updated: RecentProject[] = [];
      read.onsuccess = () => { updated = change(validateRecentProjects(read.result)); store.put(updated, recentKey); };
      tx.oncomplete = () => resolve(updated);
      tx.onabort = tx.onerror = () => reject(tx.error);
    });
  } finally { db.close(); }
}

export const rememberRecentProject = (path: string, name: string) =>
  changeRecentProjects(projects => withRecentProject(projects, path, name));

export const forgetRecentProject = (path: string) => changeRecentProjects(projects => projects.filter(project => project.path !== path));

async function readRecentProjects(): Promise<RecentProject[] | null> {
  const db = await database();
  try {
    return await new Promise((resolve, reject) => {
      const request = db.transaction('projects', 'readonly').objectStore('projects').get(recentKey);
      request.onsuccess = () => resolve(request.result === undefined ? null : validateRecentProjects(request.result));
      request.onerror = () => reject(request.error);
    });
  } finally { db.close(); }
}

async function readRecoveryInfo(): Promise<RecoveryInfo | null> {
  const db = await database();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('projects', 'readonly');
      const store = tx.objectStore('projects');
      const request = store.get(recoveryKey);
      tx.onerror = tx.onabort = () => reject(tx.error);
      request.onsuccess = () => {
        const record = request.result as RecoveryRecord | undefined;
        if (record) {
          resolve({ name: record.project?.score?.title ?? '未命名乐谱', file: validFile(record.file), dirty: record.dirty === true });
          return;
        }
        const legacy = store.get('current');
        legacy.onsuccess = () => resolve(legacy.result ? { name: legacy.result.score?.title ?? '未命名乐谱', file: null, dirty: true } : null);
      };
    });
  } finally { db.close(); }
}

export async function readWelcomeState(): Promise<WelcomeState> {
  const [projects, draft] = await Promise.allSettled([readRecentProjects(), readRecoveryInfo()]);
  const recovery = draft.status === 'fulfilled' ? draft.value : null;
  let recentProjects = projects.status === 'fulfilled' ? projects.value ?? [] : [];
  let warning = draft.status === 'rejected' || projects.status === 'rejected' ? '读取本机项目记录失败' : undefined;
  // Migrate the one remembered file from the previous version only on the
  // first launch. An explicitly cleared recent list remains empty.
  if (projects.status === 'fulfilled' && projects.value === null && recovery?.file) {
    try { recentProjects = await rememberRecentProject(recovery.file.path, recovery.name); }
    catch { warning = '无法保存最近项目记录'; }
  }
  return { recentProjects, recovery, warning };
}

export async function readAutosave(): Promise<ProjectWorkspace | null> {
  const db = await database();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction('projects', 'readonly');
      const store = transaction.objectStore('projects');
      const current = store.get(recoveryKey);
      transaction.onabort = transaction.onerror = () => reject(transaction.error);
      current.onsuccess = () => {
        const record = current.result as RecoveryRecord | undefined;
        if (!record) {
          // Existing versions kept one full project under 'current'.
          const legacy = store.get('current');
          legacy.onsuccess = () => {
            try { resolve(legacy.result ? { project: validateProject(legacy.result), file: null, dirty: true } : null); }
            catch (error) { reject(error); }
          };
          return;
        }
        if (!Array.isArray(record.materialKeys) || record.materialKeys.length > 20
          || record.materialKeys.some(key => typeof key !== 'string' || !key.startsWith('material:'))) {
          reject(new Error('本机草稿的素材索引无效')); return;
        }
        const requests = record.materialKeys.map(key => new Promise<Material>((materialResolve, materialReject) => {
          const request = store.get(key);
          request.onsuccess = () => request.result ? materialResolve(request.result) : materialReject(new Error('本机草稿中的素材文件缺失'));
          request.onerror = () => materialReject(request.error);
        }));
        void Promise.all(requests).then(materials => {
          try {
            const project = validateProject({ ...record.project, materials });
            materials.forEach((material, index) => materialKeys.set(material, record.materialKeys[index]));
            resolve({ project, file: validFile(record.file), dirty: record.dirty === true });
          } catch (error) { reject(error); }
        }, reject);
      };
    });
  } finally { db.close(); }
}

export async function saveRecovery(workspace: ProjectWorkspace): Promise<void> {
  const { materials, ...project } = workspace.project;
  const keys = materials.map(material => {
    const existing = materialKeys.get(material);
    if (existing) return existing;
    const key = 'material:' + id();
    materialKeys.set(material, key);
    return key;
  });
  const db = await database();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction('projects', 'readwrite');
      const store = transaction.objectStore('projects');
      const previous = store.get(recoveryKey);
      previous.onsuccess = () => {
        const previousKeys = (previous.result as RecoveryRecord | undefined)?.materialKeys ?? [];
        if (Array.isArray(previousKeys)) for (const key of previousKeys) {
          if (typeof key === 'string' && key.startsWith('material:') && !keys.includes(key)) store.delete(key);
        }
      };
      // Materials are immutable; store audio bytes once, and write only the
      // small score/conversation record when the music changes. Checking the
      // keys also covers a second window having changed the recovery record.
      keys.forEach((key, index) => {
        const request = store.getKey(key);
        request.onsuccess = () => { if (request.result === undefined) store.put(materials[index], key); };
      });
      const record: RecoveryRecord = { project, materialKeys: keys, file: workspace.file, dirty: workspace.dirty };
      store.put(record, recoveryKey);
      const file = workspace.file;
      if (file) {
        const recent = store.get(recentKey);
        recent.onsuccess = () => {
          const list = validateRecentProjects(recent.result);
          // When opening or saving a project, update its position and name.
          // Subsequent unchanged autosaves do not rewrite the recent list.
          if (list[0]?.path !== file.path || list[0]?.name !== project.score.title) {
            store.put(withRecentProject(list, file.path, project.score.title), recentKey);
          }
        };
      }
      transaction.oncomplete = () => resolve();
      transaction.onabort = transaction.onerror = () => reject(transaction.error);
    });
  } finally { db.close(); }
}

function importWorkspace(name: string, content: string | Uint8Array, t: Translate, file: ProjectFile | null = null): ProjectWorkspace {
  if (typeof content !== 'string') {
    const { score, warnings } = importMidi(content, name, t);
    return { project: validateProject({ version: 1, score, materials: [] }), file: null, dirty: true,
      notice: warnings.length ? t('MIDI 已导入') + ' · ' + warnings.join(' · ') : undefined };
  }
  if (/\.(musicxml|xml)$/i.test(name)) {
    return { project: validateProject({ version: 1, score: importMusicXml(content, t), materials: [] }), file: null, dirty: true };
  }
  return { project: validateProject(JSON.parse(content)), file, dirty: file === null };
}

function openedWorkspace(document: NativeDocument | string, t: Translate): ProjectWorkspace {
  if (typeof document === 'string') return importWorkspace('', document, t);
  if (isMidiFile(document.file.path)) {
    const content = Uint8Array.from(atob(document.content), character => character.charCodeAt(0));
    return importWorkspace(document.file.path, content, t);
  }
  return importWorkspace(document.file.path, document.content, t, document.file);
}

export async function readBrowserProjectFile(file: File, t: Translate = originalLabels) {
  if (!isMidiFile(file.name)) return importWorkspace(file.name, await file.text(), t);
  if (file.size > MAX_MIDI_BYTES) throw new Error('MIDI 文件过大');
  return importWorkspace(file.name, new Uint8Array(await file.arrayBuffer()), t);
}

export async function openProjectDocument(path: string, t: Translate = originalLabels): Promise<ProjectWorkspace> {
  return openedWorkspace(await invoke<NativeDocument>('read_project_document', { path }), t);
}

export async function chooseProjectToOpen(t: Translate = originalLabels) {
  return open({ multiple: false, directory: false, filters: [
    { name: t('Rhythm 项目、MusicXML 或 MIDI'), extensions: ['rhythm', 'json', 'musicxml', 'xml', 'mid', 'midi'] },
  ] });
}

function restoredWorkspace(recovery: ProjectWorkspace, opened: ProjectWorkspace) {
  if (!recovery.dirty || !recovery.file || !opened.file || recovery.file.path !== opened.file.path) return { workspace: opened };
  if (recovery.file.revision === opened.file.revision) return { workspace: recovery };
  return { workspace: { ...recovery, file: null, dirty: true },
    warning: '上次的本机草稿已恢复。原项目文件发生了外部变更，请另存为以保留草稿。' };
}

async function openedWithRecovery(opened: ProjectWorkspace, info: RecoveryInfo | null) {
  if (!info?.dirty || !info.file || info.file.path !== opened.file?.path) return { workspace: opened };
  const recovery = await readAutosave();
  return recovery ? restoredWorkspace(recovery, opened) : { workspace: opened };
}

export async function recoverProjectDraft(): Promise<{ workspace: ProjectWorkspace | null; warning?: string }> {
  const recovery = await readAutosave();
  if (!recovery) return { workspace: null };
  if (!recovery.file || !isTauri()) return { workspace: recovery };
  try {
    return restoredWorkspace(recovery, await openProjectDocument(recovery.file.path));
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { workspace: { ...recovery, file: null, dirty: true },
      warning: '无法打开原项目文件，已保留可用的本机草稿：' + detail };
  }
}

export async function openRecentProject(path: string, recovery: RecoveryInfo | null, t: Translate = originalLabels) {
  try { return await openedWithRecovery(await openProjectDocument(path, t), recovery); }
  catch (error) {
    if (recovery?.file?.path !== path) throw error;
    const result = await recoverProjectDraft();
    if (!result.workspace) throw error;
    return { workspace: result.workspace, warning: result.warning };
  }
}

export async function readStartupProject(t: Translate = originalLabels): Promise<WelcomeState & { workspace: ProjectWorkspace | null }> {
  const welcome = await readWelcomeState();
  if (!isTauri()) return { ...welcome, workspace: null };
  try {
    const document = await invoke<NativeDocument | string | null>('read_launch_project');
    if (document === null) return { ...welcome, workspace: null };
    const opened = openedWorkspace(document, t);
    // An explicit launch of another file must not discard an existing dirty
    // local draft. Offer both documents on the welcome screen in that case.
    const requestedPath = typeof document === 'string' ? undefined : document.file.path;
    if (requestedPath && welcome.recovery?.dirty && welcome.recovery.file?.path !== requestedPath) {
      const recentProjects = await rememberRecentProject(requestedPath, opened.project.score.title);
      return { ...welcome, recentProjects, workspace: null, warning: '有尚未保存到文件的草稿，可恢复后保存或打开最近项目。' };
    }
    const result = await openedWithRecovery(opened, welcome.recovery);
    return { ...welcome, ...result, warning: result.warning ?? welcome.warning };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ...welcome, workspace: null, warning: '无法打开指定项目：' + detail };
  }
}

export function readMaterial(file: File): Promise<Material> {
  if (file.size > 32 * 1024 * 1024) return Promise.reject(new Error('单个音频素材不能超过 32 MB'));
  if (!file.type.startsWith('audio/') && file.type !== 'video/webm'
    && !/\.(mp3|wav|m4a|aac|ogg|flac|webm|aiff|caf)$/i.test(file.name)) {
    return Promise.reject(new Error('请选择音频文件'));
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({ id: id(), name: file.name, mime: file.type || 'application/octet-stream',
      size: file.size, dataUrl: String(reader.result) });
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}
function safeName(name: string) { return name.replace(/[\\/:*?"<>|]/g, '_') || '未命名'; }
export function projectFileName(path: string) { return path.split(/[\\/]/).at(-1) ?? path; }

const encoder = new TextEncoder();
const encodedMaterials = new WeakMap<Material[], Uint8Array>();
export function encodeProject(project: Project): Uint8Array {
  const { materials, ...metadata } = project;
  let media = encodedMaterials.get(materials);
  if (!media) {
    media = encoder.encode(JSON.stringify(materials));
    encodedMaterials.set(materials, media);
  }
  const prefix = encoder.encode(JSON.stringify(metadata).slice(0, -1) + ',"materials":');
  const bytes = new Uint8Array(prefix.length + media.length + 1);
  bytes.set(prefix);
  bytes.set(media, prefix.length);
  bytes[bytes.length - 1] = 125; // Closing JSON object brace.
  return bytes;
}

function pathHeader(path: string) {
  // HTTP headers carry ASCII; a short Base64 string also handles Chinese paths.
  let bytes = '';
  for (const byte of encoder.encode(path)) bytes += String.fromCharCode(byte);
  return btoa(bytes);
}

async function writeDocument(path: string, bytes: Uint8Array, expected?: string) {
  const headers: Record<string, string> = { 'x-rhythm-path': pathHeader(path) };
  if (expected !== undefined) headers['x-rhythm-revision'] = expected;
  return invoke<ProjectFile>('write_document', bytes, { headers });
}

export function writeProjectFile(path: string, project: Project, expected?: string) {
  return writeDocument(path, encodeProject(project), expected);
}

export function chooseProjectSavePath(title: string, file: ProjectFile | null, t: Translate = originalLabels) {
  return save({ defaultPath: file?.path ?? safeName(title) + '.rhythm', filters: [{ name: t('Rhythm 项目'), extensions: ['rhythm'] }] });
}

export function chooseExportPath(title: string, extension: string) {
  return save({ defaultPath: safeName(title) + '.' + extension, filters: [{ name: extension.toUpperCase(), extensions: [extension] }] });
}

export function downloadFile(title: string, extension: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = safeName(title) + '.' + extension;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function saveFile(title: string, extension: string, mime: string, content: string | Uint8Array) {
  if (isTauri()) {
    const path = await chooseExportPath(title, extension);
    if (!path) return false;
    const bytes = typeof content === 'string' ? encoder.encode(content) : content;
    await writeDocument(path, bytes);
  } else {
    downloadFile(title, extension, new Blob([typeof content === 'string' ? content : Uint8Array.from(content)], { type: mime }));
  }
  return true;
}
