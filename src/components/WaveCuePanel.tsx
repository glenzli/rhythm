import { AudioLines, Download, Loader2, Pause, Play } from 'lucide-react';
import type { WaveLaunch } from '../project/waveAudio';
import { usePreferences } from '../preferences';

interface Props {
  launch: Exclude<WaveLaunch, { kind: 'standalone' }>;
  preview: 'idle' | 'loading' | 'playing';
  onPreview: () => void;
  exportAction?: { bars: string; adjustment: string; busy: boolean; disabled: boolean; onExport: () => void };
  manifest: string | null;
}

export default function WaveCuePanel({ launch, preview, onPreview, exportAction, manifest }: Props) {
  const { language, t } = usePreferences();
  if (launch.kind === 'invalid') {
    return <section className="wave-cue-panel" aria-label={t('Wave 任务')}>
      <p className="error-text" role="alert">{t('无法打开 Wave 任务：' + launch.error)}</p>
    </section>;
  }
  const { request } = launch;
  const seconds = new Intl.NumberFormat(language, { maximumFractionDigits: 3 });
  const time = t('{start}–{end} 秒', { start: seconds.format(request.start_ms / 1000), end: seconds.format(request.end_ms / 1000) });
  return <section className="wave-cue-panel" aria-label={t('Wave 任务')}>
    <div className="wave-cue-details">
      <div className="wave-cue-heading"><AudioLines size={17}/><span>{t('Wave 任务')}</span><strong title={request.title}>{request.title}</strong><small>{time}</small></div>
      {request.brief && <p className="wave-cue-brief">{request.brief}</p>}
      {exportAction && <p className="muted">{exportAction.bars}{exportAction.adjustment && ' · ' + exportAction.adjustment}</p>}
      {manifest && <p className="wave-export-status" role="status" title={manifest}>{t('Wave 分轨包已导出')}</p>}
    </div>
    <div className="wave-cue-actions">
      {request.reference && <button type="button" className="secondary-button" disabled={preview === 'loading'} onClick={onPreview}>
        {preview === 'loading' ? <Loader2 size={14} className="spin"/> : preview === 'playing' ? <Pause size={14}/> : <Play size={14}/>}
        {t(preview === 'loading' ? '正在读取参考混音' : preview === 'playing' ? '停止参考混音' : '试听参考混音')}
      </button>}
      {exportAction && <button type="button" className="secondary-button wave-cue-send" disabled={exportAction.disabled} onClick={exportAction.onExport}>
        {exportAction.busy ? <Loader2 size={14} className="spin"/> : <Download size={14}/>}
        {t(exportAction.busy ? '正在导出分轨…' : '送往 Wave')}
      </button>}
    </div>
  </section>;
}
