import { NOTE_GRID, pitchNameForKey, type Instrument, type KeySignature, type StaffClef } from './score';

const drumKeys: Record<number, string> = { 36: 'f/4', 38: 'c/5', 42: 'g/5/x', 46: 'a/5/x' };
const letters = 'CDEFGAB';
const naturalPitches = [0, 2, 4, 5, 7, 9, 11];
function bottomStaffStep(clef: StaffClef) {
  return clef === 'bass' ? 2 * 7 + letters.indexOf('G') : 4 * 7 + letters.indexOf('E');
}
const keyAccidentals: Record<KeySignature, Partial<Record<string, number>>> = {
  C: {}, Am: {},
  G: { F: 1 }, D: { F: 1, C: 1 }, A: { F: 1, C: 1, G: 1 },
  F: { B: -1 }, Bb: { B: -1, E: -1 }, Gm: { B: -1, E: -1 }, Eb: { B: -1, E: -1, A: -1 },
};

export function notationKey(pitch: number, key: KeySignature, instrument: Instrument) {
  if (instrument === 'drums') return drumKeys[pitch];
  const name = pitchNameForKey(pitch, key);
  return name.slice(0, -1).toLowerCase() + '/' + name.slice(-1);
}

// Each consecutive value represents the next line or space on the staff.
function staffStep(pitch: number, key: KeySignature, instrument: Instrument) {
  const [name, octave] = notationKey(pitch, key, instrument).split('/');
  return Number(octave) * 7 + letters.indexOf(name[0].toUpperCase());
}

function pitchForStep(target: number, key: KeySignature, instrument: Instrument, preferredDrum = 36) {
  if (instrument === 'drums') {
    let closest = preferredDrum;
    for (const candidate of Object.keys(drumKeys).map(Number)) {
      if (Math.abs(staffStep(candidate, key, instrument) - target) < Math.abs(staffStep(closest, key, instrument) - target)) {
        closest = candidate;
      }
    }
    return closest;
  }

  const octave = Math.floor(target / 7);
  const degree = target - octave * 7;
  const accidental = keyAccidentals[key][letters[degree]] ?? 0;
  return (octave + 1) * 12 + naturalPitches[degree] + accidental;
}

export function pitchAfterStaffMove(pitch: number, steps: number, key: KeySignature, instrument: Instrument) {
  if (steps === 0) return pitch;
  return pitchForStep(staffStep(pitch, key, instrument) + steps, key, instrument, pitch);
}

export function pitchAtStaffPosition(stepsFromBottom: number, key: KeySignature, instrument: Instrument, clef: StaffClef = 'treble') {
  return pitchForStep(bottomStaffStep(clef) + stepsFromBottom, key, instrument);
}

export function staffPositionOfPitch(pitch: number, key: KeySignature, instrument: Instrument, clef: StaffClef = 'treble') {
  return staffStep(pitch, key, instrument) - bottomStaffStep(clef);
}

export function staffDistance(from: number, to: number, key: KeySignature, instrument: Instrument) {
  return staffStep(to, key, instrument) - staffStep(from, key, instrument);
}

export interface TimeAnchor { tick: number; x: number }

interface PlayheadVoice { notes: ReadonlyMap<number, { x: number }>; rests: ReadonlyMap<number, number> }

export function playheadAnchors(anchors: TimeAnchor[], voices: PlayheadVoice[],
  noteStart: number, noteEnd: number): TimeAnchor[] {
  const end = anchors[anchors.length - 1];
  // A whole-bar rest is often drawn in the middle of its measure.
  if (!voices.some(voice => voice.notes.size)) return [{ tick: 0, x: noteStart }, { tick: end.tick, x: noteEnd }];
  const timedVoices = voices.filter(voice => voice.notes.size || voice.rests.size > 1);
  let previousX = -Infinity;
  const result = anchors.slice(0, -1).map(anchor => {
    const heads = timedVoices.flatMap(voice => {
      const note = voice.notes.get(anchor.tick);
      return note ? [note.x] : [];
    });
    const rests = timedVoices.flatMap(voice => {
      const rest = voice.rests.get(anchor.tick);
      return rest === undefined ? [] : [rest];
    });
    // Prefer real noteheads, then rhythmic rests, over a centered whole-bar rest.
    const positions = heads.length ? heads : rests;
    const x = Math.max(previousX, positions.length ? positions.reduce((sum, position) => sum + position, 0) / positions.length : anchor.x);
    previousX = x;
    return { tick: anchor.tick, x };
  });
  result.push({ tick: end.tick, x: Math.max(noteEnd, previousX + 1) });
  return result;
}

export function scoreTickPosition(tick: number, capacity: number, measures: number) {
  const bounded = Math.max(0, Math.min(tick, capacity * measures));
  const bar = Math.min(measures - 1, Math.floor(bounded / capacity));
  return { bar, tick: bounded - bar * capacity };
}

// VexFlow spaces symbols by glyph size and duration. Interpolate between the
// actual rendered note positions so dragging follows the score's rhythm.
export function tickAtX(anchors: TimeAnchor[], x: number) {
  const last = anchors[anchors.length - 1];
  const rightmostTick = last.tick - NOTE_GRID;
  if (x <= anchors[0].x) return anchors[0].tick;
  for (let index = 1; index < anchors.length; index++) {
    const left = anchors[index - 1];
    const right = anchors[index];
    if (x <= right.x) {
      const fraction = (x - left.x) / (right.x - left.x);
      const tick = left.tick + fraction * (right.tick - left.tick);
      return Math.min(rightmostTick, Math.round(tick / NOTE_GRID) * NOTE_GRID);
    }
  }
  return rightmostTick;
}

export function xAtTick(anchors: TimeAnchor[], tick: number) {
  if (tick <= anchors[0].tick) return anchors[0].x;
  for (let index = 1; index < anchors.length; index++) {
    const left = anchors[index - 1];
    const right = anchors[index];
    if (tick <= right.tick) {
      const fraction = (tick - left.tick) / (right.tick - left.tick);
      return left.x + fraction * (right.x - left.x);
    }
  }
  return anchors[anchors.length - 1].x;
}
