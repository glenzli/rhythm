import { Channel, invoke } from '@tauri-apps/api/core';
import { Circle, Piano, Square } from 'lucide-react';
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import type { Translate } from '../i18n';
import { applyMidiTake, midiAction, MidiCapture, midiRecordingTarget, type MidiInputEvent } from '../music/midiCapture';
import { openPianoMonitor } from '../music/playback';
import { pitchName, type Score, type Selection } from '../music/score';

type Take = ReturnType<MidiCapture['finish']>;
interface Device { id: number; name: string }
interface Connection {
  id: string;
  device: number;
  monitor?: Awaited<ReturnType<typeof openPianoMonitor>>;
  pedals: Set<number>;
  lastTime: number;
}
interface Props {
  score: Score; selection: Selection; t: Translate;
  onApply: (score: Score, selection: Selection, warnings: string[]) => void;
  onProtect: (protect: boolean) => void;
  onClose: () => void;
}

function detail(error: unknown) { return error instanceof Error ? error.message : String(error); }
const splitNotes = Array.from({ length: 25 }, (_, index) => 48 + index);

export default function MidiRecordingDialog({ score, selection, t, onApply, onProtect, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const alive = useRef(false);
  const connection = useRef<Connection | null>(null);
  const capture = useRef<MidiCapture | null>(null);
  const stopTimeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const takeTimeout = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastNote = useRef<{ pitch: number; velocity: number } | null>(null);
  const frame = useRef(0);
  const [devices, setDevices] = useState<Device[]>([]);
  const [device, setDevice] = useState<number | null>(null);
  const [linked, setLinked] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [phase, setPhase] = useState<'idle' | 'armed' | 'recording' | 'stopping'>('idle');
  const [take, setTake] = useState<Take | null>(null);
  const [split, setSplit] = useState(60);
  const [pedal, setPedal] = useState(false);
  const [activity, setActivity] = useState<{ note: typeof lastNote.current; count: number }>({ note: null, count: 0 });
  const [notice, setNotice] = useState('');
  const target = midiRecordingTarget(score, selection.trackId, selection.bar);
  const active = phase !== 'idle';
  const enabled = linked && !connecting;
  const selected = devices.find(item => item.id === device)?.id ?? devices[0]?.id;

  function releaseConnection() {
    const previous = connection.current;
    connection.current = null;
    if (!previous) return;
    previous.monitor?.close();
    void invoke('midi_disconnect', { session: previous.id }).catch(() => {});
  }

  useLayoutEffect(() => {
    const element = dialog.current;
    alive.current = true;
    element?.showModal();
    return () => {
      alive.current = false;
      clearTimeout(stopTimeout.current);
      clearTimeout(takeTimeout.current);
      cancelAnimationFrame(frame.current);
      releaseConnection();
      element?.close();
    };
  }, []);

  function finish(timeMs: number) {
    clearTimeout(stopTimeout.current);
    clearTimeout(takeTimeout.current);
    const result = capture.current?.finish(timeMs);
    capture.current = null;
    setPhase('idle');
    if (result?.notes.length) setTake(result);
    else {
      setNotice(t('这次没有录到音符'));
      onProtect(false);
    }
  }

  function interrupted(prev: Connection) {
    const captured = Boolean(capture.current?.noteCount || take);
    if (capture.current) finish(prev.lastTime);
    releaseConnection();
    setLinked(false);
    setConnecting(false);
    setPedal(false);
    setNotice(t(captured ? 'MIDI 输入已中断，已保留收到的音符' : 'MIDI 输入已中断'));
  }

  const refresh = useEffectEvent(async () => {
    try {
      const next = await invoke<Device[]>('midi_devices');
      if (!alive.current) return;
      setDevices(current => current.length === next.length
        && current.every((device, index) => device.id === next[index].id && device.name === next[index].name) ? current : next);
      const prev = connection.current;
      if (prev && !next.some(device => device.id === prev.device)) interrupted(prev);
    } catch (error) {
      if (alive.current) setNotice(t('无法读取 MIDI 设备（{detail}）', { detail: detail(error) }));
    }
  });
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 1200);
    return () => clearInterval(timer);
  }, []);

  function receive(input: Connection, event: MidiInputEvent) {
    if (connection.current !== input) return;
    if (event.kind === 'interrupted') { interrupted(input); return; }
    if (event.kind === 'stop') { if (capture.current) finish(event.timeMs); return; }
    input.lastTime = Math.max(input.lastTime, event.timeMs);
    const action = midiAction(event);
    if (!action) return;
    if (action.kind === 'pedal') {
      if (action.down) input.pedals.add(action.channel);
      else input.pedals.delete(action.channel);
      const down = input.pedals.size > 0;
      input.monitor?.sustain(down);
      capture.current?.sustain(down, event.timeMs);
      setPedal(down);
      return;
    }
    const recording = capture.current;
    if (recording) {
      const first = recording.startedAt === undefined;
      recording.keys(action, event.timeMs);
      if (first && recording.startedAt !== undefined) {
        setPhase('recording');
        const end = recording.startedAt + target.limitMs;
        takeTimeout.current = setTimeout(() => {
          if (capture.current !== recording) return;
          finish(end);
          setNotice(t('录音已到达乐谱的小节上限'));
        }, target.limitMs);
      }
    }
    try { input.monitor?.keys(action); }
    catch (error) { setNotice(t('钢琴返听暂时不可用（{detail}）', { detail: detail(error) })); }
    if (action.kind === 'on') lastNote.current = action;
    if (!frame.current) frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      setActivity({ note: lastNote.current, count: capture.current?.noteCount ?? 0 });
    });
  }

  async function connect() {
    if (selected === undefined) return;
    setNotice('');
    setConnecting(true);
    setDevice(selected);
    const input: Connection = { id: crypto.randomUUID(), device: selected, pedals: new Set(), lastTime: 0 };
    connection.current = input;
    try {
      const monitor = await openPianoMonitor(score, error => {
        if (connection.current === input) setNotice(t('钢琴返听暂时不可用（{detail}）', { detail: detail(error) }));
      });
      if (connection.current !== input) { monitor.close(); return; }
      input.monitor = monitor;
      await invoke('midi_connect', { device: selected, session: input.id,
        events: new Channel<MidiInputEvent>(event => receive(input, event)) });
      if (connection.current !== input) {
        await invoke('midi_disconnect', { session: input.id });
        return;
      }
      setLinked(true);
    } catch (error) {
      if (connection.current !== input) return;
      releaseConnection();
      setNotice(t('无法连接 MIDI 键盘（{detail}）', { detail: detail(error) }));
    } finally {
      if (alive.current && (!connection.current || connection.current === input)) setConnecting(false);
    }
  }

  function arm() {
    const input = connection.current;
    if (!input || !target.available) return;
    capture.current = new MidiCapture(input.pedals.size > 0, target.limitMs);
    setPhase('armed');
    setNotice('');
    setActivity({ note: lastNote.current, count: 0 });
    onProtect(true);
  }

  async function stop() {
    const input = connection.current;
    if (!input || !capture.current) return;
    setPhase('stopping');
    stopTimeout.current = setTimeout(() => {
      if (connection.current === input && capture.current) interrupted(input);
    }, 2500);
    try { await invoke('midi_mark_stop', { session: input.id }); }
    catch { if (connection.current === input && capture.current) interrupted(input); }
  }

  function apply() {
    if (!take) return;
    try {
      const result = applyMidiTake(score, selection.trackId, selection.bar, split, take, t);
      onProtect(false);
      onApply(result.score, { trackId: result.trackId, bar: selection.bar, start: 0 }, result.warnings);
    } catch (error) { setNotice(t(detail(error))); }
  }

  function close() {
    if (capture.current || take) return;
    onClose();
  }

  return <dialog ref={dialog} className="clipping-dialog midi-dialog" aria-labelledby="midi-title"
    onCancel={event => { event.preventDefault(); close(); }}>
    <h2 id="midi-title"><Piano size={17} aria-hidden="true"/> {t('MIDI 键盘')}</h2>
    <div className="midi-device">
      <label>{t('MIDI 输入设备')}<select value={selected ?? ''} disabled={connecting || linked || !devices.length}
        onChange={event => setDevice(Number(event.target.value))}>
        {!devices.length && <option value="">{t('未发现 MIDI 键盘')}</option>}
        {devices.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}
      </select></label>
      <button className="secondary-button" disabled={connecting || active || selected === undefined}
        onClick={() => {
          if (!linked) { void connect(); return; }
          releaseConnection();
          setLinked(false);
          setPedal(false);
        }}>{t(connecting ? '正在载入钢琴音色…' : linked ? '断开 MIDI' : '连接 MIDI')}</button>
    </div>
    <div className="midi-activity" aria-label={t('键盘与踏板状态')}>
      <span>{activity.note ? `${pitchName(activity.note.pitch)} · ${t('力度')} ${activity.note.velocity}` : '—'}</span>
      <span data-down={pedal}>{t(pedal ? '踏板踩下' : '踏板抬起')}</span>
    </div>
    <div className="midi-target">
      <label>{t('双手分界音')}<select value={split} disabled={active} title={t('分界音及以上归右手')}
        onChange={event => setSplit(Number(event.target.value))}>
        {splitNotes.map(pitch => <option key={pitch} value={pitch}>{pitchName(pitch)}</option>)}
      </select></label>
      <span>{t('第 {n} 小节', { n: selection.bar + 1 })} · {target.bpm} BPM<br/>
        {t(target.emptyPair ? '写入当前空白双手谱' : '新增双手钢琴谱表')}</span>
    </div>
    <p className="midi-hint" role="status">{t(
      phase === 'armed' ? '等待第一个音符，弹下即开始录制'
        : phase === 'stopping' ? '正在收尾…'
          : phase === 'recording' ? '正在录制 · {n} 个音符'
            : take ? '已录入 {n} 个音符，写入后可在谱面编辑和试听'
              : enabled ? '可以直接弹奏试听。录音保留力度和踏板，音符对齐到十六分音符'
                : '接上键盘后选择设备并连接',
      { n: take?.notes.length ?? activity.count },
    )}</p>
    {(!target.available || notice) && <p className="midi-notice" role="alert">{notice || t('需要两个空余谱表才能录制钢琴')}</p>}
    <div className="clipping-dialog-actions">
      {!active && <button className="secondary-button" onClick={() => {
        onProtect(false);
        onClose();
      }}>{t(take ? '放弃录音' : '关闭')}</button>}
      {active ? <button className="primary-button" disabled={phase === 'stopping'} onClick={() => void stop()}>
        <Square size={13} fill="currentColor"/> {t('停止 MIDI 录制')}</button>
        : take ? <button className="primary-button" onClick={apply}>{t('写入乐谱')}</button>
          : <button className="primary-button" disabled={!enabled || !target.available} onClick={arm}>
            <Circle size={13} fill="currentColor"/> {t('开始 MIDI 录制')}</button>}
    </div>
  </dialog>;
}
