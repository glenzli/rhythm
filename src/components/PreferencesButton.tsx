import { useEffect, useId, useRef, useState } from 'react';
import { Settings } from 'lucide-react';
import type { Language } from '../i18n';
import { usePreferences, type Theme } from '../preferences';

export default function PreferencesButton() {
  const { t, language, theme, setLanguage, setTheme } = usePreferences();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [open]);

  const label = t('设置');
  return <div className="menu-anchor preferences-anchor" ref={root} data-tauri-drag-region="false"
    onKeyDown={event => {
      if (open && event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
        button.current?.focus();
      }
    }}>
    <button className={open ? 'icon-button active' : 'icon-button'} type="button" ref={button} aria-label={label} title={label}
      aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(value => !value)}>
      <Settings size={17} aria-hidden="true"/>
    </button>
    {open && <div className="popup-menu right preferences-panel" id={id} role="group" aria-label={label}>
      <label>{t('语言')}<select aria-label={t('语言')} value={language} onChange={event => setLanguage(event.target.value as Language)}>
        <option value="zh-CN" lang="zh-CN">简体中文</option>
        <option value="en" lang="en">English</option>
      </select></label>
      <label>{t('外观')}<select aria-label={t('外观')} value={theme} onChange={event => setTheme(event.target.value as Theme)}>
        <option value="system">{t('跟随系统')}</option>
        <option value="light">{t('浅色')}</option>
        <option value="dark">{t('深色')}</option>
      </select></label>
    </div>}
  </div>;
}
