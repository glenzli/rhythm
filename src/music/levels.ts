import { MASTER_VOLUME_STEP } from './score';

export interface PcmLevels { peak: number; clippedSamples: number }
export interface MixerLevels {
  master: readonly [number, number];
  tracks: ReadonlyMap<string, number>;
}

export function inspectPcm(audio: Pick<AudioBuffer, 'getChannelData' | 'numberOfChannels'>, gain = 1, offset = 0): PcmLevels {
  if (gain === 0) return { peak: 0, clippedSamples: 0 };
  const limit = 1 / gain;
  let peak = 0;
  let clippedSamples = 0;
  for (let channel = 0; channel < audio.numberOfChannels; channel++) {
    const samples = audio.getChannelData(channel);
    for (let index = offset; index < samples.length; index++) {
      const magnitude = Math.abs(samples[index]);
      if (magnitude > peak) peak = magnitude;
      if (magnitude > limit) clippedSamples++;
    }
  }
  return { peak: peak * gain, clippedSamples };
}

export function decibels(peak: number) { return 20 * Math.log10(peak); }

export const SAFE_PEAK_DBFS = -1;

export function safeMasterVolume(current: number, measuredPeak: number) {
  const targetPeak = 10 ** (SAFE_PEAK_DBFS / 20);
  if (measuredPeak <= targetPeak) return current;
  const subdivisions = 1 / MASTER_VOLUME_STEP;
  // Round downward to the fader step to keep the new peak under the target.
  return Math.floor(current * targetPeak / measuredPeak * subdivisions) / subdivisions;
}

export function formatPeak(peak: number) {
  if (peak === 0) return '−∞';
  const db = decibels(peak);
  return `${db > 0 ? '+' : ''}${db.toFixed(1)}`;
}

export function stereoMeter(ctx: BaseAudioContext, source: AudioNode) {
  // Read each channel independently so a hard-panned signal or a polarity
  // difference cannot disappear through an analyser's mono downmix.
  const splitter = ctx.createChannelSplitter(2);
  const channels = [ctx.createAnalyser(), ctx.createAnalyser()] as const;
  const size = ctx.sampleRate > 96_000 ? 8192 : ctx.sampleRate > 48_000 ? 4096 : 2048;
  const samples = new Float32Array(size);
  source.connect(splitter);
  channels.forEach((analyser, channel) => {
    analyser.fftSize = size;
    splitter.connect(analyser, channel);
  });
  function readChannel(analyser: AnalyserNode) {
    analyser.getFloatTimeDomainData(samples);
    let peak = 0;
    for (let index = 0; index < samples.length; index++) peak = Math.max(peak, Math.abs(samples[index]));
    return peak;
  }
  return {
    read: () => [readChannel(channels[0]), readChannel(channels[1])] as const,
    disconnect: () => { source.disconnect(splitter); splitter.disconnect(); },
  };
}
