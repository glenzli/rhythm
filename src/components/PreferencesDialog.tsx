import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { FolderOpen, Keyboard, Palette, Sparkles, X } from 'lucide-react';
import { open } from '@tauri-apps/plugin-dialog';
import { codexEffortLabel, codexModelEffort, codexModelLabel, desktop, modelCatalog, preferredCodexModel, type CodexCatalog } from '../codex/client';
import { proposalModes, usePreferences, type ProposalMode, type Theme } from '../preferences';
import type { Language } from '../i18n';

const sections = [
  { id: 'general', label: '通用', Icon: Palette },
  { id: 'ai', label: 'AI 配置', Icon: Sparkles },
  { id: 'shortcuts', label: '快捷键', Icon: Keyboard },
] as const;
type Section = typeof sections[number]['id'];
const isMac = /Macintosh|Mac OS X/.test(navigator.userAgent);

function AiPreferences() {
  const { t, codex, setCodex, proposalMode, setProposalMode } = usePreferences();
  const [path, setPath] = useState(codex.path);
  const [catalog, setCatalog] = useState<CodexCatalog | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const lookup = useRef(0);
  const models = catalog?.models ?? [];
  const preferred = preferredCodexModel(models, codex.model);
  const automatic = preferredCodexModel(models);
  const configuredModelMissing = !!codex.model && !models.some(model => model.model === codex.model);
  const efforts = preferred?.supportedReasoningEfforts ?? [];
  const defaultEffort = preferred ? codexModelEffort(preferred) : '';
  const configuredEffort = efforts.some(item => item.reasoningEffort === codex.effort) ? codex.effort : '';
  const changedPath = path.trim() !== codex.path;

  async function lookupCatalog(executable: string, applyPath = false) {
    const attempt = ++lookup.current;
    setChecking(true);
    setError('');
    try {
      const result = await modelCatalog(executable);
      if (attempt !== lookup.current) return;
      setCatalog(result);
      if (applyPath) {
        setPath(executable);
        setCodex(previous => ({ ...previous, path: executable }));
      }
    } catch (failure) {
      if (attempt === lookup.current) setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      if (attempt === lookup.current) setChecking(false);
    }
  }

  const onOpen = useEffectEvent(() => { if (desktop) void lookupCatalog(codex.path); });
  useEffect(() => {
    onOpen();
    return () => { lookup.current++; };
  }, []);

  async function browse() {
    try {
      const selected = await open({ multiple: false, directory: false, title: t('选择 Codex 可执行文件或应用'), defaultPath: path || undefined });
      if (typeof selected === 'string') setPath(selected);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  }

  function restoreAutomaticPath() {
    setPath('');
    setCatalog(null);
    setCodex(previous => ({ ...previous, path: '' }));
    void lookupCatalog('');
  }

  return <>
    <div className="settings-path">
      <label className="settings-field"><span>{t('Codex 路径')}</span>
        <input value={path} placeholder={t('自动查找本机 Codex')} disabled={!desktop || checking}
          spellCheck={false} onChange={event => setPath(event.target.value)}/>
      </label>
      <button type="button" className="secondary-button" title={t('浏览 Codex 路径')} aria-label={t('浏览 Codex 路径')}
        disabled={!desktop || checking} onClick={() => void browse()}><FolderOpen size={16}/></button>
    </div>
    <div className="settings-actions">
      {(path || codex.path) && <button type="button" className="secondary-button" disabled={!desktop || checking}
        onClick={restoreAutomaticPath}>{t('使用自动查找')}</button>}
      <button type="button" className="secondary-button" disabled={!desktop || checking}
        onClick={() => void lookupCatalog(path.trim(), changedPath)}>{t(changedPath ? '测试并应用' : '测试连接')}</button>
    </div>
    {error ? <p className="error-text" role="alert">{t(error)}</p> :
      <p className="settings-note" role="status">{checking ? t('正在读取本机 Codex 模型目录…') :
        catalog?.executablePath ? t('已连接 {path}', { path: catalog.executablePath }) : t('桌面应用中连接本机 Codex')}</p>}

    <div className="settings-rule"/>
    <label className="settings-field"><span>{t('默认模型')}</span>
      <select value={codex.model} disabled={!models.length || checking} onChange={event => {
        const model = event.target.value;
        setCodex(previous => ({ ...previous, model, effort: '' }));
      }}>
        <option value="">{automatic ? t('自动 · {name}', { name: codexModelLabel(automatic) }) : t('自动')}</option>
        {configuredModelMissing && <option value={codex.model} disabled>{codex.model}</option>}
        {models.map(model => <option value={model.model} key={model.model}>{codexModelLabel(model)}</option>)}
      </select>
    </label>
    <label className="settings-field"><span>{t('默认推理强度')}</span>
      <select value={configuredEffort} disabled={!efforts.length || checking} onChange={event => {
        const effort = event.target.value;
        setCodex(previous => ({ ...previous, effort }));
      }}>
        <option value="">{defaultEffort ? t('模型默认 · {effort}', { effort: codexEffortLabel(defaultEffort) }) : t('模型默认')}</option>
        {efforts.map(item => <option value={item.reasoningEffort} key={item.reasoningEffort}>{codexEffortLabel(item.reasoningEffort)}</option>)}
      </select>
    </label>
    <p className="settings-note">{t('会话里的模型切换只用于当前会话。')}</p>
    <div className="settings-rule"/>
    <label className="settings-field"><span>{t('AI 回谱处理')}</span>
      <select value={proposalMode} onChange={event => setProposalMode(event.target.value as ProposalMode)}>
        {Object.entries(proposalModes).map(([mode, label]) => <option key={mode} value={mode}>{t(label)}</option>)}
      </select>
    </label>
    <p className="settings-note">{t({
      quick: '新提案默认收起细节，可一键采纳，也可展开审阅。',
      review: '新提案自动展开，可试听并选择要采纳的改动。',
      automatic: '自动采纳新提案，可一次撤销。有冲突的提案留待审阅。',
    }[proposalMode])}</p>
  </>;
}

function ShortcutPreferences() {
  const { t, humKey, setHumKey } = usePreferences();
  const command = isMac ? '⌘' : 'Ctrl+';
  const shift = isMac ? '⇧' : 'Shift+';
  const humPrefix = isMac ? '⌥⇧' : 'Alt+Shift+';
  const shortcuts = [
    ['新建乐谱', `${command}N`], ['打开项目', `${command}O`], ['保存项目', `${command}S`],
    ['另存为', `${command}${shift}S`], ['撤销', `${command}Z`], ['重做', `${command}${shift}Z`],
    ['播放与暂停', t('空格键')], ['音符输入', 'N'], ['切回选择工具', 'V'], ['切换音符与休止符', 'R'], ['切换延音线', 'T'],
  ];
  return <>
    <label className="settings-field"><span>{t('按住录制语音和旋律')}</span>
      <select value={humKey} onChange={event => setHumKey(event.target.value)}>
        {Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ', letter => <option key={letter} value={`Key${letter}`}>{humPrefix}{letter}</option>)}
      </select>
    </label>
    <p className="settings-note">{t('按住录音，松开结束。')}</p>
    <dl className="settings-shortcuts">
      {shortcuts.map(([label, keys]) => <div key={label}><dt>{t(label)}</dt><dd><kbd>{keys}</kbd></dd></div>)}
    </dl>
  </>;
}

export default function PreferencesDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const { t, language, theme, setLanguage, setTheme } = usePreferences();
  const [section, setSection] = useState<Section>('ai');
  const dialog = useRef<HTMLDialogElement>(null);
  const activeSection = sections.find(item => item.id === section)!;

  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); };
  }, []);

  return <dialog id={id} ref={dialog} className="settings-dialog" aria-labelledby={`${id}-title`}
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <header className="settings-header">
      <h2 id={`${id}-title`}>{t('设置')}</h2>
      <button type="button" className="icon-button" title={t('关闭设置')} aria-label={t('关闭设置')} onClick={onClose}><X size={18}/></button>
    </header>
    <div className="settings-layout">
      <nav className="settings-nav" aria-label={t('设置分类')}>
        {sections.map(({ id: key, label, Icon }) => <button key={key} type="button" aria-current={section === key ? 'page' : undefined}
          onClick={() => setSection(key)}><Icon size={16} aria-hidden="true"/>{t(label)}</button>)}
      </nav>
      <section className="settings-content" aria-label={t(activeSection.label)}>
        <div className="settings-fields" hidden={section !== 'ai'}><AiPreferences/></div>
        {section === 'general' && <div className="settings-fields">
          <label className="settings-field"><span>{t('语言')}</span><select value={language} onChange={event => setLanguage(event.target.value as Language)}>
            <option value="zh-CN" lang="zh-CN">简体中文</option><option value="en" lang="en">English</option>
          </select></label>
          <label className="settings-field"><span>{t('外观')}</span><select value={theme} onChange={event => setTheme(event.target.value as Theme)}>
            <option value="system">{t('跟随系统')}</option><option value="light">{t('浅色')}</option><option value="dark">{t('深色')}</option>
          </select></label>
        </div>}
        {section === 'shortcuts' && <div className="settings-fields"><ShortcutPreferences/></div>}
      </section>
    </div>
  </dialog>;
}
