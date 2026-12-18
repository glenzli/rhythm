import { Clock, FileMusic, FolderOpen, Plus, X } from 'lucide-react';
import type { RecentProject, RecoveryInfo } from '../project/storage';

interface Props {
  recentProjects: RecentProject[];
  recovery: RecoveryInfo | null;
  ready: boolean;
  busy: boolean;
  integratedTitlebar: boolean;
  onNew: () => void;
  onOpen: () => void;
  onOpenRecent: (path: string) => void;
  onRemoveRecent: (path: string) => void;
  onRecover: () => void;
}

export default function WelcomeScreen({ recentProjects, recovery, ready, busy, integratedTitlebar,
  onNew, onOpen, onOpenRecent, onRemoveRecent, onRecover }: Props) {
  const disabled = !ready || busy;
  const separateDraft = recovery?.dirty && !recentProjects.some(project => project.path === recovery.file?.path);
  return <div className="welcome-screen">
    <div className="welcome-titlebar" data-tauri-drag-region={integratedTitlebar ? 'deep' : undefined}/>
    <main className="welcome-content">
      <section className="welcome-actions" aria-label="项目操作">
        <div className="welcome-brand"><img src="/icon.png" width={56} height={56} alt=""/>
          <div><h1>Rhythm</h1><p>Music Co-Editor</p></div>
        </div>
        <button type="button" className="welcome-action primary" onClick={onNew} disabled={disabled}>
          <span className="welcome-action-icon"><Plus size={24}/></span>
          <span><strong>新建乐谱</strong><small>创建你的音乐工程</small></span>
        </button>
        <button type="button" className="welcome-action" onClick={onOpen} disabled={disabled}>
          <span className="welcome-action-icon"><FolderOpen size={24}/></span>
          <span><strong>打开项目</strong><small>Rhythm 项目或 MusicXML 乐谱</small></span>
        </button>
      </section>
      <section className="welcome-recent" aria-label="最近项目">
        <header><Clock size={20}/><h2>最近打开的项目</h2></header>
        <div className="welcome-project-list">
          {!ready ? <div className="welcome-empty">正在读取项目记录…</div> : <>
            {separateDraft && <div className="welcome-project-row welcome-recovery">
              <button type="button" className="welcome-project-link" onClick={onRecover} disabled={disabled}>
                <span className="welcome-file-icon"><FileMusic size={19}/></span>
                <span className="welcome-project-text"><strong>{recovery!.name}</strong><small>恢复本机草稿</small></span>
                <span className="welcome-recovery-label">待保存</span>
              </button>
            </div>}
            {recentProjects.map(project => {
              const hasDraft = recovery?.dirty && recovery.file?.path === project.path;
              return <div className="welcome-project-row" key={project.path}>
                <button type="button" className="welcome-project-link" aria-label={'打开 ' + project.name} disabled={disabled}
                  onClick={() => onOpenRecent(project.path)} title={project.path}>
                  <span className="welcome-file-icon"><FileMusic size={19}/></span>
                  <span className="welcome-project-text"><strong>{project.name || '未命名乐谱'}</strong><small>{project.path}</small></span>
                  {hasDraft && <span className="welcome-recovery-label">待恢复</span>}
                </button>
                <button type="button" className="welcome-remove" title="移除最近记录" aria-label={'移除最近记录 ' + project.name}
                  onClick={() => onRemoveRecent(project.path)} disabled={disabled}><X size={16}/></button>
              </div>;
            })}
            {!recentProjects.length && !separateDraft && <div className="welcome-empty">暂无最近项目</div>}
          </>}
        </div>
      </section>
    </main>
  </div>;
}
