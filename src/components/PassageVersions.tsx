import { Layers, MessageCircle, Pause, Play } from 'lucide-react';
import { passageScopeKey, passageVersionLabel, resolvePassage, type PassageScope, type PassageVersion, type PassageVersions as PassageGroup } from '../music/passageVersions';
import { rangeLabel, type MeasureRange, type Score } from '../music/score';
import type { Translate } from '../i18n';

interface Props {
  score: Score;
  barIds: string[];
  groups: PassageGroup[];
  viewed?: PassageGroup;
  selectedId?: string;
  playingId?: string;
  trialScope?: PassageScope;
  trialRange?: MeasureRange;
  t: Translate;
  onBrowse: (passageId: string) => void;
  onStart: (group?: PassageGroup, version?: PassageVersion) => void;
  onStop: () => void;
  onAudition: (group: PassageGroup, version?: PassageVersion) => void;
  onApply: (group: PassageGroup, version: PassageVersion) => void;
}

export default function PassageVersions({ score, barIds, groups, viewed, selectedId, playingId, trialScope, trialRange, t,
  onBrowse, onStart, onStop, onAudition, onApply }: Props) {
  const range = viewed && resolvePassage(score, barIds, viewed.scope);
  const trialId = trialScope && passageScopeKey(trialScope);
  const selection = selectedId ?? viewed?.workingId ?? viewed?.versions.at(-1)?.id;
  const selected = viewed?.versions.find(version => version.id === selection);

  return <div className="detail-panel passage-versions">
    <div className="detail-heading"><Layers size={17}/><h3>{t('乐段候选版本')}</h3></div>
    {trialScope && <div className="passage-trial-status">
      <span>{trialRange ? t('正在试写 {range}', { range: rangeLabel(score, trialRange, t) }) : t('试写乐段的位置已变化。')}</span>
      <button type="button" className="text-button" onClick={onStop}>{t('结束试版本')}</button>
    </div>}
    <div className="passage-actions">
      <button type="button" className={trialScope ? 'secondary-button' : 'primary-button'} onClick={() => onStart()}>{t('用当前选区试版本')}</button>
      {viewed && range && trialId !== viewed.id && <button type="button" className="secondary-button" onClick={() => onStart(viewed)}>{t('继续试写这一段')}</button>}
    </div>
    {groups.length > 0 && <select aria-label={t('查看其他乐段')} value={viewed?.id ?? ''} onChange={event => onBrowse(event.target.value)}>
      {!viewed && <option value="">{t('查看已保存的候选')}</option>}
      {groups.map((group, index) => {
        const location = resolvePassage(score, barIds, group.scope);
        return <option key={group.id} value={group.id}>{location ? rangeLabel(score, location, t) : t('乐段 {n} · 位置已变化', { n: index + 1 })}</option>;
      })}
    </select>}
    {viewed ? <>
      {!range && <p className="muted">{t('候选仍保留。恢复原小节位置和音轨后可继续使用。')}</p>}
      <div className="passage-version-list" aria-label={t('候选版本试听')}>
        {[undefined, ...viewed.versions].map((version, index) => {
          const versionId = version?.id ?? '';
          const playing = playingId === versionId;
          const title = passageVersionLabel(index - 1, t);
          return <button key={versionId} type="button" className="passage-version-row" aria-label={title} aria-pressed={selection === versionId}
            disabled={!range} onClick={() => onAudition(viewed, version)}>
            {playing ? <Pause size={14}/> : <Play size={14}/>}
            <span><strong>{title}</strong>{version?.prompt && <small title={version.prompt}>{version.prompt}</small>}</span>
          </button>;
        })}
      </div>
      <div className="passage-actions">
        <button type="button" className="secondary-button" disabled={!range || !selected}
          onClick={() => { if (selected) onStart(viewed, selected); }}><MessageCircle size={14}/> {t('从这版继续聊')}</button>
        <button type="button" className="primary-button" disabled={!range || !selected}
          onClick={() => { if (selected) onApply(viewed, selected); }}>{t('采用此版，替换乐段')}</button>
      </div>
    </> : <p className="muted">{t(trialScope ? '在下面继续聊，Codex 每次改谱都会留下一个候选版本。' : '选中小节后试版本，就可以在保留当前谱的同时尝试不同写法。')}</p>}
  </div>;
}
