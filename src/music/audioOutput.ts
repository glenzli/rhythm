import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

// Audio drivers can send several notifications while a headset is connecting.
export const OUTPUT_SETTLE_MS = 300;

let context: AudioContext | undefined;
let opening: Promise<AudioContext> | undefined;
let closing: Promise<void> | undefined;
let revision = 0;

export class AudioOutputChangedError extends Error {
  constructor() { super('音频输出设备已切换'); }
}

export class AudioOutputUnavailableError extends Error {
  constructor(cause?: unknown) { super('音频输出暂时不可用，请重新点击播放', { cause }); }
}

function deadline<T>(operation: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([operation, timeout]).finally(() => clearTimeout(timer));
}

export function resetAudioContext() {
  revision++;
  const previous = context;
  context = undefined;
  opening = undefined;
  if (!previous || previous.state === 'closed') return;

  // A disconnected driver may take time to release the old output.
  const release = deadline(Promise.resolve().then(() => previous.close()), 750, '音频设备释放超时')
    .catch(() => {});
  closing = release;
  void release.then(() => { if (closing === release) closing = undefined; });
}

export function isCurrentAudioContext(candidate: AudioContext) {
  return context === candidate && candidate.state === 'running';
}

export function audioContext(): Promise<AudioContext> {
  if (opening) return opening;
  if (context?.state === 'running') return Promise.resolve(context);
  if (context) resetAudioContext();
  const requestedRevision = revision;

  const pending = (async () => {
    if (closing) await closing;
    if (requestedRevision !== revision) throw new AudioOutputChangedError();
    let created: AudioContext;
    try { created = new AudioContext(); }
    catch (error) { throw new AudioOutputUnavailableError(error); }
    context = created;
    try {
      if (created.state !== 'running') {
        await deadline(created.resume(), 3000, '音频设备启动超时');
      }
      if (requestedRevision !== revision || context !== created) throw new AudioOutputChangedError();
      if (created.state !== 'running') throw new Error('音频设备未进入运行状态');
      return created;
    } catch (error) {
      if (requestedRevision !== revision || context !== created) throw new AudioOutputChangedError();
      resetAudioContext();
      throw new AudioOutputUnavailableError(error);
    }
  })();
  opening = pending;
  const clear = () => { if (opening === pending) opening = undefined; };
  void pending.then(clear, clear);
  return pending;
}

export function observeAudioOutputChanges(callback: () => void) {
  let disposed = false;
  let unlisten: (() => void) | undefined;
  const changed = () => { if (!disposed) callback(); };
  const devices = navigator.mediaDevices;
  devices?.addEventListener('devicechange', changed);
  if (isTauri()) {
    void listen('audio-output-changed', changed).then(remove => {
      if (disposed) remove();
      else unlisten = remove;
    }).catch(() => {});
  }
  return () => {
    disposed = true;
    devices?.removeEventListener('devicechange', changed);
    unlisten?.();
  };
}
