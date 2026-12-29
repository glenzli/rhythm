import { invoke, isTauri } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { renderScoreAudioBlocks, WAVE_SAMPLE_RATE } from '../music/playback';
import { audibleTrackIds, barCount, barTicks, masterVolume, type MeasureRange, type Score } from '../music/score';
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
const chunkFrames = 256 * 1024;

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

function* pcmChunks(audio: AudioBuffer, firstFrame: number, gain: number) {
  const left = audio.getChannelData(0);
  const right = audio.getChannelData(1);
  const sample = (value: number) => Math.round(Math.max(-1, Math.min(1, value * gain)) * 32767);
  for (let start = firstFrame; start < audio.length; start += chunkFrames) {
    const end = Math.min(start + chunkFrames, audio.length);
    const bytes = new Uint8Array((end - start) * frameBytes);
    const pcm = new DataView(bytes.buffer);
    for (let index = start; index < end; index++) {
      const offset = (index - start) * frameBytes;
      pcm.setInt16(offset, sample(left[index]), true);
      pcm.setInt16(offset + 2, sample(right[index]), true);
    }
    yield bytes;
  }
}

interface RenderPcmOptions {
  startTick?: number;
  stemId?: string;
  write?: (bytes: Uint8Array<ArrayBuffer>) => void | Promise<void>;
  onProgress?: (fraction: number) => void;
}

async function renderPcm(score: Score, frames: number, { startTick = 0, stemId, write, onProgress }: RenderPcmOptions = {}): Promise<PcmLevels> {
  // Mix gain follows the master effects. Inspect and quantize the same scaled samples.
  const gain = stemId === undefined ? masterVolume(score) / 100 : 1;
  const source = gain === 0 || gain === 1 ? score : { ...score, masterVolume: 100 };
  const levels = { peak: 0, clippedSamples: 0 };
  let completed = 0;
  for await (const { audio, offset } of renderScoreAudioBlocks(source, frames, startTick, stemId)) {
    const block = inspectPcm(audio, gain, offset);
    levels.peak = Math.max(levels.peak, block.peak);
    levels.clippedSamples += block.clippedSamples;
    if (write) for (const bytes of pcmChunks(audio, offset, gain)) await write(bytes);
    completed += audio.length - offset;
    onProgress?.(completed / frames);
  }
  return levels;
}

export function inspectWavMix(score: Score) {
  return renderPcm(score, waveBarRange(score, null).frames);
}

export async function exportWavMix(score: Score, confirm: (levels: PcmLevels) => Promise<boolean>, onProgress: (fraction: number) => void) {
  const desktop = isTauri();
  const path = desktop ? await chooseExportPath(score.title, 'wav') : null;
  if (desktop && !path) return false;
  const { frames } = waveBarRange(score, null);
  if (!path) {
    const chunks: BlobPart[] = [wavHeader(frames)];
    const levels = await renderPcm(score, frames, { onProgress, write(bytes) { chunks.push(new Blob([bytes])); } });
    if (!await confirm(levels)) return false;
    downloadFile(score.title, 'wav', new Blob(chunks, { type: 'audio/wav' }));
    return true;
  }
  const id = await invoke<string>('begin_mix_export', { path, frames });
  try {
    let offset = 0;
    const levels = await renderPcm(score, frames, { onProgress, async write(bytes) {
      await invoke('write_mix_chunk', bytes, { headers: {
        'x-rhythm-wave-id': id, 'x-rhythm-wave-offset': String(offset),
      } });
      offset += bytes.length;
    } });
    const publish = await confirm(levels);
    await invoke('finish_mix_export', { id, publish });
    return publish;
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
      let offset = 0;
      async function write(bytes: Uint8Array<ArrayBuffer>) {
        await invoke('write_wave_chunk', bytes, { headers: {
          'x-rhythm-wave-id': id, 'x-rhythm-wave-track': String(index), 'x-rhythm-wave-offset': String(offset),
        } });
        offset += bytes.length;
      }
      await write(wavHeader(frames));
      const playedFrames = Math.min(scoreFrames, frames);
      const levels = await renderPcm(score, playedFrames, { startTick: firstBar * barTicks(score.meter), stemId: track.id, write });
      for (let frame = playedFrames; frame < frames; frame += chunkFrames) {
        await write(new Uint8Array(Math.min(chunkFrames, frames - frame) * frameBytes));
      }
      if (levels.clippedSamples) {
        clipping.peak = Math.max(clipping.peak, levels.peak);
        clipping.clippedSamples += levels.clippedSamples;
        clipping.tracks++;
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
