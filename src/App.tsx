import { lazy, Suspense, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import {
  AudioLines, Check, ChevronDown, ChevronLeft, ChevronRight, CircleX, ClipboardPaste, Copy, Download, Drum, FileAudio, FileMusic,
  FilePlus2, FolderOpen, Guitar, Headphones, Library, ListMusic, Loader2, Metronome, Mic, Minus,
  Music2, MousePointer2, Pause, Piano, Play, Plus, Redo2, Repeat2, Save, SkipBack, Square, Trash2, Undo2, Volume2, VolumeX,
} from 'lucide-react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { message as dialogMessage } from '@tauri-apps/plugin-dialog';
import { audition, usePlayback, WAVE_SAMPLE_RATE } from './music/playback';
import { copyMeasureRange, pasteMeasureRange, type MeasureClipboard } from './music/measureClipboard';
import { playbackWindow, type BarSpan } from './music/playbackPlan';
import { useMaterialPlayback } from './music/materialPlayback';
import { observeAudioOutputChanges } from './music/audioOutput';
import { midiFile, musicXml } from './music/export';
import {
  addPianoHand, barCount, barTicks, blankScore, changeBars, drumNames, durationLabel, eventAt, getTrack, insertPitchAt, instrumentNames, trackLabel,
  instruments, keys, MAX_TRACKS, meters, moveEvent, newPianoTracks, newTrack, noteLabel, pianoHand, pitchName, PPQ, removeTrack,
  selectedSlot, slots, staffTracks, trackClef, updateTrack, replacePitchAt, measureRange, rangeLabel, inMeasureRange, clearMeasureRange, transposeMeasureRange,
  scoreTitleLabel, validateScore, withInstrument, writeEvent, type Instrument, type MeasureRange, type NoteEvent, type Score, type Selection, type Track,
} from './music/score';
import { initialProject, newCodexSession, readStartupProject, readMaterial, saveFile, validateProject, chooseProjectSavePath, chooseProjectToOpen,
  openProjectDocument, openRecentProject, readBrowserProjectFile, readWelcomeState, recoverProjectDraft, forgetRecentProject, encodeProject, projectFileName,
  type RecentProject, type RecoveryInfo, type Material, type Project, type ProjectWorkspace } from './project/storage';
import { ProjectPersistence, type SaveStatus } from './project/persistence';
import { exportWaveAudio, loadWaveReference, readWaveLaunch, waveBarRange, type WaveLaunch } from './project/waveAudio';
import CodexDock, { type ProposalAudition } from './components/CodexDock';
import WelcomeScreen from './components/WelcomeScreen';
import WaveCuePanel from './components/WaveCuePanel';
import PreferencesButton from './components/PreferencesButton';
import { useNativeTitlebar } from './components/nativeTitlebar';
import { desktop, type ChatTurn, type SourceReference } from './codex/client';
import { quantity, type Translate } from './i18n';
import { usePreferences } from './preferences';

const Staff = lazy(() => import('./music/Staff'));

const durationButtons = [
  { ticks: 1920, label: '全音符' }, { ticks: 960, label: '二分音符' },
  { ticks: 480, label: '四分音符' }, { ticks: 240, label: '八分音符' },
  { ticks: 120, label: '十六分音符' },
];
const trackIcons = { piano: Piano, guitar: Guitar, drums: Drum };
const colors = { piano: 'blue', guitar: 'ochre', drums: 'plum' };
const wavePreviewId = 'wave-reference';
interface History { past: Score[]; score: Score; future: Score[] }
function initialSelection(score: Score): Selection { return { trackId: score.tracks[0].id, bar: 0, start: 0 }; }
function defaultPitch(track: Track) {
  return track.instrument === 'drums' ? 36 : trackClef(track) === 'bass' ? 48 : 60;
}
function formatTime(seconds: number) {
  return Math.floor(seconds / 60).toString().padStart(2, '0') + ':' + Math.floor(seconds % 60).toString().padStart(2, '0');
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

function ChordPitchControls({ pitches, choices, instrument, onEdit, t }: {
  pitches: number[]; choices: number[]; instrument: Instrument; onEdit: (pitches: number[]) => void; t: Translate;
}) {
  const label = (pitch: number) => instrument === 'drums' ? t(drumNames[pitch]) : pitchName(pitch);
  const unused = choices.filter(pitch => !pitches.includes(pitch));
  return <fieldset className="chord-pitches">
    <legend>{t(pitches.length > 1 ? '和弦音高' : '音高')}</legend>
    {pitches.map((pitch, index) => <div className="chord-pitch" key={index}>
      <select value={pitch} aria-label={t('第 {n} 个音高', { n: index + 1 })} onChange={event => {
        const replacement = Number(event.target.value);
        onEdit(pitches.map((value, part) => part === index ? replacement : value));
      }}>{choices.map(value => <option key={value} value={value}
        disabled={value !== pitch && pitches.includes(value)}>{label(value)}</option>)}</select>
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

export default function App() {
  const { language, t } = usePreferences();
  const titlebar = useNativeTitlebar();
  const [initial] = useState(initialProject);
  const [history, setHistory] = useState<History>({ past: [], score: initial.score, future: [] });
  const score = history.score;
  const title = scoreTitleLabel(score.title, t);
  const [materials, setMaterials] = useState<Material[]>(initial.materials);
  const [attached, setAttached] = useState<string[]>([]);
  const [conversation, setConversation] = useState<ChatTurn[]>([]);
  const [codexSession, setCodexSession] = useState(() => initial.codexSession ?? newCodexSession());
  const [sourceReferences, setSourceReferences] = useState<SourceReference[]>([]);
  const [selection, setSelection] = useState<Selection>(initialSelection(initial.score));
  const [selectionRange, setSelectionRange] = useState<MeasureRange | null>(null);
  const [measureClipboard, setMeasureClipboard] = useState<MeasureClipboard | null>(null);
  const rangeAnchor = useRef<Selection | null>(null);
  const [ready, setReady] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [waveLaunch, setWaveLaunch] = useState<WaveLaunch>({ kind: 'standalone' });
  const [waveExporting, setWaveExporting] = useState(false);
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
  const [mode, setMode] = useState<'edit' | 'listen'>('edit');
  const [noteEntry, setNoteEntry] = useState(false);
  const [zoom, setZoom] = useState(100);
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [insertDuration, setInsertDuration] = useState(480);
  const [draggedDuration, setDraggedDuration] = useState<number | null>(null);
  const [insertPitch, setInsertPitch] = useState(60);
  const [loop, setLoop] = useState(false);
  const [metronome, setMetronome] = useState(false);
  const [recording, setRecording] = useState(false);
  const [projectEpoch, setProjectEpoch] = useState(0);
  const [menu, setMenu] = useState<'export' | 'track' | null>(null);
  const recordingRef = useRef<MediaRecorder | null>(null);
  const recordingPending = useRef(false);
  const projectInput = useRef<HTMLInputElement>(null);
  const materialInput = useRef<HTMLInputElement>(null);
  const project = useMemo<Project>(() => ({ version: 1, score, materials, conversation, codexSession, sourceReferences }),
    [score, materials, conversation, codexSession, sourceReferences]);
  const track = getTrack(score, selection.trackId);
  const visibleTracks = useMemo(() => staffTracks(score, track), [score, track]);
  const canAddPianoHand = track.instrument === 'piano' && !track.pianoPair && score.tracks.length < MAX_TRACKS;
  const bassStaff = trackClef(track) === 'bass';
  const missingHand = bassStaff ? '右手' : '左手';
  const canSplitPianoNotes = canAddPianoHand && track.measures.some(events =>
    events.some(event => event.pitches.some(pitch => bassStaff ? pitch >= 60 : pitch < 60)));
  const current = useMemo<Selection>(() => {
    const location = { trackId: track.id, bar: Math.min(selection.bar, barCount(score) - 1), start: selection.start };
    if (!selectedSlot(score, location)) {
      const contents = slots(track.measures[location.bar], barTicks(score.meter));
      location.start = (contents.find(slot => slot.start <= location.start && location.start < slot.start + slot.duration) ?? contents[0]).start;
    }
    return location;
  }, [score, track, selection]);
  const range = selectionRange && selectionRange.endBar < barCount(score)
    && selectionRange.trackIds.every(trackId => score.tracks.some(item => item.id === trackId)) ? selectionRange : null;
  const rangeHasNotes = range && score.tracks.some(item => item.measures.some((events, bar) => events.length > 0 && inMeasureRange(range, item.id, bar)));
  const active = selectedSlot(score, current);
  const note = eventAt(score, current);
  const capacity = barTicks(score.meter);
  const totalTicks = barCount(score) * capacity;
  const barsPerSystem = useMemo(() => track.measures.some((_, bar) =>
    new Set(visibleTracks.flatMap(item => slots(item.measures[bar], capacity).map(slot => slot.start))).size > 8) ? 2 : 4,
  [track, visibleTracks, capacity]);
  const playback = usePlayback(setError);
  const proposalPlayback = usePlayback(setError);
  const [auditionedProposal, setAuditionedProposal] = useState<ProposalAudition | null>(null);
  const activeAudition = proposalPlayback.playing || proposalPlayback.loading ? auditionedProposal : null;
  const transportWindow = playbackWindow(score, range ?? undefined);
  const materialPlayback = useMaterialPlayback(setError);
  const { playing: materialPlaying, stop: stopMaterial } = materialPlayback;
  const currentPlaybackBar = Math.min(barCount(score) - 1, Math.floor(playback.position / capacity));
  const playheadTick = materialPlaying === null && (playback.playing || playback.loading || playback.position > 0)
    ? playback.position : null;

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
      if (!await persistence.flush()) { event.preventDefault(); setError('当前修改尚未保存，请重试保存后再关闭。'); }
    });
    return () => { void subscription.then(dispose => dispose()).catch(() => {}); };
  }, [persistence]);
  useEffect(() => {
    const flushBackground = () => { if (document.visibilityState === 'hidden') void persistence.flush(); };
    document.addEventListener('visibilitychange', flushBackground);
    return () => { document.removeEventListener('visibilitychange', flushBackground); persistence.cancelTimer(); };
  }, [persistence]);

  useEffect(() => () => {
    const recorder = recordingRef.current;
    if (recorder) {
      recorder.onstop = null;
      recorder.stream.getTracks().forEach(track => track.stop());
    }
  }, []);

  function commit(candidate: Score) {
    try {
      validateScore(candidate);
      playback.stop();
      stopProposal();
      setHistory(previous => JSON.stringify(previous.score) === JSON.stringify(candidate) ? previous
        : { past: [...previous.past.slice(-39), previous.score], score: candidate, future: [] });
      setError('');
    } catch (failure) { setError(message(failure)); }
  }
  function edit(transform: () => Score) {
    try { commit(transform()); }
    catch (failure) { setError(message(failure)); }
  }
  function undo() {
    playback.stop();
    stopProposal();
    setHistory(previous => previous.past.length ? {
      past: previous.past.slice(0, -1), score: previous.past[previous.past.length - 1],
      future: [previous.score, ...previous.future],
    } : previous);
  }
  function redo() {
    playback.stop();
    stopProposal();
    setHistory(previous => previous.future.length ? {
      past: [...previous.past, previous.score], score: previous.future[0], future: previous.future.slice(1),
    } : previous);
  }
  function selectRange(anchor: Selection, end: Selection) {
    rangeAnchor.current = anchor;
    const next = measureRange(score, anchor, end);
    playback.stop();
    playback.seek(next.startBar * capacity);
    setSelectionRange(next);
    setSelection(end);
    if (track.id !== end.trackId) setInsertPitch(defaultPitch(getTrack(score, end.trackId)));
    setNoteEntry(false);
  }
  function focusSelection(next: Selection) {
    if (range) playback.stop();
    rangeAnchor.current = next;
    setSelectionRange(null);
    setSelection(next);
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
    select({ trackId: track.id, bar: next, start: slots(track.measures[next], capacity)[0].start }, extend);
    if (!extend && (!playback.playing || range)) playback.seek(next * capacity);
  }
  function sound(pitches: number[], instrument = track.instrument) {
    if (!playback.playing && !playback.loading && !activeAudition) void audition(instrument, pitches).catch(failure => setError(message(failure)));
  }
  function editEvent(location: Selection, duration: number, pitches: number[]) {
    try {
      const changed = writeEvent(score, location, duration, pitches);
      commit(changed);
      focusSelection(location);
      if (pitches.length) sound(pitches, getTrack(score, location.trackId).instrument);
    } catch (failure) { setError(message(failure)); }
  }
  function moveNote(source: Selection, destination: Selection, pitches: number[]) {
    try {
      const changed = moveEvent(score, source, destination, pitches);
      const moved = eventAt(changed, destination)!;
      commit(changed);
      focusSelection(destination);
      setInsertPitch(moved.pitches[0]);
      sound(moved.pitches, getTrack(score, destination.trackId).instrument);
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
      sound(entered.pitches, getTrack(score, location.trackId).instrument);
    } catch (failure) { setError(message(failure)); }
  }
  function chooseDuration(ticks: number) {
    setInsertDuration(ticks);
    if (note) editEvent(current, ticks, note.pitches);
    else if (active?.rest) setNoteEntry(true);
  }
  function toggleNoteEntry() {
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
        const gap = slots(track.measures[bar], capacity).find(slot => slot.rest && (bar !== current.bar || slot.start > current.start)
          && slot.start + insertDuration <= (track.measures[bar].find(event => event.start > slot.start)?.start ?? capacity));
        if (gap) { destination = { trackId: track.id, bar, start: gap.start }; available = gap; break; }
      }
      if (!available?.rest) { setError('当前小节之后没有空闲时值，可以添加小节或缩短音符。'); return; }
    }
    const pitch = track.instrument === 'drums' ? (Object.hasOwn(drumNames, insertPitch) ? insertPitch : 36) : insertPitch;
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
  function pastePassage() {
    if (!measureClipboard) return;
    try {
      const pasted = pasteMeasureRange(score, measureClipboard, { ...current, bar: range?.startBar ?? current.bar });
      const trackId = pasted.range.trackIds.includes(track.id) ? track.id : pasted.range.trackIds[0];
      const location = { trackId, bar: pasted.range.startBar, start: 0 };
      commit(pasted.score);
      setNoteEntry(false);
      setSelection(location);
      if (trackId !== track.id) setInsertPitch(defaultPitch(getTrack(pasted.score, trackId)));
      setSelectionRange(pasted.range);
      rangeAnchor.current = location;
      playback.seek(location.bar * capacity);
    } catch (failure) { setError(message(failure)); }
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
      commit(next);
      setSelectionRange(null);
      rangeAnchor.current = null;
      setSourceReferences(previous => previous.filter(reference => reference.startBar + reference.barCount <= index));
      setSelection({ trackId: track.id, bar: Math.min(index, barCount(next) - 1), start: 0 });
    } catch (failure) { setError(message(failure)); }
  }
  function addTrack(instrument: Instrument) {
    const count = instrument === 'piano' ? 2 : 1;
    if (score.tracks.length + count > MAX_TRACKS) return;
    const next = instrument === 'piano' ? newPianoTracks(barCount(score), t)
      : [newTrack(instrument, barCount(score), t(instrumentNames[instrument]))];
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
  function toggleMute(trackId: string) {
    edit(() => updateTrack(score, trackId, item => ({ ...item, muted: !item.muted })));
  }
  function playScore() {
    if (playback.playing || playback.loading) { playback.stop(); return; }
    stopProposal();
    stopMaterial();
    setError('');
    void playback.play(score, { loop, metronome, span: range ?? undefined });
  }
  function stopProposal() {
    proposalPlayback.stop(true);
    setAuditionedProposal(null);
  }
  function playProposal(audition: ProposalAudition, version: Score, span?: BarSpan) {
    playback.stop();
    stopMaterial();
    proposalPlayback.stop();
    proposalPlayback.seek(playbackWindow(version, span).start);
    setAuditionedProposal(audition);
    setError('');
    void proposalPlayback.play(version, { span });
  }
  function resetTransport() {
    playback.stop();
    stopProposal();
    playback.seek(transportWindow.start);
  }
  function playMaterial(material: Material) {
    playback.stop();
    stopProposal();
    materialPlayback.play(material);
  }
  async function playWaveReference() {
    if (materialPlaying === wavePreviewId) { stopMaterial(); return; }
    if (wavePreviewPending.current) return;
    wavePreviewPending.current = true;
    setWavePreviewLoading(true);
    try {
      wavePreviewUrl.current ??= await loadWaveReference();
      playback.stop();
      stopProposal();
      materialPlayback.play({ id: wavePreviewId, dataUrl: wavePreviewUrl.current });
    } catch (failure) { setError('无法读取 Wave 参考混音：' + message(failure)); }
    finally {
      wavePreviewPending.current = false;
      setWavePreviewLoading(false);
    }
  }
  async function ingest(files: File[]) {
    try {
      const imported = await Promise.all(files.map(readMaterial));
      setMaterials(previous => [...previous, ...imported].slice(0, 20));
      setAttached(previous => [...previous, ...imported.map(material => material.id)]);
      setError('');
    } catch (failure) { setError(message(failure)); }
  }
  async function toggleRecord() {
    const existing = recordingRef.current;
    if (existing?.state === 'recording') { existing.stop(); return; }
    if (recordingPending.current) return;
    recordingPending.current = true;
    try {
      if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) throw new Error('当前环境无法录音，请在桌面应用或受支持的浏览器中打开。');
      playback.stop();
      stopProposal();
      stopMaterial();
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      let recorder: MediaRecorder;
      try { recorder = new MediaRecorder(stream); }
      catch (failure) { stream.getTracks().forEach(track => track.stop()); throw failure; }
      const chunks: Blob[] = [];
      recordingRef.current = recorder;
      recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
      recorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
        recordingRef.current = null;
        setRecording(false);
        const mime = recorder.mimeType.split(';')[0] || 'audio/webm';
        const ext = mime.includes('mp4') ? 'm4a' : mime.includes('ogg') ? 'ogg' : 'webm';
        const file = new File(chunks, t('录音 {time}', { time: new Date().toLocaleTimeString(language, { hourCycle: 'h23' }).replaceAll(':', '-') }) + '.' + ext, { type: mime });
        if (file.size) void ingest([file]);
      };
      recorder.onerror = () => { stream.getTracks().forEach(track => track.stop()); setRecording(false); setError('录音发生错误'); };
      recorder.start();
      setRecording(true);
      setError('');
    } catch (failure) { setError('无法启动录音：' + message(failure)); }
    finally { recordingPending.current = false; }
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
    persistence.reset(waveLaunch.kind !== 'standalone' && workspace.file ? { ...workspace, file: null, dirty: true } : workspace);
    if (!starting) { playback.stop(true); stopProposal(); stopMaterial(); }
    setHistory({ past: [], score: project.score, future: [] });
    setMaterials(project.materials);
    setWaveManifest(null);
    setConversation(project.conversation ?? []);
    setCodexSession(project.codexSession ?? newCodexSession());
    setSourceReferences(project.sourceReferences ?? []);
    setAttached([]);
    setSelection(initialSelection(project.score));
    setSelectionRange(null);
    setMeasureClipboard(null);
    rangeAnchor.current = null;
    setDraggedDuration(null);
    setInsertPitch(defaultPitch(project.score.tracks[0]));
    setInsertDuration(480);
    setNoteEntry(false);
    setMode('edit');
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
    if (recording) { setError('请先停止录音并保存素材。'); return false; }
    if (!await persistence.flush()) { setError('当前修改尚未保存，请先保存项目。'); return false; }
    if (!persistence.dirty) return true;
    if (!desktop) return window.confirm(t('当前草稿尚未存为项目文件。确定切换到其他项目吗？'));
    const choice = await dialogMessage(t('当前修改尚未保存到项目文件。切换前是否保存？'), {
      title: t('保存乐谱'), buttons: { yes: t('保存'), no: t('不保存'), cancel: t('取消') }, kind: 'warning',
    });
    if (choice === t('保存') || choice === 'Yes') return saveProject(persistence.location !== null);
    return choice === t('不保存') || choice === 'No';
  }
  async function transitionProject(action: () => Promise<void>) {
    if (!ready || projectTransition.current || saveDialog.current) return;
    projectTransition.current = true;
    setChangingProject(true);
    try { await action(); }
    catch (failure) { setError('无法操作项目：' + message(failure)); }
    finally { projectTransition.current = false; setChangingProject(false); }
  }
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
      if (recording) { setError('请先停止录音并保存素材。'); return; }
      if (!await persistence.flush()) { setError('当前修改尚未保存，请重试。'); return; }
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
  function sendToWave() {
    setMenu(null);
    if (!desktop || waveLaunch.kind === 'invalid') return;
    return transitionProject(async () => {
      setWaveExporting(true);
      setError('');
      try {
        const manifest = await exportWaveAudio(score, range, waveLaunch.kind === 'task', t);
        if (manifest) setWaveManifest(manifest);
      } catch (failure) { setError('Wave 分轨导出失败：' + message(failure)); }
      finally { setWaveExporting(false); }
    });
  }

  const handleShortcut = useEffectEvent((event: KeyboardEvent) => {
    const editing = event.target instanceof HTMLElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName);
    if (event.metaKey || event.ctrlKey) {
      if (projectTransition.current && ['n', 'o', 's'].includes(event.key.toLowerCase())) { event.preventDefault(); return; }
      if (event.key.toLowerCase() === 'o') { event.preventDefault(); void chooseOpenProject(); return; }
      if (event.key.toLowerCase() === 'n') { event.preventDefault(); void newProject(); return; }
    }
    if (!editorOpen) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') { event.preventDefault(); void saveProject(event.shiftKey); return; }
    if (event.key === 'Escape' && noteEntry) { event.preventDefault(); setNoteEntry(false); return; }
    if (event.key === 'Escape' && activeAudition) { event.preventDefault(); stopProposal(); return; }
    if (event.key === 'Escape' && range) { event.preventDefault(); focusSelection(current); return; }
    if (editing) return;
    const key = event.key.toLowerCase();
    const command = (event.metaKey || event.ctrlKey) && !event.altKey;
    const scoreHasFocus = event.target instanceof Element && !!event.target.closest('.staff-editable, .bar-grid, .score-status');
    if (mode === 'edit' && command && !event.shiftKey && !event.repeat && scoreHasFocus && window.getSelection()?.isCollapsed !== false) {
      if (key === 'c') { event.preventDefault(); copyPassage(); return; }
      if (key === 'v' && measureClipboard) { event.preventDefault(); pastePassage(); return; }
    }
    if ((event.metaKey || event.ctrlKey) && key === 'z') { event.preventDefault(); if (event.shiftKey) redo(); else undo(); }
    else if (mode === 'edit' && event.key.toLowerCase() === 'v' && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault(); setNoteEntry(false);
    }
    else if (mode === 'edit' && event.key.toLowerCase() === 'n' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.repeat) {
      event.preventDefault(); toggleNoteEntry();
    }
    else if (mode === 'edit' && !range && event.key.toLowerCase() === 'r' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.repeat) {
      event.preventDefault(); toggleRest();
    }
    else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') { event.preventDefault(); transpose(event.key === 'ArrowUp' ? 1 : -1); }
    else if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); removeNote(); }
    else if (event.code === 'Space' && !(event.target instanceof Element && event.target.closest('button, [role="button"]'))) { event.preventDefault(); playScore(); }
  });
  useEffect(() => {
    const shortcuts = (event: KeyboardEvent) => handleShortcut(event);
    window.addEventListener('keydown', shortcuts);
    return () => window.removeEventListener('keydown', shortcuts);
  }, []);

  const TrackIcon = trackIcons[track.instrument];
  const saveLabel = saveStatus.phase === 'loading' ? '正在读取项目' : saveStatus.phase === 'pending'
    ? '等待自动保存' : saveStatus.phase === 'saving' ? '正在保存…' : saveStatus.phase === 'saved' ? '项目已保存'
      : saveStatus.phase === 'draft' ? '本机草稿已保存' : !saveStatus.dirty && saveStatus.file ? '项目已保存 · 草稿异常'
        : saveStatus.recoverySaved ? '草稿已保存 · 文件待保存' : '保存失败';
  const availablePitches = useMemo(() => track.instrument === 'drums' ? Object.keys(drumNames).map(Number)
    : Array.from({ length: track.instrument === 'guitar' ? 44 : 88 }, (_, index) => index + (track.instrument === 'guitar' ? 40 : 21)).reverse(),
  [track.instrument]);
  const displayedPitch = note?.pitches[0] ?? (availablePitches.includes(insertPitch) ? insertPitch : availablePitches[0]);
  const selectedDuration = active?.duration ?? insertDuration;
  const toolbarDuration = noteEntry ? insertDuration : selectedDuration;
  const restToggleLabel = t(active?.rest ? '转为音符' : '转为休止符');
  const selectedMeasure = t('第 {n} 小节', { n: current.bar + 1 });
  const selectedTrack = trackLabel(track, t);
  const pitchText = (pitch: number) => track.instrument === 'drums' ? t(drumNames[pitch]) : pitchName(pitch);
  const restToggleIcon = active?.rest ? <Music2 size={17}/> : <RestGlyph/>;
  const selectionPanel = <div className="detail-panel">
    <div className="detail-heading"><TrackIcon size={18}/><h3>{range ? rangeLabel(score, range, t) : selectedTrack + ' · ' + selectedMeasure}</h3></div>
    {range ? <>
      <div className="panel-buttons">
        <button className="secondary-button" disabled={!rangeHasNotes} onClick={removeNote}><Trash2 size={14}/> {t('清空选区')}</button>
        <button className="secondary-button" onClick={() => select(current)}>{t('取消选区')}</button>
      </div>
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
    {note && <ChordPitchControls pitches={note.pitches} choices={availablePitches} instrument={track.instrument} t={t}
      onEdit={pitches => editEvent(current, note.duration, pitches)}/>}
    <div className="panel-buttons">
      <button className="secondary-button" disabled={!active} onClick={toggleRest} title={restToggleLabel + ' (R)'} aria-keyshortcuts="R">{restToggleIcon} {restToggleLabel}</button>
      {note && <><button className="secondary-button" onClick={addNote}><Plus size={15}/> {t('添加到空拍')}</button>
        <button className="secondary-button" onClick={() => sound(note.pitches)}><Play size={14}/> {t('试听')}</button></>}
    </div></>}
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
      {instruments.map(instrument => <option key={instrument} value={instrument}>{t(instrumentNames[instrument])}</option>)}</select></label>
    {track.instrument === 'piano' && <label className="field-label">{t('谱号')}<select value={trackClef(track)} disabled={!!track.pianoPair}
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
      <label>{t('拍号')}<select value={score.meter} onChange={event => commit({ ...score, meter: event.target.value as Score['meter'] })}>{meters.map(meter => <option key={meter}>{meter}</option>)}</select></label>
      <label>{t('速度')}<input key={score.bpm} type="number" min="30" max="300" defaultValue={score.bpm} onBlur={event => commit({ ...score, bpm: Number(event.target.value) })}/></label>
      <label>{t('小节数')}<input readOnly value={barCount(score)}/></label>
    </div>
    <div className="panel-buttons"><button className="secondary-button" onClick={() => void exportScore('musicxml')}><Download size={14}/> MusicXML</button>
      <button className="secondary-button" onClick={() => void exportScore('mid')}><Download size={14}/> MIDI</button></div>
  </div>;

  const materialPanel = <div className="detail-panel">
    <div className="detail-heading"><FileAudio size={18}/><h3>{t('创作素材')}</h3></div>
    <div className="panel-buttons"><button className="secondary-button" onClick={() => materialInput.current?.click()}><Plus size={15}/> {t('导入音频')}</button>
      <button className={'secondary-button ' + (recording ? 'recording' : '')} onClick={() => void toggleRecord()}>{recording ? <Square size={14}/> : <Mic size={15}/>} {recording ? t('停止录音') : t('录音')}</button></div>
    {materials.length ? <div className="materials-list">{materials.map(material => <div className="material-detail" key={material.id}>
      <FileAudio size={18}/><div><strong>{material.name}</strong><small>{sizeLabel(material.size)}</small></div>
      <IconButton label={materialPlaying === material.id ? t('暂停音频') : t('播放音频')} onClick={() => playMaterial(material)}>{materialPlaying === material.id ? <Pause size={15}/> : <Play size={15}/>}</IconButton>
      <IconButton label={attached.includes(material.id) ? t('移除会话附件') : t('附加到会话')} active={attached.includes(material.id)} onClick={() => toggleAttachment(material.id)}>{attached.includes(material.id) ? <Check size={15}/> : <Plus size={15}/>}</IconButton>
      <IconButton label={t('删除 {name}', { name: material.name })} onClick={() => removeMaterial(material.id)}><Trash2 size={14}/></IconButton>
    </div>)}</div> : <p className="muted">{t('录制或导入一段旋律 Demo。')}</p>}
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
      disabled: changingProject || !score.tracks.some(item => !item.muted), busy: waveExporting, onExport: () => void sendToWave(),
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
        <button aria-pressed={mode === 'edit'} className={mode === 'edit' ? 'active' : ''} onClick={() => setMode('edit')}>{t('乐谱编辑')}</button>
        <button aria-pressed={mode === 'listen'} className={mode === 'listen' ? 'active' : ''} onClick={() => {
          setMode('listen'); setNoteEntry(false);
        }}>{t('合成试听')}</button>
      </div>
      <div className="header-actions" data-tauri-drag-region="false">
        <IconButton label={t('撤销')} disabled={!history.past.length} onClick={undo}><Undo2 size={18}/></IconButton>
        <IconButton label={t('重做')} disabled={!history.future.length} onClick={redo}><Redo2 size={18}/></IconButton>
        <span className="separator"/>
        <IconButton className="new-project-button" label={t('新建乐谱')} disabled={!ready || changingProject} onClick={() => void newProject()}><FilePlus2 size={18}/></IconButton>
        <IconButton label={t('保存项目')} disabled={!ready || changingProject} onClick={() => void saveProject()}><Save size={18}/></IconButton>
        <IconButton label={t('打开项目')} disabled={!ready || changingProject} onClick={() => void chooseOpenProject()}><FolderOpen size={19}/></IconButton>
        <span className="separator"/>
        <div className="menu-anchor"><button className="text-button" aria-expanded={menu === 'export'} onClick={() => setMenu(menu === 'export' ? null : 'export')}><Download size={17}/> {t('导出')} <ChevronDown size={13}/></button>
          {menu === 'export' && <div className="popup-menu right"><button onClick={() => void exportScore('musicxml')}>{t('MusicXML 乐谱')}</button><button onClick={() => void exportScore('mid')}>{t('MIDI 文件')}</button>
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
        <div className="sidebar-heading"><ListMusic size={19}/><h2>{t('音轨')}</h2>
          <div className="menu-anchor"><IconButton label={t('添加音轨')} onClick={() => setMenu(menu === 'track' ? null : 'track')}><Plus size={19}/></IconButton>
            {menu === 'track' && <div className="popup-menu">{canSplitPianoNotes &&
              <button onClick={() => addOtherPianoHand(true)}><Piano size={16}/> {t('按中央 C 拆分双手')}</button>}{canAddPianoHand &&
              <button onClick={() => addOtherPianoHand()}><Plus size={16}/> {t('为当前钢琴添加{hand}谱表', { hand: t(missingHand) })}</button>}{instruments.map(instrument => {
              const Icon = trackIcons[instrument];
              return <button key={instrument} disabled={score.tracks.length + (instrument === 'piano' ? 2 : 1) > MAX_TRACKS}
                onClick={() => addTrack(instrument)}><Icon size={16}/>{instrument === 'piano'
                  ? t('{instrument}（双手）', { instrument: t(instrumentNames[instrument]) }) : t(instrumentNames[instrument])}</button>;
            })}</div>}
          </div>
        </div>
        <div className="track-list">
          {score.tracks.map((item, index) => {
            const Icon = trackIcons[item.instrument];
            const name = trackLabel(item, t);
            const hand = pianoHand(item);
            return <div key={item.id} className={'track-row ' + (item.id === track.id ? 'selected' : '')}>
              <button className="track-select" onClick={() => {
                select({ trackId: item.id, bar: current.bar, start: 0 });
              }} aria-label={t('选择音轨 {name}', { name })}>
                <span className={'track-icon ' + colors[item.instrument]}><Icon size={20}/></span>
                <span className="track-text"><strong>{name}</strong><small>{t(instrumentNames[item.instrument])}{hand ? ' · ' + t(hand) : ''}</small></span>
              </button>
              <IconButton label={t(item.muted ? '取消静音 {name}' : '静音 {name}', { name })} active={item.muted} onClick={() => toggleMute(item.id)}>
                {item.muted ? <VolumeX size={15}/> : <Volume2 size={15}/>}
              </IconButton>
              <div className="track-mini" aria-hidden="true">{item.measures.map((bar, barIndex) => <span key={barIndex} className={bar.length ? 'has-notes' : ''} style={{ opacity: bar.length ? .45 + Math.min(.55, bar.length * .1) : 1 }}/>)}</div>
              <span className="track-index">{index + 1}</span>
            </div>;
          })}
        </div>
        <section className="sidebar-section">
          <div className="section-heading"><h3>{t('小节')}</h3><span>{barCount(score)}</span>
            <div className="section-actions"><IconButton label={t('添加小节')} onClick={() => changeBar(true)}><Plus size={16}/></IconButton>
            <IconButton label={t('删除小节')} disabled={barCount(score) <= 1} onClick={() => changeBar(false)}><Minus size={16}/></IconButton></div></div>
          <div className="bar-grid">{track.measures.map((events, bar) => <button key={bar} aria-label={t('第 {n} 小节', { n: bar + 1 })}
            className={(current.bar === bar || (range && inMeasureRange(range, track.id, bar)) ? 'selected ' : '') + (playback.playing && currentPlaybackBar === bar ? 'playing' : '')}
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
          </div>)}</div> : <div className="empty-materials"><AudioLines size={22}/><span>{t('录音或导入 Demo')}</span></div>}
          <button className={'record-button ' + (recording ? 'recording' : '')} onClick={() => void toggleRecord()}>{recording ? <Square size={15} fill="currentColor"/> : <Mic size={16}/>} {recording ? t('停止录音') : t('开始录音')}</button>
        </section>
      </aside>
      <main className="main-editor">
        <div className="transport-toolbar">
          <div className="transport-controls">
            <IconButton label={t(range ? '返回选区开头' : '返回开头')} onClick={() => { resetTransport(); if (!range) selectBar(0); }}><SkipBack size={17}/></IconButton>
            <button className="play-button" aria-label={playback.loading ? t('取消加载') : playback.playing ? t('暂停乐谱') : t('播放乐谱')} onClick={playScore}>
              {playback.loading ? <Loader2 size={17} className="spin"/> : playback.playing ? <Pause size={17} fill="currentColor"/> : <Play size={17} fill="currentColor"/>}
            </button>
            <IconButton label={t('停止播放')} onClick={resetTransport}><Square size={15}/></IconButton>
            <IconButton label={t(range ? '循环选区' : '循环播放')} active={loop} pressed={loop} onClick={() => { playback.stop(); setLoop(value => !value); }}><Repeat2 size={19}/></IconButton>
            <IconButton label={t('节拍器')} active={metronome} pressed={metronome} onClick={() => { playback.stop(); setMetronome(value => !value); }}><Metronome size={18}/></IconButton>
          </div>
          <span className="separator"/>
          <label className="tempo-control">♩ <input aria-label={t('播放速度 BPM')} key={score.bpm} defaultValue={score.bpm} type="number" min="30" max="300"
            onBlur={event => commit({ ...score, bpm: Number(event.target.value) })} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }}/><span>BPM</span></label>
          {range && <span className="transport-range" title={t('播放所选小节')}>{range.startBar === range.endBar
            ? t('第 {n} 小节', { n: range.startBar + 1 }) : t('第 {start}–{end} 小节', { start: range.startBar + 1, end: range.endBar + 1 })}</span>}
          <div className="transport-time"><span>{formatTime(playback.position / PPQ * 60 / score.bpm)}</span><span className="muted"> / {formatTime(totalTicks / PPQ * 60 / score.bpm)}</span></div>
        </div>
        {mode === 'edit' ? <div className="notation-toolbar" aria-label={t('乐谱编辑工具')}>
          <button type="button" className={'icon-button' + (!noteEntry ? ' active' : '')} aria-label={t('鼠标选择')} aria-pressed={!noteEntry}
            title={t('鼠标选择 (V / Esc)')} onClick={() => { setNoteEntry(false); setDraggedDuration(null); }}><MousePointer2 size={17}/></button>
          <button className="text-button compact note-entry-button" aria-pressed={noteEntry} aria-label={t('音符输入')}
            onClick={toggleNoteEntry} title={noteEntry ? t('退出音符输入 (Esc)') : t('音符输入 (N)')}>
            <Plus size={16}/><span>{t('输入音符')}</span>
          </button>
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
          <IconButton label={t('降低半音')} disabled={track.instrument === 'drums'} onClick={() => transpose(-1)}><Minus size={17}/></IconButton>
          <select className="pitch-select" aria-label={t('选中音高')} value={displayedPitch} onChange={event => choosePitch(Number(event.target.value))}>
            {availablePitches.map(pitch => <option key={pitch} value={pitch}>{track.instrument === 'drums' ? t(drumNames[pitch]) : pitchName(pitch)}</option>)}</select>
          <IconButton label={t('升高半音')} disabled={track.instrument === 'drums'} onClick={() => transpose(1)}><Plus size={17}/></IconButton>
          <span className="separator"/>
          <IconButton label={range ? t('清空选区音符') : t('删除选中音符')} disabled={range ? !rangeHasNotes : !note} onClick={removeNote}><Trash2 size={16}/></IconButton>
          <div className="notation-right">
            <select aria-label={t('调号')} value={score.key} onChange={event => commit({ ...score, key: event.target.value as Score['key'] })}>{keys.map(key => <option key={key}>{key}</option>)}</select>
            <select aria-label={t('拍号')} value={score.meter} onChange={event => commit({ ...score, meter: event.target.value as Score['meter'] })}>{meters.map(meter => <option key={meter}>{meter}</option>)}</select>
          </div>
        </div> : <div className="notation-toolbar listen-toolbar"><Headphones size={17}/><span>{t('合成试听')}</span>
          <span className="separator"/>{score.tracks.map(item => <button key={item.id} className={item.muted ? 'mixer-muted' : 'mixer-on'} onClick={() => toggleMute(item.id)}>{item.muted ? <VolumeX size={15}/> : <Volume2 size={15}/>} {trackLabel(item, t)}</button>)}</div>}
        <button className="pane-toggle left" onClick={() => setLeftOpen(value => !value)} title={leftOpen ? t('收起音轨栏') : t('展开音轨栏')} aria-label={leftOpen ? t('收起音轨栏') : t('展开音轨栏')}>{leftOpen ? <ChevronLeft size={16}/> : <ChevronRight size={16}/>}</button>
        <button className="pane-toggle right" onClick={() => setRightOpen(value => !value)} title={rightOpen ? t('收起会话栏') : t('展开会话栏')} aria-label={rightOpen ? t('收起会话栏') : t('展开会话栏')}>{rightOpen ? <ChevronRight size={16}/> : <ChevronLeft size={16}/>}</button>
        <div className="score-scroll">
          <div className="paper-wrap" style={{ width: zoom + '%' }}>
            <section className="score-paper" aria-label={t('五线谱')}>
              <div className="score-title-area">
                <input className="score-title" aria-label={t('曲名')} value={title} onChange={event => event.target.value.trim() && commit({ ...score, title: event.target.value })}/>
                <div className="score-attribution"><span>♩ = {score.bpm}</span><input aria-label={t('作曲者')} placeholder={t('作曲')} value={score.composer} onChange={event => commit({ ...score, composer: event.target.value })}/></div>
              </div>
              <div className="score-part"><TrackIcon size={16}/> {track.pianoPair ? t('钢琴') : selectedTrack} <span>{track.pianoPair ? t('右手 · 左手') : t(instrumentNames[track.instrument])}</span>
                {canSplitPianoNotes ? <button className="secondary-button" title={t('C4 以下的音符分配至左手，C4 及以上分配至右手')}
                  onClick={() => addOtherPianoHand(true)}><Piano size={13}/> {t('拆分为双手谱表')}</button>
                  : canAddPianoHand && <button className="secondary-button" onClick={() => addOtherPianoHand()}><Plus size={13}/> {t('添加{hand}谱表', { hand: t(missingHand) })}</button>}
              </div>
              <Suspense fallback={<div className="staff-loading" role="status"><Loader2 size={16} className="spin"/> {t('正在排版乐谱…')}</div>}>
                <Staff score={score} tracks={visibleTracks} selection={current} range={range} soundingTick={playback.playing ? playback.position : null}
                  playheadTick={playheadTick}
                  editable={mode === 'edit'} entryDuration={mode === 'edit' && noteEntry ? insertDuration : null}
                  draggedDuration={draggedDuration} onSelect={select} onSelectRange={selectRange} onMove={moveNote} onInsert={insertOnStaff}
                  barsPerSystem={barsPerSystem}/>
              </Suspense>
            </section>
          </div>
        </div>
        <div className="score-status"><div className="selected-label"><span className="selection-indicator"/>
          {range ? <>{rangeLabel(score, range, t)} <span className="muted">· {quantity(language, range.endBar - range.startBar + 1, '小节', 'measure')} · {t('Esc 取消')}</span></> : noteEntry
            ? <>{t('音符输入')} <span className="muted">· {t(durationLabel(insertDuration))} · {t('点击谱面 · Esc 退出')}</span></>
            : <>{selectedTrack} · {selectedMeasure} <span className="muted">· {active ? noteLabel(track, active.pitches, t) : t('休止符')} · R {restToggleLabel} · {t('Shift 点击选段')}</span></>}
          </div>
          <div className="score-pagination"><IconButton label={t('上一小节')} disabled={current.bar === 0} onClick={() => selectBar(current.bar - 1)}><ChevronLeft size={17}/></IconButton>
            <span>{current.bar + 1} / {barCount(score)}</span><IconButton label={t('下一小节')} disabled={current.bar === barCount(score) - 1} onClick={() => selectBar(current.bar + 1)}><ChevronRight size={17}/></IconButton></div>
        </div>
        <input className="playback-seek" type="range" aria-label={t('播放进度')} min={transportWindow.start} max={transportWindow.end} step={1}
          value={Math.max(transportWindow.start, Math.min(transportWindow.end, playback.position))}
          onChange={event => { playback.stop(); stopProposal(); playback.seek(Number(event.target.value)); }}/>
      </main>
      <CodexDock key={projectEpoch} score={score} selection={current} range={range} materials={materials} attached={attached} turns={conversation} setTurns={setConversation}
        session={codexSession} setSession={setCodexSession} sourceReferences={sourceReferences} setSourceReferences={setSourceReferences}
        onAttach={() => materialInput.current?.click()} onToggleAttachment={toggleAttachment} onRecord={() => void toggleRecord()} recording={recording}
        onApply={commit} onAudition={playProposal} activeAudition={activeAudition} onStopAudition={stopProposal}
        selectionPanel={selectionPanel} scorePanel={scorePanel} materialsPanel={materialPanel}/>
    </div>
    {error && <div className="toast" role="alert" onClick={() => setError('')}>{t(error)}<button onClick={() => setError('')} aria-label={t('关闭提示')}>×</button></div>}
    <footer className="app-footer"><span><Library size={14}/> {quantity(language, score.tracks.length, '音轨', 'track')} · {quantity(language, barCount(score), '小节', 'measure')}</span><span>{score.key} · {score.meter}</span>
      <span className="footer-separator"/><span><Minus size={13}/><input type="range" min="80" max="140" value={zoom}
        aria-label={t('缩放比例')} onChange={event => setZoom(Number(event.target.value))}/><Plus size={13}/></span><span>{zoom}%</span>
      <button onClick={() => setZoom(100)}>{t('适应')}</button><span className="footer-spacer"/>
      {waveLaunch.kind === 'standalone' && (waveExporting || waveManifest) && <span className="wave-export-status" role="status" title={waveManifest ?? undefined}>{t(waveExporting ? '正在导出分轨…' : 'Wave 分轨包已导出')}</span>}
      <span className="save-status" role="status" title={saveStatus.detail ? t(saveStatus.detail) : saveStatus.file?.path}><span className={'saved-dot ' + saveStatus.phase}/>{t(saveLabel)}</span><strong>RHYTHM v0.1.0</strong></footer>
  </div>;
}
