// AudioWorklet supplies 20 ms frames. Keep a short lead-in and preserve everything
// between speech or humming onsets. Quiet breaths inside a phrase are not boundaries.
const PAUSE_FRAMES = 65;
const LEAD_FRAMES = 12;
const TAIL_FRAMES = 8;
const MIN_ACTIVE_FRAMES = 9;
const MAX_PHRASE_FRAMES = 1_500;
const MAX_ANALYSES = 8;

export class VoicePhrases {
  private noiseFloor = 0.0018;
  private lead: Float32Array[] = [];
  private phrase: Float32Array[] = [];
  private quiet = 0;
  private voiced = 0;

  push(frame: Float32Array) {
    const energy = Math.sqrt(frame.reduce((sum, sample) => sum + sample * sample, 0) / frame.length);
    const threshold = this.phrase.length && this.quiet === 0
      ? Math.max(0.0026, this.noiseFloor * 2.1)
      : Math.max(0.0035, this.noiseFloor * 3);
    const audible = energy >= threshold;
    if (!audible) this.noiseFloor += (energy - this.noiseFloor) * (energy < this.noiseFloor ? 0.12 : 0.025);
    if (!this.phrase.length && !audible) {
      this.lead.push(frame);
      if (this.lead.length > LEAD_FRAMES) this.lead.shift();
      return;
    }
    if (!this.phrase.length) {
      this.phrase = this.lead;
      this.lead = [];
    }
    this.phrase.push(frame);
    if (audible) {
      this.quiet = 0;
      this.voiced++;
    } else {
      this.quiet++;
    }
    if (this.quiet >= PAUSE_FRAMES || this.phrase.length >= MAX_PHRASE_FRAMES) return this.finish();
  }

  finish() {
    const keep = this.voiced >= MIN_ACTIVE_FRAMES
      ? this.phrase.slice(0, this.phrase.length - Math.max(0, this.quiet - TAIL_FRAMES))
      : undefined;
    this.phrase = [];
    this.lead = [];
    this.voiced = 0;
    this.quiet = 0;
    return keep;
  }
}

function wavFile(frames: Float32Array[], rate: number, name: string) {
  const count = frames.reduce((total, frame) => total + frame.length, 0);
  const bytes = new ArrayBuffer(44 + count * 2);
  const view = new DataView(bytes);
  function label(offset: number, value: string) {
    for (let index = 0; index < value.length; index++) view.setUint8(offset + index, value.charCodeAt(index));
  }
  label(0, 'RIFF');
  view.setUint32(4, bytes.byteLength - 8, true);
  label(8, 'WAVE');
  label(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  label(36, 'data');
  view.setUint32(40, count * 2, true);
  let offset = 44;
  for (const frame of frames) {
    for (const sample of frame) {
      view.setInt16(offset, Math.max(-32768, Math.min(32767, Math.round(sample * 32768))), true);
      offset += 2;
    }
  }
  return new File([bytes], `${name}.wav`, { type: 'audio/wav' });
}

export async function recordVoicePhrases(stream: MediaStream, name: string, signal: AbortSignal,
  receive: (file: File) => Promise<void>, started: () => void, finishing: () => void,
  playbackActive: () => boolean) {
  const context = new AudioContext({ sampleRate: 16_000 });
  try {
    if (!context.audioWorklet) throw new Error('当前环境不支持连续语音。');
    await context.audioWorklet.addModule(new URL('voice-processor.js', document.baseURI).href);
    if (signal.aborted) return;
    const source = context.createMediaStreamSource(stream);
    const recorder = new AudioWorkletNode(context, 'rhythm-voice-recorder', {
      channelCount: 1, channelCountMode: 'explicit', outputChannelCount: [1],
    });
    const mute = context.createGain();
    mute.gain.value = 0;
    source.connect(recorder).connect(mute).connect(context.destination);
    const phrases = new VoicePhrases();
    let completion: Promise<void> = Promise.resolve();
    let sequence = 0;
    let queued = 0;
    let failure: unknown;
    let resolveStop = () => {};
    const stopped = new Promise<void>(resolve => { resolveStop = resolve; });
    let done = false;
    const end = () => { done = true; resolveStop(); };
    signal.addEventListener('abort', end, { once: true });
    const tracks = stream.getAudioTracks();
    tracks.forEach(track => track.addEventListener('ended', end, { once: true }));
    function deliver(frames: Float32Array[] | undefined) {
      if (!frames) return;
      const file = wavFile(frames, context.sampleRate, `${name} ${++sequence}`);
      queued++;
      completion = completion.then(async () => {
        try { await receive(file); }
        catch (error) { failure ??= error; end(); }
        finally { queued--; }
      });
      if (queued >= MAX_ANALYSES) {
        failure ??= new Error('有多段语音待处理，连续录音已暂停。');
        end();
      }
    }
    let playbackWasActive = false;
    recorder.port.onmessage = event => {
      if (done) return;
      const playing = playbackActive();
      if (playing) {
        if (!playbackWasActive) deliver(phrases.finish());
      } else {
        deliver(phrases.push(new Float32Array(event.data)));
      }
      playbackWasActive = playing;
    };
    recorder.onprocessorerror = () => { failure ??= new Error('录音发生错误'); end(); };
    try {
      if (signal.aborted || tracks.every(track => track.readyState === 'ended')) end();
      await Promise.race([stopped, context.resume().then(() => {
        if (!done) started();
        return stopped;
      })]);
    } finally {
      end();
      signal.removeEventListener('abort', end);
      tracks.forEach(track => track.removeEventListener('ended', end));
      recorder.port.onmessage = null;
      recorder.onprocessorerror = null;
      source.disconnect();
      recorder.disconnect();
      mute.disconnect();
      stream.getTracks().forEach(track => track.stop());
      deliver(phrases.finish());
      finishing();
    }
    await completion;
    if (failure) throw failure;
  } finally {
    await context.close();
  }
}
