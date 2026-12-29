import { describe, expect, it } from 'vitest';
import { indexInstrumentBank, layersFor, type Sample } from './instrumentBank';

const piano: Sample[] = [1, 2, 3, 4].flatMap(velocityLayer => [21, 60, 61, 108].map(midi => ({
  instrument: 'piano', midi, velocityLayer, file: `piano/${midi}-v${velocityLayer}.mp3`,
})));
const bank = indexInstrumentBank([...piano, { instrument: 'electric-piano', midi: 60, file: 'ep.mp3' }]);

describe('instrument velocity layers', () => {
  it('selects a separate same-key recording for each piano dynamic', () => {
    for (const [index, velocity] of [18, 43, 82, 122].entries()) {
      expect(layersFor(bank, 'piano', 61, velocity)).toEqual([
        { sample: piano[index * 4 + 2], weight: 1 },
      ]);
    }
  });

  it('uses a smooth equal-power blend around each layer boundary', () => {
    for (const [index, velocity] of [32, 64, 96].entries()) {
      const parts = layersFor(bank, 'piano', 60, velocity);
      expect(parts.map(part => part.sample.velocityLayer)).toEqual([index + 1, index + 2]);
      expect(parts.reduce((power, part) => power + part.weight ** 2, 0)).toBeCloseTo(1, 12);
      expect(parts.every(part => part.weight > .6 && part.weight < .8)).toBe(true);
    }
  });

  it('retains single-sample velocity gain on other instruments', () => {
    expect(layersFor(bank, 'electric-piano', 61, 42)).toEqual([
      { sample: { instrument: 'electric-piano', midi: 60, file: 'ep.mp3' }, weight: .5 },
    ]);
  });
});
