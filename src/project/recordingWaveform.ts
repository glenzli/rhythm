import type { Material } from './storage';

export interface RecordingWaveform { duration: number; peaks?: Float32Array }

const analyses = new WeakMap<Material, Promise<RecordingWaveform>>();

export function decodeRecording(dataUrl: string, sampleRate: number) {
  const binary = atob(dataUrl.slice(dataUrl.indexOf(',') + 1));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return new OfflineAudioContext(1, 1, sampleRate).decodeAudioData(bytes.buffer);
}

async function measureRecording(material: Material): Promise<RecordingWaveform> {
  // Decode at a speech-rate sample rate for drawing only. Playback uses the original file.
  try {
    const decoded = await decodeRecording(material.dataUrl, 8000);
    const peakCount = Math.max(1, Math.min(120_000, Math.ceil(decoded.duration * 100), decoded.length));
    const peaks = new Float32Array(peakCount);
    const step = decoded.length / peakCount;
    for (let channel = 0; channel < decoded.numberOfChannels; channel++) {
      const samples = decoded.getChannelData(channel);
      for (let index = 0; index < peakCount; index++) {
        let peak = peaks[index];
        const stop = Math.floor((index + 1) * step);
        for (let frame = Math.floor(index * step); frame < stop; frame++) {
          peak = Math.max(peak, Math.abs(samples[frame]));
        }
        peaks[index] = peak;
      }
    }
    return { duration: decoded.duration, peaks };
  } catch {
    // Some system codecs expose duration to the media element only.
    return new Promise((resolve, reject) => {
      const audio = new Audio();
      const metadata = () => {
        const duration = audio.duration;
        finish();
        if (Number.isFinite(duration) && duration > 0) resolve({ duration });
        else reject(new Error('无法读取录音时长'));
      };
      const fail = () => { finish(); reject(new Error('无法读取录音时长')); };
      const timeout = setTimeout(fail, 5000);
      function finish() {
        clearTimeout(timeout);
        audio.removeEventListener('loadedmetadata', metadata);
        audio.removeEventListener('error', fail);
        audio.removeAttribute('src');
        audio.load();
      }
      audio.preload = 'metadata';
      audio.addEventListener('loadedmetadata', metadata);
      audio.addEventListener('error', fail);
      audio.src = material.dataUrl;
    });
  }
}

export function recordingWaveform(material: Material) {
  const existing = analyses.get(material);
  if (existing) return existing;
  const pending = measureRecording(material).catch(error => {
    analyses.delete(material);
    throw error;
  });
  analyses.set(material, pending);
  return pending;
}
