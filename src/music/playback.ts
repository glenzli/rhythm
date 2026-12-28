import { useCallback, useEffect, useRef, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { audioContext, AudioOutputChangedError, AudioOutputUnavailableError, isCurrentAudioContext, OUTPUT_SETTLE_MS, resetAudioContext } from './audioOutput';
import { barTicks, PPQ, type Instrument, type Score } from './score';
import { PlaybackPlan, playbackTick, playbackWindow, type BarSpan } from './playbackPlan';

interface Sample { instrument: Instrument; midi: number; file: string }
interface Bank { samples: Sample[] }
let decoder: OfflineAudioContext | undefined;
let bankPromise: Promise<Bank> | undefined;
const buffers = new Map<string, Promise<AudioBuffer>>();
const scoreGain = .75;
export const WAVE_SAMPLE_RATE = 48_000;
const lookaheadSeconds = 1.1;
const schedulerIntervalMs = 45;

const sampleBase = () => new URL('samples/', document.baseURI);
function fetchBank() {
  bankPromise ??= fetch(new URL('manifest.json', sampleBase())).then(async response => {
    if (!response.ok) throw new Error('音源清单加载失败');
    return response.json() as Promise<Bank>;
  }).catch(error => { bankPromise = undefined; throw error; });
  return bankPromise;
}
function sampleFor(bank: Bank, instrument: Instrument, midi: number) {
  const choices = bank.samples.filter(sample => sample.instrument === instrument);
  const sample = choices.reduce<Sample | undefined>((nearest, item) =>
    !nearest || Math.abs(item.midi - midi) < Math.abs(nearest.midi - midi) ? item : nearest, undefined);
  if (!sample) throw new Error('缺少所选乐器的采样');
  return sample;
}
function getBuffer(sample: Sample) {
  const existing = buffers.get(sample.file);
  if (existing) return existing;
  const pending = fetch(new URL(sample.file, sampleBase())).then(async response => {
    if (!response.ok) throw new Error('音源加载失败：' + sample.file);
    // The bundled samples are 44.1 kHz. Decode independently of the live output.
    decoder ??= new OfflineAudioContext(1, 1, 44100);
    return decoder.decodeAudioData(await response.arrayBuffer());
  }).catch(error => { buffers.delete(sample.file); throw error; });
  buffers.set(sample.file, pending);
  return pending;
}

interface SoundEvent { instrument: Instrument; pitch: number; tick: number; duration: number; level: number }
export function scoreSounds(score: Score): SoundEvent[] {
  const measureTicks = barTicks(score.meter);
  return score.tracks.filter(track => !track.muted).flatMap(track => track.measures.flatMap((events, bar) =>
    events.flatMap(event => event.pitches.map(pitch => ({
      instrument: track.instrument,
      pitch,
      tick: bar * measureTicks + event.start,
      duration: event.duration,
      level: track.instrument === 'piano' ? .65 : track.instrument === 'guitar' ? .43 : .4,
    }))),
  ));
}

function schedule(ctx: BaseAudioContext, destination: AudioNode, buffer: AudioBuffer, sample: Sample,
  pitch: number, at: number, duration: number, level: number, elapsed = 0, limit = Infinity) {
  const rate = 2 ** ((pitch - sample.midi) / 12);
  const bufferOffset = elapsed * rate;
  if (bufferOffset >= buffer.duration || at >= limit) return null;
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.playbackRate.value = rate;
  const gain = ctx.createGain();
  const end = sample.instrument === 'drums' ? at + Math.min(buffer.duration, 2.5) : at + duration;
  const release = sample.instrument === 'piano' ? .19 : .11;
  const attack = Math.min(at + .004, (at + limit) / 2);
  gain.gain.setValueAtTime(0, at);
  gain.gain.linearRampToValueAtTime(level, attack);
  gain.gain.setValueAtTime(level, Math.min(Math.max(at + .005, end), Math.max(attack, limit - .006)));
  gain.gain.linearRampToValueAtTime(0, Math.min(Math.max(at + .006, end + release), limit));
  source.connect(gain);
  gain.connect(destination);
  source.onended = () => { source.disconnect(); gain.disconnect(); };
  source.start(at, bufferOffset);
  source.stop(Math.min(Math.max(at + .008, end + release), limit));
  return source;
}

export async function audition(instrument: Instrument, pitches: number[]) {
  if (!pitches.length) return;
  try {
    const [ctx, bank] = await Promise.all([audioContext(), fetchBank()]);
    const samples = pitches.map(pitch => sampleFor(bank, instrument, pitch));
    const loaded = await Promise.all(samples.map(getBuffer));
    if (!isCurrentAudioContext(ctx)) return;
    const at = ctx.currentTime + .03;
    pitches.forEach((pitch, index) => schedule(ctx, ctx.destination, loaded[index], samples[index], pitch, at, .4, .4 / Math.sqrt(pitches.length)));
  } catch (error) {
    if (!(error instanceof AudioOutputChangedError)) throw error;
  }
}

interface PlaybackSession { cancel: () => void; recover: (outputChanged: boolean) => void }
interface PlaybackGraph {
  ctx: AudioContext;
  bus: GainNode;
  compressor: DynamicsCompressorNode;
  sources: Set<AudioBufferSourceNode>;
  stateChanged: () => void;
}
interface PreparedSound { event: SoundEvent; sample: Sample; buffer: AudioBuffer }

function prepareSounds(bank: Bank, events: SoundEvent[]): Promise<PreparedSound[]> {
  const byPitch = new Map<string, Sample>();
  return Promise.all(events.map(async event => {
    const key = `${event.instrument}:${event.pitch}`;
    let sample = byPitch.get(key);
    if (!sample) {
      sample = sampleFor(bank, event.instrument, event.pitch);
      byPitch.set(key, sample);
    }
    return { event, sample, buffer: await getBuffer(sample) };
  }));
}

export async function renderWaveStem(score: Score, frames: number): Promise<AudioBuffer> {
  const ctx = new OfflineAudioContext(2, frames, WAVE_SAMPLE_RATE);
  const secondsPerTick = 60 / score.bpm / PPQ;
  const end = frames / WAVE_SAMPLE_RATE;
  const events = scoreSounds(score).filter(event => event.tick * secondsPerTick < end);
  if (events.length) {
    const samples = await prepareSounds(await fetchBank(), events);
    const bus = ctx.createGain();
    // Use the playback level and note envelopes. Wave mixes the individual stems.
    bus.gain.value = scoreGain;
    bus.gain.setValueAtTime(scoreGain, Math.max(0, end - .005));
    bus.gain.linearRampToValueAtTime(0, end);
    bus.connect(ctx.destination);
    for (const { event, sample, buffer } of samples) {
      schedule(ctx, bus, buffer, sample, event.pitch, event.tick * secondsPerTick,
        event.duration * secondsPerTick, event.level);
    }
  }
  return ctx.startRendering();
}

interface PlaybackOptions { loop?: boolean; metronome?: boolean; span?: BarSpan }

export function usePlayback(onError: (message: string) => void) {
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);
  const [position, setPosition] = useState(0);
  const active = useRef<PlaybackSession | null>(null);
  const tickRef = useRef(0);
  const seek = useCallback((tick: number) => {
    tickRef.current = Math.max(0, tick);
    setPosition(tickRef.current);
  }, []);
  const stop = useCallback((reset = false) => {
    active.current?.cancel();
    if (reset) seek(0);
  }, [seek]);
  const outputChanged = useCallback(() => {
    if (active.current) active.current.recover(true);
    else resetAudioContext();
  }, []);
  useEffect(() => () => { active.current?.cancel(); }, []);
  const play = useCallback(async (score: Score, { loop = false, metronome = false, span }: PlaybackOptions = {}) => {
    stop();
    // A fresh desktop transport also recovers if a driver change went unreported.
    if (isTauri()) resetAudioContext();
    const bounds = playbackWindow(score, span);
    const positionInWindow = () => tickRef.current >= bounds.start && tickRef.current < bounds.end ? tickRef.current : bounds.start;
    seek(positionInWindow());
    setLoading(true);
    let frame = 0;
    let scheduler: ReturnType<typeof setInterval> | undefined;
    let restartTimer: ReturnType<typeof setTimeout> | undefined;
    let run = 0;
    let graph: PlaybackGraph | undefined;
    let recoveredContext = false;
    let prepared: Promise<PreparedSound[]> | undefined;

    function releaseGraph(mode: 'fade' | 'immediate' | 'natural') {
      cancelAnimationFrame(frame);
      clearInterval(scheduler);
      scheduler = undefined;
      const current = graph;
      graph = undefined;
      if (!current) return;
      current.ctx.removeEventListener('statechange', current.stateChanged);
      const disconnect = () => { current.bus.disconnect(); current.compressor.disconnect(); };
      if (mode === 'natural') {
        setTimeout(disconnect, 300);
        return;
      }
      const fade = mode === 'fade' && current.ctx.state === 'running';
      const now = current.ctx.currentTime;
      if (fade) current.bus.gain.setTargetAtTime(0, now, .006);
      for (const source of current.sources) {
        try { source.stop(now + (fade ? .03 : 0)); } catch { /* already ended */ }
      }
      if (fade) setTimeout(disconnect, 60);
      else disconnect();
    }

    function cancel() {
      if (active.current !== session) return;
      active.current = null;
      run++;
      clearTimeout(restartTimer);
      releaseGraph('fade');
      setPlaying(false);
      setLoading(false);
    }

    function recover(routeChanged: boolean) {
      if (active.current !== session) return;
      if (!routeChanged && recoveredContext) {
        cancel();
        resetAudioContext();
        onError('音频输出中断，请重新点击播放');
        return;
      }
      recoveredContext = !routeChanged;
      run++;
      clearTimeout(restartTimer);
      releaseGraph('immediate');
      resetAudioContext();
      setPlaying(false);
      setLoading(true);
      restartTimer = setTimeout(() => {
        if (active.current === session) void start();
      }, OUTPUT_SETTLE_MS);
    }

    async function prepare() {
      const bank = await fetchBank();
      const clickSample = metronome ? sampleFor(bank, 'drums', 42) : undefined;
      const notes = prepareSounds(bank, scoreSounds(score)
        .filter(event => event.tick < bounds.end && event.tick + event.duration > bounds.start));
      if (!clickSample) return notes;

      const [sounds, buffer] = await Promise.all([notes, getBuffer(clickSample)]);
      // Set the metronome levels relative to the sample peak so the quiet hi-hat cuts through the score.
      let peak = 0;
      for (const value of buffer.getChannelData(0)) peak = Math.max(peak, Math.abs(value));
      if (peak === 0) return sounds;

      const measureTicks = barTicks(score.meter);
      const beatTicks = score.meter === '6/8' ? PPQ / 2 : PPQ;
      for (let tick = bounds.start; tick < bounds.end; tick += beatTicks) sounds.push({
        event: {
          instrument: 'drums', pitch: 42, tick, duration: 60,
          level: (tick % measureTicks === 0 ? .3 : .16) / peak,
        },
        sample: clickSample,
        buffer,
      });
      return sounds;
    }

    async function start() {
      const currentRun = ++run;
      const isCurrent = () => active.current === session && currentRun === run;
      try {
        prepared ??= prepare();
        const [initialContext, sounds] = await Promise.all([audioContext(), prepared]);
        if (!isCurrent()) return;
        const ctx = isCurrentAudioContext(initialContext) ? initialContext : await audioContext();
        if (!isCurrent()) return;
        const bus = ctx.createGain();
        bus.gain.value = scoreGain;
        const compressor = ctx.createDynamicsCompressor();
        compressor.threshold.value = -12;
        bus.connect(compressor);
        compressor.connect(ctx.destination);
        const stateChanged = () => {
          if (isCurrent() && ctx.state !== 'running') recover(false);
        };
        const currentGraph: PlaybackGraph = { ctx, bus, compressor, sources: new Set(), stateChanged };
        graph = currentGraph;
        ctx.addEventListener('statechange', stateChanged);
        if (ctx.state !== 'running') { recover(false); return; }

        const seconds = 60 / score.bpm / PPQ;
        const startTime = ctx.currentTime + .055;
        const startTick = positionInWindow();
        const plan = new PlaybackPlan(sounds, bounds, startTick, loop);
        let lastAudioTime = ctx.currentTime;
        let lastAdvance = performance.now();
        function enqueue() {
          if (!isCurrent()) return;
          const time = ctx.currentTime;
          const now = performance.now();
          if (time > lastAudioTime) {
            lastAudioTime = time;
            lastAdvance = now;
          }
          // Some drivers stop advancing the audio clock without changing the context state.
          if (ctx.state !== 'running' || now - lastAdvance > 1500) { recover(false); return; }
          const elapsed = (time - startTime) / seconds;
          const position = playbackTick(bounds, startTick, elapsed, loop);
          if (position >= bounds.end) {
            active.current = null;
            releaseGraph('natural');
            seek(bounds.start);
            setPlaying(false);
            return;
          }
          // Keep the resume point current even when the UI clock is suspended in the background.
          tickRef.current = position;
          const late = (time + .003 - startTime) / seconds;
          const horizon = (time + lookaheadSeconds - startTime) / seconds;
          try {
            for (const note of plan.take(horizon, late)) {
              const { event, sample, buffer } = note.sample;
              const limit = span || loop ? startTime + note.passEnd * seconds : Infinity;
              const source = schedule(ctx, bus, buffer, sample, event.pitch, startTime + note.at * seconds,
                note.remaining * seconds, event.level, note.elapsed * seconds, limit);
              if (!source) continue;
              currentGraph.sources.add(source);
              source.addEventListener('ended', () => currentGraph.sources.delete(source), { once: true });
            }
          } catch (error) { fail(error); }
        }
        enqueue();
        if (!isCurrent()) return;
        scheduler = setInterval(enqueue, schedulerIntervalMs);
        setLoading(false);
        setPlaying(true);
        function animate() {
          if (!isCurrent()) return;
          seek(playbackTick(bounds, startTick, (ctx.currentTime - startTime) / seconds, loop));
          frame = requestAnimationFrame(animate);
        }
        frame = requestAnimationFrame(animate);
      } catch (reason) { fail(reason); }

      function fail(reason: unknown) {
        if (!isCurrent()) return;
        if (reason instanceof AudioOutputUnavailableError && !recoveredContext) {
          recover(false);
          return;
        }
        cancel();
        resetAudioContext();
        onError(reason instanceof Error ? reason.message : '无法启动音频');
      }
    }

    const session: PlaybackSession = { cancel, recover };
    active.current = session;
    await start();
  }, [onError, seek, stop]);
  return { playing, loading, position, seek, stop, play, outputChanged };
}
