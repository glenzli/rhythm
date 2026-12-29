import { useState } from 'react';
import type { Translate } from '../i18n';
import { PPQ, type Score } from '../music/score';
import { tempoTimeline } from '../music/tempo';

export default function TempoControls({ score, selected, capacity, onChange, t }: {
  score: Score; selected: number; capacity: number; onChange: (tick: number, bpm: number | null) => void; t: Translate;
}) {
  const [target, setTarget] = useState(selected);
  const marks = score.tempoChanges ?? [];
  const byTick = new Map(marks.map(mark => [mark.tick, mark.bpm]));
  const positions = [...new Set([0, selected, target, ...marks.map(mark => mark.tick)])].sort((a, b) => a - b);
  const current = tempoTimeline(score).bpmAt(target);
  return <div className="detail-panel tempo-marks">
    <div className="detail-heading"><h3>{t('速度标记')}</h3></div>
    <label className="field-label">{t('标记拍位')}
      <select value={target} onChange={event => setTarget(Number(event.target.value))}>
        {positions.map(tick => {
          const bpm = byTick.get(tick);
          const position = t('第 {bar} 小节 · {beat} 拍', {
            bar: 1 + Math.floor(tick / capacity), beat: Number((1 + tick % capacity / PPQ).toFixed(3)),
          });
          return <option key={tick} value={tick}>{position}{tick === 0 || bpm !== undefined ? ` · ${bpm ?? score.bpm} BPM` : ''}</option>;
        })}
      </select>
    </label>
    <form className="panel-action-line" onSubmit={event => {
      event.preventDefault();
      const field = event.currentTarget.elements.namedItem('bpm') as HTMLInputElement;
      onChange(target, field.valueAsNumber);
    }}>
      <label>BPM<input name="bpm" type="number" min={30} max={300} required key={target + ':' + current}
        defaultValue={current} aria-label={t('标记速度 BPM')}/></label>
      <button type="submit" className="secondary-button">{t('设置速度标记')}</button>
      {byTick.has(target) && <button type="button" className="secondary-button"
        onClick={() => onChange(target, null)}>{t('移除速度标记')}</button>}
    </form>
  </div>;
}
