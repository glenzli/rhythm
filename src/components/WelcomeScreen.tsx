import { Clock, FileMusic, FolderOpen, Plus, X } from 'lucide-react';
import type { ReactNode } from 'react';
import type { RecentProject, RecoveryInfo } from '../project/storage';
import { usePreferences } from '../preferences';
import { scoreTitleLabel } from '../music/score';
import PreferencesButton from './PreferencesButton';

interface Props {
  recentProjects: RecentProject[];
  recovery: RecoveryInfo | null;
  ready: boolean;
  busy: boolean;
  integratedTitlebar: boolean;
  waveContext?: ReactNode;
  onNew: () => void;
  onOpen: () => void;
  onOpenRecent: (path: string) => void;
  onRemoveRecent: (path: string) => void;
  onRecover: () => void;
}

export default function WelcomeScreen({ recentProjects, recovery, ready, busy, integratedTitlebar,
  waveContext, onNew, onOpen, onOpenRecent, onRemoveRecent, onRecover }: Props) {
  const { t } = usePreferences();
  const disabled = !ready || busy;
  const separateDraft = recovery?.dirty && !recentProjects.some(project => project.path === recovery.file?.path);
  return <div className="welcome-screen">
    <div className="welcome-titlebar" data-tauri-drag-region={integratedTitlebar ? 'deep' : undefined}>
      <PreferencesButton/>
    </div>
    <main className={'welcome-content' + (waveContext ? ' with-wave-cue' : '')}>
      {waveContext}
      <section className="welcome-actions" aria-label={t('项目操作')}>
        <div className="welcome-brand"><img src="/icon.png" width={56} height={56} alt=""/>
          <div><h1>Rhythm</h1><p>Music Co-Editor</p></div>
        </div>
        <button type="button" className="welcome-action primary" onClick={onNew} disabled={disabled}>
          <span className="welcome-action-icon"><Plus size={24}/></span>
          <span><strong>{t('新建乐谱')}</strong><small>{t('创建你的音乐工程')}</small></span>
        </button>
        <button type="button" className="welcome-action" onClick={onOpen} disabled={disabled}>
          <span className="welcome-action-icon"><FolderOpen size={24}/></span>
          <span><strong>{t('打开项目')}</strong><small>{t('Rhythm 项目、MusicXML 或 MIDI')}</small></span>
        </button>
      </section>
      <section className="welcome-recent" aria-label={t('最近项目')}>
        <header><Clock size={20}/><h2>{t('最近打开的项目')}</h2></header>
        <div className="welcome-project-list">
          {!ready ? <div className="welcome-empty">{t('正在读取项目记录…')}</div> : <>
            {separateDraft && <div className="welcome-project-row welcome-recovery">
              <button type="button" className="welcome-project-link" onClick={onRecover} disabled={disabled}>
                <span className="welcome-file-icon"><FileMusic size={19}/></span>
                <span className="welcome-project-text"><strong>{scoreTitleLabel(recovery!.name, t)}</strong><small>{t('恢复本机草稿')}</small></span>
                <span className="welcome-recovery-label">{t('待保存')}</span>
              </button>
            </div>}
            {recentProjects.map(project => {
              const hasDraft = recovery?.dirty && recovery.file?.path === project.path;
              const name = scoreTitleLabel(project.name, t) || t('未命名乐谱');
              return <div className="welcome-project-row" key={project.path}>
                <button type="button" className="welcome-project-link" aria-label={t('打开 {name}', { name })} disabled={disabled}
                  onClick={() => onOpenRecent(project.path)} title={project.path}>
                  <span className="welcome-file-icon"><FileMusic size={19}/></span>
                  <span className="welcome-project-text"><strong>{name}</strong><small>{project.path}</small></span>
                  {hasDraft && <span className="welcome-recovery-label">{t('待恢复')}</span>}
                </button>
                <button type="button" className="welcome-remove" title={t('移除最近记录')} aria-label={t('移除最近记录 {name}', { name })}
                  onClick={() => onRemoveRecent(project.path)} disabled={disabled}><X size={16}/></button>
              </div>;
            })}
            {!recentProjects.length && !separateDraft && <div className="welcome-empty">{t('暂无最近项目')}</div>}
          </>}
        </div>
      </section>
    </main>
  </div>;
}
