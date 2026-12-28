import { invoke, isTauri } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { renderWaveStem, WAVE_SAMPLE_RATE } from '../music/playback';
import { barCount, barTicks, PPQ, type MeasureRange, type Score } from '../music/score';
import type { Translate } from '../i18n';

export interface WaveRequest {
  title: string;
  brief: string;
  start_ms: number;
  end_ms: number;
  reference: { frames: number } | null;
}

export type WaveLaunch = { kind: 'standalone' } | { kind: 'task'; request: WaveRequest } | { kind: 'invalid'; error: string };

export async function readWaveLaunch(): Promise<WaveLaunch> {
  return isTauri() ? invoke<WaveLaunch>('read_wave_launch') : { kind: 'standalone' };
}

export async function loadWaveReference() {
  const data = await invoke<ArrayBuffer | number[]>('read_wave_reference');
  return URL.createObjectURL(new Blob([Array.isArray(data) ? Uint8Array.from(data) : data], { type: 'audio/wav' }));
}

export function waveBarRange(score: Score, range: MeasureRange | null) {
  const firstBar = range?.startBar ?? 0;
  const count = range ? range.endBar - firstBar + 1 : barCount(score);
  const frames = Math.round(count * barTicks(score.meter) / PPQ * 60 / score.bpm * WAVE_SAMPLE_RATE);
  return { firstBar, count, frames };
}

// Stream the interleaved PCM in bounded chunks. The packet length includes any
// Wave cue padding, even when only the shorter score was rendered.
function* wavChunks(audio: AudioBuffer, frames: number) {
  const header = new Uint8Array(44);
  const view = new DataView(header.buffer);
  const frameBytes = 4;
  const chunkFrames = 256 * 1024;
  const dataBytes = frames * frameBytes;
  const text = new TextEncoder();
  header.set(text.encode('RIFF'), 0);
  header.set(text.encode('WAVEfmt '), 8);
  header.set(text.encode('data'), 36);
  view.setUint32(4, 36 + dataBytes, true);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 2, true);
  view.setUint32(24, WAVE_SAMPLE_RATE, true);
  view.setUint32(28, WAVE_SAMPLE_RATE * frameBytes, true);
  view.setUint16(32, frameBytes, true);
  view.setUint16(34, 16, true);
  view.setUint32(40, dataBytes, true);
  yield header;

  const left = audio.getChannelData(0);
  const right = audio.getChannelData(1);
  let peak = 1;
  for (let index = 0; index < audio.length; index++) peak = Math.max(peak, Math.abs(left[index]), Math.abs(right[index]));
  const level = 32767 / peak;
  for (let start = 0; start < frames; start += chunkFrames) {
    const end = Math.min(start + chunkFrames, frames);
    const bytes = new Uint8Array((end - start) * frameBytes);
    const pcm = new DataView(bytes.buffer);
    for (let index = start; index < Math.min(end, audio.length); index++) {
      const offset = (index - start) * frameBytes;
      pcm.setInt16(offset, Math.round(left[index] * level), true);
      pcm.setInt16(offset + 2, Math.round(right[index] * level), true);
    }
    yield bytes;
  }
}

export async function exportWaveAudio(score: Score, range: MeasureRange | null, task: boolean, t: Translate) {
  const directory = task ? null : await open({ directory: true, multiple: false, title: t('选择 Wave 分轨包的存放目录') });
  if (!task && !directory) return null;
  const { firstBar, count, frames: scoreFrames } = waveBarRange(score, range);
  const tracks = score.tracks.filter(track => !track.muted);
  const { id, frames } = await invoke<{ id: string; frames: number }>('begin_wave_export', {
    directory, score, firstBar, barCount: count,
  });
  try {
    for (const [index, track] of tracks.entries()) {
      const part = { ...score, tracks: [{ ...track, measures: track.measures.slice(firstBar, firstBar + count) }] };
      const audio = await renderWaveStem(part, Math.min(scoreFrames, frames));
      let offset = 0;
      for (const bytes of wavChunks(audio, frames)) {
        await invoke('write_wave_chunk', bytes, { headers: {
          'x-rhythm-wave-id': id, 'x-rhythm-wave-track': String(index), 'x-rhythm-wave-offset': String(offset),
        } });
        offset += bytes.length;
      }
    }
    return await invoke<string>('finish_wave_export', { id });
  } catch (error) {
    await invoke('abort_wave_export', { id }).catch(() => {});
    throw error;
  }
}
