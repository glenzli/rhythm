import { describe, expect, it } from 'vitest';
import { VoicePhrases } from './continuousVoice';

const quiet = new Float32Array(320);
const voice = new Float32Array(320).fill(0.05);

function feed(detector: VoicePhrases, frame: Float32Array, count: number) {
  return Array.from({ length: count }, () => detector.push(frame)).filter(result => result !== undefined);
}

describe('continuous voice pauses', () => {
  it('keeps a short pause inside one clip and emits after a sustained pause', () => {
    const detector = new VoicePhrases();
    expect(feed(detector, quiet, 24)).toEqual([]);
    expect(feed(detector, voice, 20)).toEqual([]);
    expect(feed(detector, quiet, 30)).toEqual([]);
    expect(feed(detector, voice, 15)).toEqual([]);
    expect(feed(detector, quiet, 64)).toEqual([]);

    const [phrase] = feed(detector, quiet, 1);
    expect(phrase).toHaveLength(12 + 20 + 30 + 15 + 8);
    expect(phrase?.filter(frame => frame === voice)).toHaveLength(35);
    expect(feed(detector, quiet, 90)).toEqual([]);
  });

  it('ignores a brief transient and flushes the next utterance when recording stops', () => {
    const detector = new VoicePhrases();
    feed(detector, voice, 3);
    expect(feed(detector, quiet, 70)).toEqual([]);
    feed(detector, voice, 24);
    expect(detector.finish()?.filter(frame => frame === voice)).toHaveLength(24);
    expect(detector.finish()).toBeUndefined();
  });
});
