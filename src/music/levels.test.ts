import { describe, expect, it } from 'vitest';
import { decibels, formatPeak, inspectPcm, safeMasterVolume, SAFE_PEAK_DBFS } from './levels';

function audio(...channels: number[][]) {
  return { numberOfChannels: channels.length, getChannelData: (channel: number) => Float32Array.from(channels[channel]) };
}

describe('PCM clipping check', () => {
  it('lowers the master to the closest fader step within the safe sample peak', () => {
    const peak = 1.4378323554992676;
    const result = safeMasterVolume(200, peak);
    expect(result).toBe(123.9);
    expect(decibels(peak * result / 200)).toBeLessThanOrEqual(SAFE_PEAK_DBFS);
    expect(formatPeak(peak * result / 200)).toBe('-1.0');
    expect(decibels(peak * (result + .1) / 200)).toBeGreaterThan(SAFE_PEAK_DBFS);
    expect(safeMasterVolume(73.3, .4)).toBe(73.3);
    expect(safeMasterVolume(73.3, 0)).toBe(73.3);
  });

  it('counts out-of-range sample values separately in each channel', () => {
    const levels = inspectPcm(audio([0, 1, -1.25, .5], [0, -1, 1.5, -.5]));
    expect(levels).toEqual({ peak: 1.5, clippedSamples: 2 });
    expect(formatPeak(levels.peak)).toBe('+3.5');
  });

  it('handles silence and a hard-panned signal without a false clipping warning', () => {
    expect(inspectPcm(audio([0, 0], [0, 0]))).toEqual({ peak: 0, clippedSamples: 0 });
    expect(formatPeak(0)).toBe('−∞');
    expect(inspectPcm(audio([0, 0], [.25, -.5]))).toEqual({ peak: .5, clippedSamples: 0 });
    expect(formatPeak(.5)).toBe('-6.0');
  });

  it('measures the master-scaled output without changing the cached samples', () => {
    const pcm = audio([.25, -.75], [-.5, .375]);
    expect(inspectPcm(pcm, 2)).toEqual({ peak: 1.5, clippedSamples: 1 });
    expect(inspectPcm(pcm, .5)).toEqual({ peak: .375, clippedSamples: 0 });
    expect(inspectPcm(pcm)).toEqual({ peak: .75, clippedSamples: 0 });
  });

  it('excludes preroll from an exported block’s peak and clipping count', () => {
    const pcm = audio([2, .5, -.75], [-3, 1.25, -.5]);
    expect(inspectPcm(pcm, 1, 1)).toEqual({ peak: 1.25, clippedSamples: 1 });
  });
});
