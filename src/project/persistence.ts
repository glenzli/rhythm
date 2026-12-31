import { saveRecovery, writeProjectFile, type Project, type ProjectFile, type ProjectWorkspace } from './storage';

export interface SaveStatus {
  file: ProjectFile | null;
  dirty: boolean;
  recoverySaved?: boolean;
  phase: 'loading' | 'pending' | 'saving' | 'saved' | 'draft' | 'error';
  detail?: string;
}

interface PersistenceIO {
  recover(workspace: ProjectWorkspace): Promise<void>;
  write(path: string, project: Project, expected?: string): Promise<ProjectFile>;
}

const defaultIO: PersistenceIO = { recover: saveRecovery, write: writeProjectFile };

function sameProject(a: Project, b: Project) {
  return a.score === b.score && a.materials === b.materials && a.conversation === b.conversation
    && a.codexSession === b.codexSession && a.sourceReferences === b.sourceReferences
    && a.passages === b.passages && a.barIds === b.barIds;
}

function reason(error: unknown) { return error instanceof Error ? error.message : String(error); }

// Keeps one active write and the latest immutable project snapshot. Rapid
// changes replace the pending snapshot, rather than enqueuing full audio files.
export class ProjectPersistence {
  private project: Project | null = null;
  private file: ProjectFile | null = null;
  private version = 0;
  private fileVersion = 0;
  private recoveryVersion = -1;
  private recoveryFile: ProjectFile | null = null;
  private recoveryDirty = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private pendingSince: number | null = null;
  private running: Promise<boolean> | null = null;
  private savingAs = false;

  constructor(private readonly onStatus: (state: SaveStatus) => void,
    private readonly io: PersistenceIO = defaultIO, private readonly delay = 650) {}

  get location() { return this.file; }
  get dirty() { return this.fileVersion !== this.version; }

  private publish(phase: SaveStatus['phase'], detail?: string) {
    this.onStatus({ file: this.file, dirty: this.dirty, recoverySaved: this.recoveryVersion === this.version, phase, detail });
  }

  reset(workspace: ProjectWorkspace) {
    this.cancelTimer();
    this.pendingSince = null;
    this.project = workspace.project;
    this.file = workspace.file;
    this.version = 0;
    this.fileVersion = workspace.dirty ? -1 : 0;
    this.recoveryVersion = -1;
    this.recoveryFile = null;
    this.publish(workspace.file && !workspace.dirty ? 'saved' : 'pending');
    this.schedule(0);
  }

  // Returning to the launcher leaves the last recovery record intact.
  // The editor is inactive until a workspace has been deliberately opened.
  suspend() {
    this.cancelTimer();
    this.pendingSince = null;
    this.project = null;
    this.file = null;
    this.version = 0;
    this.fileVersion = 0;
    this.recoveryVersion = -1;
    this.recoveryFile = null;
  }

  update(project: Project) {
    if (!this.project || sameProject(this.project, project)) return;
    this.project = project;
    this.version++;
    this.publish('pending');
    this.schedule();
  }

  cancelTimer() { if (this.timer !== undefined) clearTimeout(this.timer); this.timer = undefined; }

  private schedule(delay = this.delay) {
    this.cancelTimer();
    if (this.savingAs) return;
    this.pendingSince ??= Date.now();
    const wait = Math.max(0, Math.min(delay, 3000 - (Date.now() - this.pendingSince)));
    this.timer = setTimeout(() => { this.timer = undefined; void this.run(); }, wait);
  }

  private needsRecovery(version = this.version, dirty = this.dirty) {
    return this.recoveryVersion !== version || this.recoveryFile !== this.file || this.recoveryDirty !== dirty;
  }

  private async recover(project: Project, version: number, dirty: boolean) {
    const file = this.file;
    await this.io.recover({ project, file, dirty });
    this.recoveryVersion = version;
    this.recoveryFile = file;
    this.recoveryDirty = dirty;
  }

  private async persist(path?: string): Promise<boolean> {
    const project = this.project;
    if (!project) return false;
    const version = this.version;
    const dirty = this.fileVersion !== version;
    const target = path ?? this.file?.path;
    this.publish('saving');
    let recoveryError: string | undefined;
    let fileError: string | undefined;
    let wroteFile = false;

    if (this.needsRecovery(version, dirty)) {
      try { await this.recover(project, version, dirty); }
      catch (error) { recoveryError = reason(error); }
    }
    if (target && (path !== undefined || dirty)) {
      try {
        const expected = this.file?.path === target ? this.file.revision : undefined;
        this.file = await this.io.write(target, project, expected);
        this.fileVersion = version;
        wroteFile = true;
      } catch (error) {
        fileError = reason(error);
        // A changed or removed source cannot safely be overwritten by autosave.
        if (path === undefined && fileError.startsWith('原项目文件已在外部更改或移动')) this.file = null;
      }
    }
    const stillDirty = this.fileVersion !== version;
    if (this.needsRecovery(version, stillDirty)) {
      try { await this.recover(project, version, stillDirty); recoveryError = undefined; }
      catch (error) { recoveryError = reason(error); }
    }

    if (fileError || recoveryError) this.publish('error', fileError ?? recoveryError);
    else if (this.version !== version) this.publish('pending');
    else this.publish(this.file && !this.dirty ? 'saved' : 'draft');
    return path !== undefined ? wroteFile : this.safe();
  }

  private run(path?: string): Promise<boolean> {
    if (this.running) return this.running;
    this.pendingSince = null;
    const version = this.version;
    this.running = this.persist(path).finally(() => {
      this.running = null;
      if (this.version !== version) this.schedule();
    });
    return this.running;
  }

  private safe() {
    return (this.file !== null && !this.dirty) || this.recoveryVersion === this.version;
  }

  // Used by explicit Save, document switching and native window close.
  async flush(): Promise<boolean> {
    if (!this.project) return true;
    while (true) {
      this.cancelTimer();
      if (this.running) await this.running;
      const version = this.version;
      if (this.needsRecovery() || (this.file && this.dirty)) await this.run();
      if (this.version === version) return this.safe();
    }
  }

  async saveTo(path: string): Promise<boolean> {
    this.savingAs = true;
    this.cancelTimer();
    try {
      if (this.running) await this.running;
      return await this.run(path);
    } finally {
      this.savingAs = false;
      if (this.dirty && this.file) this.schedule();
    }
  }
}
