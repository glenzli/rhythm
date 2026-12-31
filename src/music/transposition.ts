import { barCount, keys, mapPitchedMeasures, type KeySignature, type MeasureRange, type Score } from './score';

export type TransposeDirection = 'closest' | 'up' | 'down';

const naturalTonic: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const majorDegrees = [0, 2, 4, 5, 7, 9, 11];
const minorDegrees = [0, 2, 3, 5, 7, 8, 10];
const pitchClass = (pitch: number) => (pitch % 12 + 12) % 12;

function tonic(key: KeySignature) {
  const accidental = key[1] === '#' ? 1 : key[1] === 'b' ? -1 : 0;
  return pitchClass(naturalTonic[key[0]] + accidental);
}

export function parallelKey(key: KeySignature): KeySignature {
  const minor = key.endsWith('m');
  const equivalent = minor ? key.slice(0, -1) : `${key}m`;
  return keys.find(candidate => candidate === equivalent)
    ?? keys.find(candidate => candidate.endsWith('m') !== minor && tonic(candidate) === tonic(key))!;
}

export function tonicInterval(from: KeySignature, to: KeySignature, direction: TransposeDirection) {
  const up = pitchClass(tonic(to) - tonic(from));
  if (!up) return 0;
  return direction === 'down' || (direction === 'closest' && up > 6) ? up - 12 : up;
}

export function wholeScoreRange(score: Score): MeasureRange {
  return { trackIds: score.tracks.map(track => track.id), startBar: 0, endBar: barCount(score) - 1 };
}

export function transposeScoreKey(score: Score, key: KeySignature, direction: TransposeDirection): Score {
  if (key === score.key) return score;
  if (!keys.includes(key)) throw new Error('拍号或调号无效');
  const offset = tonicInterval(score.key, key, direction);
  const sourceTonic = tonic(score.key);
  const from = score.key.endsWith('m') ? minorDegrees : majorDegrees;
  const to = key.endsWith('m') ? minorDegrees : majorDegrees;
  const offsets = Array<number>(12).fill(offset);
  // Move the diatonic degrees, retaining the relative semitones of chromatic notes.
  from.forEach((interval, degree) => { offsets[interval] += to[degree] - interval; });
  const shifted = mapPitchedMeasures(score, wholeScoreRange(score), pitch => pitch + offsets[pitchClass(pitch - sourceTonic)]);
  return { ...shifted, key };
}
