import { PPQ, validBpm, type Score, type TempoChange } from './score';

type Tempo = Pick<Score, 'bpm' | 'tempoChanges'>;
interface TempoPoint extends TempoChange { seconds: number; secondsPerTick: number }

export function tempoTimeline(tempo: Tempo) {
  let seconds = 0;
  let previousTick = 0;
  let secondsPerTick = 60 / tempo.bpm / PPQ;
  const points: TempoPoint[] = [{ tick: 0, bpm: tempo.bpm, seconds, secondsPerTick }];
  for (const change of tempo.tempoChanges ?? []) {
    seconds += (change.tick - previousTick) * secondsPerTick;
    secondsPerTick = 60 / change.bpm / PPQ;
    points.push({ ...change, seconds, secondsPerTick });
    previousTick = change.tick;
  }
  function activePoint(value: number, field: 'tick' | 'seconds') {
    let first = 0;
    let last = points.length;
    while (last - first > 1) {
      const middle = Math.floor((last + first) / 2);
      if (points[middle][field] <= value) first = middle;
      else last = middle;
    }
    return points[first];
  }
  return {
    bpmAt(tick: number) { return activePoint(tick, 'tick').bpm; },
    secondsAt(tick: number) {
      const point = activePoint(tick, 'tick');
      return point.seconds + (tick - point.tick) * point.secondsPerTick;
    },
    tickAt(seconds: number) {
      const point = activePoint(seconds, 'seconds');
      return point.tick + (seconds - point.seconds) / point.secondsPerTick;
    },
  };
}

export function changeTempo(score: Score, tick: number, bpm: number | null): Score {
  if (bpm !== null && !validBpm(bpm)) throw new Error('速度应介于 30–300 BPM');
  if (tick === 0) return bpm === null || bpm === score.bpm ? score : { ...score, bpm };
  const existing = score.tempoChanges?.find(mark => mark.tick === tick);
  if (bpm === (existing?.bpm ?? null)) return score;
  const changes = (score.tempoChanges ?? []).filter(mark => mark.tick !== tick);
  if (bpm !== null) changes.push({ tick, bpm });
  changes.sort((a, b) => a.tick - b.tick);
  return { ...score, tempoChanges: changes.length ? changes : undefined };
}

