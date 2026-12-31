import type { ChatTurn } from '../codex/client';
import type { BarSpan, PlaybackWindow } from './playbackPlan';
import { barCount, barTicks, compareNotes, eventAt, getTrack, noteVelocity, noteVoice, validateScore, withNoteVelocities,
  type NoteEvent, type Score, type StaffVoice } from './score';

export interface NoteAddress {
  trackId: string;
  bar: number;
  start: number;
  voice: StaffVoice;
  pitch: number;
}

export interface NoteScope {
  notes: NoteAddress[];
  lockPitch: boolean;
  lockRhythm: boolean;
  referenceMaterialId?: string;
}

export interface NoteEdit {
  noteId: number;
  pitch: number;
  start: number;
  duration: number;
}

export interface NoteProposal { scope: NoteScope; edits: NoteEdit[] }

const stale = '所选音符已变化，请重新圈选。';
const invalid = '音符改动超出了已圈选的范围。';
const tieConflict = '改动会断开延音线，请一起处理相连的音符。';

export function noteAddressKey(address: NoteAddress) {
  return JSON.stringify([address.trackId, address.bar, address.start, address.voice, address.pitch]);
}

export function noteSpan(notes: readonly NoteAddress[]): BarSpan | undefined {
  if (!notes.length) return;
  let startBar = notes[0].bar;
  let endBar = startBar;
  for (const note of notes) {
    startBar = Math.min(startBar, note.bar);
    endBar = Math.max(endBar, note.bar);
  }
  return { startBar, endBar };
}

export function isNoteProposal(value: unknown): value is NoteProposal {
  const proposal = value as NoteProposal | undefined;
  const scope = proposal?.scope;
  return !!scope && typeof scope.lockPitch === 'boolean' && typeof scope.lockRhythm === 'boolean'
    && (scope.referenceMaterialId === undefined || typeof scope.referenceMaterialId === 'string')
    && Array.isArray(scope.notes) && scope.notes.length > 0 && scope.notes.every(note => note && typeof note.trackId === 'string'
      && (note.voice === 1 || note.voice === 2) && [note.bar, note.start, note.pitch].every(Number.isInteger))
    && Array.isArray(proposal.edits) && proposal.edits.length > 0 && proposal.edits.every(edit => edit
      && [edit.noteId, edit.pitch, edit.start, edit.duration].every(Number.isInteger));
}

export function selectedNoteAt(score: Score, address: NoteAddress) {
  const note = eventAt(score, address);
  return note?.pitches.includes(address.pitch) ? note : undefined;
}

export function notePlaybackWindow(score: Score, notes: readonly NoteAddress[],
  changes: readonly { address: NoteAddress; edit: NoteEdit }[] = []): PlaybackWindow | undefined {
  const capacity = barTicks(score.meter);
  let start = Infinity;
  let end = 0;
  function include(bar: number, offset: number, duration: number) {
    const tick = bar * capacity + offset;
    start = Math.min(start, tick);
    end = Math.max(end, tick + duration);
  }
  for (const address of notes) {
    const event = selectedNoteAt(score, address);
    if (event) include(address.bar, address.start, event.duration);
  }
  for (const { address, edit } of changes) include(address.bar, edit.start, edit.duration);
  return start < end ? { start, end } : undefined;
}

export function validateNoteScope(score: Score, scope: NoteScope) {
  const keys = new Set(scope.notes.map(noteAddressKey));
  if (!keys.size || keys.size !== scope.notes.length || scope.notes.some(address => !selectedNoteAt(score, address))) throw new Error(stale);
}

interface Replacement { address: NoteAddress; before: NoteEvent; edit: NoteEdit }

function chordWithPitches(event: NoteEvent, pitches: number[], velocity: (pitch: number) => number, ties: number[]) {
  const replacement = { ...event, pitches, tieFromPrevious: ties.length ? ties : undefined };
  return withNoteVelocities(replacement, pitches.map(velocity));
}

function rewriteMeasure(original: NoteEvent[], replacements: Replacement[]) {
  const removed = new Map<NoteEvent, Set<number>>();
  for (const { before, address } of replacements) {
    const pitches = removed.get(before) ?? new Set<number>();
    pitches.add(address.pitch);
    removed.set(before, pitches);
  }
  const events = original.flatMap(event => {
    const removedPitches = removed.get(event);
    if (!removedPitches) return [event];
    const pitches = event.pitches.filter(pitch => !removedPitches.has(pitch));
    return pitches.length ? [chordWithPitches(event, pitches, pitch => noteVelocity(event, pitch),
      event.tieFromPrevious?.filter(pitch => !removedPitches.has(pitch)) ?? [])] : [];
  });
  for (const { address, before, edit } of replacements) {
    const index = events.findIndex(event => event.start === edit.start && noteVoice(event) === address.voice);
    const other = index < 0 ? undefined : events[index];
    if (other && (other.duration !== edit.duration || other.pitches.includes(edit.pitch))) {
      throw new Error('这几处改动在同一声部相撞，请一起核对。');
    }
    const pitches = [...(other?.pitches ?? []), edit.pitch].sort((a, b) => a - b);
    const ties = [...(other?.tieFromPrevious ?? [])];
    if (before.tieFromPrevious?.includes(address.pitch)) ties.push(edit.pitch);
    const replacement = chordWithPitches(other ?? { start: edit.start, duration: edit.duration, pitches: [], voice: address.voice === 2 ? 2 : undefined },
      pitches, pitch => pitch === edit.pitch ? noteVelocity(before, address.pitch) : noteVelocity(other, pitch), ties);
    if (other) events[index] = replacement;
    else events.push(replacement);
  }
  return events.sort(compareNotes);
}

export function applyNoteEdits(score: Score, scope: NoteScope, edits: readonly NoteEdit[]): Score {
  const tracks = new Map<string, Map<number, Replacement[]>>();
  const seen = new Set<number>();
  for (const edit of edits) {
    const address = scope.notes[edit.noteId - 1];
    if (!address || !Number.isInteger(edit.noteId) || seen.has(edit.noteId)) throw new Error(invalid);
    seen.add(edit.noteId);
    const before = selectedNoteAt(score, address);
    if (!before) throw new Error(stale);
    if (scope.lockPitch && edit.pitch !== address.pitch) throw new Error('已锁定这些音符的音高。');
    if (scope.lockRhythm && (edit.start !== address.start || edit.duration !== before.duration)) throw new Error('已锁定这些音符的节奏。');
    if (edit.pitch === address.pitch && edit.start === address.start && edit.duration === before.duration) continue;
    const bars = tracks.get(address.trackId) ?? new Map<number, Replacement[]>();
    const replacements = bars.get(address.bar) ?? [];
    replacements.push({ address, before, edit });
    bars.set(address.bar, replacements);
    tracks.set(address.trackId, bars);
  }
  if (!tracks.size) return score;
  const candidate = { ...score, tracks: score.tracks.map(track => {
    const changes = tracks.get(track.id);
    if (!changes) return track;
    const measures = [...track.measures];
    for (const [bar, edits] of changes) measures[bar] = rewriteMeasure(measures[bar], edits);
    return { ...track, measures };
  }) };
  if (validateScore(candidate) !== candidate) throw new Error(tieConflict);
  return candidate;
}

export function editedNoteAddress(address: NoteAddress, edit: NoteEdit): NoteAddress {
  return { ...address, start: edit.start, pitch: edit.pitch };
}

interface ProposalBase {
  before: Score;
  after: Score;
  proposal: NoteProposal;
}

const bases = new WeakMap<ChatTurn, ProposalBase>();

function proposalBase(turn: ChatTurn): ProposalBase {
  const cached = bases.get(turn);
  if (cached) return cached;
  if (!turn.base || !isNoteProposal(turn.noteProposal)) throw new Error(invalid);
  const before = validateScore(JSON.parse(turn.base));
  const proposal = turn.noteProposal;
  validateNoteScope(before, proposal.scope);
  const after = applyNoteEdits(before, proposal.scope, proposal.edits);
  const base = { before, after, proposal };
  bases.set(turn, base);
  return base;
}

function matchesNote(score: Score, address: NoteAddress, baseline: NoteEvent | undefined) {
  const note = selectedNoteAt(score, address);
  return !!note && !!baseline && note.duration === baseline.duration
    && noteVelocity(note, address.pitch) === noteVelocity(baseline, address.pitch)
    && Boolean(note.tieFromPrevious?.includes(address.pitch)) === Boolean(baseline.tieFromPrevious?.includes(address.pitch));
}

export function reviewNoteProposal(score: Score, turn: ChatTurn) {
  const { before, after, proposal } = proposalBase(turn);
  const compatible = before.meter === score.meter && before.key === score.key && barCount(before) === barCount(score);
  const changes = proposal.edits.map(edit => {
    const address = proposal.scope.notes[edit.noteId - 1];
    const destination = editedNoteAddress(address, edit);
    const initial = selectedNoteAt(before, address)!;
    const revised = selectedNoteAt(after, destination);
    const track = getTrack(before, address.trackId);
    const sameTrack = compatible && score.tracks.find(item => item.id === address.trackId)?.instrument === track.instrument;
    const beforeMatches = sameTrack && matchesNote(score, address, initial);
    const afterMatches = sameTrack && matchesNote(score, destination, revised);
    const state = afterMatches && (!beforeMatches || !matchesNote(before, destination, revised))
      ? 'matching' : beforeMatches ? 'available' : 'conflict';
    return { edit, address, duration: initial.duration, track, state } as const;
  });
  return { before, scope: proposal.scope, changes };
}

export function applyReviewedNotes(score: Score, review: ReturnType<typeof reviewNoteProposal>, selected: readonly number[]) {
  const edits = review.changes.filter(change => selected.includes(change.edit.noteId));
  if (!edits.length || edits.length !== new Set(selected).size || edits.some(change => change.state !== 'available')) {
    throw new Error('请重新勾选仍可采纳的音符改动。');
  }
  return applyNoteEdits(score, review.scope, edits.map(change => change.edit));
}
