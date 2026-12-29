import type { Translate } from '../i18n';
import { pedalAt, type PedalSpan } from '../music/pedal';
import type { Track } from '../music/score';

export type PedalAction = 'down' | 'up' | 'fill' | 'clear';

export default function PedalControls({ tracks, tick, range, onEdit, t }: {
  tracks: Track[]; tick: number; range?: PedalSpan; onEdit: (action: PedalAction) => void; t: Translate;
}) {
  if (!tracks.length) return null;
  const active = tracks.filter(track => pedalAt(track.pedal ?? [], tick)).length;
  const intersects = range && tracks.some(track => track.pedal?.some(span => span.start < range.end && span.end > range.start));
  return <section className="pedal-controls" aria-label={t('延音踏板')}>
    <div className="detail-heading"><h3>{t('延音踏板')}</h3>
      {!range && <small role="status">{t(active ? '此处踏板已踩下' : '此处踏板已抬起')}</small>}
    </div>
    <div className="panel-buttons">{range ? <>
      <button type="button" className="secondary-button" onClick={() => onEdit('fill')}>{t('选区踩踏板')}</button>
      <button type="button" className="secondary-button" disabled={!intersects} onClick={() => onEdit('clear')}>{t('清除选区踏板')}</button>
    </> : <>
      <button type="button" className="secondary-button" disabled={active === tracks.length} onClick={() => onEdit('down')}>{t('在此踩下')}</button>
      <button type="button" className="secondary-button" disabled={!active} onClick={() => onEdit('up')}>{t('在此抬起')}</button>
    </>}</div>
  </section>;
}
