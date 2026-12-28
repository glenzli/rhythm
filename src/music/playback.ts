import { useCallback, useEffect, useRef, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { audioContext, AudioOutputChangedError, AudioOutputUnavailableError, isCurrentAudioContext, OUTPUT_SETTLE_MS, resetAudioContext } from './audioOutput';
import { barCount, barTicks, PPQ, type Instrument, type Score } from './score';

interface Sample { instrument: Instrument; midi: number; file: string }
interface Bank { samples: Sample[] }
let decoder: OfflineAudioContext | undefined;
let bankPromise: Promise<Bank> | undefined;
const buffers = new Map<string, Promise<AudioBuffer>>();
const scoreGain = .75;
export const WAVE_SAMPLE_RATE = 48_000;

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
  return score.tracks.filter(track => !track.muted).flatMap(track => track.measures.flatMap((events, bar) =>
    events.flatMap(event => event.pitches.map(pitch => ({
      instrument: track.instrument,
      pitch,
      tick: bar * barTicks(score.meter) + event.start,
      duration: event.duration,
      level: track.instrument === 'piano' ? .65 : track.instrument === 'guitar' ? .43 : .4,
    }))),
  ));
}

function schedule(ctx: BaseAudioContext, destination: AudioNode, buffer: AudioBuffer, sample: Sample,
  pitch: number, at: number, duration: number, level: number, elapsed = 0) {
  const rate = 2 ** ((pitch - sample.midi) / 12);
  const bufferOffset = elapsed * rate;
  if (bufferOffset >= buffer.duration) return null;
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.playbackRate.value = rate;
  const gain = ctx.createGain();
  const end = sample.instrument === 'drums' ? at + Math.min(buffer.duration, 2.5) : at + duration;
  const release = sample.instrument === 'piano' ? .19 : .11;
  gain.gain.setValueAtTime(0, at);
  gain.gain.linearRampToValueAtTime(level, at + .004);
  gain.gain.setValueAtTime(level, Math.max(at + .005, end));
  gain.gain.linearRampToValueAtTime(0, Math.max(at + .006, end + release));
  source.connect(gain);
  gain.connect(destination);
  source.onended = () => { source.disconnect(); gain.disconnect(); };
  source.start(at, bufferOffset);
  source.stop(Math.max(at + .008, end + release));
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
  sources: AudioBufferSourceNode[];
  stateChanged: () => void;
}
interface PreparedSound { event: SoundEvent; sample: Sample; buffer: AudioBuffer }

function prepareSounds(bank: Bank, events: SoundEvent[]): Promise<PreparedSound[]> {
  return Promise.all(events.map(async event => {
    const sample = sampleFor(bank, event.instrument, event.pitch);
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

export function usePlayback() {
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);
  const [position, setPosition] = useState(0);
  const [error, setError] = useState('');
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
  const play = useCallback(async (score: Score, loop = false, metronome = false) => {
    stop();
    // A fresh desktop transport also recovers if a driver change went unreported.
    if (isTauri()) resetAudioContext();
    const length = barCount(score) * barTicks(score.meter);
    seek(tickRef.current >= length ? 0 : tickRef.current);
    setError('');
    setLoading(true);
    let frame = 0;
    let restartTimer: ReturnType<typeof setTimeout> | undefined;
    let run = 0;
    let graph: PlaybackGraph | undefined;
    let recoveredContext = false;
    let prepared: Promise<PreparedSound[]> | undefined;

    function releaseGraph(mode: 'fade' | 'immediate' | 'natural') {
      cancelAnimationFrame(frame);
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
        setError('音频输出中断，请重新点击播放');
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
      const notes = prepareSounds(bank, scoreSounds(score));
      if (!clickSample) return notes;

      const [sounds, buffer] = await Promise.all([notes, getBuffer(clickSample)]);
      // Set the metronome levels relative to the sample peak so the quiet hi-hat cuts through the score.
      let peak = 0;
      for (const value of buffer.getChannelData(0)) peak = Math.max(peak, Math.abs(value));
      if (peak === 0) return sounds;

      const measureTicks = barTicks(score.meter);
      const beatTicks = score.meter === '6/8' ? PPQ / 2 : PPQ;
      for (let tick = 0; tick < length; tick += beatTicks) sounds.push({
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
        const currentGraph: PlaybackGraph = { ctx, bus, compressor, sources: [], stateChanged };
        graph = currentGraph;
        ctx.addEventListener('statechange', stateChanged);
        if (ctx.state !== 'running') { recover(false); return; }

        const seconds = 60 / score.bpm / PPQ;
        let startTime = ctx.currentTime + .055;
        let startTick = tickRef.current >= length ? 0 : tickRef.current;
        let lastAudioTime = ctx.currentTime;
        let lastAdvance = performance.now();
        function enqueue() {
          currentGraph.sources = [];
          for (const { event, sample, buffer } of sounds) {
            const elapsed = Math.max(0, startTick - event.tick);
            if (elapsed >= event.duration || (elapsed > 0 && event.instrument === 'drums')) continue;
            const source = schedule(ctx, bus, buffer, sample, event.pitch,
              startTime + Math.max(0, event.tick - startTick) * seconds,
              (event.duration - elapsed) * seconds, event.level, elapsed * seconds);
            if (source) currentGraph.sources.push(source);
          }
        }
        enqueue();
        setLoading(false);
        setPlaying(true);
        function animate(now: number) {
          if (!isCurrent()) return;
          const time = ctx.currentTime;
          if (time > lastAudioTime) {
            lastAudioTime = time;
            lastAdvance = now;
          }
          // Some drivers stop advancing the audio clock without changing the context state.
          if (ctx.state !== 'running' || now - lastAdvance > 1500) { recover(false); return; }
          const current = startTick + Math.max(0, (time - startTime) / seconds);
          if (current >= length) {
            if (loop) {
              startTime += (length - startTick) * seconds;
              startTick = 0;
              seek(0);
              enqueue();
            } else {
              active.current = null;
              releaseGraph('natural');
              seek(0);
              setPlaying(false);
              return;
            }
          } else {
            seek(current);
          }
          frame = requestAnimationFrame(animate);
        }
        frame = requestAnimationFrame(animate);
      } catch (reason) {
        if (!isCurrent()) return;
        if (reason instanceof AudioOutputUnavailableError && !recoveredContext) {
          recover(false);
          return;
        }
        cancel();
        resetAudioContext();
        setError(reason instanceof Error ? reason.message : '无法启动音频');
      }
    }

    const session: PlaybackSession = { cancel, recover };
    active.current = session;
    await start();
  }, [seek, stop]);
  return { playing, loading, position, error, seek, stop, play, outputChanged };
}
