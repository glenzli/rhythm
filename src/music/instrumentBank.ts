import { DEFAULT_VELOCITY, type Instrument } from './score';

export interface Sample {
  instrument: Instrument;
  midi: number;
  file: string;
  velocityLayer?: number;
  loop?: { start: number; end: number };
  release?: number;
}

type Layers = Map<number, Map<number, Sample>>;
export type InstrumentBank = Map<Instrument, Layers>;

export function indexInstrumentBank(samples: Sample[]): InstrumentBank {
  const bank: InstrumentBank = new Map();
  for (const sample of samples) {
    let layers = bank.get(sample.instrument);
    if (!layers) { layers = new Map(); bank.set(sample.instrument, layers); }
    const layer = sample.velocityLayer ?? 0;
    let pitches = layers.get(layer);
    if (!pitches) { pitches = new Map(); layers.set(layer, pitches); }
    pitches.set(sample.midi, sample);
  }
  return bank;
}

export function sampleFor(bank: InstrumentBank, instrument: Instrument, midi: number, layer = 0) {
  const pitches = bank.get(instrument)?.get(layer);
  const exact = pitches?.get(midi);
  if (exact) return exact;
  let nearest: Sample | undefined;
  for (const sample of pitches?.values() ?? []) {
    if (!nearest || Math.abs(sample.midi - midi) < Math.abs(nearest.midi - midi)) nearest = sample;
  }
  if (!nearest) throw new Error('缺少所选乐器的采样');
  return nearest;
}

export function layersFor(bank: InstrumentBank, instrument: Instrument, midi: number, velocity: number) {
  if (instrument !== 'piano' || !bank.get(instrument)?.has(1)) {
    return [{ sample: sampleFor(bank, instrument, midi), weight: velocity / DEFAULT_VELOCITY }];
  }
  const registers = [32, 64, 96];
  for (const [index, split] of registers.entries()) {
    const layer = index + 1;
    if (velocity <= split - 8) return [{ sample: sampleFor(bank, instrument, midi, layer), weight: 1 }];
    if (velocity < split + 7) {
      const phase = (velocity - (split - 8)) / 15 * Math.PI / 2;
      return [
        { sample: sampleFor(bank, instrument, midi, layer), weight: Math.cos(phase) },
        { sample: sampleFor(bank, instrument, midi, layer + 1), weight: Math.sin(phase) },
      ];
    }
  }
  return [{ sample: sampleFor(bank, instrument, midi, 4), weight: 1 }];
}
