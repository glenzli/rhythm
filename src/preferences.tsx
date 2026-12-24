import { createContext, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { translator, type Language, type Translate } from './i18n';

export type Theme = 'system' | 'light' | 'dark';
interface Preferences { language: Language; theme: Theme }
interface PreferencesContext extends Preferences {
  t: Translate;
  setLanguage: (language: Language) => void;
  setTheme: (theme: Theme) => void;
}

const storageKey = 'rhythm.preferences';
const defaults: Preferences = { language: 'zh-CN', theme: 'system' };
const Context = createContext<PreferencesContext>({
  ...defaults, t: translator(defaults.language), setLanguage: () => {}, setTheme: () => {},
});

function readPreferences(): Preferences {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
    return {
      language: saved?.language === 'en' ? 'en' : 'zh-CN',
      theme: saved?.theme === 'light' || saved?.theme === 'dark' ? saved.theme : 'system',
    };
  } catch { return defaults; }
}

export function PreferencesProvider({ children }: { children: ReactNode }) {
  const [preferences, setPreferences] = useState(readPreferences);
  const { language, theme } = preferences;
  const value = useMemo<PreferencesContext>(() => ({
    language, theme, t: translator(language),
    setLanguage: next => setPreferences(current => ({ ...current, language: next })),
    setTheme: next => setPreferences(current => ({ ...current, theme: next })),
  }), [language, theme]);

  useLayoutEffect(() => {
    document.documentElement.lang = language;
    try { localStorage.setItem(storageKey, JSON.stringify(preferences)); } catch { /* preferences still apply this session */ }
  }, [language, preferences]);

  useLayoutEffect(() => {
    const system = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      document.documentElement.dataset.theme = theme === 'system'
        ? (system.matches ? 'dark' : 'light') : theme;
    };
    apply();
    if (isTauri()) void getCurrentWindow().setTheme(theme === 'system' ? null : theme).catch(() => {});
    if (theme !== 'system') return;
    system.addEventListener('change', apply);
    return () => system.removeEventListener('change', apply);
  }, [theme]);

  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export const usePreferences = () => useContext(Context);
