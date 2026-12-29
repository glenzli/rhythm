import { useState } from 'react';
import type { Translate } from '../i18n';
import { DEFAULT_VELOCITY } from '../music/score';

export default function PassageControls({ hasNotes, canTranspose, onTranspose, onVelocity, t }: {
  hasNotes: boolean; canTranspose: boolean; onTranspose: (amount: number) => void;
  onVelocity: (from: number, to: number) => void; t: Translate;
}) {
  const [semitones, setSemitones] = useState('2');
  const [from, setFrom] = useState(String(DEFAULT_VELOCITY));
  const [to, setTo] = useState(String(DEFAULT_VELOCITY));
  if (!hasNotes) return null;
  return <div className="passage-controls">
    {canTranspose && <form className="panel-action-line" onSubmit={event => {
      event.preventDefault();
      onTranspose(Number(semitones));
    }}>
      <label>{t('半音')}<input type="number" min={-24} max={24} required value={semitones} onChange={event => setSemitones(event.target.value)}/></label>
      <button type="submit" className="secondary-button" disabled={Number(semitones) === 0} title={t('移调选区内的旋律音轨')}>{t('移调选区')}</button>
    </form>}
    <form className="panel-action-line" onSubmit={event => {
      event.preventDefault();
      onVelocity(Number(from), Number(to));
    }}>
      <label>{t('起始力度')}<input type="number" min={1} max={127} required value={from} onChange={event => setFrom(event.target.value)}/></label>
      <label>{t('结束力度')}<input type="number" min={1} max={127} required value={to} onChange={event => setTo(event.target.value)}/></label>
      <button type="submit" className="secondary-button">{t('应用力度')}</button>
    </form>
  </div>;
}
