import { useEffect, useRef, useState } from 'react';
import { recordVoicePhrases } from './continuousVoice';

export type CaptureKind = 'audio' | 'mixed' | 'melody' | 'continuous';
export interface CaptureStatus {
  kind: CaptureKind;
  phase: 'starting' | 'recording' | 'finishing';
}

interface Capture {
  kind: CaptureKind;
  controller: AbortController;
  recorder?: MediaRecorder;
}

export function useMicrophoneCapture() {
  const active = useRef<Capture | null>(null);
  const [status, setStatus] = useState<CaptureStatus | null>(null);

  useEffect(() => () => {
    const capture = active.current;
    active.current = null;
    capture?.controller.abort();
    if (capture?.recorder) {
      if (capture.recorder.state === 'recording') capture.recorder.stop();
      capture.recorder.stream.getTracks().forEach(track => track.stop());
    }
  }, []);

  function stop(kind?: CaptureKind) {
    const capture = active.current;
    if (!capture || (kind && capture.kind !== kind)) return;
    capture.controller.abort();
    if (capture.recorder?.state === 'recording') capture.recorder.stop();
  }

  async function record(kind: CaptureKind, name: string, receive: (file: File) => Promise<void>, playbackActive = () => false) {
    if (active.current) return;
    if (!navigator.mediaDevices?.getUserMedia || (kind !== 'continuous' && !window.MediaRecorder)) {
      throw new Error('当前环境无法录音，请在桌面应用或受支持的浏览器中打开。');
    }
    const capture: Capture = { kind, controller: new AbortController() };
    const signal = capture.controller.signal;
    active.current = capture;
    setStatus({ kind, phase: 'starting' });
    let stream: MediaStream | undefined;
    let timer: number | undefined;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: kind !== 'audio'
        ? { echoCancellation: kind === 'continuous', noiseSuppression: false, autoGainControl: false }
        : true });
      if (active.current !== capture || signal.aborted) return;
      if (kind === 'continuous') {
        const phase = (phase: CaptureStatus['phase']) => {
          if (active.current === capture) setStatus({ kind, phase });
        };
        await recordVoicePhrases(stream, name, signal, receive, () => phase('recording'), () => phase('finishing'), playbackActive);
        return;
      }
      const recorder = MediaRecorder.isTypeSupported('audio/mp4')
        ? new MediaRecorder(stream, { mimeType: 'audio/mp4' }) : new MediaRecorder(stream);
      capture.recorder = recorder;
      const file = await new Promise<File>((resolve, reject) => {
        const chunks: Blob[] = [];
        recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
        recorder.onerror = () => reject(new Error('录音发生错误'));
        recorder.onstop = () => {
          const mime = (recorder.mimeType || chunks[0]?.type || 'audio/webm').split(';')[0];
          const extension = mime.includes('mp4') ? 'm4a' : mime.includes('ogg') ? 'ogg'
            : mime.includes('wav') ? 'wav' : 'webm';
          resolve(new File(chunks, `${name}.${extension}`, { type: mime }));
        };
        recorder.start();
        setStatus({ kind, phase: 'recording' });
        if (kind === 'mixed') timer = window.setTimeout(() => stop(kind), 60_000);
      });
      stream.getTracks().forEach(track => track.stop());
      if (active.current !== capture) return;
      if (!file.size) throw new Error('没有录到音频，请重试。');
      setStatus({ kind, phase: 'finishing' });
      await receive(file);
    } finally {
      window.clearTimeout(timer);
      stream?.getTracks().forEach(track => track.stop());
      if (active.current === capture) {
        active.current = null;
        setStatus(null);
      }
    }
  }

  return { status, record, stop, busy: () => active.current !== null };
}
