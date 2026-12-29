import { useCallback, useEffect, useRef, useState } from 'react';
import { OUTPUT_SETTLE_MS } from './audioOutput';

interface PreviewSession {
  id: string;
  dataUrl: string;
  position: number;
  audio?: HTMLAudioElement;
  restartTimer?: ReturnType<typeof setTimeout>;
  frame?: number;
  clip?: MaterialClip;
}

export interface MaterialClip {
  start: number;
  end: number;
  from: number;
  loop: boolean;
  onPosition: (seconds: number) => void;
}

function releasePreview(session: PreviewSession, preservePosition = false) {
  if (session.frame !== undefined) cancelAnimationFrame(session.frame);
  session.frame = undefined;
  const audio = session.audio;
  session.audio = undefined;
  if (!audio) return;
  if (preservePosition && audio.readyState >= HTMLMediaElement.HAVE_METADATA) {
    session.position = audio.currentTime;
  }
  audio.onended = null;
  audio.onerror = null;
  audio.ontimeupdate = null;
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
}

export function useMaterialPlayback(onError: (message: string) => void) {
  const active = useRef<PreviewSession | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);

  const stop = useCallback(() => {
    const session = active.current;
    active.current = null;
    if (session) {
      clearTimeout(session.restartTimer);
      releasePreview(session);
    }
    setPlaying(null);
  }, []);

  const start = useCallback((session: PreviewSession) => {
    if (active.current !== session) return;
    const audio = new Audio(session.dataUrl);
    session.audio = audio;
    const isCurrent = () => active.current === session && session.audio === audio;
    const fail = (reason: unknown) => {
      if (!isCurrent()) return;
      stop();
      onError('音频无法播放：' + (reason instanceof Error ? reason.message : String(reason)));
    };
    const clip = session.clip;
    function updatePosition() {
      if (!isCurrent() || !clip || audio.readyState < HTMLMediaElement.HAVE_METADATA || audio.seeking) return;
      const end = Number.isFinite(audio.duration) ? Math.min(clip.end, audio.duration) : clip.end;
      if (audio.currentTime >= end || audio.ended) {
        if (clip.loop && end > clip.start) {
          try { audio.currentTime = clip.start; } catch (error) { fail(error); return; }
          clip.onPosition(clip.start);
          if (audio.paused) void audio.play().catch(fail);
        } else {
          clip.onPosition(end);
          stop();
        }
        return;
      }
      clip.onPosition(Math.max(clip.start, audio.currentTime));
    }
    audio.onended = () => { if (isCurrent()) { if (clip) updatePosition(); else stop(); } };
    audio.onerror = () => fail(audio.error?.message || '无法读取音频');
    if (session.position > 0) {
      const seek = () => {
        if (!isCurrent()) return;
        const position = Number.isFinite(audio.duration) ? Math.min(session.position, audio.duration) : session.position;
        try { audio.currentTime = position; } catch (error) { fail(error); }
      };
      if (audio.readyState >= HTMLMediaElement.HAVE_METADATA) seek();
      else audio.addEventListener('loadedmetadata', seek, { once: true });
    }
    if (clip) {
      audio.ontimeupdate = updatePosition;
      const tick = () => {
        updatePosition();
        if (isCurrent()) session.frame = requestAnimationFrame(tick);
      };
      session.frame = requestAnimationFrame(tick);
    }
    void audio.play().catch(fail);
  }, [onError, stop]);

  const play = useCallback((material: { id: string; dataUrl: string }) => {
    if (active.current?.id === material.id) { stop(); return; }
    stop();
    const session = { id: material.id, dataUrl: material.dataUrl, position: 0 };
    active.current = session;
    setPlaying(session.id);
    start(session);
  }, [start, stop]);

  const playClip = useCallback((material: { id: string; dataUrl: string }, clip: MaterialClip) => {
    stop();
    const session: PreviewSession = {
      id: material.id, dataUrl: material.dataUrl, position: clip.from, clip: { ...clip },
    };
    active.current = session;
    setPlaying(session.id);
    start(session);
  }, [start, stop]);

  const seekClip = useCallback((seconds: number) => {
    const session = active.current;
    const clip = session?.clip;
    if (!session || !clip) return;
    const position = Math.max(clip.start, Math.min(clip.end - .001, seconds));
    session.position = position;
    if (session.audio && session.audio.readyState >= HTMLMediaElement.HAVE_METADATA) session.audio.currentTime = position;
  }, []);

  const setClipLoop = useCallback((loop: boolean) => {
    if (active.current?.clip) active.current.clip.loop = loop;
  }, []);

  const outputChanged = useCallback(() => {
    const session = active.current;
    if (!session) return;
    clearTimeout(session.restartTimer);
    releasePreview(session, true);
    session.restartTimer = setTimeout(() => start(session), OUTPUT_SETTLE_MS);
  }, [start]);

  useEffect(() => stop, [stop]);
  return { playing, play, playClip, seekClip, setClipLoop, stop, outputChanged };
}
