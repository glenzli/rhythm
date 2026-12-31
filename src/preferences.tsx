import { createContext, useContext, useLayoutEffect, useMemo, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { translator, type Language, type Translate } from './i18n';

export type Theme = 'system' | 'light' | 'dark';
export const proposalModes = { quick: '一键采纳', review: '逐项审阅', automatic: '自动采纳' } as const;
export type ProposalMode = keyof typeof proposalModes;
export interface CodexPreferences { path: string; model: string; effort: string }
interface Preferences { language: Language; theme: Theme; codex: CodexPreferences; humKey: string; proposalMode: ProposalMode }
interface PreferencesContext extends Preferences {
  t: Translate;
  setLanguage: (language: Language) => void;
  setTheme: (theme: Theme) => void;
  setCodex: Dispatch<SetStateAction<CodexPreferences>>;
  setHumKey: (key: string) => void;
  setProposalMode: (mode: ProposalMode) => void;
}

const storageKey = 'rhythm.preferences';
const defaults: Preferences = { language: 'zh-CN', theme: 'system', codex: { path: '', model: '', effort: '' }, humKey: 'KeyH', proposalMode: 'quick' };
const Context = createContext<PreferencesContext>({
  ...defaults, t: translator(defaults.language), setLanguage: () => {}, setTheme: () => {},
  setCodex: () => {}, setHumKey: () => {}, setProposalMode: () => {},
});

function readPreferences(): Preferences {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
    return {
      language: saved?.language === 'en' ? 'en' : 'zh-CN',
      theme: saved?.theme === 'light' || saved?.theme === 'dark' ? saved.theme : 'system',
      codex: {
        path: typeof saved?.codex?.path === 'string' ? saved.codex.path.trim() : '',
        model: typeof saved?.codex?.model === 'string' ? saved.codex.model : '',
        effort: typeof saved?.codex?.effort === 'string' ? saved.codex.effort : '',
      },
      humKey: typeof saved?.humKey === 'string' && /^Key[A-Z]$/.test(saved.humKey) ? saved.humKey : defaults.humKey,
      proposalMode: saved?.proposalMode === 'review' || saved?.proposalMode === 'automatic' ? saved.proposalMode : defaults.proposalMode,
    };
  } catch { return defaults; }
}

export function PreferencesProvider({ children }: { children: ReactNode }) {
  const [preferences, setPreferences] = useState(readPreferences);
  const { language, theme } = preferences;
  const value = useMemo<PreferencesContext>(() => ({
    ...preferences, t: translator(language),
    setLanguage: next => setPreferences(current => ({ ...current, language: next })),
    setTheme: next => setPreferences(current => ({ ...current, theme: next })),
    setCodex: next => setPreferences(current => ({ ...current, codex: typeof next === 'function' ? next(current.codex) : next })),
    setHumKey: next => setPreferences(current => ({ ...current, humKey: next })),
    setProposalMode: next => setPreferences(current => ({ ...current, proposalMode: next })),
  }), [language, preferences]);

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
