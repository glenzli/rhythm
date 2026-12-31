import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { Check, ChevronDown, ChevronLeft, ChevronRight, RotateCcw } from 'lucide-react';
import { codexEffortLabel, codexModelEffort, codexModelLabel, type CodexModel } from '../codex/client';
import { usePreferences } from '../preferences';

interface Props {
  models: CodexModel[];
  model: CodexModel | undefined;
  effort: string;
  disabled: boolean;
  onModel: (model: CodexModel) => void;
  onEffort: (effort: string) => void;
}

export default function CodexModelPicker({ models, model, effort, disabled, onModel, onEffort }: Props) {
  const { t } = usePreferences();
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const drilldown = useRef<HTMLButtonElement>(null);
  const activeOption = useRef<HTMLButtonElement>(null);
  const [page, setPage] = useState<'settings' | 'models' | null>(null);
  const openPage = disabled ? null : page;

  useLayoutEffect(() => {
    if (openPage === 'settings') drilldown.current?.focus({ preventScroll: true });
    if (openPage === 'models') activeOption.current?.focus();
  }, [openPage]);

  useEffect(() => {
    if (!openPage) return;
    function dismissOutside(event: Event) {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setPage(null);
    }
    document.addEventListener('pointerdown', dismissOutside, true);
    document.addEventListener('focusin', dismissOutside);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside, true);
      document.removeEventListener('focusin', dismissOutside);
    };
  }, [openPage]);

  if (!model) return <span className="model-picker-placeholder">Codex</span>;
  const name = codexModelLabel(model);
  const defaultEffort = codexModelEffort(model);
  const currentEffort = effort || defaultEffort;
  const effortName = currentEffort ? codexEffortLabel(currentEffort) : t('默认强度');
  const levels = [...new Set(model.supportedReasoningEfforts.map(item => item.reasoningEffort))];
  const index = levels.indexOf(currentEffort);

  return <div ref={root} className="model-picker" onKeyDown={event => {
    if (!openPage || event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    setPage(null);
    trigger.current?.focus();
  }}>
    <button ref={trigger} type="button" className="model-picker-trigger" aria-expanded={!!openPage}
      aria-controls={openPage ? id : undefined} aria-haspopup="dialog" disabled={disabled}
      title={`${name} · ${effortName}`} onClick={() => setPage(openPage ? null : 'settings')}>
      <span className="model-picker-name">{name}</span>
      {currentEffort && <span className="model-picker-effort">{effortName}</span>}
      <ChevronDown size={12} aria-hidden="true"/>
    </button>
    {openPage && <div id={id} className="model-picker-panel" role="dialog" aria-label={t('模型选项')}>
      {openPage === 'models' ? <>
        <header className="model-picker-heading">
          <button type="button" className="icon-button" title={t('返回推理强度')} aria-label={t('返回推理强度')}
            onClick={() => setPage('settings')}><ChevronLeft size={17}/></button>
          <strong>{t('选择模型')}</strong>
        </header>
        <ul className="model-picker-list">
          {models.map(option => {
            const active = model.model === option.model;
            return <li key={option.model}>
              <button type="button" ref={active ? activeOption : undefined} aria-pressed={active} onClick={() => {
                if (!active) onModel(option);
                setPage('settings');
              }}><span>{codexModelLabel(option)}</span>{active && <Check size={15}/>}</button>
            </li>;
          })}
        </ul>
      </> : <>
        <div className="model-picker-summary">
          <div className="model-picker-labels">
            <strong>{effortName}</strong>
            <button ref={drilldown} type="button" className="model-picker-drilldown" title={name}
              aria-label={t('切换模型 {name}', { name })} onClick={() => setPage('models')}>
              <span>{name}</span><ChevronRight size={14} aria-hidden="true"/>
            </button>
          </div>
          <button type="button" className="icon-button model-picker-reset" disabled={currentEffort === defaultEffort}
            aria-label={t('恢复默认推理强度')} title={t('恢复默认推理强度')} onClick={() => onEffort(defaultEffort)}>
            <RotateCcw size={15}/>
          </button>
        </div>
        {levels.length > 1 && index >= 0 && <div className="model-picker-track"
          style={{ '--effort-ratio': index / (levels.length - 1) } as CSSProperties}>
          <div className="model-picker-ticks" aria-hidden="true">
            {levels.map((value, level) => <span key={value} data-passed={level <= index}/>)}
          </div>
          <input type="range" min={0} max={levels.length - 1} step={1} value={index} aria-label={t('推理强度')}
            aria-valuetext={effortName} onChange={event => onEffort(levels[event.currentTarget.valueAsNumber])}/>
        </div>}
      </>}
    </div>}
  </div>;
}
