import { useCallback, useEffect, useRef, useState } from 'react';
import { barCount, barTicks, PPQ, type Instrument, type Score } from './score';

interface Sample { instrument: Instrument; midi: number; file: string }
interface Bank { samples: Sample[] }
let audio: AudioContext | undefined;
let bankPromise: Promise<Bank> | undefined;
const buffers = new Map<string, Promise<AudioBuffer>>();

async function audioContext() {
  audio ??= new AudioContext();
  if (audio.state !== 'running') await audio.resume();
  return audio;
}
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
function getBuffer(ctx: AudioContext, sample: Sample) {
  const existing = buffers.get(sample.file);
  if (existing) return existing;
  const pending = fetch(new URL(sample.file, sampleBase())).then(async response => {
    if (!response.ok) throw new Error('音源加载失败：' + sample.file);
    return ctx.decodeAudioData(await response.arrayBuffer());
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

function schedule(ctx: AudioContext, destination: AudioNode, buffer: AudioBuffer, sample: Sample,
  pitch: number, at: number, duration: number, level: number) {
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.playbackRate.value = 2 ** ((pitch - sample.midi) / 12);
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
  source.start(at);
  source.stop(Math.max(at + .008, end + release));
  return source;
}

export async function audition(instrument: Instrument, pitches: number[]) {
  if (!pitches.length) return;
  const ctx = await audioContext();
  const bank = await fetchBank();
  const samples = pitches.map(pitch => sampleFor(bank, instrument, pitch));
  const loaded = await Promise.all(samples.map(sample => getBuffer(ctx, sample)));
  const at = ctx.currentTime + .03;
  pitches.forEach((pitch, index) => schedule(ctx, ctx.destination, loaded[index], samples[index], pitch, at, .4, .4 / Math.sqrt(pitches.length)));
}

export function usePlayback() {
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);
  const [position, setPosition] = useState(0);
  const [error, setError] = useState('');
  const active = useRef<(() => void) | null>(null);
  const tickRef = useRef(0);
  const seek = useCallback((tick: number) => {
    tickRef.current = Math.max(0, tick);
    setPosition(tickRef.current);
  }, []);
  const stop = useCallback((reset = false) => {
    active.current?.();
    if (reset) seek(0);
  }, [seek]);
  useEffect(() => () => { active.current?.(); }, []);
  const play = useCallback(async (score: Score, loop = false, metronome = false) => {
    stop();
    const length = barCount(score) * barTicks(score.meter);
    const offset = tickRef.current >= length ? 0 : tickRef.current;
    seek(offset);
    setError('');
    setLoading(true);
    let frame = 0;
    let bus: GainNode | undefined;
    let compressor: DynamicsCompressorNode | undefined;
    let sources: AudioBufferSourceNode[] = [];
    const cancel = () => {
      if (active.current !== cancel) return;
      active.current = null;
      cancelAnimationFrame(frame);
      if (bus && audio) {
        const now = audio.currentTime;
        bus.gain.setTargetAtTime(0, now, .006);
        for (const source of sources) { try { source.stop(now + .03); } catch { /* already ended */ } }
        const oldBus = bus;
        const oldCompressor = compressor;
        window.setTimeout(() => { oldBus.disconnect(); oldCompressor?.disconnect(); }, 60);
      }
      setPlaying(false);
      setLoading(false);
    };
    active.current = cancel;
    try {
      const ctx = await audioContext();
      const bank = await fetchBank();
      const events = scoreSounds(score);
      if (metronome) {
        const beatTicks = score.meter === '6/8' ? PPQ / 2 : PPQ;
        for (let tick = 0; tick < length; tick += beatTicks) events.push({
          instrument: 'drums', pitch: 42, tick, duration: 60,
          level: tick % barTicks(score.meter) === 0 ? .3 : .16,
        });
      }
      const prepared = await Promise.all(events.map(async event => {
        const sample = sampleFor(bank, event.instrument, event.pitch);
        return { event, sample, buffer: await getBuffer(ctx, sample) };
      }));
      if (active.current !== cancel) return;
      bus = ctx.createGain();
      bus.gain.value = .75;
      compressor = ctx.createDynamicsCompressor();
      const currentCompressor = compressor;
      compressor.threshold.value = -12;
      bus.connect(compressor);
      compressor.connect(ctx.destination);
      const currentBus = bus;
      const seconds = 60 / score.bpm / PPQ;
      let startTime = ctx.currentTime + .055;
      let startTick = offset;
      function enqueue() {
        sources = [];
        for (const { event, sample, buffer } of prepared) {
          if (event.tick < startTick) continue;
          sources.push(schedule(ctx, currentBus, buffer, sample, event.pitch,
            startTime + (event.tick - startTick) * seconds, event.duration * seconds, event.level));
        }
      }
      enqueue();
      setLoading(false);
      setPlaying(true);
      function animate() {
        if (active.current !== cancel) return;
        const current = startTick + Math.max(0, (ctx.currentTime - startTime) / seconds);
        if (current >= length) {
          if (loop) {
            startTime += (length - startTick) * seconds;
            startTick = 0;
            seek(0);
            enqueue();
          } else {
            // Let the final note's release ring briefly before disconnecting.
            active.current = null;
            seek(0);
            setPlaying(false);
            window.setTimeout(() => { currentBus.disconnect(); currentCompressor.disconnect(); }, 300);
            return;
          }
        } else seek(current);
        frame = requestAnimationFrame(animate);
      }
      frame = requestAnimationFrame(animate);
    } catch (reason) {
      if (active.current !== cancel) return;
      cancel();
      setError(reason instanceof Error ? reason.message : '无法启动音频');
    }
  }, [seek, stop]);
  return { playing, loading, position, error, seek, stop, play };
}
