import type { Translate } from '../i18n';
import type { NoteAddress } from './noteEdits';
import { measureNoteChanges, sameProposalNote } from './proposalReview';
import { barCount, MAX_BARS, MAX_TRACKS, meters, noteVelocity, noteVoice, validateScore,
  type Instrument, type MeasureRange, type Meter, type NoteEvent, type Score } from './score';

export interface PassageScope { barIds: string[]; trackIds: string[]; meter: Meter }
export interface PassageTrial { scope: PassageScope; initialVersionId?: string }
interface PassageTrack { id: string; instrument: Instrument; measures: NoteEvent[][] }
export interface PassageVersion { id: string; prompt: string; tracks: PassageTrack[] }
export interface PassageVersions { id: string; scope: PassageScope; versions: PassageVersion[]; workingId?: string }
export interface PassageNoteChanges { changed: NoteAddress[]; removed: NoteAddress[] }

export function passageVersionLabel(index: number, t: Translate) {
  return index < 0 ? t('当前谱') : index === 0 ? t('起始版本') : t('版本 {n}', { n: index });
}

export function barIdsAfterEdit(previous: string[], count: number, seed: string, order?: readonly (number | null)[]) {
  if (!order && previous.length === count) return previous;
  return Array.from({ length: count }, (_, bar) => {
    const earlier = order ? order[bar] : bar;
    return earlier == null ? `${seed}:${bar}` : previous[earlier] ?? `${seed}:${bar}`;
  });
}

export function passageScope(score: Score, barIds: string[], range: MeasureRange): PassageScope {
  return { meter: score.meter, barIds: barIds.slice(range.startBar, range.endBar + 1), trackIds: [...range.trackIds].sort() };
}

export function passageScopeKey(scope: PassageScope) {
  return JSON.stringify([scope.meter, scope.barIds, scope.trackIds]);
}

export function resolvePassage(score: Score, barIds: string[], scope: PassageScope): MeasureRange | undefined {
  const startBar = barIds.indexOf(scope.barIds[0]);
  const endBar = startBar + scope.barIds.length - 1;
  if (scope.meter !== score.meter || startBar < 0 || endBar >= barCount(score)
    || scope.barIds.some((bar, offset) => barIds[startBar + offset] !== bar)) return;
  const trackIds = score.tracks.filter(track => scope.trackIds.includes(track.id)).map(track => track.id);
  if (trackIds.length === scope.trackIds.length) return { trackIds, startBar, endBar };
}

export function capturePassage(score: Score, range: MeasureRange, id: string, prompt = ''): PassageVersion {
  return { id, prompt: prompt.trim().slice(0, 200), tracks: score.tracks.filter(track => range.trackIds.includes(track.id)).map(track => ({
    id: track.id, instrument: track.instrument, measures: track.measures.slice(range.startBar, range.endBar + 1),
  })) };
}

export function samePassage(a: PassageVersion, b: PassageVersion) {
  return a.tracks.length === b.tracks.length && a.tracks.every(track => {
    const other = b.tracks.find(item => item.id === track.id);
    return other?.measures.length === track.measures.length && track.measures.every((notes, index) => {
      const match = other.measures[index];
      return notes.length === match.length && notes.every((note, i) => sameProposalNote(note, match[i]));
    });
  });
}

export function replacePassage(score: Score, range: MeasureRange, version: PassageVersion, audition = false): Score {
  const { startBar, endBar, trackIds } = range;
  const replacements = new Map(version.tracks.map(track => [track.id, track.measures]));
  const count = endBar - startBar + 1;
  if (startBar < 0 || endBar >= barCount(score) || count < 1 || !trackIds.length || replacements.size !== trackIds.length
    || trackIds.some(trackId => !score.tracks.some(track => track.id === trackId) || replacements.get(trackId)?.length !== count)) {
    throw new Error('候选版本对应的乐段已变化。');
  }
  const candidate = { ...score, tracks: score.tracks.map(track => {
    const measures = replacements.get(track.id);
    if (!measures) return track;
    return { ...track, measures: [...track.measures.slice(0, startBar), ...measures, ...track.measures.slice(endBar + 1)] };
  }) };
  const checked = validateScore(candidate);
  if (!audition && checked !== candidate) throw new Error('乐段边界的延音线需要一起调整，当前版本可先试听。');
  return checked;
}

export function passageNoteChanges(before: Score, after: Score, range: MeasureRange): PassageNoteChanges {
  const changed: NoteAddress[] = [];
  const removed: NoteAddress[] = [];
  for (const track of after.tracks) {
    if (!range.trackIds.includes(track.id)) continue;
    const original = before.tracks.find(item => item.id === track.id)!;
    for (let bar = range.startBar; bar <= range.endBar; bar++) {
      if (original.measures[bar] === track.measures[bar]) continue;
      for (const { before: prior, after: next } of measureNoteChanges(original.measures[bar], track.measures[bar])) {
        if (prior) {
          for (const pitch of prior.pitches) {
            if (!next?.pitches.includes(pitch)) removed.push({ trackId: track.id, bar, start: prior.start, voice: noteVoice(prior), pitch });
          }
        }
        if (next) {
          for (const pitch of next.pitches) {
            if (!prior?.pitches.includes(pitch) || prior.duration !== next.duration
              || noteVelocity(prior, pitch) !== noteVelocity(next, pitch)
              || !!prior.tieFromPrevious?.includes(pitch) !== !!next.tieFromPrevious?.includes(pitch)) {
              changed.push({ trackId: track.id, bar, start: next.start, voice: noteVoice(next), pitch });
            }
          }
        }
      }
    }
  }
  return { changed, removed };
}

export function storePassageVersion(groups: PassageVersions[], scope: PassageScope, before: PassageVersion, after: PassageVersion,
  advanceWorkingVersion = true) {
  const previous = groups.find(group => group.id === passageScopeKey(scope));
  const match = previous?.versions.find(version => samePassage(version, after));
  if (previous && match && (!advanceWorkingVersion || match.id === previous.workingId)) return groups;
  if (previous) return groups.map(group => group === previous ? {
    ...group, workingId: advanceWorkingVersion ? match?.id ?? after.id : group.workingId,
    versions: match ? group.versions : [...group.versions, after],
  } : group);
  return [...groups, { id: passageScopeKey(scope), scope, versions: [before, after], workingId: advanceWorkingVersion ? after.id : undefined }];
}

function validIds(ids: unknown, limit: number): ids is string[] {
  return Array.isArray(ids) && ids.length > 0 && ids.length <= limit && new Set(ids).size === ids.length
    && ids.every(id => typeof id === 'string' && id.length > 0);
}

export function validatePassageVersions(groups: unknown, barIds: unknown, score: Score) {
  if (!Array.isArray(groups) || !validIds(barIds, MAX_BARS) || barIds.length !== barCount(score)) throw new Error('乐段版本记录无效');
  const seen = new Set<string>();
  for (const group of groups as PassageVersions[]) {
    if (!group?.scope || !meters.includes(group.scope.meter) || !validIds(group.scope.barIds, MAX_BARS)
      || !validIds(group.scope.trackIds, MAX_TRACKS) || group.id !== passageScopeKey(group.scope) || seen.has(group.id)
      || !Array.isArray(group.versions) || !group.versions.length) throw new Error('乐段版本记录无效');
    seen.add(group.id);
    const versions = new Set<string>();
    for (const take of group.versions) {
      if (!take || typeof take.id !== 'string' || versions.has(take.id) || typeof take.prompt !== 'string' || !Array.isArray(take.tracks)
        || take.tracks.length !== group.scope.trackIds.length || take.tracks.some(track => !track || !group.scope.trackIds.includes(track.id)
          || !Array.isArray(track.measures) || track.measures.length !== group.scope.barIds.length)) throw new Error('乐段版本记录无效');
      versions.add(take.id);
      validateScore({ title: 'Passage', composer: '', bpm: 120, meter: group.scope.meter, key: 'C',
        tracks: take.tracks.map(({ id, instrument, measures }) => ({ id, instrument, measures, name: id.slice(0, 80), muted: false })) });
    }
    if (group.workingId !== undefined && !versions.has(group.workingId)) throw new Error('乐段版本记录无效');
  }
  return { passages: groups as PassageVersions[], barIds };
}
