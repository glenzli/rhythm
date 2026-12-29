import { invoke, isTauri } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { renderScoreAudio, WAVE_SAMPLE_RATE } from '../music/playback';
import { audibleTrackIds, barCount, barTicks, masterVolume, roomLevel, type MeasureRange, type Score } from '../music/score';
import { tempoTimeline } from '../music/tempo';
import { inspectPcm, type PcmLevels } from '../music/levels';
import { chooseExportPath, downloadFile } from './storage';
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
  const timeline = tempoTimeline(score);
  const capacity = barTicks(score.meter);
  const seconds = timeline.secondsAt((firstBar + count) * capacity) - timeline.secondsAt(firstBar * capacity);
  const frames = Math.round(seconds * WAVE_SAMPLE_RATE);
  return { firstBar, count, frames };
}

const frameBytes = 4;

function wavHeader(frames: number) {
  const header = new Uint8Array(44);
  const view = new DataView(header.buffer);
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
  return header;
}

// Stream interleaved PCM, including cue padding when the score is shorter.
function* pcmChunks(audio: AudioBuffer, frames: number, gain = 1) {
  const left = audio.getChannelData(0);
  const right = audio.getChannelData(1);
  const chunkFrames = 256 * 1024;
  const sample = (value: number) => Math.round(Math.max(-1, Math.min(1, value * gain)) * 32767);
  for (let start = 0; start < frames; start += chunkFrames) {
    const end = Math.min(start + chunkFrames, frames);
    const bytes = new Uint8Array((end - start) * frameBytes);
    const pcm = new DataView(bytes.buffer);
    for (let index = start; index < Math.min(end, audio.length); index++) {
      const offset = (index - start) * frameBytes;
      pcm.setInt16(offset, sample(left[index]), true);
      pcm.setInt16(offset + 2, sample(right[index]), true);
    }
    yield bytes;
  }
}

function* wavChunks(audio: AudioBuffer, frames: number, gain = 1) {
  yield wavHeader(frames);
  yield* pcmChunks(audio, frames, gain);
}

interface WavMix { audio: AudioBuffer; gain: number; levels: PcmLevels }
let recentMix: { score: Score; audio: AudioBuffer } | undefined;
let releaseMix: ReturnType<typeof setTimeout> | undefined;

export async function prepareWavMix(score: Score) {
  const previous = recentMix?.score;
  let audio = previous?.tracks === score.tracks && previous.bpm === score.bpm && previous.meter === score.meter
    && previous.tempoChanges === score.tempoChanges && roomLevel(previous) === roomLevel(score) ? recentMix?.audio : undefined;
  clearTimeout(releaseMix);
  recentMix = undefined;
  const gain = masterVolume(score) / 100;
  const { frames } = waveBarRange(score, null);
  // Master gain is linear and follows the effects. Reuse the checked mix for
  // export and master changes without keeping multiple full-length buffers.
  audio ??= await renderScoreAudio(gain === 0 ? score : { ...score, masterVolume: 100 }, frames);
  if (gain > 0 && audio.length * audio.numberOfChannels * Float32Array.BYTES_PER_ELEMENT <= 96 * 1024 * 1024) {
    recentMix = { score, audio };
    releaseMix = setTimeout(() => { recentMix = undefined; }, 30_000);
  }
  return { audio, gain, levels: inspectPcm(audio, gain) };
}

export async function exportWavMix(title: string, { audio, gain }: WavMix) {
  const desktop = isTauri();
  const path = desktop ? await chooseExportPath(title, 'wav') : null;
  if (desktop && !path) return false;
  const frames = audio.length;
  if (!path) {
    downloadFile(title, 'wav', new Blob([...wavChunks(audio, frames, gain)], { type: 'audio/wav' }));
    return true;
  }
  const id = await invoke<string>('begin_mix_export', { path, frames });
  try {
    let offset = 0;
    for (const bytes of pcmChunks(audio, frames, gain)) {
      await invoke('write_mix_chunk', bytes, { headers: {
        'x-rhythm-wave-id': id, 'x-rhythm-wave-offset': String(offset),
      } });
      offset += bytes.length;
    }
    await invoke('finish_mix_export', { id, publish: true });
    return true;
  } catch (error) {
    await invoke('finish_mix_export', { id, publish: false }).catch(() => {});
    throw error;
  }
}

export async function exportWaveAudio(score: Score, range: MeasureRange | null, task: boolean, t: Translate,
  confirmClipping?: (levels: PcmLevels & { tracks: number }) => Promise<boolean>) {
  const directory = task ? null : await open({ directory: true, multiple: false, title: t('选择 Wave 分轨包的存放目录') });
  if (!task && !directory) return null;
  const { firstBar, count, frames: scoreFrames } = waveBarRange(score, range);
  const audible = audibleTrackIds(score.tracks);
  const tracks = score.tracks.filter(track => audible.has(track.id));
  const { id, frames } = await invoke<{ id: string; frames: number }>('begin_wave_export', {
    directory, score, firstBar, barCount: count,
  });
  try {
    const clipping = { peak: 0, clippedSamples: 0, tracks: 0 };
    for (const [index, track] of tracks.entries()) {
      const audio = await renderScoreAudio(score, Math.min(scoreFrames, frames), firstBar * barTicks(score.meter), track.id);
      if (confirmClipping) {
        const levels = inspectPcm(audio);
        if (levels.clippedSamples) {
          clipping.peak = Math.max(clipping.peak, levels.peak);
          clipping.clippedSamples += levels.clippedSamples;
          clipping.tracks++;
        }
      }
      let offset = 0;
      for (const bytes of wavChunks(audio, frames)) {
        await invoke('write_wave_chunk', bytes, { headers: {
          'x-rhythm-wave-id': id, 'x-rhythm-wave-track': String(index), 'x-rhythm-wave-offset': String(offset),
        } });
        offset += bytes.length;
      }
    }
    if (clipping.tracks && confirmClipping && !await confirmClipping(clipping)) {
      await invoke('abort_wave_export', { id });
      return null;
    }
    return await invoke<string>('finish_wave_export', { id });
  } catch (error) {
    await invoke('abort_wave_export', { id }).catch(() => {});
    throw error;
  }
}
