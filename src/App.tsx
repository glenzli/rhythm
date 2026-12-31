import { lazy, memo, Suspense, useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ChangeEvent, type ReactNode, type SetStateAction } from 'react';
import {
  ArrowDownUp, AudioLines, AudioWaveform, Check, ChevronDown, ChevronLeft, ChevronRight, CircleX, ClipboardPaste, Copy, Download, Drum, FileAudio, FileMusic,
  FilePlus2, FolderOpen, Guitar, Layers, Library, ListMusic, Loader2, Metronome, Mic, Minus,
  Music, Music2, MousePointer2, Pause, Piano, Play, Plus, Redo2, Repeat2, Save, SkipBack, Square, SquareDashed, Trash2, Undo2, Volume2, VolumeX, Wind,
} from 'lucide-react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { message as dialogMessage } from '@tauri-apps/plugin-dialog';
import { version as appVersion } from '../package.json';
import { audition, usePlayback, WAVE_SAMPLE_RATE } from './music/playback';
import { formatPeak, safeMasterVolume, type PcmLevels } from './music/levels';
import { copyMeasureRange, moveMeasureRange, moveSection, pasteMeasureRange, repeatSection, type MeasureClipboard } from './music/measureClipboard';
import { playbackStart, playbackWindow, type BarSpan, type PlaybackWindow } from './music/playbackPlan';
import { acceptProposal, comparisonProposalScore } from './music/proposalReview';
import { applyReviewedNotes, noteAddressKey, notePlaybackWindow, noteSpan, reviewNoteProposal, selectedNoteAt, type NoteAddress } from './music/noteEdits';
import { changeTempo, tempoTimeline } from './music/tempo';
import { shapePassageVelocity, tieCandidate, toggleTie } from './music/passages';
import { barIdsAfterEdit, passageNoteChanges, passageScope, passageScopeKey, passageVersionLabel, replacePassage, resolvePassage, storePassageVersion,
  type PassageNoteChanges, type PassageTrial, type PassageVersion, type PassageVersions as PassageGroup } from './music/passageVersions';
import { clearPedal, setPedalAt, unionPedal } from './music/pedal';
import { useMaterialPlayback } from './music/materialPlayback';
import { sourceAlignment } from './music/sourceAlignment';
import { observeAudioOutputChanges } from './music/audioOutput';
import { midiFile, musicXml } from './music/export';
import {
  addPianoHand, attackVelocity, audibleTrackIds, barCount, barTicks, blankScore, changeBars, changeMeter, drumKit, durationLabel, eventAt, getTrack, id, insertPitchAt, instrumentSettings, trackLabel,
  instruments, isKeyboardInstrument, isMasterVolume, keys, masterVolume, MAX_TRACKS, measureVoices, meters, moveEvent, newPianoTracks, newTrack, noteLabel, noteVoice, pianoHand, pitchAllowed, pitchNameForKey, PPQ, removeTrack,
  selectedSlot, slots, staffTracks, trackClef, updateTrack, replacePitchAt, measureRange, rangeLabel, inMeasureRange, clearMeasureRange, transposeMeasureRange,
  roomLevel, scoreTitleLabel, setNoteVelocity, staffVoices, validBpm, validateScore, withInstrument, writeEvent, type Instrument, type MeasureRange, type NoteEvent, type Score,
  type Selection, type StaffVoice, type Track,
} from './music/score';
import { initialProject, newCodexSession, readStartupProject, readMaterial, saveFile, validateProject, chooseProjectSavePath, chooseProjectToOpen,
  openProjectDocument, openRecentProject, readBrowserProjectFile, readWelcomeState, recoverProjectDraft, forgetRecentProject, encodeProject, projectFileName,
  type RecentProject, type RecoveryInfo, type Material, type Project, type ProjectWorkspace } from './project/storage';
import { ProjectPersistence, type SaveStatus } from './project/persistence';
import { useMicrophoneCapture, type CaptureKind } from './project/useMicrophoneCapture';
import { extractRecording, prepareVoiceClassifier, qualifyVoicePhrase, releaseVoiceClassifier,
  type ComposerRecording, type FinishedRecording } from './project/mixedRecording';
import { exportWavMix, exportWaveAudio, inspectWavMix, loadWaveReference, readWaveLaunch, waveBarRange, type WaveLaunch } from './project/waveAudio';
import CodexDock, { type ProposalAudition } from './components/CodexDock';
import ArrangementView from './components/ArrangementView';
import TrackMixer, { type MixerChange } from './components/TrackMixer';
import PassageControls from './components/PassageControls';
import PassageVersions from './components/PassageVersions';
import TempoControls from './components/TempoControls';
import TransportPosition from './components/TransportPosition';
import PedalControls, { type PedalAction } from './components/PedalControls';
import WelcomeScreen from './components/WelcomeScreen';
import WaveCuePanel from './components/WaveCuePanel';
import PreferencesButton from './components/PreferencesButton';
import MidiRecordingDialog from './components/MidiRecordingDialog';
import SourceComparison, { type ComparisonSource, type ComparisonVariant } from './components/SourceComparison';
import { useNativeTitlebar } from './components/nativeTitlebar';
import { desktop, mergeSourceReferences, type ChatTurn, type SourceReference } from './codex/client';
import { quantity, type Translate } from './i18n';
import { usePreferences } from './preferences';

const Staff = lazy(() => import('./music/Staff'));
const TransposeDialog = lazy(() => import('./components/TransposeDialog'));
const transposeAuditionId = 'transpose-audition';

const durationButtons = [
  { ticks: 1920, label: '全音符' }, { ticks: 960, label: '二分音符' },
  { ticks: 480, label: '四分音符' }, { ticks: 240, label: '八分音符' },
  { ticks: 120, label: '十六分音符' },
];
const trackIcons = {
  piano: Piano, 'electric-piano': Piano, guitar: Guitar, 'steel-guitar': Guitar, 'clean-guitar': Guitar, 'electric-bass': Guitar,
  cello: Music2, strings: Music, flute: Wind, pad: AudioLines, marimba: Music, drums: Drum,
};
const colors = {
  piano: 'blue', 'electric-piano': 'blue', guitar: 'ochre', 'steel-guitar': 'ochre', 'clean-guitar': 'ochre', 'electric-bass': 'ochre',
  cello: 'ochre', strings: 'ochre', flute: 'blue', pad: 'plum', marimba: 'plum', drums: 'plum',
};
const wavePreviewId = 'wave-reference';
interface ProposalApplication { turnId: string; automatic: boolean }
interface ProposalAcceptance { id: string; applied: boolean; error?: string }
interface HistoryEntry { score: Score; barIds: string[]; references?: SourceReference[]; alignments?: SourceReference[]; application?: ProposalApplication }
interface History {
  past: HistoryEntry[];
  score: Score;
  barIds: string[];
  future: HistoryEntry[];
  references: SourceReference[];
  structureRevision: number;
  proposalAcceptance?: ProposalAcceptance;
}
function scoreGridChanged(before: Score, after: Score) {
  return before.meter !== after.meter || barCount(before) !== barCount(after);
}
type EditorMode = 'edit' | 'arrange' | 'listen';
interface ComparisonRun {
  variant: ComparisonVariant;
  bounds: PlaybackWindow;
  alignment?: ReturnType<typeof sourceAlignment>;
  proposalScale: number;
  unsubscribe?: () => void;
}
interface ComparisonPassage {
  span: BarSpan;
  bounds: PlaybackWindow;
  notes: boolean;
  versionComparison?: boolean;
  noteTurnId?: string;
  proposal?: { id: string; version: Score };
  error?: string;
}
interface NoteReviewFocus { turnId: string; editIds?: number[]; useCurrentNotes: boolean }
interface PassageSelection { passageId: string; versionId?: string }
interface PassageAudition extends PassageSelection {
  preview?: { score: Score; changes: PassageNoteChanges };
}

function noteReviewPassage(score: Score, turn: ChatTurn, selected?: NoteAddress[], editIds?: number[]): ComparisonPassage {
  const review = reviewNoteProposal(score, turn);
  const addresses = selected ?? review.scope.notes;
  const keys = selected ? new Set(selected.map(noteAddressKey)) : undefined;
  const changes = review.changes.filter(change => change.state === 'available'
    && (!keys || keys.has(noteAddressKey(change.address))) && (!editIds || editIds.includes(change.edit.noteId)));
  let proposal: ComparisonPassage['proposal'];
  let error: string | undefined;
  try {
    if (changes.length) proposal = { id: turn.id, version: applyReviewedNotes(score, review, changes.map(change => change.edit.noteId)) };
  } catch (failure) { error = message(failure); }
  const span = noteSpan(addresses)!;
  const bounds = notePlaybackWindow(selected ? score : review.before, addresses, proposal ? changes : undefined) ?? playbackWindow(score, span);
  return { span, bounds, proposal, error, notes: true, noteTurnId: turn.id };
}

function remapReferences(references: SourceReference[], order: readonly (number | null)[]) {
  return references.flatMap(reference => {
    const startBar = order.indexOf(reference.startBar);
    if (startBar < 0) return [];
    for (let offset = 1; offset < reference.barCount; offset++) {
      if (order[startBar + offset] !== reference.startBar + offset) return [];
    }
    return [startBar === reference.startBar ? reference : { ...reference, startBar }];
  });
}
function initialSelection(score: Score): Selection { return { trackId: score.tracks[0].id, bar: 0, start: 0 }; }
function defaultPitch(track: Track) {
  if (track.instrument === 'drums') return 36;
  const [low, high] = instrumentSettings[track.instrument].range;
  return Math.max(low, Math.min(high, trackClef(track) === 'bass' ? 48 : 60));
}
function sizeLabel(size: number) { return size >= 1024 * 1024 ? (size / 1024 / 1024).toFixed(1) + ' MB' : Math.ceil(size / 1024) + ' KB'; }
function message(error: unknown) { return error instanceof Error ? error.message : String(error); }
function IconButton({ label, children, onClick, disabled = false, active = false, pressed, className = '' }: {
  label: string; children: ReactNode; onClick: () => void; disabled?: boolean; active?: boolean; pressed?: boolean; className?: string;
}) {
  return <button type="button" className={['icon-button', active ? 'active' : '', className].filter(Boolean).join(' ')} aria-label={label}
    title={label} onClick={onClick} disabled={disabled} aria-pressed={pressed}>{children}</button>;
}


function NoteGlyph({ ticks }: { ticks: number }) {
  const hollow = ticks >= 960;
  return <svg viewBox="0 0 20 24" width="19" height="23" aria-hidden="true">
    <ellipse cx={ticks === 1920 ? 10 : 7.7} cy="17" rx={ticks === 1920 ? 6 : 4.6} ry="3.1"
      transform={ticks === 1920 ? undefined : 'rotate(-21 7.7 17)'} fill={hollow ? 'none' : 'currentColor'} stroke="currentColor" strokeWidth={hollow ? 1.7 : .8}/>
    {ticks !== 1920 && <path d="M11.6 16V3" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round"/>}
    {ticks <= 240 && <path d="M11.6 3C12 6.9 18 6.7 16 12" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"/>}
    {ticks === 120 && <path d="M11.6 8C12 11.7 18 11.3 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"/>}
  </svg>;
}
function RestGlyph() {
  return <svg width="16" height="20" viewBox="0 0 16 22" aria-hidden="true"><path d="m6 2 5 6-4 4 4 4-4-1-1 3 2 2" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round"/></svg>;
}

const TrackOverview = memo(function TrackOverview({ measures }: { measures: Track['measures'] }) {
  const cells = Math.min(measures.length, 32);
  return <div className="track-mini" aria-hidden="true">{Array.from({ length: cells }, (_, index) => {
    const start = Math.floor(index * measures.length / cells);
    const end = Math.floor((index + 1) * measures.length / cells);
    const notes = Math.max(...measures.slice(start, end).map(measure => measure.length));
    return <span key={index} className={notes ? 'has-notes' : ''} style={{ opacity: notes ? .45 + Math.min(.55, notes * .1) : 1 }}/>;
  })}</div>;
});

function ChordPitchControls({ pitches, velocities, selectionKey, choices, instrument, signature, onEdit, onVelocity, t }: {
  pitches: number[]; velocities: number[]; selectionKey: string; choices: number[]; instrument: Instrument; signature: Score['key'];
  onEdit: (pitches: number[]) => void; onVelocity: (pitch: number, velocity: number) => void; t: Translate;
}) {
  const label = (pitch: number) => instrument === 'drums' ? t(drumKit[pitch].name) : pitchNameForKey(pitch, signature);
  const unused = choices.filter(pitch => !pitches.includes(pitch));
  return <fieldset className="chord-pitches">
    <legend>{t(pitches.length > 1 ? '和弦音高' : '音高')}</legend>
    {pitches.map((pitch, index) => <div className="chord-pitch" key={index}>
      <select value={pitch} aria-label={t('第 {n} 个音高', { n: index + 1 })} onChange={event => {
        const replacement = Number(event.target.value);
        onEdit(pitches.map((value, part) => part === index ? replacement : value));
      }}>{choices.map(value => <option key={value} value={value}
        disabled={value !== pitch && pitches.includes(value)}>{label(value)}</option>)}</select>
      <label className="note-velocity">{t('力度')}
        <input type="number" min={1} max={127} step={1} key={`${selectionKey}:${pitch}:${velocities[index]}`}
          aria-label={t('{pitch} 的力度', { pitch: label(pitch) })} defaultValue={velocities[index]}
          onBlur={event => {
            const input = event.currentTarget;
            if (!input.checkValidity() || input.value === '') input.value = String(velocities[index]);
            else if (input.valueAsNumber !== velocities[index]) onVelocity(pitch, input.valueAsNumber);
          }} onKeyDown={event => {
            if (event.key !== 'Enter' && event.key !== 'Escape') return;
            event.stopPropagation();
            event.preventDefault();
            if (event.key === 'Escape') event.currentTarget.value = String(velocities[index]);
            event.currentTarget.blur();
          }}/>
      </label>
      {pitches.length > 1 && <IconButton label={t('移除音高 {pitch}', { pitch: label(pitch) })}
        onClick={() => onEdit(pitches.filter(value => value !== pitch))}><Trash2 size={14}/></IconButton>}
    </div>)}
    {pitches.length < 6 && unused.length > 0 && <select aria-label={t('添加和弦音高')} value=""
      onChange={event => onEdit([...pitches, Number(event.target.value)])}>
      <option value="" disabled>{t('添加和弦音高')}</option>
      {unused.map(pitch => <option key={pitch} value={pitch}>{label(pitch)}</option>)}
    </select>}
  </fieldset>;
}

interface MixInspection { score: Score; levels: PcmLevels; adjusted?: boolean }
type ClippingChoice = 'cancel' | 'export' | 'lower';

function ClippingDialog({ description, onChoice, t }: {
  description: string; onChoice: (choice: ClippingChoice) => void; t: Translate;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); };
  }, []);
  return <dialog ref={dialog} className="clipping-dialog" aria-labelledby="clipping-title" aria-describedby="clipping-description"
    onCancel={event => { event.preventDefault(); onChoice('cancel'); }}>
    <h2 id="clipping-title">{t('导出削波')}</h2>
    <p id="clipping-description">{description}</p>
    <div className="clipping-dialog-actions">
      <button className="secondary-button" onClick={() => onChoice('cancel')}>{t('取消')}</button>
      <button className="secondary-button" onClick={() => onChoice('export')}>{t('仍然导出')}</button>
      <button className="primary-button" onClick={() => onChoice('lower')}>{t('一键降到安全电平')}</button>
    </div>
  </dialog>;
}

export default function App() {
  const { language, t, humKey } = usePreferences();
  const titlebar = useNativeTitlebar();
  const [initial] = useState(initialProject);
  const [history, setHistory] = useState<History>(() => ({ past: [], score: initial.score, future: [], references: [], structureRevision: 0,
    barIds: barIdsAfterEdit([], barCount(initial.score), id()) }));
  const score = history.score;
  const currentScore = useRef(score);
  useLayoutEffect(() => { currentScore.current = score; }, [score]);
  const pendingAcceptance = useRef<{ id: string; finish: (result: ProposalAcceptance) => void } | null>(null);
  useLayoutEffect(() => {
    const request = pendingAcceptance.current;
    const result = history.proposalAcceptance;
    if (request && result?.id === request.id) {
      pendingAcceptance.current = null;
      request.finish(result);
    }
  }, [history.proposalAcceptance]);
  const title = scoreTitleLabel(score.title, t);
  const [materials, setMaterials] = useState<Material[]>(initial.materials);
  const latestMaterials = useRef(materials);
  latestMaterials.current = materials;
  const [attached, setAttached] = useState<string[]>([]);
  const [conversation, setConversation] = useState<ChatTurn[]>([]);
  const [passages, setPassages] = useState<PassageGroup[]>([]);
  const [passageTrial, setPassageTrial] = useState<PassageTrial>();
  const latestPassageTrials = useRef(new Map<string, PassageTrial>());
  const [passageSelection, setPassageSelection] = useState<PassageSelection>();
  const [passageAudition, setPassageAudition] = useState<PassageAudition>();
  const [passageLoop, setPassageLoop] = useState(true);
  const [codexSession, setCodexSession] = useState(() => initial.codexSession ?? newCodexSession());
  const sourceReferences = history.references;
  function setSourceReferences(action: SetStateAction<SourceReference[]>) {
    const { structureRevision } = history;
    setHistory(previous => {
      if (previous.structureRevision !== structureRevision) return previous;
      const references = typeof action === 'function' ? action(previous.references) : action;
      return { ...previous, references };
    });
  }
  const [selection, setSelection] = useState<Selection>(initialSelection(initial.score));
  const [selectionRange, setSelectionRange] = useState<MeasureRange | null>(null);
  const [pickingNotes, setPickingNotes] = useState(false);
  const [pickedNotes, setPickedNotes] = useState<NoteAddress[]>([]);
  const [measureClipboard, setMeasureClipboard] = useState<MeasureClipboard | null>(null);
  const rangeAnchor = useRef<Selection | null>(null);
  const [ready, setReady] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [waveLaunch, setWaveLaunch] = useState<WaveLaunch>({ kind: 'standalone' });
  const [waveExporting, setWaveExporting] = useState(false);
  const [mixExportProgress, setMixExportProgress] = useState<number | null>(null);
  const [checkingMix, setCheckingMix] = useState(false);
  const [mixInspection, setMixInspection] = useState<MixInspection | null>(null);
  const [clippingDialog, setClippingDialog] = useState<{ description: string; resolve: (choice: ClippingChoice) => void } | null>(null);
  const [transposeOpen, setTransposeOpen] = useState(false);
  const [comparisonOpen, setComparisonOpen] = useState(false);
  const [comparisonReference, setComparisonReference] = useState<{ materialId: string; key: string }>();
  const [comparisonVariant, setComparisonVariant] = useState<ComparisonVariant | null>(null);
  const [noteReviewFocus, setNoteReviewFocus] = useState<NoteReviewFocus | null>(null);
  const [noteLoop, setNoteLoop] = useState(true);
  const comparisonRun = useRef<ComparisonRun | null>(null);
  const [midiSelection, setMidiSelection] = useState<Selection | null>(null);
  const protectMidiTake = useRef(false);
  const [waveManifest, setWaveManifest] = useState<string | null>(null);
  const [wavePreviewLoading, setWavePreviewLoading] = useState(false);
  const wavePreviewPending = useRef(false);
  const wavePreviewUrl = useRef<string | null>(null);
  const [recentProjects, setRecentProjects] = useState<RecentProject[]>([]);
  const [recovery, setRecovery] = useState<RecoveryInfo | null>(null);
  const [changingProject, setChangingProject] = useState(false);
  const projectTransition = useRef(false);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>({ file: null, dirty: false, phase: 'loading' });
  const [persistence] = useState(() => new ProjectPersistence(setSaveStatus));
  const saveDialog = useRef(false);
  const [error, setError] = useState('');
  const [mode, setMode] = useState<EditorMode>('edit');
  const mixGesture = useRef<string | null>(null);
  const [movingSection, setMovingSection] = useState(false);
  const [noteEntry, setNoteEntry] = useState(false);
  const [zoom, setZoom] = useState(100);
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [insertDuration, setInsertDuration] = useState(480);
  const [draggedDuration, setDraggedDuration] = useState<number | null>(null);
  const [insertPitch, setInsertPitch] = useState(60);
  const [loop, setLoop] = useState(false);
  const [metronome, setMetronome] = useState(false);
  const microphone = useMicrophoneCapture();
  const recording = microphone.status !== null;
  const audioRecording = recording && microphone.status?.phase !== 'finishing';
  const audioCaptureDisabled = microphone.status?.phase === 'finishing';
  const localExtraction = useRef<symbol | null>(null);
  const [extractingRecording, setExtractingRecording] = useState<string | null>(null);
  const [composerRecording, setComposerRecording] = useState<ComposerRecording | null>(null);
  const humKeyHeld = useRef<string | null>(null);
  const [projectEpoch, setProjectEpoch] = useState(0);
  const [menu, setMenu] = useState<'export' | 'track' | null>(null);
  const trackPicker = useRef<HTMLDivElement>(null);
  const trackPickerButton = useRef<HTMLButtonElement>(null);
  const projectInput = useRef<HTMLInputElement>(null);
  const materialInput = useRef<HTMLInputElement>(null);
  const scoreScroll = useRef<HTMLDivElement>(null);
  const project = useMemo<Project>(() => ({ version: 1, score, materials, conversation, codexSession, sourceReferences,
    ...(passages.length ? { passages, barIds: history.barIds } : {}) }),
  [score, materials, conversation, codexSession, sourceReferences, passages, history.barIds]);
  const track = getTrack(score, selection.trackId);
  const audibleTracks = useMemo(() => audibleTrackIds(score.tracks), [score.tracks]);
  const visibleTracks = useMemo(() => staffTracks(score, track), [score, track]);
  const canAddPianoHand = isKeyboardInstrument(track.instrument) && !track.pianoPair && score.tracks.length < MAX_TRACKS;
  const bassStaff = trackClef(track) === 'bass';
  const missingHand = bassStaff ? '右手' : '左手';
  const canSplitPianoNotes = canAddPianoHand && track.measures.some(events =>
    events.some(event => event.pitches.some(pitch => bassStaff ? pitch >= 60 : pitch < 60)));
  const current = useMemo<Selection>(() => {
    const location = { ...selection, trackId: track.id, bar: Math.min(selection.bar, barCount(score) - 1) };
    if (!selectedSlot(score, location)) {
      const contents = slots(track.measures[location.bar], barTicks(score.meter), noteVoice(location));
      location.start = (contents.find(slot => slot.start <= location.start && location.start < slot.start + slot.duration) ?? contents[0]).start;
    }
    return location;
  }, [score, track, selection]);
  const range = selectionRange && selectionRange.endBar < barCount(score)
    && selectionRange.trackIds.every(trackId => score.tracks.some(item => item.id === trackId)) ? selectionRange : null;
  const trialScope = passageTrial?.scope;
  const trialRange = trialScope && resolvePassage(score, history.barIds, trialScope);
  const browsedPassage = passages.find(group => group.id === passageSelection?.passageId)
    ?? passages.find(group => trialScope && group.id === passageScopeKey(trialScope))
    ?? (!trialScope ? passages.at(-1) : undefined);
  const auditionedPassage = passages.find(group => group.id === passageAudition?.passageId);
  const auditionedRange = auditionedPassage && resolvePassage(score, history.barIds, auditionedPassage.scope);
  const passagePreview = passageAudition?.preview;
  const staffScore = passagePreview?.score ?? score;
  const displayedStaffTracks = useMemo(() => passagePreview
    ? staffTracks(passagePreview.score, getTrack(passagePreview.score, track.id)) : visibleTracks,
  [passagePreview, track.id, visibleTracks]);
  const staffEditable = mode === 'edit' && !passagePreview;
  const selectedNotes = useMemo(() => pickedNotes.filter(address => selectedNoteAt(score, address)), [pickedNotes, score]);
  const rangeTracks = useMemo(() => range ? score.tracks.filter(item => range.trackIds.includes(item.id)
    && item.measures.slice(range.startBar, range.endBar + 1).some(events => events.length)) : [], [range, score.tracks]);
  const rangeHasNotes = rangeTracks.length > 0;
  const rangeCanTranspose = rangeTracks.some(item => item.instrument !== 'drums');
  const active = selectedSlot(score, current);
  const note = eventAt(score, current);
  const selectedVelocities = useMemo(() => note?.pitches.map(pitch => attackVelocity(score, current, pitch)) ?? [],
    [note, score, current]);
  const voice = noteVoice(current);
  const otherVoice = voice === 1 ? 2 : 1;
  const capacity = barTicks(score.meter);
  const totalTicks = barCount(score) * capacity;
  const timeline = useMemo(() => tempoTimeline({ bpm: score.bpm, tempoChanges: score.tempoChanges }), [score.bpm, score.tempoChanges]);
  const barsPerSystem = useMemo(() => track.measures.some((_, bar) =>
    new Set(visibleTracks.flatMap(item => {
      const measure = item.measures[bar];
      return measureVoices(measure).flatMap(voice => slots(measure, capacity, voice).map(slot => slot.start));
    })).size > 8) ? 2 : 4,
  [track, visibleTracks, capacity]);
  const playback = usePlayback(setError);
  const scoreClock = useMemo(() => ({ position: playback.position, subscribe: playback.subscribe }), [playback.position, playback.subscribe]);
  const proposalPlayback = usePlayback(setError);
  const master = masterVolume(score);
  const room = roomLevel(score);
  const { updateMix: updatePlaybackMix } = playback;
  const { updateMix: updateProposalMix } = proposalPlayback;
  useLayoutEffect(() => {
    updatePlaybackMix(score.tracks, master, room);
    updateProposalMix(score.tracks, master, room);
  }, [score.tracks, master, room, updatePlaybackMix, updateProposalMix]);
  const [auditionedProposal, setAuditionedProposal] = useState<ProposalAudition | null>(null);
  const activeAudition = proposalPlayback.playing || proposalPlayback.loading ? auditionedProposal : null;
  const mixerPlayback = proposalPlayback.playing ? proposalPlayback : playback;
  const comparison = useMemo<ComparisonPassage>(() => {
    const focusedTurn = comparisonOpen && noteReviewFocus
      ? conversation.find(turn => turn.id === noteReviewFocus.turnId && !turn.status) : undefined;
    if (focusedTurn?.noteProposal && noteReviewFocus) {
      try {
        return noteReviewPassage(score, focusedTurn, noteReviewFocus.useCurrentNotes && selectedNotes.length ? selectedNotes : undefined,
          noteReviewFocus.editIds);
      } catch { /* Continue with the live selection when a saved proposal no longer validates. */ }
    }
    const selectedSpan = noteSpan(selectedNotes);
    const selectedBounds = notePlaybackWindow(score, selectedNotes);
    const span = selectedSpan ?? { startBar: range?.startBar ?? current.bar, endBar: range?.endBar ?? current.bar };
    const currentPassage = { span, bounds: selectedBounds ?? playbackWindow(score, span), notes: !!selectedBounds };
    if (!comparisonOpen) return currentPassage;
    for (const turn of [...conversation].reverse()) {
      if ((!turn.proposal && !turn.noteProposal) || turn.status) continue;
      try {
        if (selectedBounds) {
          if (!turn.noteProposal) continue;
          const passage = noteReviewPassage(score, turn, selectedNotes);
          if (passage.proposal) return passage;
        } else {
          const version = comparisonProposalScore(score, turn, span);
          if (version) return { ...currentPassage, proposal: { id: turn.id, version } };
        }
      } catch { /* Skip conflicting drafts when choosing a proposal for comparison. */ }
    }
    return currentPassage;
  }, [comparisonOpen, noteReviewFocus, selectedNotes, conversation, score, range?.startBar, range?.endBar, current.bar]);
  const transportWindow = auditionedRange ? playbackWindow(score, auditionedRange)
    : comparisonOpen ? comparison.bounds : playbackWindow(score, range ?? undefined);
  const activeNoteAudition: ProposalAudition | null = comparison.notes && comparison.noteTurnId && comparisonVariant && comparisonVariant !== 'source'
    ? { id: comparison.noteTurnId, variant: comparisonVariant === 'score' ? 'before' : 'after' } : null;
  const transportLoop = auditionedRange ? passageLoop : comparisonOpen && comparison.notes ? noteLoop : loop;
  const materialPlayback = useMaterialPlayback(setError);
  const { playing: materialPlaying } = materialPlayback;
  const voicePlaybackActive = playback.playing || proposalPlayback.playing || !!materialPlaying;
  const voicePlayback = useRef(voicePlaybackActive);
  useLayoutEffect(() => { voicePlayback.current = voicePlaybackActive; }, [voicePlaybackActive]);
  const comparisonPlaying = comparisonVariant === 'source' ? !!materialPlaying
    : comparisonVariant === 'proposal' ? proposalPlayback.playing : !!comparisonVariant && playback.playing;
  const transportLoading = playback.loading || (comparisonVariant === 'proposal' && proposalPlayback.loading);
  const clearComparison = useCallback(() => {
    comparisonRun.current?.unsubscribe?.();
    comparisonRun.current = null;
    setComparisonVariant(null);
  }, []);
  useEffect(() => {
    if (comparisonVariant && !comparisonPlaying && !transportLoading) clearComparison();
  }, [comparisonVariant, comparisonPlaying, transportLoading, clearComparison]);
  const stopComparisonForNewBounds = useEffectEvent(() => stopComparison());
  useEffect(() => {
    if (!comparisonOpen || !comparison.notes) return;
    const run = comparisonRun.current;
    if (run?.bounds.start === comparison.bounds.start && run.bounds.end === comparison.bounds.end) return;
    if (run) stopComparisonForNewBounds();
    playback.seek(playbackStart(comparison.bounds, playback.position()));
  }, [comparisonOpen, comparison.notes, comparison.bounds, playback.seek, playback.position]);
  useEffect(() => () => comparisonRun.current?.unsubscribe?.(), []);
  const currentPlaybackBar = useSyncExternalStore(scoreClock.subscribe,
    () => Math.min(barCount(score) - 1, Math.floor(scoreClock.position() / capacity)));

  useEffect(() => {
    if (menu !== 'track') return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !trackPicker.current?.contains(event.target)) setMenu(null);
    };
    window.addEventListener('pointerdown', dismiss);
    return () => window.removeEventListener('pointerdown', dismiss);
  }, [menu]);

  const outputChanged = useEffectEvent(() => {
    (activeAudition ? proposalPlayback : playback).outputChanged();
    materialPlayback.outputChanged();
  });
  useEffect(() => observeAudioOutputChanges(() => outputChanged()), []);
  useEffect(() => {
    let alive = true;
    async function start() {
      const launch = await readWaveLaunch();
      const { workspace, recentProjects, recovery, warning } = launch.kind === 'standalone'
        ? await readStartupProject(t) : { ...await readWelcomeState(), workspace: null };
      if (!alive) return;
      setWaveLaunch(launch);
      setRecentProjects(recentProjects);
      setRecovery(recovery);
      if (workspace) loadWorkspace(workspace, true);
      if (warning) setError(warning);
      setReady(true);
    }
    void start().catch(failure => {
      if (!alive) return;
      setError('读取本地项目失败：' + message(failure));
      setReady(true);
    });
    return () => { alive = false; };
  }, []);
  useEffect(() => () => { if (wavePreviewUrl.current) URL.revokeObjectURL(wavePreviewUrl.current); }, []);
  useLayoutEffect(() => { if (ready && editorOpen) persistence.update(project); }, [ready, editorOpen, project, persistence]);
  useEffect(() => {
    if (saveStatus.phase === 'error' && saveStatus.detail) setError(saveStatus.detail);
  }, [saveStatus.phase, saveStatus.detail]);
  useEffect(() => {
    if (!desktop) return;
    const subscription = getCurrentWindow().onCloseRequested(async event => {
      if (protectMidiTake.current) { event.preventDefault(); return; }
      if (microphone.busy()) {
        event.preventDefault();
        setError('请先停止录音并保存素材。');
        return;
      }
      if (!await persistence.flush()) { event.preventDefault(); setError('当前修改尚未保存，请重试保存后再关闭。'); }
    });
    return () => { void subscription.then(dispose => dispose()).catch(() => {}); };
  }, [persistence]);
  useEffect(() => {
    const flushBackground = () => { if (document.visibilityState === 'hidden') void persistence.flush(); };
    document.addEventListener('visibilitychange', flushBackground);
    return () => { document.removeEventListener('visibilitychange', flushBackground); persistence.cancelTimer(); };
  }, [persistence]);

  function finishScoreEdit(candidate: Score, order?: readonly (number | null)[]) {
    mixGesture.current = null;
    stopComparison();
    playback.stop();
    stopProposal();
    setPassageAudition(undefined);
    setMovingSection(false);
    if (order) exitNotePicking();
    else if (pickedNotes.length) setPickedNotes(previous => previous.filter(address => selectedNoteAt(candidate, address)));
    setError('');
  }

  function commit(candidate: Score, order?: readonly (number | null)[]) {
    if (!order && score === candidate) return;
    try {
      candidate = validateScore(candidate);
      finishScoreEdit(candidate, order);
      const barSeed = id();
      setHistory(previous => {
        if (!order && (previous.score === candidate || JSON.stringify(previous.score) === JSON.stringify(candidate))) return previous;
        return {
          ...previous,
          past: [...previous.past.slice(-39), { score: previous.score, barIds: previous.barIds, references: order ? previous.references : undefined }],
          score: candidate, future: [],
          barIds: barIdsAfterEdit(previous.barIds, barCount(candidate), barSeed, order),
          references: order ? remapReferences(previous.references, order) : previous.references,
          structureRevision: previous.structureRevision + (order || scoreGridChanged(previous.score, candidate) ? 1 : 0),
        };
      });
    } catch (failure) { setError(message(failure)); }
  }
  function applyCompletedProposal(turn: ChatTurn, requestedStructureRevision?: number): Promise<boolean> {
    if (projectTransition.current || saveDialog.current || midiSelection || protectMidiTake.current || pendingAcceptance.current) {
      return Promise.reject(new Error('当前操作结束后可采纳这份提案。'));
    }
    const token = id();
    const automatic = requestedStructureRevision !== undefined;
    return new Promise((resolve, reject) => {
      pendingAcceptance.current = { id: token, finish: result => {
        if (result.error) { reject(new Error(result.error)); return; }
        if (result.applied) finishScoreEdit(currentScore.current);
        resolve(result.applied);
      } };
      setHistory(previous => {
        try {
          if (automatic && previous.structureRevision !== requestedStructureRevision) throw new Error('等待回谱时乐谱结构已变化，请先审阅。');
          const candidate = acceptProposal(previous.score, turn);
          if (!candidate) return { ...previous, proposalAcceptance: { id: token, applied: false } };
          const application = { turnId: turn.id, automatic };
          return {
            ...previous, score: candidate, future: [],
            past: [...previous.past.slice(-39), { score: previous.score, barIds: previous.barIds, application }],
            barIds: barIdsAfterEdit(previous.barIds, barCount(candidate), token),
            structureRevision: previous.structureRevision + (scoreGridChanged(previous.score, candidate) ? 1 : 0),
            proposalAcceptance: { id: token, applied: true },
          };
        } catch (error) {
          return { ...previous, proposalAcceptance: { id: token, applied: false, error: message(error) } };
        }
      });
    });
  }
  function cancelPendingAcceptance() {
    const request = pendingAcceptance.current;
    pendingAcceptance.current = null;
    if (request) request.finish({ id: request.id, applied: false });
  }
  function edit(transform: () => Score) {
    try { commit(transform()); }
    catch (failure) { setError(message(failure)); }
  }
  function setInitialTempo(input: HTMLInputElement) {
    if (!validBpm(input.valueAsNumber)) {
      input.value = String(score.bpm);
      setError('速度应介于 30–300 BPM');
      return;
    }
    edit(() => changeTempo(score, 0, input.valueAsNumber));
  }
  function setProposalApplication(application: ProposalApplication | undefined, applied: boolean) {
    if (application) setConversation(previous => previous.map(turn => turn.id === application.turnId ? {
      ...turn, status: applied ? 'applied' : undefined, acceptedAutomatically: applied && application.automatic ? true : undefined,
    } : turn));
  }
  function undo(proposalId?: string) {
    if (pendingAcceptance.current) return;
    const entry = history.past.at(-1);
    if (proposalId && entry?.application?.turnId !== proposalId) return;
    setProposalApplication(entry?.application, false);
    mixGesture.current = null;
    stopComparison();
    playback.stop();
    stopProposal();
    setPassageAudition(undefined);
    setMovingSection(false);
    setHistory(previous => {
      const target = previous.past.at(-1);
      if (!target) return previous;
      return {
        ...previous,
        past: previous.past.slice(0, -1), score: target.score, barIds: target.barIds,
        future: [{ score: previous.score, barIds: previous.barIds, references: target.references ? previous.references : undefined,
          alignments: target.alignments ? previous.references.filter(reference => reference.manual) : undefined,
          application: target.application }, ...previous.future],
        references: restoreReferences(previous.references, target),
        structureRevision: previous.structureRevision + (target.references || scoreGridChanged(previous.score, target.score) ? 1 : 0),
      };
    });
  }
  function redo() {
    if (pendingAcceptance.current) return;
    setProposalApplication(history.future[0]?.application, true);
    mixGesture.current = null;
    stopComparison();
    playback.stop();
    stopProposal();
    setPassageAudition(undefined);
    setMovingSection(false);
    setHistory(previous => {
      const target = previous.future[0];
      if (!target) return previous;
      return {
        ...previous,
        past: [...previous.past, { score: previous.score, barIds: previous.barIds, references: target.references ? previous.references : undefined,
          alignments: target.alignments ? previous.references.filter(reference => reference.manual) : undefined,
          application: target.application }],
        score: target.score, barIds: target.barIds, future: previous.future.slice(1),
        references: restoreReferences(previous.references, target),
        structureRevision: previous.structureRevision + (target.references || scoreGridChanged(previous.score, target.score) ? 1 : 0),
      };
    });
  }
  function restoreReferences(previous: SourceReference[], entry: HistoryEntry) {
    const exists = (reference: SourceReference) => materials.some(material => material.id === reference.materialId);
    if (entry.alignments) return mergeSourceReferences(previous.filter(reference => !reference.manual), entry.alignments.filter(exists));
    return entry.references?.filter(exists) ?? previous;
  }
  function selectRange(anchor: Selection, end: Selection, trackIds?: string[]) {
    exitNotePicking();
    setNoteReviewFocus(null);
    rangeAnchor.current = anchor;
    const next = measureRange(score, anchor, end);
    if (trackIds) next.trackIds = trackIds;
    stopComparison();
    setPassageAudition(undefined);
    playback.stop();
    playback.seek(next.startBar * capacity);
    setSelectionRange(next);
    setSelection(end);
    if (track.id !== end.trackId) setInsertPitch(defaultPitch(getTrack(score, end.trackId)));
    setNoteEntry(false);
  }
  function focusSelection(next: Selection) {
    exitNotePicking();
    setNoteReviewFocus(null);
    if (passageAudition) { stopComparison(); setPassageAudition(undefined); }
    if (comparisonOpen) {
      stopComparison();
      playback.jump(next.bar * capacity + next.start);
    }
    if (range) playback.stop();
    rangeAnchor.current = next;
    setSelectionRange(null);
    setSelection(next);
  }
  function exitNotePicking() {
    if (pickingNotes) {
      if (comparisonOpen) stopComparison();
      setPickingNotes(false);
      setPickedNotes([]);
      setNoteReviewFocus(null);
    }
  }
  function enterNotePicking() {
    if (range) { playback.stop(); stopComparison(); }
    rangeAnchor.current = null;
    setSelectionRange(null);
    setDraggedDuration(null);
    setNoteEntry(false);
    setPickingNotes(true);
    setRightOpen(true);
  }
  function pickNoteHeads(heads: NoteAddress[], action: 'replace' | 'add' | 'toggle') {
    if (!pickingNotes) enterNotePicking();
    if (comparisonOpen) stopComparison();
    setNoteReviewFocus(null);
    if (heads.length) {
      const { trackId, bar, start, voice } = heads[0];
      setSelection({ trackId, bar, start, voice });
    }
    setPickedNotes(previous => {
      const next = new Map((action === 'replace' ? [] : previous).map(address => [noteAddressKey(address), address]));
      for (const head of heads) {
        const key = noteAddressKey(head);
        if (action === 'toggle' && next.has(key)) next.delete(key);
        else next.set(key, head);
      }
      return [...next.values()].sort((a, b) => a.bar - b.bar || a.start - b.start || a.trackId.localeCompare(b.trackId)
        || a.voice - b.voice || a.pitch - b.pitch);
    });
  }
  function select(next: Selection, extend = false) {
    if (extend) { selectRange(rangeAnchor.current ?? current, next); return; }
    focusSelection(next);
    const event = eventAt(score, next);
    if (event?.pitches[0] !== undefined) setInsertPitch(event.pitches[0]);
    else if (track.id !== next.trackId) setInsertPitch(defaultPitch(getTrack(score, next.trackId)));
  }
  function selectBar(bar: number, extend = false) {
    const next = Math.max(0, Math.min(barCount(score) - 1, bar));
    select({ ...current, bar: next, start: 0 }, extend);
    if (!extend && (!playback.playing || range)) playback.seek(next * capacity);
  }
  function openScoreLocation(location: Selection) {
    const position = location.bar * capacity + location.start;
    stopProposal();
    stopMaterial();
    playback.stop();
    select(location);
    playback.seek(position);
    if (position === 0) scoreScroll.current?.scrollTo({ top: 0, left: 0 });
    setNoteEntry(false);
    switchMode('edit');
  }
  function sound(pitches: number[], item = track, velocities?: number[]) {
    if (audibleTracks.has(item.id) && !playback.playing && !playback.loading && !activeAudition) {
      void audition(item, pitches, velocities, master).catch(failure => setError(message(failure)));
    }
  }
  function editEvent(location: Selection, duration: number, pitches: number[]) {
    try {
      const changed = writeEvent(score, location, duration, pitches);
      commit(changed);
      focusSelection(location);
      if (pitches.length) sound(pitches, getTrack(score, location.trackId), pitches.map(pitch => attackVelocity(changed, location, pitch)));
    } catch (failure) { setError(message(failure)); }
  }
  function moveNote(source: Selection, destination: Selection, pitches: number[]) {
    try {
      const changed = moveEvent(score, source, destination, pitches);
      const moved = eventAt(changed, destination)!;
      commit(changed);
      focusSelection(destination);
      setInsertPitch(moved.pitches[0]);
      sound(moved.pitches, getTrack(score, destination.trackId), moved.velocities ?? undefined);
    } catch (failure) { setError(message(failure)); }
  }
  function insertOnStaff(location: Selection, duration: number, pitch: number, replace = false) {
    try {
      const changed = (replace ? replacePitchAt : insertPitchAt)(score, location, duration, pitch);
      const entered = eventAt(changed, location)!;
      commit(changed);
      focusSelection(location);
      setInsertPitch(pitch);
      setInsertDuration(duration);
      sound(entered.pitches, getTrack(score, location.trackId), entered.pitches.map(pitch => attackVelocity(changed, location, pitch)));
    } catch (failure) { setError(message(failure)); }
  }
  function chooseDuration(ticks: number) {
    setInsertDuration(ticks);
    if (note) editEvent(current, ticks, note.pitches);
    else if (active?.rest) setNoteEntry(true);
  }
  function toggleNoteEntry() {
    exitNotePicking();
    if (!noteEntry && range) focusSelection(current);
    if (!noteEntry && active) setInsertDuration(active.duration);
    setNoteEntry(!noteEntry);
    setError('');
  }
  function chooseToolbarDuration(ticks: number) {
    if (noteEntry || !note || range) {
      if (range) focusSelection(current);
      setInsertDuration(ticks);
      setNoteEntry(true);
    } else {
      chooseDuration(ticks);
    }
  }
  function choosePitch(pitch: number) {
    if (active?.rest) {
      insertOnStaff(current, noteEntry ? insertDuration : active.duration, pitch, true);
      return;
    }
    setInsertPitch(pitch);
    if (note) editEvent(current, note.duration, [pitch, ...note.pitches.slice(1).filter(other => other !== pitch)]);
  }
  function transpose(amount: number) {
    if (range) { edit(() => transposeMeasureRange(score, range, amount)); return; }
    if (track.instrument === 'drums') return;
    if (active?.rest) { choosePitch(insertPitch + amount); return; }
    if (note) editEvent(current, note.duration, note.pitches.map(pitch => pitch + amount));
  }
  function addNote() {
    let destination = current;
    let available = active;
    if (note) {
      for (let bar = current.bar; bar < barCount(score); bar++) {
        const gap = slots(track.measures[bar], capacity, voice).find(slot => slot.rest && (bar !== current.bar || slot.start > current.start)
          && slot.start + insertDuration <= (track.measures[bar].find(event => noteVoice(event) === voice && event.start > slot.start)?.start ?? capacity));
        if (gap) { destination = { ...current, bar, start: gap.start }; available = gap; break; }
      }
      if (!available?.rest) { setError('当前小节之后没有空闲时值，可以添加小节或缩短音符。'); return; }
    }
    const pitch = pitchAllowed(track.instrument, insertPitch) ? insertPitch : defaultPitch(track);
    insertOnStaff(destination, insertDuration, pitch, true);
  }
  function removeNote() {
    if (range) { commit(clearMeasureRange(score, range)); return; }
    if (note) editEvent(current, note.duration, []);
  }
  function copyPassage() {
    setMeasureClipboard(copyMeasureRange(score, range ?? measureRange(score, current, current)));
    setError('');
  }
  function selectPassage(next: MeasureRange) {
    const trackId = next.trackIds.includes(track.id) ? track.id : next.trackIds[0];
    const location = { trackId, bar: next.startBar, start: 0 };
    stopComparison();
    setNoteEntry(false);
    setSelection(location);
    if (trackId !== track.id) setInsertPitch(defaultPitch(getTrack(score, trackId)));
    setSelectionRange(next);
    rangeAnchor.current = location;
    playback.seek(location.bar * capacity);
  }
  function pastePassage() {
    if (!measureClipboard) return;
    try {
      const trackId = mode === 'arrange' ? range?.trackIds[0] ?? current.trackId : current.trackId;
      const first = score.tracks.findIndex(item => item.id === trackId);
      const targets = mode === 'arrange' ? score.tracks.slice(first, first + measureClipboard.tracks.length).map(item => item.id) : undefined;
      const pasted = pasteMeasureRange(score, measureClipboard, { ...current, trackId, bar: range?.startBar ?? current.bar }, targets);
      commit(pasted.score);
      selectPassage(pasted.range);
    } catch (failure) { setError(message(failure)); }
  }
  function repeatPassage() {
    if (range?.trackIds.length !== score.tracks.length) return;
    try {
      const repeated = repeatSection(score, range);
      commit(repeated.score, repeated.order);
      selectPassage(repeated.range);
    } catch (failure) { setError(message(failure)); }
  }
  function movePassage(bar: number) {
    if (!range) return;
    try {
      const moved = range.trackIds.length === score.tracks.length ? moveSection(score, range, bar) : moveMeasureRange(score, range, bar);
      if (moved.score !== score) commit(moved.score, moved.order);
      setMovingSection(false);
      setError('');
      selectPassage(moved.range);
    } catch (failure) { setError(message(failure)); }
  }
  function selectArrangement(bar: number, row: number | undefined, extend: boolean) {
    if (movingSection) { movePassage(bar); return; }
    const end = { trackId: row === undefined ? track.id : score.tracks[row].id, bar, start: 0 };
    const anchor = extend ? rangeAnchor.current ?? current : end;
    const anchorRow = score.tracks.indexOf(getTrack(score, anchor.trackId));
    const lanes = row === undefined ? score.tracks : score.tracks.slice(Math.min(row, anchorRow), Math.max(row, anchorRow) + 1);
    selectRange(anchor, end, lanes.map(item => item.id));
  }
  function switchMode(next: EditorMode) {
    setMode(next);
    setMovingSection(false);
    if (next !== 'edit') { setNoteEntry(false); exitNotePicking(); }
  }
  function toggleRest() {
    if (range || !active) return;
    setNoteEntry(false);
    if (active.rest) insertOnStaff(current, active.duration, displayedPitch, true);
    else removeNote();
  }
  function changeBar(insert: boolean) {
    try {
      const index = insert ? current.bar + 1 : current.bar;
      const next = changeBars(score, index, insert);
      const order: (number | null)[] = track.measures.map((_, bar) => bar);
      if (insert) order.splice(index, 0, null);
      else order.splice(index, 1);
      commit(next, order);
      setSelectionRange(null);
      rangeAnchor.current = null;
      setSelection({ trackId: track.id, bar: Math.min(index, barCount(next) - 1), start: 0 });
    } catch (failure) { setError(message(failure)); }
  }
  function addTrack(instrument: Instrument) {
    const keyboard = isKeyboardInstrument(instrument);
    const count = keyboard ? 2 : 1;
    if (score.tracks.length + count > MAX_TRACKS) return;
    const next = keyboard ? newPianoTracks(barCount(score), t, instrument)
      : [newTrack(instrument, barCount(score), t(instrumentSettings[instrument].name))];
    commit({ ...score, tracks: [...score.tracks, ...next] });
    setSelection({ trackId: next[0].id, bar: current.bar, start: 0 });
    setInsertPitch(defaultPitch(next[0]));
    setMenu(null);
  }
  function addOtherPianoHand(splitAtMiddleC = false) {
    try {
      const next = addPianoHand(score, track.id, splitAtMiddleC, t);
      commit(next);
      setInsertPitch(eventAt(next, current)?.pitches[0] ?? defaultPitch(getTrack(next, track.id)));
      setMenu(null);
    } catch (failure) { setError(message(failure)); }
  }
  function deleteTrack() {
    if (score.tracks.length <= 1) return;
    try {
      const otherHand = visibleTracks.find(item => item.id !== track.id);
      const next = removeTrack(score, track.id);
      commit(next);
      setSelection(otherHand ? { trackId: otherHand.id, bar: current.bar, start: 0 } : initialSelection(next));
      setInsertPitch(defaultPitch(otherHand ?? next.tracks[0]));
    } catch (failure) { setError(message(failure)); }
  }
  const finishMixControl = useCallback(() => { mixGesture.current = null; }, []);
  const updateMixer = useCallback((key: string | null, apply: (current: Score) => Score) => {
    const continuing = key !== null && mixGesture.current === key;
    mixGesture.current = key;
    setHistory(previous => {
      const next = apply(previous.score);
      if (next === previous.score) return previous;
      const past = continuing ? previous.past : [...previous.past.slice(-39), { score: previous.score, barIds: previous.barIds }];
      return { ...previous, past, score: next, future: [] };
    });
  }, []);
  const changeMix = useCallback((trackId: string, change: MixerChange) => {
    const field = change.volume !== undefined ? 'volume' : change.pan !== undefined ? 'pan' : null;
    updateMixer(field ? `${trackId}:${field}` : null, current => {
      const track = current.tracks.find(item => item.id === trackId);
      if (!track) return current;
      const next = { ...track, ...change };
      if ((next.volume ?? 100) === (track.volume ?? 100) && (next.pan ?? 0) === (track.pan ?? 0)
        && !!next.solo === !!track.solo && next.muted === track.muted) return current;
      return { ...current, tracks: current.tracks.map(item => item === track ? next : item) };
    });
  }, [updateMixer]);
  const changeMaster = useCallback((value: number) => {
    if (!isMasterVolume(value)) return;
    updateMixer('master', current => masterVolume(current) === value ? current : { ...current, masterVolume: value });
  }, [updateMixer]);
  const changeRoom = useCallback((value: number) => {
    updateMixer('room', current => roomLevel(current) === value ? current : { ...current, room: value });
  }, [updateMixer]);
  function playScore() {
    if (comparisonRun.current) { stopComparison(); return; }
    if (playback.playing || playback.loading) { playback.stop(); return; }
    if (auditionedPassage && passageAudition) {
      auditionPassage(auditionedPassage, auditionedPassage.versions.find(version => version.id === passageAudition.versionId));
      return;
    }
    if (comparisonOpen) { playComparison('score'); return; }
    stopProposal();
    stopMaterial();
    setError('');
    void playback.play(score, { loop, metronome, span: range ?? undefined });
  }
  function stopMaterial() {
    if (comparisonRun.current?.variant === 'source') clearComparison();
    materialPlayback.stop();
  }
  function stopProposal() {
    if (comparisonRun.current?.variant === 'proposal') clearComparison();
    proposalPlayback.stop(true);
    setAuditionedProposal(null);
  }
  function playProposal(audition: ProposalAudition, version: Score, span?: BarSpan) {
    stopComparison();
    setPassageAudition(undefined);
    playback.stop();
    stopMaterial();
    proposalPlayback.stop();
    proposalPlayback.seek(playbackWindow(version, span).start);
    setAuditionedProposal(audition);
    setError('');
    void proposalPlayback.play(version, { span });
  }
  function openTranspose() {
    setMenu(null);
    setError('');
    setTransposeOpen(true);
  }
  function closeTranspose() {
    if (auditionedProposal?.id === transposeAuditionId) stopProposal();
    setTransposeOpen(false);
  }
  function resetTransport() {
    stopComparison();
    playback.stop();
    stopProposal();
    if (comparisonOpen) stopMaterial();
    playback.seek(transportWindow.start);
  }
  function playMaterial(material: Material) {
    stopComparison();
    setPassageAudition(undefined);
    playback.stop();
    stopProposal();
    materialPlayback.play(material);
  }
  function comparisonPosition(run = comparisonRun.current) {
    if (run?.variant === 'source' && run.alignment) {
      const seconds = materialPlayback.clipPosition();
      if (seconds !== undefined) return run.alignment.tickAt(seconds);
    }
    if (run?.variant === 'proposal') return proposalPlayback.livePosition() / run.proposalScale;
    return playback.livePosition();
  }
  function stopComparison() {
    const run = comparisonRun.current;
    if (!run) return;
    const tick = comparisonPosition(run);
    clearComparison();
    if (run.variant === 'source') stopMaterial();
    else if (run.variant === 'proposal') stopProposal();
    else playback.stop();
    playback.seek(tick);
  }
  function toggleComparison() {
    if (passageAudition) { stopComparison(); setPassageAudition(undefined); }
    if (comparisonOpen) {
      stopComparison();
      materialPlayback.clearDecoded();
      setComparisonReference(undefined);
      setNoteReviewFocus(null);
    }
    else {
      playback.stop();
      stopProposal();
      stopMaterial();
      playback.seek(range || comparison.notes ? comparison.bounds.start : current.bar * capacity + current.start);
    }
    setComparisonOpen(!comparisonOpen);
  }
  function openNoteReference(materialId: string) {
    if (comparisonOpen && comparisonReference?.materialId === materialId && !noteReviewFocus) return;
    stopComparison();
    setPassageAudition(undefined);
    playback.stop();
    stopProposal();
    stopMaterial();
    setNoteReviewFocus(null);
    playback.seek(notePlaybackWindow(score, selectedNotes)?.start ?? current.bar * capacity);
    setComparisonReference({ materialId, key: id() });
    setComparisonOpen(true);
  }
  function focusNoteReview(turn: ChatTurn, editIds?: number[]): NoteReviewFocus {
    const scope = turn.noteProposal!.scope.notes;
    const activeKeys = new Set(selectedNotes.map(noteAddressKey));
    const useCurrentNotes = scope.some(address => activeKeys.has(noteAddressKey(address)));
    return { turnId: turn.id, editIds, useCurrentNotes };
  }
  function playNoteReview(variant: ProposalAudition['variant'], turn: ChatTurn, editIds?: number[]) {
    const focus = focusNoteReview(turn, editIds);
    const passage = noteReviewPassage(score, turn, focus.useCurrentNotes ? selectedNotes : undefined, editIds);
    if (variant === 'after' && !passage.proposal) throw new Error(passage.error ?? '此段暂无可试听的提案');
    const referenceId = turn.noteProposal?.scope.referenceMaterialId;
    if (referenceId && (!comparisonOpen || comparisonReference?.materialId !== referenceId)) {
      setComparisonReference({ materialId: referenceId, key: id() });
    }
    setNoteReviewFocus(focus);
    setComparisonOpen(true);
    playComparison(variant === 'before' ? 'score' : 'proposal', undefined, passage, comparison.noteTurnId === turn.id);
  }
  function changeNoteReviewSelection(turn: ChatTurn, editIds?: number[]) {
    if (!comparisonOpen || comparison.noteTurnId !== turn.id) return;
    stopComparison();
    setNoteReviewFocus(focusNoteReview(turn, editIds));
  }
  function seekComparison(tick: number) {
    const run = comparisonRun.current;
    if (auditionedRange || comparisonOpen && comparison.notes) tick = Math.max(transportWindow.start, Math.min(transportWindow.end - 1, tick));
    if (run?.variant === 'source' && run.alignment) {
      materialPlayback.seekClip(run.alignment.secondsAt(tick));
      playback.seek(tick);
    } else if (run?.variant === 'proposal') {
      proposalPlayback.jump(tick * run.proposalScale);
      playback.seek(tick);
    } else {
      stopProposal();
      stopMaterial();
      playback.jump(tick);
    }
  }
  function playComparison(variant: ComparisonVariant, source?: ComparisonSource, passage = comparison, toggle = true) {
    if (toggle && comparisonRun.current?.variant === variant) { stopComparison(); return; }
    if (!passage.versionComparison) setPassageAudition(undefined);
    try {
      const proposal = variant === 'proposal' && passage.proposal;
      if (variant === 'proposal' && !proposal) return;
      const version = proposal ? proposal.version : score;
      const alignment = source && sourceAlignment(score, source.reference);
      if (variant === 'source' && !alignment) return;
      const { bounds } = passage;
      const from = playbackStart(bounds, comparisonPosition());
      const loopPlayback = passage.versionComparison ? passageLoop : passage.notes ? noteLoop : loop;
      stopComparison();
      playback.stop();
      stopProposal();
      stopMaterial();
      playback.seek(from);
      setError('');

      const run: ComparisonRun = { variant, bounds, alignment, proposalScale: barTicks(version.meter) / capacity };
      comparisonRun.current = run;
      setComparisonVariant(variant);
      const scopedPlayback = passage.notes || passage.versionComparison;
      const options = { span: passage.span, window: scopedPlayback ? bounds : undefined, loop: loopPlayback, reuseOutput: scopedPlayback };
      if (variant === 'source' && source && alignment) {
        materialPlayback.playClip(source.material, {
          start: alignment.secondsAt(bounds.start), end: alignment.secondsAt(bounds.end), from: alignment.secondsAt(from),
          loop: loopPlayback, precise: passage.notes,
          onPosition: seconds => { if (comparisonRun.current === run) playback.seek(alignment.tickAt(seconds)); },
        });
      } else if (proposal) {
        run.unsubscribe = proposalPlayback.subscribe(() => playback.seek(proposalPlayback.position() / run.proposalScale));
        proposalPlayback.seek(from * run.proposalScale);
        setAuditionedProposal({ id: proposal.id, variant: 'after' });
        void proposalPlayback.play(version, options);
      } else {
        void playback.play(score, { ...options, metronome });
      }
    } catch (failure) { setError(message(failure)); }
  }
  function beginPassageTrial(group?: PassageGroup, version?: PassageVersion) {
    const scope = group?.scope ?? passageScope(score, history.barIds, range ?? measureRange(score, current, current));
    if (!resolvePassage(score, history.barIds, scope)) return;
    const passageId = passageScopeKey(scope);
    const saved = group ?? passages.find(item => item.id === passageId);
    const trial = { scope, initialVersionId: version?.id ?? saved?.workingId };
    latestPassageTrials.current.set(passageId, trial);
    setPassageTrial(trial);
    setPassageSelection({ passageId, versionId: version?.id });
    if (version && saved?.workingId !== version.id) {
      setPassages(previous => previous.map(item => item.id === passageId ? { ...item, workingId: version.id } : item));
    }
  }
  function endPassageTrial() { setPassageTrial(undefined); }
  function returnToScore() {
    stopComparison();
    setPassageAudition(undefined);
  }
  function browsePassage(next: PassageSelection) {
    if (passageAudition && passageAudition.passageId !== next.passageId) returnToScore();
    setPassageSelection(next);
  }
  function savePassageVersion(trial: PassageTrial, before: PassageVersion, after: PassageVersion) {
    const advance = latestPassageTrials.current.get(passageScopeKey(trial.scope)) === trial;
    setPassages(previous => storePassageVersion(previous, trial.scope, before, after, advance));
  }
  function auditionPassage(group: PassageGroup, version?: PassageVersion) {
    try {
      const range = resolvePassage(score, history.barIds, group.scope);
      if (!range) throw new Error('候选版本对应的乐段已变化。');
      const bounds = playbackWindow(score, range);
      const next = { passageId: group.id, versionId: version?.id ?? '' };
      const corresponding = passageAudition?.passageId === group.id;
      const sameVersion = corresponding && passageAudition.versionId === next.versionId;
      if (sameVersion && comparisonRun.current) { stopComparison(); return; }
      const versionScore = version && replacePassage(score, range, version, true);
      const preview = versionScore ? { score: versionScore, changes: passageNoteChanges(score, versionScore, range) } : undefined;
      if (mode === 'arrange') switchMode('edit');
      if (!corresponding && !visibleTracks.some(item => range.trackIds.includes(item.id))) {
        setSelection({ trackId: range.trackIds[0], bar: range.startBar, start: 0 });
      }
      setPassageSelection(next);
      setPassageAudition({ ...next, preview });
      setComparisonOpen(false);
      setNoteReviewFocus(null);
      playComparison(version ? 'proposal' : 'score', undefined, {
        span: range, bounds, notes: false, versionComparison: true,
        proposal: versionScore && version ? { id: `passage:${version.id}`, version: versionScore } : undefined,
      }, false);
    } catch (failure) { setError(message(failure)); }
  }
  function applyPassageVersion(group: PassageGroup, version: PassageVersion) {
    try {
      const range = resolvePassage(score, history.barIds, group.scope);
      if (!range) throw new Error('候选版本对应的乐段已变化。');
      const candidate = replacePassage(score, range, version);
      commit(candidate);
      latestPassageTrials.current.delete(group.id);
      if (trialScope && passageScopeKey(trialScope) === group.id) {
        const trial = { scope: group.scope };
        latestPassageTrials.current.set(group.id, trial);
        setPassageTrial(trial);
      }
      setPassages(previous => previous.map(item => item.id === group.id ? { ...item, workingId: undefined } : item));
      setPassageSelection({ passageId: group.id, versionId: version.id });
    } catch (failure) { setError(message(failure)); }
  }
  function saveAlignment(reference: SourceReference) {
    stopComparison();
    setHistory(previous => ({
      ...previous, future: [],
      past: [...previous.past.slice(-39), { score: previous.score, barIds: previous.barIds, alignments: previous.references.filter(item => item.manual) }],
      references: mergeSourceReferences(previous.references, [reference]),
    }));
  }
  async function playWaveReference() {
    if (materialPlaying === wavePreviewId) { stopMaterial(); return; }
    if (wavePreviewPending.current) return;
    stopComparison();
    wavePreviewPending.current = true;
    setWavePreviewLoading(true);
    try {
      wavePreviewUrl.current ??= await loadWaveReference();
      if (comparisonRun.current) return;
      playback.stop();
      stopProposal();
      materialPlayback.play({ id: wavePreviewId, dataUrl: wavePreviewUrl.current });
    } catch (failure) { setError('无法读取 Wave 参考混音：' + message(failure)); }
    finally {
      wavePreviewPending.current = false;
      setWavePreviewLoading(false);
    }
  }
  async function ingest(files: File[], mixedSource = false) {
    try {
      const available = 20 - materials.length;
      if (available <= 0) throw new Error('项目素材已满，请先移除一条素材。');
      const imported = await Promise.all(files.slice(0, available).map(async file => {
        const material = await readMaterial(file);
        return mixedSource ? { ...material, mixedSource: true as const } : material;
      }));
      setMaterials(previous => [...previous, ...imported].slice(0, 20));
      setAttached(previous => [...previous, ...imported.map(material => material.id)]);
      setError('');
      return imported;
    } catch (failure) { setError(message(failure)); return []; }
  }
  async function recordClip(kind: CaptureKind, receive: (file: File) => Promise<void>) {
    if (projectTransition.current || microphone.busy()) return;
    stopComparison();
    playback.stop();
    stopProposal();
    stopMaterial();
    const time = new Date().toLocaleTimeString(language, { hourCycle: 'h23' }).replaceAll(':', '-');
    const name = t(kind === 'continuous' ? '语音片段 {time}' : kind === 'mixed' ? '共创原录音 {time}'
      : kind === 'melody' ? '哼唱 {time}' : '录音 {time}', { time });
    setError('');
    try {
      await microphone.record(kind, name, receive, () => voicePlayback.current);
    } catch (failure) {
      const detail = message(failure);
      const denied = failure instanceof DOMException && failure.name === 'NotAllowedError';
      setError(denied ? '请允许 Rhythm 使用麦克风。' : detail);
    }
  }
  function addComposerRecording(transcript: string, melodyIds: string[]) {
    if (!transcript && !melodyIds.length) return;
    const draftId = id();
    setComposerRecording(previous => ({ id: draftId, transcript, melodyIds: [...(previous?.melodyIds ?? []), ...melodyIds] }));
  }
  function toggleRecord(kind: CaptureKind) {
    if (microphone.busy()) { microphone.stop(kind); return; }
    if (materials.length >= 20) { setError('项目素材已满，请先移除一条素材。'); return; }
    void recordClip(kind, async file => {
      const [material] = await ingest([file], kind === 'mixed');
      if (!material) return;
      if (kind === 'melody') addComposerRecording('', [material.id]);
    });
  }
  function toggleContinuousVoice(receive: (material: Material) => void) {
    if (microphone.busy()) { microphone.stop('continuous'); return; }
    if (projectTransition.current) return;
    const voiceSession = id();
    void prepareVoiceClassifier(voiceSession).catch(() => {});
    void recordClip('continuous', async file => {
      const material = { ...await readMaterial(file), mixedSource: true as const };
      const qualified = await qualifyVoicePhrase(voiceSession, material).catch(() => null);
      if (qualified !== false) receive(material);
    }).finally(() => { void releaseVoiceClassifier(voiceSession).catch(() => {}); });
  }
  function saveRecordingResults(results: FinishedRecording[], addToDraft = false, originals: Material[] = []) {
    const sourceIds = new Set(results.map(result => result.materialId));
    const byId = new Map(latestMaterials.current.map(material => [material.id, material]));
    const melodyIds = new Set<string>();
    const saved: Material[] = [];
    let omitted = false;
    for (const material of originals) {
      if (byId.has(material.id)) continue;
      if (byId.size >= 20) { omitted = true; continue; }
      byId.set(material.id, material);
      saved.push(material);
    }
    for (const result of results) {
      if (!byId.has(result.materialId)) continue;
      for (const { startMs, endMs, ...clip } of result.clips) {
        const clipId = `${result.materialId}:melody:${startMs}-${endMs}`;
        if (!byId.has(clipId)) {
          if (byId.size >= 20) { omitted = true; continue; }
          const material: Material = { ...clip, id: clipId, mime: 'audio/wav',
            name: t('哼唱 {start}–{end} 秒', { start: (startMs / 1000).toFixed(2), end: (endMs / 1000).toFixed(2) }),
            recordingSource: { materialId: result.materialId, startMs, endMs } };
          byId.set(clipId, material);
          saved.push(material);
        }
        melodyIds.add(clipId);
      }
    }
    if (saved.length) {
      setMaterials(previous => {
        const existing = new Set(previous.map(material => material.id));
        const additions = saved.filter(material => {
          if (existing.has(material.id) || (material.recordingSource && !existing.has(material.recordingSource.materialId))) return false;
          existing.add(material.id);
          return true;
        });
        return [...previous, ...additions].slice(0, 20);
      });
    }
    setAttached(previous => [...new Set([...previous.filter(id => !sourceIds.has(id)), ...(addToDraft ? melodyIds : [])])]);
    if (addToDraft) addComposerRecording(results.map(result => result.transcript).filter(Boolean).join('\n'), [...melodyIds]);
    const warning = omitted ? (originals.length ? '素材已满，部分语音录音或哼唱未能保存。' : '素材已满，部分哼唱片段仍保留在原录音中。')
      : results.find(result => result.warning)?.warning;
    if (warning) setError(warning);
  }
  async function extractLocally(material: Material) {
    if (localExtraction.current || projectTransition.current || microphone.busy()) return;
    const request = Symbol();
    localExtraction.current = request;
    setExtractingRecording(material.id);
    setAttached(previous => previous.filter(id => id !== material.id));
    try {
      const result = await extractRecording(material, language);
      if (localExtraction.current === request && !projectTransition.current && latestMaterials.current.some(item => item.id === material.id)) {
        saveRecordingResults([result], true);
      }
    } catch (failure) {
      if (localExtraction.current === request) setError(message(failure));
    } finally {
      if (localExtraction.current === request) {
        localExtraction.current = null;
        setExtractingRecording(null);
      }
    }
  }
  function toggleAttachment(id: string) {
    setAttached(previous => previous.includes(id) ? previous.filter(item => item !== id) : [...previous, id]);
  }
  function removeMaterial(id: string) {
    if (materialPlaying === id) stopMaterial();
    setMaterials(previous => previous.filter(item => item.id !== id));
    setAttached(previous => previous.filter(item => item !== id));
    setSourceReferences(previous => previous.filter(reference => reference.materialId !== id));
  }
  function loadWorkspace(workspace: ProjectWorkspace, starting = false) {
    const { project } = workspace;
    const seed = id();
    cancelPendingAcceptance();
    persistence.reset(waveLaunch.kind !== 'standalone' && workspace.file ? { ...workspace, file: null, dirty: true } : workspace);
    if (!starting) { stopComparison(); playback.stop(true); stopProposal(); stopMaterial(); }
    materialPlayback.clearDecoded();
    setComparisonReference(undefined);
    setNoteReviewFocus(null);
    setPassages(project.passages ?? []);
    latestPassageTrials.current.clear();
    setPassageTrial(undefined);
    setPassageSelection(undefined);
    setPassageAudition(undefined);
    setTransposeOpen(false);
    setHistory(previous => ({
      past: [], score: project.score, future: [], references: project.sourceReferences ?? [],
      barIds: project.barIds ?? barIdsAfterEdit([], barCount(project.score), seed),
      structureRevision: previous.structureRevision + 1,
    }));
    setMaterials(project.materials);
    latestMaterials.current = project.materials;
    setWaveManifest(null);
    setMixInspection(null);
    setConversation(project.conversation ?? []);
    setCodexSession(project.codexSession ?? newCodexSession());
    setAttached([]);
    localExtraction.current = null;
    setExtractingRecording(null);
    setComposerRecording(null);
    setSelection(initialSelection(project.score));
    setSelectionRange(null);
    exitNotePicking();
    setMeasureClipboard(null);
    rangeAnchor.current = null;
    setDraggedDuration(null);
    setInsertPitch(defaultPitch(project.score.tracks[0]));
    setInsertDuration(480);
    setNoteEntry(false);
    setMode('edit');
    setMovingSection(false);
    setComparisonOpen(false);
    setEditorOpen(true);
    if (!starting) setProjectEpoch(previous => previous + 1);
    setError(workspace.notice ?? '');
  }
  async function saveProject(asNew = false): Promise<boolean> {
    if (!ready || !editorOpen || saveDialog.current) return false;
    let ownsDialog = false;
    try {
      if (!desktop) return await saveFile(title, 'rhythm', 'application/json', encodeProject(project));
      if (!asNew && persistence.location) {
        await persistence.flush();
        if (!persistence.dirty) return true;
        if (persistence.location) return false;
      }
      if (saveDialog.current) return false;
      saveDialog.current = true;
      ownsDialog = true;
      const path = await chooseProjectSavePath(title, persistence.location, t);
      if (!path || !await persistence.saveTo(path)) return false;
      await persistence.flush();
      return !persistence.dirty;
    } catch (failure) { setError('保存失败：' + message(failure)); return false; }
    finally { if (ownsDialog) saveDialog.current = false; }
  }
  async function loadRecoveredDraft() {
    const result = await recoverProjectDraft();
    if (!result.workspace) { setError('没有可恢复的本机草稿'); return; }
    loadWorkspace(result.workspace);
    if (result.warning) setError(result.warning);
  }
  async function canSwitchProject(targetPath?: string) {
    if (!ready) return false;
    if (!editorOpen) {
      if (!recovery?.dirty || (targetPath && recovery.file?.path === targetPath)) return true;
      if (!desktop) return window.confirm(t('有一份尚未保存到文件的草稿。继续切换并放弃这份草稿？'));
      const choice = await dialogMessage(t('有尚未保存到项目文件的草稿。可以先恢复草稿继续保存，或放弃草稿后切换。'), {
        title: t('本机草稿'), buttons: { yes: t('恢复草稿'), no: t('放弃草稿'), cancel: t('取消') }, kind: 'warning',
      });
      if (choice === t('恢复草稿') || choice === 'Yes') { await loadRecoveredDraft(); return false; }
      return choice === t('放弃草稿') || choice === 'No';
    }
    if (microphone.busy()) { setError('请先停止录音并保存素材。'); return false; }
    if (!await persistence.flush()) { setError('当前修改尚未保存，请先保存项目。'); return false; }
    if (!persistence.dirty) return true;
    if (!desktop) return window.confirm(t('当前草稿尚未存为项目文件。确定切换到其他项目吗？'));
    const choice = await dialogMessage(t('当前修改尚未保存到项目文件。切换前是否保存？'), {
      title: t('保存乐谱'), buttons: { yes: t('保存'), no: t('不保存'), cancel: t('取消') }, kind: 'warning',
    });
    if (choice === t('保存') || choice === 'Yes') return saveProject(persistence.location !== null);
    return choice === t('不保存') || choice === 'No';
  }
  const transitionProject = useCallback(async (action: () => Promise<void>) => {
    if (!ready || projectTransition.current || saveDialog.current) return;
    projectTransition.current = true;
    setChangingProject(true);
    try { await action(); }
    catch (failure) { setError('无法操作项目：' + message(failure)); }
    finally { projectTransition.current = false; setChangingProject(false); }
  }, [ready]);
  function newProject() {
    return transitionProject(async () => {
      if (!await canSwitchProject()) return;
      const next = blankScore(t);
      if (waveLaunch.kind === 'task') next.title = waveLaunch.request.title.trim().slice(0, 200).replace(/[\uD800-\uDBFF]$/, '');
      loadWorkspace({ project: validateProject({ version: 1, score: next, materials: [] }), file: null, dirty: false });
    });
  }
  async function loadProjectPath(path: string) {
    if (!editorOpen) {
      const { workspace, warning } = await openRecentProject(path, recovery, t);
      if (!await canSwitchProject(workspace.file?.path ?? path)) return;
      loadWorkspace(workspace);
      if (warning) setError(warning);
      return;
    }
    const opened = await openProjectDocument(path, t);
    const previousRevision = persistence.location?.revision;
    if (!await canSwitchProject()) return;
    // If opening the current file flushed a newer revision, keep those edits.
    if (opened.file && persistence.location?.path === opened.file.path && persistence.location.revision !== previousRevision
      && persistence.location.revision !== opened.file.revision) return;
    loadWorkspace(opened);
  }
  function chooseOpenProject() {
    if (!desktop) { if (ready) projectInput.current?.click(); return; }
    return transitionProject(async () => {
      const path = await chooseProjectToOpen(t);
      if (path) await loadProjectPath(path);
    });
  }
  function openRecent(path: string) { return transitionProject(() => loadProjectPath(path)); }
  function removeRecent(path: string) {
    return transitionProject(async () => { setRecentProjects(await forgetRecentProject(path)); });
  }
  function closeProject() {
    return transitionProject(async () => {
      if (microphone.busy()) { setError('请先停止录音并保存素材。'); return; }
      if (!await persistence.flush()) { setError('当前修改尚未保存，请重试。'); return; }
      cancelPendingAcceptance();
      playback.stop(true);
      stopProposal();
      stopMaterial();
      setNoteEntry(false);
      setMenu(null);
      persistence.suspend();
      setEditorOpen(false);
      setWaveManifest(null);
      const welcome = await readWelcomeState();
      setRecentProjects(welcome.recentProjects);
      setRecovery(welcome.recovery);
      if (welcome.warning) setError(welcome.warning);
    });
  }
  async function openProject(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    await transitionProject(async () => {
      const opened = await readBrowserProjectFile(file, t);
      if (await canSwitchProject()) loadWorkspace(opened);
    });
  }
  async function exportScore(format: 'musicxml' | 'mid') {
    setMenu(null);
    try {
      const contents = format === 'musicxml' ? musicXml(score) : midiFile(score);
      await saveFile(score.title, format, format === 'musicxml' ? 'application/vnd.recordare.musicxml+xml' : 'audio/midi', contents);
    } catch (failure) { setError('导出失败：' + message(failure)); }
  }
  const scanMix = useCallback((complete?: (inspection: MixInspection) => void) => transitionProject(async () => {
    setCheckingMix(true);
    setError('');
    try {
      const levels = await inspectWavMix(score);
      const inspection = { score, levels };
      setMixInspection(inspection);
      complete?.(inspection);
    } catch (failure) { setError('检查混音失败：' + message(failure)); }
    finally { setCheckingMix(false); }
  }), [score, transitionProject]);
  const checkMix = useCallback(() => scanMix(), [scanMix]);
  function applySafeMaster(inspection: MixInspection, limitingPeak = inspection.levels.peak) {
    switchMode('listen');
    if (currentScore.current !== inspection.score) {
      setError('混音已更改，请重新检查削波。');
      return;
    }
    const current = masterVolume(inspection.score);
    if (limitingPeak <= 1 || current === 0) return;
    const volume = safeMasterVolume(current, limitingPeak);
    const adjusted = { ...inspection.score, masterVolume: volume };
    updateMixer(null, previous => previous === inspection.score ? adjusted : previous);
    setMixInspection({ score: adjusted, levels: { peak: inspection.levels.peak * volume / current, clippedSamples: 0 }, adjusted: true });
    setError('');
  }
  function lowerMixerPeak(livePeak: number) {
    const lower = (inspection: MixInspection) => applySafeMaster(inspection, Math.max(inspection.levels.peak, livePeak));
    if (mixInspection?.score === score) lower(mixInspection);
    else void scanMix(lower);
  }
  function chooseClippingAction(description: string) {
    return new Promise<ClippingChoice>(resolve => setClippingDialog({ description, resolve }));
  }
  function finishClippingChoice(choice: ClippingChoice) {
    clippingDialog?.resolve(choice);
    setClippingDialog(null);
  }
  function exportMix() {
    setMenu(null);
    return transitionProject(async () => {
      setMixExportProgress(0);
      setError('');
      try {
        await exportWavMix(score, async levels => {
          setMixInspection({ score, levels });
          if (!levels.clippedSamples) return true;
          const choice = await chooseClippingAction(t('WAV 峰值 {peak} dBFS，{count} 个采样会削波。', {
            peak: formatPeak(levels.peak), count: levels.clippedSamples.toLocaleString(language),
          }));
          if (choice === 'lower') applySafeMaster({ score, levels });
          return choice === 'export';
        }, setMixExportProgress);
      }
      catch (failure) { setError('导出失败：' + message(failure)); }
      finally { setMixExportProgress(null); }
    });
  }
  function sendToWave() {
    setMenu(null);
    if (!desktop || waveLaunch.kind === 'invalid') return;
    return transitionProject(async () => {
      setWaveExporting(true);
      setError('');
      try {
        const manifest = await exportWaveAudio(score, range, waveLaunch.kind === 'task', t,
          async ({ peak, tracks }) => {
            const choice = await chooseClippingAction(t('{tracks} 条分轨会削波，最高峰值 {peak} dBFS。', {
              peak: formatPeak(peak), tracks,
            }));
            if (choice === 'lower') {
              const levels = await inspectWavMix(score);
              applySafeMaster({ score, levels }, Math.max(levels.peak, peak));
            }
            return choice === 'export';
          });
        if (manifest) setWaveManifest(manifest);
      } catch (failure) { setError('Wave 分轨导出失败：' + message(failure)); }
      finally { setWaveExporting(false); }
    });
  }

  const handleShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented) return;
    if (clippingDialog || transposeOpen || midiSelection || (event.target instanceof Element && event.target.closest('dialog[open]'))) return;
    if (desktop && editorOpen && event.altKey && event.shiftKey && !event.metaKey && !event.ctrlKey
      && !event.isComposing && event.code === humKey) {
      event.preventDefault();
      if (!event.repeat && !humKeyHeld.current && !microphone.busy() && !projectTransition.current) {
        humKeyHeld.current = event.code;
        setRightOpen(true);
        toggleRecord('mixed');
      }
      return;
    }
    const editing = event.target instanceof HTMLElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName);
    if (event.metaKey || event.ctrlKey) {
      if (projectTransition.current && ['n', 'o', 's'].includes(event.key.toLowerCase())) { event.preventDefault(); return; }
      if (event.key.toLowerCase() === 'o') { event.preventDefault(); void chooseOpenProject(); return; }
      if (event.key.toLowerCase() === 'n') { event.preventDefault(); void newProject(); return; }
    }
    if (!editorOpen) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') { event.preventDefault(); void saveProject(event.shiftKey); return; }
    if (menu === 'track' && event.key === 'Escape') {
      event.preventDefault();
      setMenu(null);
      trackPickerButton.current?.focus();
      return;
    }
    if (menu === 'track' && event.target instanceof Node && trackPicker.current?.contains(event.target)) return;
    if (event.key === 'Escape' && passagePreview) { event.preventDefault(); returnToScore(); return; }
    if (event.key === 'Escape' && movingSection) { event.preventDefault(); setMovingSection(false); return; }
    if (event.key === 'Escape' && noteEntry) { event.preventDefault(); setNoteEntry(false); return; }
    if (event.key === 'Escape' && comparisonRun.current) { event.preventDefault(); stopComparison(); return; }
    if (event.key === 'Escape' && activeAudition) { event.preventDefault(); stopProposal(); return; }
    if (event.key === 'Escape' && pickingNotes) { event.preventDefault(); exitNotePicking(); return; }
    if (event.key === 'Escape' && range) { event.preventDefault(); focusSelection(current); return; }
    if (editing) return;
    const key = event.key.toLowerCase();
    const command = (event.metaKey || event.ctrlKey) && !event.altKey;
    const scoreHasFocus = event.target instanceof Element && !!event.target.closest('.staff-editable, .bar-grid, .score-status, .arrangement-view');
    if (mode !== 'listen' && !passagePreview && !pickingNotes && command && !event.shiftKey && !event.repeat && scoreHasFocus && window.getSelection()?.isCollapsed !== false) {
      if (key === 'c') { event.preventDefault(); copyPassage(); return; }
      if (key === 'v' && measureClipboard) { event.preventDefault(); pastePassage(); return; }
    }
    if ((event.metaKey || event.ctrlKey) && key === 'z') { event.preventDefault(); if (event.shiftKey) redo(); else undo(); }
    else if (staffEditable && event.key.toLowerCase() === 'v' && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault(); setNoteEntry(false); exitNotePicking();
    }
    else if (staffEditable && event.key.toLowerCase() === 'n' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.repeat) {
      event.preventDefault(); toggleNoteEntry();
    }
    else if (pickingNotes && ['r', 't', 'arrowup', 'arrowdown', 'delete', 'backspace'].includes(key)) return;
    else if (staffEditable && !range && event.key.toLowerCase() === 'r' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.repeat) {
      event.preventDefault(); toggleRest();
    }
    else if (staffEditable && !range && key === 't' && !command && !event.altKey && !event.repeat && scoreHasFocus) {
      event.preventDefault(); edit(() => toggleTie(score, current));
    }
    else if (staffEditable && !command && !event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault(); transpose((event.key === 'ArrowUp' ? 1 : -1) * (event.shiftKey ? 12 : 1));
    }
    else if ((staffEditable || mode === 'arrange' && scoreHasFocus) && (event.key === 'Delete' || event.key === 'Backspace')) { event.preventDefault(); removeNote(); }
    else if (event.code === 'Space' && !(event.target instanceof Element && event.target.closest('button, [role="button"]'))) { event.preventDefault(); playScore(); }
  });
  useEffect(() => {
    const shortcuts = (event: KeyboardEvent) => handleShortcut(event);
    const release = () => {
      if (!humKeyHeld.current) return;
      humKeyHeld.current = null;
      microphone.stop('mixed');
    };
    const keyUp = (event: KeyboardEvent) => { if (event.code === humKeyHeld.current) release(); };
    window.addEventListener('keydown', shortcuts);
    window.addEventListener('keyup', keyUp);
    window.addEventListener('blur', release);
    return () => {
      window.removeEventListener('keydown', shortcuts);
      window.removeEventListener('keyup', keyUp);
      window.removeEventListener('blur', release);
    };
  }, []);

  const TrackIcon = trackIcons[track.instrument];
  const saveLabel = saveStatus.phase === 'loading' ? '正在读取项目' : saveStatus.phase === 'pending'
    ? '等待自动保存' : saveStatus.phase === 'saving' ? '正在保存…' : saveStatus.phase === 'saved' ? '项目已保存'
      : saveStatus.phase === 'draft' ? '本机草稿已保存' : !saveStatus.dirty && saveStatus.file ? '项目已保存 · 草稿异常'
        : saveStatus.recoverySaved ? '草稿已保存 · 文件待保存' : '保存失败';
  const availablePitches = useMemo(() => {
    if (track.instrument === 'drums') return Object.keys(drumKit).map(Number);
    const [low, high] = instrumentSettings[track.instrument].range;
    return Array.from({ length: high - low + 1 }, (_, index) => high - index);
  }, [track.instrument]);
  const displayedPitch = note?.pitches[0] ?? (availablePitches.includes(insertPitch) ? insertPitch : defaultPitch(track));
  const selectedDuration = active?.duration ?? insertDuration;
  const toolbarDuration = noteEntry ? insertDuration : selectedDuration;
  const restToggleLabel = t(active?.rest ? '转为音符' : '转为休止符');
  const selectedMeasure = t('第 {n} 小节', { n: current.bar + 1 });
  const selectedTrack = trackLabel(track, t);
  const blockedVoiceMove = note && track.measures[current.bar].some(event => noteVoice(event) === otherVoice
    && event.start < current.start + note.duration && event.start + event.duration > current.start);
  const pitchText = (pitch: number) => track.instrument === 'drums' ? t(drumKit[pitch].name) : pitchNameForKey(pitch, score.key);
  const restToggleIcon = active?.rest ? <Music2 size={17}/> : <RestGlyph/>;
  const tie = range ? null : tieCandidate(score, current);
  const pedalTick = current.bar * capacity + current.start;
  const pedalRange = range ? { start: range.startBar * capacity, end: (range.endBar + 1) * capacity } : undefined;
  const pedalTracks = mode === 'listen' ? [] : range
    ? score.tracks.filter(item => isKeyboardInstrument(item.instrument) && (range.trackIds.includes(item.id)
      || item.pianoPair && score.tracks.some(hand => hand.pianoPair === item.pianoPair && range.trackIds.includes(hand.id))))
    : visibleTracks.filter(item => isKeyboardInstrument(item.instrument));
  function editPedal(action: PedalAction) {
    edit(() => ({
      ...score,
      tracks: score.tracks.map(item => {
        if (!pedalTracks.includes(item)) return item;
        const previous = item.pedal ?? [];
        const pedal = pedalRange
          ? action === 'fill' ? unionPedal([...previous, pedalRange]) : clearPedal(previous, pedalRange.start, pedalRange.end)
          : setPedalAt(previous, pedalTick, action === 'down', totalTicks);
        return { ...item, pedal: pedal.length ? pedal : undefined };
      }),
    }));
  }
  const pickedNoteLabel = t('已圈选 {n} 个音符', { n: selectedNotes.length });
  const selectionPanel = pickingNotes ? <div className="detail-panel">
    <div className="detail-heading"><SquareDashed size={18}/><h3>{pickedNoteLabel}</h3></div>
    <p className="muted">{t('点击加选或取消，拖框圈选音符')}</p>
  </div> : <div className="detail-panel">
    <div className="detail-heading"><TrackIcon size={18}/><h3>{range ? rangeLabel(score, range, t) : selectedTrack + ' · ' + selectedMeasure}</h3></div>
    {range ? <>
      <div className="panel-buttons">
        <button className="secondary-button" disabled={!rangeHasNotes} onClick={removeNote}><Trash2 size={14}/> {t('清空选区')}</button>
        <button className="secondary-button" onClick={() => select(current)}>{t('取消选区')}</button>
      </div>
      {mode !== 'listen' && <PassageControls hasNotes={rangeHasNotes} canTranspose={rangeCanTranspose} onTranspose={transpose}
        onVelocity={(from, to) => edit(() => shapePassageVelocity(score, range, from, to))} t={t}/>}
    </> : <><div className="field-grid">
      <label>{t('位置')}<input readOnly value={t('{n} 拍', { n: 1 + current.start / PPQ })}/></label>
      <label>{t('时值')}<select value={noteEntry && active?.rest ? insertDuration : selectedDuration} onChange={event => chooseDuration(Number(event.target.value))}>
        {[1920, 1440, 960, 720, 480, 360, 240, 120].map(ticks => <option key={ticks} value={ticks}>{t(durationLabel(ticks))}</option>)}</select></label>
      {!note && <>
        <label>{t('音高')}<select value={displayedPitch} onChange={event => choosePitch(Number(event.target.value))}>{availablePitches.map(pitch =>
          <option key={pitch} value={pitch}>{pitchText(pitch)}</option>)}</select></label>
        <label>{t('音符')}<input readOnly value={t('休止符')}/></label>
      </>}
    </div>
    {note && <ChordPitchControls pitches={note.pitches} velocities={selectedVelocities}
      selectionKey={`${track.id}:${current.bar}:${current.start}:${voice}`}
      choices={availablePitches} instrument={track.instrument} signature={score.key} t={t}
      onEdit={pitches => editEvent(current, note.duration, pitches)}
      onVelocity={(pitch, velocity) => {
        try {
          const next = setNoteVelocity(score, current, pitch, velocity);
          commit(next);
          sound([pitch], track, [velocity]);
        } catch (failure) { setError(message(failure)); }
      }}/>}
    <div className="panel-buttons">
      <button className="secondary-button" disabled={!active} onClick={toggleRest} title={restToggleLabel + ' (R)'} aria-keyshortcuts="R">{restToggleIcon} {restToggleLabel}</button>
      {note && <><button className="secondary-button" onClick={addNote}><Plus size={15}/> {t('添加到空拍')}</button>
        <button className="secondary-button" onClick={() => sound(note.pitches, track, selectedVelocities)}><Play size={14}/> {t('试听')}</button>
        {mode === 'edit' && tie && <button className="secondary-button" aria-keyshortcuts="T"
          onClick={() => edit(() => toggleTie(score, current))}>{t(tie.linked ? '移除延音线' : '连接前一同音')}</button>}
        {mode === 'edit' && <button className="secondary-button" disabled={blockedVoiceMove}
          title={blockedVoiceMove ? t('目标声部的时段已被占用') : undefined}
          onClick={() => moveNote(current, { ...current, voice: otherVoice }, note.pitches)}>{t('移到声部 {n}', { n: otherVoice })}</button>}</>}
    </div></>}
    <PedalControls tracks={pedalTracks} tick={pedalTick} range={pedalRange} onEdit={editPedal} t={t}/>
    {mode === 'edit' && <>
      <div className="panel-buttons">
        <button className="secondary-button" onClick={copyPassage} aria-keyshortcuts="Meta+C Control+C">
          <Copy size={14}/> {t('复制小节')}
        </button>
        <button className="secondary-button" disabled={!measureClipboard} onClick={pastePassage}
          aria-keyshortcuts="Meta+V Control+V" title={t('从当前小节开始覆盖，谱尾不足时补足小节')}>
          <ClipboardPaste size={14}/> {t('粘贴小节')}
        </button>
      </div>
      {measureClipboard && <small className="clipboard-status" role="status">{t('已复制 {measures}', {
        measures: quantity(language, measureClipboard.barCount, '小节', 'measure'),
      })}</small>}
    </>}
    <div className="panel-divider"/>
    <div className="detail-heading"><h3>{t('音轨属性')}</h3></div>
    <label className="field-label">{t('名称')}<input key={track.id} value={track.name} onChange={event => {
      if (event.target.value.trim()) edit(() => updateTrack(score, track.id, current => ({ ...current, name: event.target.value })));
    }}/></label>
    <label className="field-label">{t('乐器')}<select value={track.instrument} onChange={event => edit(() => withInstrument(score, track.id, event.target.value as Instrument))}>
      {instruments.map(instrument => <option key={instrument} value={instrument}>{t(instrumentSettings[instrument].name)}</option>)}</select></label>
    {track.instrument !== 'drums' && <label className="field-label">{t('谱号')}<select value={trackClef(track)} disabled={!!track.pianoPair}
      onChange={event => {
        const clef = event.target.value as 'treble' | 'bass';
        edit(() => updateTrack(score, track.id, item => ({ ...item, clef })));
      }}><option value="treble">{t('高音谱号')}</option><option value="bass">{t('低音谱号')}</option></select></label>}
    {canSplitPianoNotes && <button className="secondary-button" title={t('C4 以下的音符分配至左手，C4 及以上分配至右手')}
      onClick={() => addOtherPianoHand(true)}><Piano size={14}/> {t('按中央 C 拆分双手')}</button>}
    {canAddPianoHand && <button className="secondary-button" onClick={() => addOtherPianoHand()}><Plus size={14}/> {t('添加{hand}谱表', { hand: t(missingHand) })}</button>}
    <button className="secondary-button danger" disabled={score.tracks.length === 1} onClick={deleteTrack}><Trash2 size={14}/> {t('删除音轨')}</button>
  </div>;
  const scorePanel = <div className="detail-panel">
    <div className="detail-heading"><FileMusic size={18}/><h3>{t('乐谱属性')}</h3></div>
    <label className="field-label">{t('曲名')}<input value={title} onChange={event => event.target.value.trim() && commit({ ...score, title: event.target.value })}/></label>
    <label className="field-label">{t('作曲')}<input value={score.composer} onChange={event => commit({ ...score, composer: event.target.value })} placeholder={t('作者')}/></label>
    <div className="field-grid">
      <label>{t('调号')}<select value={score.key} onChange={event => commit({ ...score, key: event.target.value as Score['key'] })}>{keys.map(key => <option key={key}>{key}</option>)}</select></label>
      <label>{t('拍号')}<select value={score.meter} onChange={event => edit(() => changeMeter(score, event.target.value as Score['meter']))}>{meters.map(meter => <option key={meter}>{meter}</option>)}</select></label>
      <label>{t('起始速度')}<input key={score.bpm} type="number" min="30" max="300" defaultValue={score.bpm}
        onBlur={event => setInitialTempo(event.currentTarget)}/></label>
      <label>{t('小节数')}<input readOnly value={barCount(score)}/></label>
    </div>
    <TempoControls key={current.bar + ':' + current.start} score={score} selected={current.bar * capacity + current.start}
      capacity={capacity} onChange={(tick, bpm) => edit(() => changeTempo(score, tick, bpm))} t={t}/>
    <div className="panel-buttons"><button className="secondary-button" onClick={() => void exportScore('musicxml')}><Download size={14}/> MusicXML</button>
      <button className="secondary-button" onClick={() => void exportScore('mid')}><Download size={14}/> MIDI</button></div>
  </div>;

  const recordingMelody = microphone.status?.kind === 'melody';
  const materialPanel = <div className="detail-panel">
    <div className="detail-heading"><FileAudio size={18}/><h3>{t('创作素材')}</h3></div>
    <div className="panel-buttons"><button className="secondary-button" onClick={() => materialInput.current?.click()}><Plus size={15}/> {t('导入音频')}</button>
      {desktop && <button type="button" className="secondary-button" aria-pressed={recordingMelody}
        disabled={audioCaptureDisabled || (recording && !recordingMelody)} onClick={() => toggleRecord('melody')}>
        {recordingMelody ? <Square size={14}/> : <Mic size={15}/>} {t(recordingMelody ? '结束哼唱' : '只录哼唱')}
      </button>}
    </div>
    {materials.length ? <div className="materials-list">{materials.map(material => <div className="material-detail" key={material.id}>
      <FileAudio size={18}/><div><strong>{material.name}</strong><small>{sizeLabel(material.size)}</small></div>
      <IconButton label={materialPlaying === material.id ? t('暂停音频') : t('播放音频')} onClick={() => playMaterial(material)}>{materialPlaying === material.id ? <Pause size={15}/> : <Play size={15}/>}</IconButton>
      {desktop && material.mixedSource && <IconButton label={t(extractingRecording === material.id ? '正在本机提取…' : '本机提取讲话和哼唱')}
        disabled={recording || !!extractingRecording} onClick={() => void extractLocally(material)}>
        {extractingRecording === material.id ? <Loader2 size={14} className="spin"/> : <AudioLines size={15}/>}
      </IconButton>}
      <IconButton label={attached.includes(material.id) ? t('移除会话附件') : t('附加到会话')} active={attached.includes(material.id)} onClick={() => toggleAttachment(material.id)}>{attached.includes(material.id) ? <Check size={15}/> : <Plus size={15}/>}</IconButton>
      <IconButton label={t('删除 {name}', { name: material.name })} onClick={() => removeMaterial(material.id)}><Trash2 size={14}/></IconButton>
    </div>)}</div> : null}
  </div>;

  const projectPicker = <input hidden type="file" accept=".rhythm,.json,.musicxml,.xml,.mid,.midi" ref={projectInput} onChange={event => void openProject(event)}/>;
  const waveRange = waveLaunch.kind === 'task' && editorOpen ? waveBarRange(score, range) : null;
  const cueFrames = waveLaunch.kind === 'task' ? (waveLaunch.request.end_ms - waveLaunch.request.start_ms) * WAVE_SAMPLE_RATE / 1000 : 0;
  const waveContext = waveLaunch.kind !== 'standalone' && <WaveCuePanel launch={waveLaunch} manifest={waveManifest}
    preview={wavePreviewLoading ? 'loading' : materialPlaying === wavePreviewId ? 'playing' : 'idle'} onPreview={() => void playWaveReference()}
    exportAction={waveRange ? {
      bars: waveRange.count === 1 ? t('第 {n} 小节', { n: waveRange.firstBar + 1 })
        : t('第 {start}–{end} 小节', { start: waveRange.firstBar + 1, end: waveRange.firstBar + waveRange.count }),
      adjustment: cueFrames > waveRange.frames ? t('末尾补静音至 Wave 片段时长')
        : cueFrames < waveRange.frames ? t('截齐至 Wave 片段末尾') : '',
      disabled: changingProject || !audibleTracks.size, busy: waveExporting, onExport: () => void sendToWave(),
    } : undefined}/>;
  if (!editorOpen) return <div className="app-shell">
    {projectPicker}
    <WelcomeScreen recentProjects={recentProjects} recovery={recovery} ready={ready} busy={changingProject}
      integratedTitlebar={titlebar.integrated} onNew={() => void newProject()} onOpen={() => void chooseOpenProject()}
      waveContext={waveContext} onOpenRecent={path => void openRecent(path)} onRemoveRecent={path => void removeRecent(path)}
      onRecover={() => void transitionProject(loadRecoveredDraft)}/>
    {error && <div className="toast" role="alert" onClick={() => setError('')}>{t(error)}<button onClick={() => setError('')} aria-label={t('关闭提示')}>×</button></div>}
  </div>;

  return <div className="app-shell">
    {projectPicker}
    <input hidden type="file" accept="audio/*,.wav,.mp3,.m4a,.flac,.ogg,.aiff,.caf" ref={materialInput} multiple
      onChange={event => { const files = Array.from(event.target.files ?? []); event.target.value = ''; if (files.length) void ingest(files); }}/>
    <header className={'app-header' + (titlebar.integrated ? ' integrated-titlebar' : '')}
      style={titlebar.style} data-tauri-drag-region={titlebar.integrated ? 'deep' : undefined}>
      <div className="document-heading"><img src="/icon.png" width={26} height={26} alt="Rhythm"/>
        <span className="document-title">{title}</span><span className="document-filename" title={saveStatus.file?.path ?? t('尚未保存为项目文件')}>
          {saveStatus.file ? projectFileName(saveStatus.file.path) : t('未存为文件')}{saveStatus.file && saveStatus.dirty ? ' •' : ''}</span>
      </div>
      <div className="mode-switch" aria-label={t('工作区')} data-tauri-drag-region="false">
        <button aria-pressed={mode === 'edit'} className={mode === 'edit' ? 'active' : ''} onClick={() => switchMode('edit')}>{t('乐谱编辑')}</button>
        <button aria-pressed={mode === 'arrange'} className={mode === 'arrange' ? 'active' : ''} onClick={() => switchMode('arrange')}>{t('编排')}</button>
        <button aria-pressed={mode === 'listen'} className={mode === 'listen' ? 'active' : ''} onClick={() => switchMode('listen')}>{t('合成试听')}</button>
      </div>
      <div className="header-actions" data-tauri-drag-region="false">
        <IconButton label={t('撤销')} disabled={!history.past.length} onClick={() => undo()}><Undo2 size={18}/></IconButton>
        <IconButton label={t('重做')} disabled={!history.future.length} onClick={redo}><Redo2 size={18}/></IconButton>
        <span className="separator"/>
        <IconButton className="new-project-button" label={t('新建乐谱')} disabled={!ready || changingProject} onClick={() => void newProject()}><FilePlus2 size={18}/></IconButton>
        <IconButton label={t('保存项目')} disabled={!ready || changingProject} onClick={() => void saveProject()}><Save size={18}/></IconButton>
        <IconButton label={t('打开项目')} disabled={!ready || changingProject} onClick={() => void chooseOpenProject()}><FolderOpen size={19}/></IconButton>
        <span className="separator"/>
        <div className="menu-anchor"><button className="text-button" aria-expanded={menu === 'export'} onClick={() => setMenu(menu === 'export' ? null : 'export')}><Download size={17}/> {t('导出')} <ChevronDown size={13}/></button>
          {menu === 'export' && <div className="popup-menu right"><button onClick={() => void exportScore('musicxml')}>{t('MusicXML 乐谱')}</button><button onClick={() => void exportScore('mid')}>{t('MIDI 文件')}</button>
            <button disabled={changingProject} onClick={() => void exportMix()}>{t('WAV 混音')}</button>
            {desktop && waveLaunch.kind !== 'invalid' && <button disabled={changingProject} onClick={() => void sendToWave()}>{t('送往 Wave')}</button>}
            <button onClick={() => { setMenu(null); void saveProject(true); }}>{t('另存为 Rhythm 项目')}</button></div>}
        </div>
        <PreferencesButton/>
        <button type="button" className="icon-button close-project-button" aria-label={t('关闭项目')} title={t('关闭项目')}
          disabled={!ready || changingProject} onClick={() => void closeProject()}><CircleX size={17}/></button>
      </div>
    </header>
    {waveContext}
    <div className={'workspace' + (leftOpen ? '' : ' left-collapsed') + (rightOpen ? '' : ' right-collapsed')} onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
      onDrop={event => { event.preventDefault(); if (event.dataTransfer.files.length) void ingest(Array.from(event.dataTransfer.files)); }}>
      <aside className="left-sidebar" aria-label={t('项目结构')}>
        <div className="sidebar-heading" ref={trackPicker}><ListMusic size={19}/><h2>{t('音轨')}</h2>
          <button type="button" className="icon-button" ref={trackPickerButton} title={t('添加音轨')} aria-label={t('添加音轨')}
            aria-expanded={menu === 'track'} aria-controls={menu === 'track' ? 'track-picker' : undefined}
            onClick={() => setMenu(menu === 'track' ? null : 'track')}><Plus size={19}/></button>
          {menu === 'track' && <div className="popup-menu track-picker" id="track-picker" role="group" aria-label={t('添加音轨')}>
            {canSplitPianoNotes && <button onClick={() => addOtherPianoHand(true)}><Piano size={16}/> {t('按中央 C 拆分双手')}</button>}
            {canAddPianoHand && <button onClick={() => addOtherPianoHand()}><Plus size={16}/> {t('为当前钢琴添加{hand}谱表', { hand: t(missingHand) })}</button>}
            {instruments.map(instrument => {
              const Icon = trackIcons[instrument];
              const name = t(instrumentSettings[instrument].name);
              const keyboard = isKeyboardInstrument(instrument);
              return <button key={instrument} disabled={score.tracks.length + (keyboard ? 2 : 1) > MAX_TRACKS}
                onClick={() => addTrack(instrument)}><Icon size={16}/>{keyboard ? t('{instrument}（双手）', { instrument: name }) : name}</button>;
            })}
          </div>}
        </div>
        <div className="sidebar-content">
          <div className="track-list">
            {score.tracks.map((item, index) => {
              const Icon = trackIcons[item.instrument];
              const name = trackLabel(item, t);
              const hand = pianoHand(item);
              return <div key={item.id} className={'track-row ' + (item.id === track.id ? 'selected' : '')}>
                <button className="track-select" onClick={() => {
                  const next = { trackId: item.id, bar: current.bar, start: 0 };
                  if (passagePreview) setSelection(next);
                  else select(next);
                }} aria-label={t('选择音轨 {name}', { name })}>
                  <span className={'track-icon ' + colors[item.instrument]}><Icon size={20}/></span>
                  <span className="track-text"><strong>{name}</strong><small>{t(instrumentSettings[item.instrument].name)}{hand ? ' · ' + t(hand) : ''}</small></span>
                </button>
                <IconButton label={t(item.muted ? '取消静音 {name}' : '静音 {name}', { name })} active={item.muted} onClick={() => changeMix(item.id, { muted: !item.muted })}>
                  {item.muted ? <VolumeX size={15}/> : <Volume2 size={15}/>}
                </IconButton>
                <TrackOverview measures={item.measures}/>
                <span className="track-index">{index + 1}</span>
              </div>;
            })}
          </div>
          <section className="sidebar-section">
            <div className="section-heading"><h3>{t('小节')}</h3><span>{barCount(score)}</span>
              <div className="section-actions"><IconButton label={t('添加小节')} onClick={() => changeBar(true)}><Plus size={16}/></IconButton>
              <IconButton label={t('删除小节')} disabled={barCount(score) <= 1} onClick={() => changeBar(false)}><Minus size={16}/></IconButton></div></div>
            <div className="bar-grid">{track.measures.map((events, bar) => <button key={bar} aria-label={t('第 {n} 小节', { n: bar + 1 })}
              className={(current.bar === bar || (range && inMeasureRange(range, track.id, bar)) ? 'selected ' : '') + ((playback.playing || comparisonPlaying) && currentPlaybackBar === bar ? 'playing' : '')}
              onClick={event => selectBar(bar, event.shiftKey)}><span>{bar + 1}</span><div className="mini-staff">
                {events.slice(0, 6).map((event, index) => <i key={index} style={{ left: (event.start / capacity * 84 + 5) + '%', top: (track.instrument === 'drums' ? 48 : Math.max(15, Math.min(78, 70 - (event.pitches[0] - 60) * 3))) + '%' }}/>)}
              </div></button>)}</div>
          </section>
          <section className="sidebar-section source-section">
            <div className="section-heading"><h3>{t('素材')}</h3><span>{materials.length}</span>
              <div className="section-actions"><IconButton label={t('导入音频')} onClick={() => materialInput.current?.click()}><Plus size={17}/></IconButton></div></div>
            {materials.length ? <div className="sidebar-materials">{materials.map(material => <div key={material.id}>
              <button className="material-row" onClick={() => playMaterial(material)}><span className="file-icon"><FileAudio size={17}/></span><span><strong>{material.name}</strong><small>{sizeLabel(material.size)}</small></span>{materialPlaying === material.id ? <Pause size={14}/> : <Play size={14}/>}</button>
              <IconButton label={t('附加 {name}', { name: material.name })} active={attached.includes(material.id)} onClick={() => toggleAttachment(material.id)}>{attached.includes(material.id) ? <Check size={14}/> : <Plus size={14}/>}</IconButton>
            </div>)}</div> : <div className="empty-materials"><AudioLines size={22}/><span>{t(desktop ? '还没有创作素材' : '录音或导入 Demo')}</span></div>}
            {!desktop && <button className={'record-button ' + (audioRecording ? 'recording' : '')} disabled={audioCaptureDisabled}
              onClick={() => toggleRecord('audio')}>{audioRecording ? <Square size={15} fill="currentColor"/> : <Mic size={16}/>} {audioRecording ? t('停止录音') : t('开始录音')}</button>}
          </section>
        </div>
      </aside>
      <main className="main-editor">
        <div className="transport-toolbar">
          <div className="transport-controls">
            <IconButton label={t(range || comparisonOpen || auditionedRange ? '返回选区开头' : '返回开头')}
              onClick={() => { resetTransport(); if (!range && !comparisonOpen && !auditionedRange) selectBar(0); }}><SkipBack size={17}/></IconButton>
            <button className="play-button" aria-label={transportLoading ? t('取消加载') : comparisonPlaying ? t('暂停对照试听') : playback.playing ? t('暂停乐谱') : t('播放乐谱')} onClick={playScore}>
              {transportLoading ? <Loader2 size={17} className="spin"/> : playback.playing || comparisonPlaying ? <Pause size={17} fill="currentColor"/> : <Play size={17} fill="currentColor"/>}
            </button>
            <IconButton label={t('停止播放')} onClick={resetTransport}><Square size={15}/></IconButton>
            <IconButton label={t(auditionedRange ? '循环乐段' : comparisonOpen ? '循环对照段' : range ? '循环选区' : '循环播放')} active={transportLoop} pressed={transportLoop}
              onClick={() => {
                const enabled = !transportLoop;
                if (auditionedRange) setPassageLoop(enabled);
                else if (comparisonOpen && comparison.notes) setNoteLoop(enabled);
                else setLoop(enabled);
                playback.setLoop(enabled);
                if (comparisonRun.current?.variant === 'proposal') proposalPlayback.setLoop(enabled);
                materialPlayback.setClipLoop(enabled);
              }}><Repeat2 size={19}/></IconButton>
            <IconButton label={t('节拍器')} active={metronome} pressed={metronome}
              onClick={() => { setMetronome(!metronome); playback.setMetronome(!metronome); }}><Metronome size={18}/></IconButton>
            <IconButton label={t('同步校谱')} active={comparisonOpen} pressed={comparisonOpen}
              onClick={toggleComparison}><AudioWaveform size={18}/></IconButton>
            {desktop && <IconButton label={t('MIDI 键盘')} disabled={changingProject || recording} onClick={() => {
              stopComparison();
              playback.stop();
              stopProposal();
              stopMaterial();
              setMidiSelection({ ...current, bar: range?.startBar ?? current.bar });
            }}><Piano size={18}/></IconButton>}
          </div>
          <span className="separator"/>
          <label className="tempo-control">♩ <input aria-label={t('播放速度 BPM')} key={score.bpm} defaultValue={score.bpm} type="number" min="30" max="300"
            onBlur={event => setInitialTempo(event.currentTarget)} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }}/><span>BPM</span></label>
          {range && <span className="transport-range" title={t('播放所选小节')}>{range.startBar === range.endBar
            ? t('第 {n} 小节', { n: range.startBar + 1 }) : t('第 {start}–{end} 小节', { start: range.startBar + 1, end: range.endBar + 1 })}</span>}
          <TransportPosition clock={scoreClock} bounds={transportWindow} end={totalTicks} timeline={timeline} onSeek={seekComparison} t={t}/>
        </div>
        {comparisonOpen && <SourceComparison key={comparisonReference?.key ?? projectEpoch} initialMaterialId={comparisonReference?.materialId}
          score={score} span={comparison.span} bounds={comparison.bounds} noteSelection={comparison.notes} selectedBar={current.bar}
          materials={materials} references={sourceReferences} clock={scoreClock} active={comparisonVariant}
          proposalAvailable={!!comparison.proposal} t={t} onPlay={playComparison} onSeek={seekComparison} onStop={stopComparison}
          onAlign={saveAlignment} onClose={toggleComparison} onImport={() => materialInput.current?.click()}/>}
        {passagePreview && <div className="notation-toolbar passage-preview-toolbar">
          <Layers size={16}/>
          <strong>{t('试听谱面 · {version}', {
            version: passageVersionLabel(auditionedPassage?.versions.findIndex(version => version.id === passageAudition?.versionId) ?? -1, t),
          })}</strong>
          <div className="passage-preview-legend">
            {passagePreview.changes.changed.length > 0 && <span><i className="changed"/> {t('新增或改动')}</span>}
            {passagePreview.changes.removed.length > 0 && <span><i className="removed"/> {t('原谱中的音')}</span>}
          </div>
          <button type="button" className="text-button compact" onClick={returnToScore}>{t('返回当前谱')}</button>
        </div>}
        {staffEditable ? <div className="notation-toolbar" aria-label={t('乐谱编辑工具')}>
          <button type="button" className={'icon-button' + (!noteEntry && !pickingNotes ? ' active' : '')} aria-label={t('鼠标选择')} aria-pressed={!noteEntry && !pickingNotes}
            title={t('鼠标选择 (V / Esc)')} onClick={() => { setNoteEntry(false); setDraggedDuration(null); exitNotePicking(); }}><MousePointer2 size={17}/></button>
          <button type="button" className="text-button compact note-pick-trigger" aria-pressed={pickingNotes}
            onClick={pickingNotes ? exitNotePicking : enterNotePicking} title={t('点击加选或取消，拖框圈选音符')}>
            <SquareDashed size={16}/> <span>{t('圈选音符')}</span>
          </button>
          {pickingNotes ? <><span className="separator"/><span className="note-pick-count" role="status">{pickedNoteLabel}</span>
            <button type="button" className="text-button compact" disabled={!selectedNotes.length} onClick={() => {
              stopComparison(); setNoteReviewFocus(null); setPickedNotes([]);
            }}>{t('取消选区')}</button>
            <span className="note-pick-help muted">{t('点击加选或取消，拖框圈选音符')}</span>
          </> : <>
          <button className="text-button compact note-entry-button" aria-pressed={noteEntry} aria-label={t('音符输入')}
            onClick={toggleNoteEntry} title={noteEntry ? t('退出音符输入 (Esc)') : t('音符输入 (N)')}>
            <Plus size={16}/><span>{t('输入音符')}</span>
          </button>
          <select className="voice-select" aria-label={t('编辑声部')} value={voice}
            onChange={event => select({ ...current, voice: Number(event.target.value) as StaffVoice })}>
            {staffVoices.map(number => <option key={number} value={number}>{t('声部 {n}', { n: number })}</option>)}
          </select>
          <span className="separator"/>
          <div className="duration-buttons">{durationButtons.map(({ ticks, label }) => <button type="button" key={ticks}
            className={toolbarDuration === ticks || toolbarDuration === ticks * 1.5 ? 'active' : ''} title={t('{name}，可拖入谱面', { name: t(label) })} aria-label={t(label)}
            draggable onDragStart={event => {
              const duration = toolbarDuration === ticks * 1.5 ? toolbarDuration : ticks;
              event.dataTransfer.effectAllowed = 'copy';
              event.dataTransfer.setData('application/x-rhythm-note-duration', String(duration));
              setDraggedDuration(duration);
            }} onDragEnd={() => setDraggedDuration(null)}
            onClick={() => chooseToolbarDuration(ticks)}><NoteGlyph ticks={ticks}/></button>)}
            <button className={[1440, 720, 360].includes(toolbarDuration) ? 'active dot-button' : 'dot-button'} aria-label={t('附点')} title={t('附点')} onClick={() => {
              const dot = [1440, 720, 360].includes(toolbarDuration);
              const ticks = dot ? toolbarDuration / 1.5 : toolbarDuration * 1.5;
              if ([1440, 720, 360, 960, 480, 240].includes(ticks)) chooseToolbarDuration(ticks);
            }}>·</button>
          </div>
          <span className="separator"/>
          {range ? <button className="text-button compact" disabled={!rangeHasNotes} onClick={removeNote} title={t('清空选区音符')}><RestGlyph/><span>{t('休止')}</span></button>
            : <button className="text-button compact" disabled={!active} onClick={toggleRest} aria-keyshortcuts="R" title={restToggleLabel + ' (R)'}>
              {restToggleIcon}<span>{restToggleLabel}</span></button>}
          <span className="separator"/>
          <IconButton label={t('降低半音')} disabled={range ? !rangeCanTranspose : track.instrument === 'drums'} onClick={() => transpose(-1)}><Minus size={17}/></IconButton>
          <select className="pitch-select" aria-label={t('选中音高')} disabled={!!range} value={displayedPitch} onChange={event => choosePitch(Number(event.target.value))}>
            {availablePitches.map(pitch => <option key={pitch} value={pitch}>{pitchText(pitch)}</option>)}</select>
          <IconButton label={t('升高半音')} disabled={range ? !rangeCanTranspose : track.instrument === 'drums'} onClick={() => transpose(1)}><Plus size={17}/></IconButton>
          <span className="separator"/>
          <IconButton label={range ? t('清空选区音符') : t('删除选中音符')} disabled={range ? !rangeHasNotes : !note} onClick={removeNote}><Trash2 size={16}/></IconButton>
          <div className="notation-right">
            <button type="button" className="text-button compact transpose-button" title={t('移调')} aria-label={t('移调')}
              onClick={openTranspose}><ArrowDownUp size={15}/><span>{t('移调')}</span></button>
            <select aria-label={t('调号')} value={score.key} onChange={event => commit({ ...score, key: event.target.value as Score['key'] })}>{keys.map(key => <option key={key}>{key}</option>)}</select>
            <select aria-label={t('拍号')} value={score.meter} onChange={event => edit(() => changeMeter(score, event.target.value as Score['meter']))}>{meters.map(meter => <option key={meter}>{meter}</option>)}</select>
          </div>
          </>}
        </div> : mode === 'listen' ? <TrackMixer tracks={score.tracks} master={master} room={room} onChange={changeMix} onChangeMaster={changeMaster} onChangeRoom={changeRoom}
          onFinishControl={finishMixControl} playing={mixerPlayback.playing} readLevels={mixerPlayback.readLevels} stopMetering={mixerPlayback.stopMetering}
          inspection={mixInspection?.score === score ? mixInspection.levels : null} checking={checkingMix} checkDisabled={changingProject}
          adjusted={mixInspection?.score === score && !!mixInspection.adjusted}
          onCheck={checkMix} onLower={lowerMixerPeak} onAudition={mixerPlayback.loading ? undefined : playScore} t={t}/> : null}
        <button className="pane-toggle left" onClick={() => setLeftOpen(value => !value)} title={leftOpen ? t('收起音轨栏') : t('展开音轨栏')} aria-label={leftOpen ? t('收起音轨栏') : t('展开音轨栏')}>{leftOpen ? <ChevronLeft size={16}/> : <ChevronRight size={16}/>}</button>
        <button className="pane-toggle right" onClick={() => setRightOpen(value => !value)} title={rightOpen ? t('收起会话栏') : t('展开会话栏')} aria-label={rightOpen ? t('收起会话栏') : t('展开会话栏')}>{rightOpen ? <ChevronRight size={16}/> : <ChevronLeft size={16}/>}</button>
        {mode === 'arrange' ? <ArrangementView score={score} selection={current} range={range}
          playingBar={playback.playing || comparisonPlaying ? currentPlaybackBar : null} t={t} hasClipboard={!!measureClipboard}
          canMove={!!range && (range.trackIds.length === score.tracks.length || !!rangeHasNotes)}
          moving={movingSection} onCopy={copyPassage} onPaste={pastePassage} onRepeat={repeatPassage}
          onTranspose={openTranspose}
          onToggleMove={() => setMovingSection(value => !value)} onMoveToEnd={() => movePassage(barCount(score))}
          onSelect={selectArrangement} onOpenStaff={(bar, row) => {
            select({ trackId: score.tracks[row].id, bar, start: 0 });
            playback.seek(bar * capacity);
            switchMode('edit');
          }}/> : <div className="score-scroll" ref={scoreScroll}>
          <div className="paper-wrap" style={{ width: zoom + '%' }}>
            <section className="score-paper" aria-label={t('五线谱')}>
              <div className="score-title-area">
                <input className="score-title" aria-label={t('曲名')} readOnly={!!passagePreview} value={title} onChange={event => event.target.value.trim() && commit({ ...score, title: event.target.value })}/>
                <div className="score-attribution"><span>♩ = {score.bpm}</span><input aria-label={t('作曲者')} readOnly={!!passagePreview} placeholder={t('作曲')} value={score.composer} onChange={event => commit({ ...score, composer: event.target.value })}/></div>
              </div>
              <div className="score-part"><TrackIcon size={16}/> {track.pianoPair ? t(instrumentSettings[track.instrument].name) : selectedTrack} <span>{track.pianoPair ? t('右手 · 左手') : t(instrumentSettings[track.instrument].name)}</span>
                {!passagePreview && (canSplitPianoNotes ? <button className="secondary-button" title={t('C4 以下的音符分配至左手，C4 及以上分配至右手')}
                  onClick={() => addOtherPianoHand(true)}><Piano size={13}/> {t('拆分为双手谱表')}</button>
                  : canAddPianoHand && <button className="secondary-button" onClick={() => addOtherPianoHand()}><Plus size={13}/> {t('添加{hand}谱表', { hand: t(missingHand) })}</button>)}
              </div>
              <Suspense fallback={<div className="staff-loading" role="status"><Loader2 size={16} className="spin"/> {t('正在排版乐谱…')}</div>}>
                <Staff score={staffScore} tracks={displayedStaffTracks} selection={current} range={passagePreview ? null : range} clock={scoreClock}
                  playing={playback.playing || comparisonPlaying} showPlayhead={materialPlaying === null || comparisonVariant === 'source'}
                  loading={transportLoading} zoom={zoom} passageChanges={passagePreview?.changes}
                  editable={staffEditable} entryDuration={staffEditable && noteEntry ? insertDuration : null}
                  draggedDuration={draggedDuration} pickingNotes={!passagePreview && pickingNotes} selectedNotes={selectedNotes} onPickNotes={pickNoteHeads}
                  onSelect={passagePreview ? next => seekComparison(next.bar * capacity + next.start) : select}
                  onSelectRange={selectRange} onMove={moveNote} onInsert={insertOnStaff}
                  barsPerSystem={barsPerSystem}/>
              </Suspense>
            </section>
          </div>
        </div>}
        <div className="score-status"><div className="selected-label"><span className="selection-indicator"/>
          {passagePreview && auditionedRange ? rangeLabel(score, auditionedRange, t)
          : pickingNotes ? <>{pickedNoteLabel} <span className="muted">· {t('Esc 取消')}</span></>
          : range ? <>{rangeLabel(score, range, t)} <span className="muted">· {quantity(language, range.endBar - range.startBar + 1, '小节', 'measure')} · {t('Esc 取消')}</span></> : noteEntry
            ? <>{t('音符输入')} <span className="muted">· {t(durationLabel(insertDuration))} · {t('点击谱面 · Esc 退出')}</span></>
            : <>{selectedTrack} · {selectedMeasure} <span className="muted">· {active ? noteLabel(track, active.pitches, t) : t('休止符')} · R {restToggleLabel} · {t('Shift 点击选段')}</span></>}
          </div>
          <div className="score-pagination"><IconButton label={t('上一小节')} disabled={current.bar === 0} onClick={() => selectBar(current.bar - 1)}><ChevronLeft size={17}/></IconButton>
            <span>{current.bar + 1} / {barCount(score)}</span><IconButton label={t('下一小节')} disabled={current.bar === barCount(score) - 1} onClick={() => selectBar(current.bar + 1)}><ChevronRight size={17}/></IconButton></div>
        </div>
      </main>
      <CodexDock key={projectEpoch} score={score} selection={current} range={range} pickingNotes={pickingNotes} notes={selectedNotes}
        materials={materials} attached={attached} turns={conversation} setTurns={setConversation} onCompareReference={openNoteReference}
        session={codexSession} setSession={setCodexSession} sourceReferences={sourceReferences} setSourceReferences={setSourceReferences}
        onAttach={() => materialInput.current?.click()} onToggleAttachment={toggleAttachment}
        capture={microphone.status} onRecord={() => toggleRecord(recordingMelody ? 'melody' : 'mixed')}
        onContinuousVoice={toggleContinuousVoice} voicePlaybackActive={voicePlaybackActive}
        recordingDraft={composerRecording} onRecordingUsed={id => setComposerRecording(previous => previous?.id === id ? null : previous)}
        onRecordingResults={(results, originals) => saveRecordingResults(results, false, originals)}
        onApply={commit} onLocate={openScoreLocation} onAudition={playProposal} activeAudition={activeAudition} onStopAudition={stopProposal}
        onAcceptProposal={applyCompletedProposal} structureRevision={history.structureRevision}
        undoableProposalId={history.past.at(-1)?.application?.turnId} onUndoProposal={undo}
        onNoteAudition={playNoteReview} activeNoteAudition={activeNoteAudition} onNoteReviewSelection={changeNoteReviewSelection}
        passageTrial={passageTrial} trialRange={trialRange} barIds={history.barIds} passages={passages}
        onSavePassage={savePassageVersion} onStopPassageTrial={endPassageTrial} onViewPassage={browsePassage}
        passagePanel={<PassageVersions score={score} barIds={history.barIds} groups={passages} viewed={browsedPassage}
          selectedId={passageSelection?.passageId === browsedPassage?.id ? passageSelection?.versionId : undefined}
          playingId={browsedPassage && passageAudition?.passageId === browsedPassage.id && (comparisonPlaying || transportLoading) ? passageAudition.versionId : undefined}
          trialScope={trialScope} trialRange={trialRange} t={t} onBrowse={passageId => browsePassage({ passageId })}
          onStart={beginPassageTrial} onStop={endPassageTrial} onAudition={auditionPassage} onApply={applyPassageVersion}/>}
        selectionPanel={selectionPanel} scorePanel={scorePanel} materialsPanel={materialPanel}/>
    </div>
    {error && <div className="toast" role="alert" onClick={() => setError('')}>{t(error)}<button onClick={() => setError('')} aria-label={t('关闭提示')}>×</button></div>}
    {clippingDialog && <ClippingDialog description={clippingDialog.description} onChoice={finishClippingChoice} t={t}/>}
    {transposeOpen && <Suspense fallback={null}><TransposeDialog score={score} selection={current} range={range} t={t}
      auditioning={activeAudition?.id === transposeAuditionId} playbackError={error}
      onAudition={(next, span) => playProposal({ id: transposeAuditionId, variant: 'after' }, next, span)}
      onStop={stopProposal} onClose={closeTranspose} onApply={next => { commit(next); setTransposeOpen(false); }}/></Suspense>}
    {midiSelection && <MidiRecordingDialog score={score} selection={midiSelection} t={t}
      onProtect={protect => { protectMidiTake.current = protect; }}
      onClose={() => setMidiSelection(null)}
      onApply={(next, location, warnings) => {
        commit(next);
        focusSelection(location);
        playback.seek(location.bar * capacity);
        setMidiSelection(null);
        setError(warnings.map(warning => t(warning)).join(' · '));
      }}/>}
    <footer className="app-footer"><span><Library size={14}/> {quantity(language, score.tracks.length, '音轨', 'track')} · {quantity(language, barCount(score), '小节', 'measure')}</span><span>{score.key} · {score.meter}</span>
      <span className="footer-separator"/><span><Minus size={13}/><input type="range" min="80" max="140" value={zoom}
        aria-label={t('缩放比例')} onChange={event => setZoom(Number(event.target.value))}/><Plus size={13}/></span><span>{zoom}%</span>
      <button onClick={() => setZoom(100)}>{t('适应')}</button><span className="footer-spacer"/>
      {waveLaunch.kind === 'standalone' && (waveExporting || waveManifest) && <span className="wave-export-status" role="status" title={waveManifest ?? undefined}>{t(waveExporting ? '正在导出分轨…' : 'Wave 分轨包已导出')}</span>}
      {mixExportProgress !== null && <span role="progressbar" aria-label={t('正在导出 WAV…')}
        aria-valuenow={Math.floor(mixExportProgress * 100)}>
        {t('正在导出 WAV…')} {mixExportProgress.toLocaleString(language, { style: 'percent', maximumFractionDigits: 0 })}
      </span>}
      <span className="save-status" role="status" title={saveStatus.detail ? t(saveStatus.detail) : saveStatus.file?.path}><span className={'saved-dot ' + saveStatus.phase}/>{t(saveLabel)}</span><strong>RHYTHM v{appVersion}</strong></footer>
  </div>;
}
