import { memo, useEffect, useRef, useState } from 'react';
import { Play, Volume2, VolumeX } from 'lucide-react';
import { audibleTrackIds, MASTER_VOLUME_STEP, MAX_MASTER_VOLUME, trackLabel, type Track, type TrackMix } from '../music/score';
import { decibels, formatPeak, type MixerLevels, type PcmLevels } from '../music/levels';
import type { Translate } from '../i18n';

export type MixerChange = TrackMix & { muted?: boolean };

interface Props {
  tracks: Track[];
  master: number;
  room: number;
  onChange: (id: string, change: MixerChange) => void;
  onChangeMaster: (value: number) => void;
  onChangeRoom: (value: number) => void;
  onFinishControl: () => void;
  playing: boolean;
  readLevels: () => MixerLevels | null;
  stopMetering: () => void;
  inspection: PcmLevels | null;
  adjusted: boolean;
  checking: boolean;
  checkDisabled: boolean;
  onCheck: () => void;
  onLower: (livePeak: number) => void;
  onAudition?: () => void;
  t: Translate;
}

function LevelBar({ peak, label }: { peak: number; label: string }) {
  const db = Math.max(-60, Math.min(0, decibels(peak)));
  return <div className="mixer-level-bar" role="meter" aria-label={label} aria-valuemin={-60} aria-valuemax={0}
    aria-valuenow={Number(db.toFixed(1))} aria-valuetext={`${formatPeak(peak)} dBFS`} data-clip={peak > 1} data-hot={db >= -6}>
    <span style={{ transform: `scaleX(${(db + 60) / 60})` }}/>
  </div>;
}

export default memo(function TrackMixer({ tracks, master, room, onChange, onChangeMaster, onChangeRoom, onFinishControl, playing,
  readLevels, stopMetering, inspection, adjusted, checking, checkDisabled, onCheck, onLower, onAudition, t }: Props) {
  const audible = audibleTrackIds(tracks);
  const [levels, setLevels] = useState<MixerLevels | null>(null);
  const [masterPeak, setMasterPeak] = useState(0);
  const holdAfter = useRef(0);
  useEffect(() => {
    // The analyser window still contains samples from before a fader move.
    holdAfter.current = performance.now() + 120;
    setMasterPeak(0);
  }, [tracks, master, room]);
  useEffect(() => {
    if (!playing) { setLevels(null); return; }
    setMasterPeak(0);
    function sample() {
      const next = readLevels();
      setLevels(next);
      if (next && performance.now() >= holdAfter.current) setMasterPeak(previous => Math.max(previous, ...next.master));
    }
    sample();
    const timer = window.setInterval(sample, 36);
    return () => { clearInterval(timer); stopMetering(); };
  }, [playing, readLevels, stopMetering]);

  return <section className="track-mixer" aria-label={t('音轨混音')}>
    <div className="mixer-master">
      <label className="mixer-control mixer-master-volume">
        <span>{t('总音量')}</span><output>{master}%</output>
        <input type="range" min={0} max={MAX_MASTER_VOLUME} step={MASTER_VOLUME_STEP} value={master} aria-label={t('总音量')} aria-valuetext={`${master}%`}
          onChange={event => onChangeMaster(event.currentTarget.valueAsNumber)}
          onPointerUp={onFinishControl} onPointerCancel={onFinishControl} onKeyUp={onFinishControl} onBlur={onFinishControl}/>
      </label>
      <label className="mixer-control mixer-room">
        <span>{t('房间混响')}</span><output>{room}%</output>
        <input type="range" min={0} max={100} step={1} value={room} aria-label={t('房间混响')} aria-valuetext={`${room}%`}
          onChange={event => onChangeRoom(event.currentTarget.valueAsNumber)}
          onPointerUp={onFinishControl} onPointerCancel={onFinishControl} onKeyUp={onFinishControl} onBlur={onFinishControl}/>
      </label>
      <div className="mixer-master-output" role="group" aria-label={t('总输出')}>
        <div className="mixer-meter-heading">
          <span>{t('总输出')}</span>
          <span className={masterPeak > 1 ? 'mixer-clip' : ''} title={t('播放峰值')}>
            {masterPeak > 1 && <strong>{t('削波')} </strong>}{formatPeak(masterPeak)} dBFS
          </span>
        </div>
        <div className="mixer-master-channel"><span aria-hidden="true">L</span>
          <LevelBar peak={levels?.master[0] ?? 0} label={t('总输出左声道')}/></div>
        <div className="mixer-master-channel"><span aria-hidden="true">R</span>
          <LevelBar peak={levels?.master[1] ?? 0} label={t('总输出右声道')}/></div>
      </div>
      <div className="mixer-inspection">
        <button type="button" className="secondary-button" onClick={onCheck} disabled={checkDisabled}
          title={t('检查整曲 WAV 输出的采样峰值')}>{t(checking ? '正在检查…' : '检查削波')}</button>
        {((inspection?.clippedSamples ?? 0) > 0 || masterPeak > 1) && <button type="button" className="primary-button"
          onClick={() => onLower(masterPeak)} disabled={checkDisabled} title={t('只调总音量，目标峰值 −1 dBFS')}>
          {t('一键降到安全电平')}
        </button>}
        {adjusted && !playing && onAudition && <button type="button" className="secondary-button"
          onClick={onAudition} aria-label={t('试听调整后的混音')}><Play size={13}/> {t('试听')}</button>}
        {inspection && <div className={inspection.clippedSamples ? 'mixer-check-result mixer-clip' : 'mixer-check-result'} role="status">
          {t(inspection.clippedSamples ? 'WAV 峰值 {peak} dBFS · {count} 个削波采样' : 'WAV 峰值 {peak} dBFS · 无削波', {
            peak: formatPeak(inspection.peak), count: inspection.clippedSamples,
          })}
        </div>}
      </div>
    </div>
    <div className="mixer-strips">{tracks.map(track => {
      const name = trackLabel(track, t);
      const volume = track.volume ?? 100;
      const pan = track.pan ?? 0;
      const position = pan === 0 ? t('居中') : t(pan < 0 ? '左 {n}' : '右 {n}', { n: Math.abs(pan) });
      const mute = t(track.muted ? '取消静音 {name}' : '静音 {name}', { name });
      const solo = t('独奏 {name}', { name });
      return <div key={track.id} className="mixer-strip" role="group" aria-label={name} data-audible={audible.has(track.id)}>
        <div className="mixer-strip-heading">
          <span className="mixer-track-name" title={name}>{name}</span>
          <button type="button" className="icon-button mixer-mute" aria-pressed={track.muted} aria-label={mute} title={mute}
            onClick={() => onChange(track.id, { muted: !track.muted })}>{track.muted ? <VolumeX size={14}/> : <Volume2 size={14}/>}</button>
          <button type="button" className="icon-button mixer-solo" aria-pressed={!!track.solo} aria-label={solo} title={solo}
            onClick={() => onChange(track.id, { solo: !track.solo })}>S</button>
        </div>
        <label className="mixer-control">
          <span>{t('音量')}</span><output>{volume}%</output>
          <input type="range" min={0} max={100} value={volume} aria-label={t('{name} 的音量', { name })} aria-valuetext={`${volume}%`}
            onChange={event => onChange(track.id, { volume: event.currentTarget.valueAsNumber })}
            onPointerUp={onFinishControl} onPointerCancel={onFinishControl} onKeyUp={onFinishControl} onBlur={onFinishControl}/>
        </label>
        <label className="mixer-control">
          <span>{t('声像')}</span><output>{position}</output>
          <input type="range" min={-100} max={100} value={pan} aria-label={t('{name} 的声像', { name })} aria-valuetext={position}
            onChange={event => onChange(track.id, { pan: event.currentTarget.valueAsNumber })}
            onPointerUp={onFinishControl} onPointerCancel={onFinishControl} onKeyUp={onFinishControl} onBlur={onFinishControl}/>
        </label>
        <div className="mixer-track-meter"><LevelBar peak={levels?.tracks.get(track.id) ?? 0} label={t('{name} 的电平', { name })}/></div>
      </div>;
    })}</div>
  </section>;
});
