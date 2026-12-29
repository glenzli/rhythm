import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Translate } from '../i18n';
import type { PlaybackPosition } from '../music/playback';
import type { PlaybackWindow } from '../music/playbackPlan';
import type { tempoTimeline } from '../music/tempo';

function formatTime(seconds: number) {
  return Math.floor(seconds / 60).toString().padStart(2, '0') + ':' + Math.floor(seconds % 60).toString().padStart(2, '0');
}

export default function TransportPosition({ clock, bounds, end, timeline, onSeek, t }: {
  clock: PlaybackPosition; bounds: PlaybackWindow; end: number; timeline: ReturnType<typeof tempoTimeline>;
  onSeek: (tick: number) => void; t: Translate;
}) {
  const slider = useRef<HTMLInputElement>(null);
  const dragging = useRef(false);
  const [preview, setPreview] = useState<number | null>(null);
  const seconds = useSyncExternalStore(clock.subscribe, () => Math.floor(timeline.secondsAt(clock.position())));

  useEffect(() => {
    function sync() {
      if (!slider.current || dragging.current) return;
      slider.current.valueAsNumber = Math.max(bounds.start, Math.min(bounds.end, Math.round(clock.position())));
    }
    sync();
    return clock.subscribe(sync);
  }, [bounds.start, bounds.end, clock]);

  return <div className="transport-position">
    <input ref={slider} className="playback-seek" type="range" aria-label={t('播放进度')}
      aria-valuetext={formatTime(preview === null ? seconds : timeline.secondsAt(preview))}
      min={bounds.start} max={bounds.end} step={1}
      onPointerDown={() => { dragging.current = true; }}
      onPointerUp={event => {
        if (!dragging.current) return;
        dragging.current = false;
        setPreview(null);
        onSeek(event.currentTarget.valueAsNumber);
      }}
      onPointerCancel={event => {
        dragging.current = false;
        setPreview(null);
        event.currentTarget.valueAsNumber = clock.position();
      }}
      onChange={event => {
        const tick = event.currentTarget.valueAsNumber;
        if (dragging.current) setPreview(tick);
        else onSeek(tick);
      }}/>
    <div className="transport-time"><span>{formatTime(preview === null ? seconds : timeline.secondsAt(preview))}</span>
      <span className="muted"> / {formatTime(timeline.secondsAt(end))}</span></div>
  </div>;
}
