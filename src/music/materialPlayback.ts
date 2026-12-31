import { useCallback, useEffect, useRef, useState } from 'react';
import { audioContext, isCurrentAudioContext, OUTPUT_SETTLE_MS } from './audioOutput';
import { playbackStart, playbackTick } from './playbackPlan';
import { decodeRecording } from '../project/recordingWaveform';

interface PreviewSession {
  id: string;
  dataUrl: string;
  position: number;
  audio?: HTMLAudioElement;
  buffered?: { position: () => number; release: () => void };
  generation?: number;
  mediaFallback?: boolean;
  restartTimer?: ReturnType<typeof setTimeout>;
  frame?: number;
  clip?: MaterialClip;
}

export interface MaterialClip {
  start: number;
  end: number;
  from: number;
  loop: boolean;
  precise?: boolean;
  onPosition: (seconds: number) => void;
}

function previewPosition(session: PreviewSession) {
  if (session.buffered) return session.buffered.position();
  const audio = session.audio;
  return audio && !audio.seeking && audio.readyState >= HTMLMediaElement.HAVE_METADATA ? audio.currentTime : session.position;
}

function releasePreview(session: PreviewSession, preservePosition = false) {
  if (preservePosition) session.position = previewPosition(session);
  session.generation = (session.generation ?? 0) + 1;
  if (session.frame !== undefined) cancelAnimationFrame(session.frame);
  session.frame = undefined;
  session.buffered?.release();
  session.buffered = undefined;
  const audio = session.audio;
  session.audio = undefined;
  if (!audio) return;
  audio.onended = null;
  audio.onerror = null;
  audio.ontimeupdate = null;
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
}

export function useMaterialPlayback(onError: (message: string) => void) {
  const active = useRef<PreviewSession | null>(null);
  const decoded = useRef<{ dataUrl: string; buffer: Promise<AudioBuffer> } | undefined>(undefined);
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

  const startMedia = useCallback((session: PreviewSession) => {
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
          session.position = clip.start;
          clip.onPosition(clip.start);
          if (audio.paused) void audio.play().catch(fail);
        } else {
          clip.onPosition(end);
          stop();
        }
        return;
      }
      session.position = Math.max(clip.start, audio.currentTime);
      clip.onPosition(session.position);
    }
    audio.onended = () => { if (isCurrent()) { if (clip) updatePosition(); else stop(); } };
    audio.onerror = () => fail(audio.error?.message || '无法读取音频');
    const play = () => { if (isCurrent()) void audio.play().catch(fail); };
    const seek = () => {
      if (!isCurrent()) return;
      const position = Number.isFinite(audio.duration) ? Math.min(session.position, audio.duration) : session.position;
      try { audio.currentTime = position; } catch (error) { fail(error); }
    };
    if (session.position > 0 && !clip?.precise) {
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
    if (clip?.precise && session.position > 0) {
      const startAtPosition = () => {
        seek();
        if (audio.seeking) audio.addEventListener('seeked', play, { once: true });
        else play();
      };
      if (audio.readyState >= HTMLMediaElement.HAVE_METADATA) startAtPosition();
      else audio.addEventListener('loadedmetadata', startAtPosition, { once: true });
    } else play();
  }, [onError, stop]);

  const start = useCallback(async (session: PreviewSession) => {
    if (active.current !== session) return;
    const clip = session.clip;
    if (!clip?.precise || session.mediaFallback) { startMedia(session); return; }

    const generation = (session.generation ?? 0) + 1;
    session.generation = generation;
    const isCurrent = () => active.current === session && session.generation === generation;
    try {
      if (decoded.current?.dataUrl !== session.dataUrl) {
        decoded.current = { dataUrl: session.dataUrl, buffer: Promise.resolve().then(() => decodeRecording(session.dataUrl, 48000)) };
      }
      const [initialContext, buffer] = await Promise.all([audioContext(), decoded.current.buffer]);
      if (!isCurrent()) return;
      const context = isCurrentAudioContext(initialContext) ? initialContext : await audioContext();
      if (!isCurrent()) return;
      const bounds = { start: clip.start, end: Math.min(clip.end, buffer.duration) };
      if (bounds.end <= bounds.start) throw new Error('无法读取录音时长');
      const from = playbackStart(bounds, session.position);
      const looping = clip.loop;
      const node = context.createBufferSource();
      node.buffer = buffer;
      node.loop = looping;
      node.loopStart = bounds.start;
      node.loopEnd = bounds.end;
      node.connect(context.destination);
      const at = context.currentTime;
      const position = () => playbackTick(bounds, from, context.currentTime - at, looping);
      session.buffered = { position, release: () => {
        node.onended = null;
        try { node.stop(); } catch { /* A source can fail before start. */ }
        node.disconnect();
      } };
      node.onended = () => {
        if (!isCurrent()) return;
        clip.onPosition(bounds.end);
        stop();
      };
      if (looping) node.start(at, from);
      else node.start(at, from, bounds.end - from);
      function frame() {
        if (!isCurrent()) return;
        clip!.onPosition(position());
        session.frame = requestAnimationFrame(frame);
      }
      frame();
    } catch {
      if (!isCurrent()) return;
      releasePreview(session);
      session.mediaFallback = true;
      startMedia(session);
    }
  }, [startMedia, stop]);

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
    if (session.buffered) { releasePreview(session); void start(session); return; }
    if (session.audio && session.audio.readyState >= HTMLMediaElement.HAVE_METADATA) session.audio.currentTime = position;
  }, [start]);

  const setClipLoop = useCallback((loop: boolean) => {
    const session = active.current;
    if (!session?.clip || session.clip.loop === loop) return;
    session.clip.loop = loop;
    if (session.buffered) { releasePreview(session, true); void start(session); }
  }, [start]);

  const clipPosition = useCallback(() => active.current?.clip ? previewPosition(active.current) : undefined, []);
  const clearDecoded = useCallback(() => { decoded.current = undefined; }, []);

  const outputChanged = useCallback(() => {
    const session = active.current;
    if (!session) return;
    clearTimeout(session.restartTimer);
    releasePreview(session, true);
    session.restartTimer = setTimeout(() => start(session), OUTPUT_SETTLE_MS);
  }, [start]);

  useEffect(() => stop, [stop]);
  return { playing, play, playClip, clipPosition, seekClip, setClipLoop, clearDecoded, stop, outputChanged };
}
