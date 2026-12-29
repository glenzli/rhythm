import { useCallback, useEffect, useRef, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { audioContext, AudioOutputChangedError, AudioOutputUnavailableError, isCurrentAudioContext, OUTPUT_SETTLE_MS, resetAudioContext } from './audioOutput';
import { audibleTrackIds, barTicks, DEFAULT_VELOCITY, instrumentSettings, masterVolume, PPQ, roomLevel, sustainedNotes, type Instrument, type Score, type Track } from './score';
import { stereoMeter, type MixerLevels } from './levels';
import { PlaybackPlan, playbackTick, playbackWindow, type BarSpan } from './playbackPlan';
import { tempoTimeline } from './tempo';
import { holdPedaledNotes } from './pedal';
import { indexInstrumentBank, layersFor, sampleFor, type InstrumentBank, type Sample } from './instrumentBank';
import type { MidiAction } from './midiCapture';

let decoder: OfflineAudioContext | undefined;
let bankPromise: Promise<InstrumentBank> | undefined;
const buffers = new Map<string, Promise<AudioBuffer>>();
const roomResponses = new Map<number, AudioBuffer>();
const roomTail = .72;
const scoreGain = .75;
export const WAVE_SAMPLE_RATE = 48_000;
const lookaheadSeconds = 1.1;
const schedulerIntervalMs = 45;
const offlineBlockFrames = 12 * WAVE_SAMPLE_RATE;
const offlinePrerollFrames = 4 * WAVE_SAMPLE_RATE;

const sampleBase = () => new URL('samples/', document.baseURI);
function fetchBank() {
  bankPromise ??= fetch(new URL('manifest.json', sampleBase())).then(async response => {
    if (!response.ok) throw new Error('音源清单加载失败');
    const { samples } = await response.json() as { samples: Sample[] };
    return indexInstrumentBank(samples);
  }).catch(error => { bankPromise = undefined; throw error; });
  return bankPromise;
}
async function decodeSample(sample: Sample) {
  const response = await fetch(new URL(sample.file, sampleBase()));
  if (!response.ok) throw new Error('音源加载失败：' + sample.file);
  // The bundled samples are 44.1 kHz. Decode independently of the live output.
  decoder ??= new OfflineAudioContext(1, 1, 44100);
  return decoder.decodeAudioData(await response.arrayBuffer());
}
function getBuffer(sample: Sample) {
  const existing = buffers.get(sample.file);
  if (existing) return existing;
  const pending = decodeSample(sample).catch(error => { buffers.delete(sample.file); throw error; });
  buffers.set(sample.file, pending);
  return pending;
}

interface SoundEvent {
  trackId: string | null; instrument: Instrument; pitch: number; tick: number;
  duration: number; velocity?: number; level: number; cutAt?: number;
}
export function scoreSounds(score: Score, tracks?: readonly Track[]): SoundEvent[] {
  if (!tracks) {
    const audible = audibleTrackIds(score.tracks);
    tracks = score.tracks.filter(track => audible.has(track.id));
  }
  const measureTicks = barTicks(score.meter);
  return tracks.flatMap(track => {
    const notes = holdPedaledNotes(sustainedNotes(track, measureTicks), track.pedal);
    const closedHats = track.instrument === 'drums' ? notes.filter(note => note.pitch === 42) : [];
    let nextClosedHat = 0;
    return notes.map(note => {
      while (nextClosedHat < closedHats.length && closedHats[nextClosedHat].tick < note.tick) nextClosedHat++;
      return {
        ...note,
        trackId: track.id,
        instrument: track.instrument,
        level: instrumentSettings[track.instrument].level,
        cutAt: note.pitch === 46 ? closedHats[nextClosedHat]?.tick : undefined,
      };
    });
  });
}

interface ChannelStrip { input: GainNode; panner: StereoPannerNode }

function makeStrip(ctx: BaseAudioContext, destination: AudioNode): ChannelStrip {
  const input = ctx.createGain();
  // Keep unity at the center for both the mono and stereo samples in the bank.
  input.channelCount = 2;
  input.channelCountMode = 'explicit';
  const panner = ctx.createStereoPanner();
  input.connect(panner);
  panner.connect(destination);
  return { input, panner };
}

function setStrip(strip: ChannelStrip, track: Track, enabled: boolean, at?: number) {
  const gain = enabled ? (track.volume ?? 100) / 100 : 0;
  const pan = (track.pan ?? 0) / 100;
  if (at === undefined) {
    strip.input.gain.value = gain;
    strip.panner.pan.value = pan;
  } else {
    strip.input.gain.setTargetAtTime(gain, at, .012);
    strip.panner.pan.setTargetAtTime(pan, at, .012);
  }
}

function roomResponse(sampleRate: number) {
  const existing = roomResponses.get(sampleRate);
  if (existing) return existing;
  const impulse = new AudioBuffer({ numberOfChannels: 2, sampleRate, length: Math.ceil(roomTail * sampleRate) });
  for (const channel of [0, 1]) {
    const samples = impulse.getChannelData(channel);
    const first = Math.round((.014 + .003 * channel) * sampleRate);
    const amplitude = .55 / Math.sqrt(sampleRate * .08);
    let seed = 193 + channel * 617;
    for (let index = first; index < samples.length; index++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      samples[index] = (seed / 0x8000_0000 - 1) * amplitude * Math.exp(-9 * (index - first) / sampleRate);
    }
    samples[first] += .26;
    samples[first + Math.round(.009 * sampleRate)] += channel ? -.13 : .13;
    samples[first + Math.round(.024 * sampleRate)] += .09;
  }
  roomResponses.set(sampleRate, impulse);
  return impulse;
}

function mixBus(ctx: BaseAudioContext, compress: boolean, master: number, room: number, level = scoreGain) {
  const bus = ctx.createGain();
  bus.gain.value = level;
  const output = ctx.createGain();
  output.gain.value = master / 100;
  const compressor = compress ? ctx.createDynamicsCompressor() : null;
  if (compressor) {
    compressor.threshold.value = -12;
    bus.connect(compressor);
    compressor.connect(output);
  } else {
    bus.connect(output);
  }
  output.connect(ctx.destination);
  let convolver: ConvolverNode | undefined;
  let wet: GainNode | undefined;
  function setRoom(value: number, at?: number) {
    if (!wet && value === 0) return;
    if (!wet) {
      convolver = ctx.createConvolver();
      convolver.normalize = false;
      convolver.buffer = roomResponse(ctx.sampleRate);
      wet = ctx.createGain();
      wet.gain.value = 0;
      bus.connect(convolver);
      convolver.connect(wet);
      wet.connect(compressor ?? output);
    }
    if (at === undefined) wet.gain.value = value / 100;
    else wet.gain.setTargetAtTime(value / 100, at, .025);
  }
  setRoom(room);
  return { bus, output, dryInput: compressor ?? output, setRoom, disconnect: () => {
    bus.disconnect();
    convolver?.disconnect();
    wet?.disconnect();
    compressor?.disconnect();
    output.disconnect();
  } };
}

function schedule(ctx: BaseAudioContext, destination: AudioNode, buffer: AudioBuffer, sample: Sample,
  pitch: number, at: number, duration: number, level: number, elapsed = 0, limit = Infinity,
  cleanups?: Set<() => void>) {
  const rate = 2 ** ((pitch - sample.midi) / 12);
  let bufferOffset = elapsed * rate;
  const loop = sample.loop;
  if (loop && bufferOffset >= loop.end) {
    bufferOffset = loop.start + (bufferOffset - loop.end) % (loop.end - loop.start);
  }
  if (bufferOffset >= buffer.duration || at >= limit) return null;
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.playbackRate.value = rate;
  if (loop) {
    source.loop = true;
    source.loopStart = loop.start;
    source.loopEnd = loop.end;
  }
  const gain = ctx.createGain();
  const end = sample.instrument === 'drums' ? at + Math.min(buffer.duration, 2.5) : at + duration;
  const release = sample.release ?? (sample.instrument === 'piano' ? .19 : .11);
  const attack = Math.min(at + .004, (at + limit) / 2);
  gain.gain.setValueAtTime(0, at);
  gain.gain.linearRampToValueAtTime(level, attack);
  gain.gain.setValueAtTime(level, Math.min(Math.max(at + .005, end), Math.max(attack, limit - .006)));
  gain.gain.linearRampToValueAtTime(0, Math.min(Math.max(at + .006, end + release), limit));
  source.connect(gain);
  gain.connect(destination);
  const disconnect = () => {
    cleanups?.delete(disconnect);
    source.onended = null;
    source.disconnect();
    gain.disconnect();
  };
  cleanups?.add(disconnect);
  source.onended = disconnect;
  const stopAt = Math.min(Math.max(at + .008, end + release), limit);
  source.start(at, bufferOffset);
  source.stop(stopAt);
  return source;
}

export async function audition(track: Track, pitches: number[], velocities?: readonly number[], master = 100) {
  if (!pitches.length || track.volume === 0 || master === 0) return;
  try {
    const [ctx, bank] = await Promise.all([audioContext(), fetchBank()]);
    const sounds = await prepareSounds(bank, pitches.map((pitch, index) => ({
      trackId: track.id, instrument: track.instrument, pitch, tick: 0, duration: 0,
      velocity: velocities?.[index], level: .4 / Math.sqrt(pitches.length),
    })));
    if (!isCurrentAudioContext(ctx)) return;
    const strip = makeStrip(ctx, ctx.destination);
    setStrip(strip, track, true);
    strip.input.gain.value *= master / 100;
    const at = ctx.currentTime + .03;
    const sources = new Set<AudioBufferSourceNode>();
    for (const { event, layers } of sounds) {
      for (const { sample, buffer, weight } of layers) {
        const source = schedule(ctx, strip.input, buffer, sample, event.pitch, at, .4, event.level * weight);
        if (source) sources.add(source);
      }
    }
    const disconnect = () => { strip.input.disconnect(); strip.panner.disconnect(); };
    if (!sources.size) disconnect();
    for (const source of sources) source.addEventListener('ended', () => {
      sources.delete(source);
      if (!sources.size) disconnect();
    }, { once: true });
  } catch (error) {
    if (!(error instanceof AudioOutputChangedError)) throw error;
  }
}

interface LiveLayer { sample: Sample; buffer: AudioBuffer }
interface LiveSource { source: AudioBufferSourceNode; gain: GainNode; release: number }
interface LiveVoice { channel: number; held: boolean; layers: LiveSource[] }

/** Use warmed samples for immediate attacks, then cache exact pitches as they are played. */
export async function openPianoMonitor(score: Pick<Score, 'masterVolume' | 'room'>, onAudioError: (error: unknown) => void) {
  const [ctx, bank] = await Promise.all([audioContext(), fetchBank()]);
  const anchors = new Map<string, Sample>();
  for (const pitch of [28, 40, 52, 60, 72, 84, 96, 108]) {
    for (const velocity of [20, 48, 80, 112]) {
      const [{ sample }] = layersFor(bank, 'piano', pitch, velocity);
      anchors.set(sample.file, sample);
    }
  }
  const warm = await Promise.all([...anchors.values()].map(async sample => ({ sample, buffer: await getBuffer(sample) })));
  const exact = new Map<string, LiveLayer>();
  const decoding = new Set<string>();
  const voices = new Map<number, LiveVoice>();
  const sounding = new Set<LiveSource>();
  let disposed = false;
  let damper = false;
  const output = (context: AudioContext) => ({
    context, ...mixBus(context, true, masterVolume(score), roomLevel(score)),
  });
  let graph = output(isCurrentAudioContext(ctx) ? ctx : await audioContext());
  let opening: Promise<typeof graph> | undefined;

  function release(key: number, fast = false) {
    const voice = voices.get(key);
    if (!voice) return;
    voices.delete(key);
    for (const layer of voice.layers) {
      if (!sounding.has(layer)) continue;
      const at = layer.source.context.currentTime;
      const tail = fast ? .02 : layer.release;
      layer.gain.gain.cancelScheduledValues(at);
      layer.gain.gain.setTargetAtTime(0, at, tail / 5);
      layer.source.stop(at + tail);
    }
  }

  function layerFor(sample: Sample) {
    const cached = exact.get(sample.file);
    if (cached) {
      exact.delete(sample.file);
      exact.set(sample.file, cached);
      return cached;
    }
    const anchor = warm.find(layer => layer.sample.file === sample.file);
    if (anchor) return anchor;
    if (decoding.size < 8 && !decoding.has(sample.file)) {
      decoding.add(sample.file);
      void (buffers.get(sample.file) ?? decodeSample(sample)).then(buffer => {
        if (disposed) return;
        if (exact.size >= 24) exact.delete(exact.keys().next().value!);
        exact.set(sample.file, { sample, buffer });
      }).catch(() => {
        // The warmed layer remains usable if an individual sample cannot load.
      }).finally(() => decoding.delete(sample.file));
    }
    return warm.filter(layer => layer.sample.velocityLayer === sample.velocityLayer)
      .reduce((nearest, layer) => Math.abs(layer.sample.midi - sample.midi) < Math.abs(nearest.sample.midi - sample.midi)
        ? layer : nearest);
  }

  function startVoice(target: typeof graph, voice: LiveVoice, pitch: number, velocity: number) {
    const { context, bus } = target;
    const at = context.currentTime;
    for (const { sample, weight } of layersFor(bank, 'piano', pitch, velocity)) {
      const layer = layerFor(sample);
      const source = context.createBufferSource();
      const gain = context.createGain();
      source.buffer = layer.buffer;
      source.playbackRate.value = 2 ** ((pitch - layer.sample.midi) / 12);
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(weight * instrumentSettings.piano.level, at + .004);
      source.connect(gain);
      gain.connect(bus);
      const live = { source, gain, release: layer.sample.release ?? .19 };
      sounding.add(live);
      voice.layers.push(live);
      source.onended = () => { sounding.delete(live); source.disconnect(); gain.disconnect(); };
      source.start(at);
    }
  }

  return {
    keys(action: Exclude<MidiAction, { kind: 'pedal' }>) {
      if (action.kind === 'release') {
        for (const [key, voice] of voices) {
          if (voice.channel !== action.channel) continue;
          voice.held = false;
          if (!damper || action.immediate) release(key, action.immediate);
        }
        return;
      }
      const key = action.channel * 128 + action.pitch;
      const previous = voices.get(key);
      if (action.kind === 'off') {
        if (previous) previous.held = false;
        if (!damper) release(key);
        return;
      }
      release(key, true);
      const voice = { channel: action.channel, held: true, layers: [] };
      voices.set(key, voice);
      if (isCurrentAudioContext(graph.context)) {
        startVoice(graph, voice, action.pitch, action.velocity);
        return;
      }
      opening ??= audioContext().then(context => {
        graph.disconnect();
        if (!disposed) graph = output(context);
        return graph;
      }).finally(() => { opening = undefined; });
      void opening.then(target => {
        if (!disposed && voices.get(key) === voice) startVoice(target, voice, action.pitch, action.velocity);
      }).catch(error => {
        if (voices.get(key) === voice) release(key, true);
        if (!disposed) onAudioError(error);
      });
    },
    sustain(down: boolean) {
      damper = down;
      if (!down) for (const [key, voice] of voices) if (!voice.held) release(key);
    },
    close() {
      disposed = true;
      voices.clear();
      for (const layer of sounding) {
        layer.source.stop();
        layer.source.disconnect();
        layer.gain.disconnect();
      }
      sounding.clear();
      graph.disconnect();
    },
  };
}

interface PlaybackSession {
  cancel: () => void;
  recover: (outputChanged: boolean) => void;
  jump: (tick: number) => void;
  setLoop: (enabled: boolean) => void;
  setMetronome: (enabled: boolean) => void;
  updateMix: (tracks: readonly Track[], master: number, room: number) => void;
  readLevels: () => MixerLevels | null;
  stopMetering: () => void;
}
interface PlaybackGraph {
  ctx: AudioContext;
  bus: GainNode;
  output: GainNode;
  setRoom: (value: number, at?: number) => void;
  strips: Map<string, ChannelStrip>;
  click: GainNode;
  meters?: ReturnType<typeof makePlaybackMeters>;
  disconnect: () => void;
  sources: Set<AudioBufferSourceNode>;
  stateChanged: () => void;
}

function makePlaybackMeters(graph: PlaybackGraph) {
  const output = stereoMeter(graph.ctx, graph.output);
  const tracks = [...graph.strips].map(([id, strip]) => [id, stereoMeter(graph.ctx, strip.panner)] as const);
  return {
    read: (): MixerLevels => ({
      master: output.read(),
      tracks: new Map(tracks.map(([id, meter]) => [id, Math.max(...meter.read())])),
    }),
    disconnect: () => {
      output.disconnect();
      for (const [, meter] of tracks) meter.disconnect();
    },
  };
}
interface PreparedSound { event: SoundEvent; layers: { sample: Sample; buffer: AudioBuffer; weight: number }[] }

async function prepareSounds(bank: InstrumentBank, events: SoundEvent[]): Promise<PreparedSound[]> {
  const settings = new Map<string, ReturnType<typeof layersFor>>();
  const files = new Map<string, Sample>();
  const byFile = new Map<string, AudioBuffer>();
  const sounds = events.map(event => {
    const velocity = event.velocity ?? DEFAULT_VELOCITY;
    const key = `${event.instrument}:${event.pitch}:${velocity}`;
    let layers = settings.get(key);
    if (!layers) {
      layers = layersFor(bank, event.instrument, event.pitch, velocity);
      settings.set(key, layers);
      for (const { sample } of layers) files.set(sample.file, sample);
    }
    return { event, layers };
  });
  await Promise.all([...files.values()].map(async sample => { byFile.set(sample.file, await getBuffer(sample)); }));
  return sounds.map(({ event, layers }) => ({
    event, layers: layers.map(layer => ({ ...layer, buffer: byFile.get(layer.sample.file)! })),
  }));
}

export async function renderScoreAudio(score: Score, frames: number, startTick = 0, stemId?: string): Promise<AudioBuffer> {
  const timeline = tempoTimeline(score);
  const start = timeline.secondsAt(startTick);
  const end = frames / WAVE_SAMPLE_RATE;
  const compress = stemId === undefined;
  const master = masterVolume(score);
  const room = roomLevel(score);
  const audible = audibleTrackIds(score.tracks);
  const tracks = score.tracks.filter(track => audible.has(track.id) && track.volume !== 0 && (stemId === undefined || track.id === stemId));
  const events = scoreSounds(score, tracks).filter(event => timeline.secondsAt(event.tick) - start < end
    && (event.tick >= startTick || (event.instrument !== 'drums' && event.tick + event.duration > startTick)));
  if (!events.length || master === 0) return new AudioBuffer({ numberOfChannels: 2, length: frames, sampleRate: WAVE_SAMPLE_RATE });
  events.sort((a, b) => a.tick - b.tick);
  const samples = (await prepareSounds(await fetchBank(), events)).map(sample => ({
    ...sample,
    time: timeline.secondsAt(sample.event.tick) - start,
    endTime: timeline.secondsAt(sample.event.tick + sample.event.duration) - start,
    cutTime: sample.event.cutAt === undefined ? Infinity : timeline.secondsAt(sample.event.cutAt) - start,
  }));
  let firstSample = 0;
  async function renderBlock(firstFrame: number, endFrame: number, compressBlock: boolean, blockVolume: number, blockRoom: number) {
    const ctx = new OfflineAudioContext(2, endFrame - firstFrame, WAVE_SAMPLE_RATE);
    const { bus, disconnect } = mixBus(ctx, compressBlock, blockVolume, blockRoom);
    const cleanups = new Set<() => void>();
    const strips = new Map(tracks.map(track => {
      const strip = makeStrip(ctx, bus);
      setStrip(strip, track, true);
      return [track.id, strip];
    }));
    const blockDuration = (endFrame - firstFrame) / WAVE_SAMPLE_RATE;
    const offset = firstFrame / WAVE_SAMPLE_RATE;
    try {
      while (firstSample < samples.length) {
        const note = samples[firstSample];
        const end = note.event.instrument === 'drums' ? note.time : note.endTime;
        if (end > offset || note.time >= offset) break;
        firstSample++;
      }
      for (let index = firstSample; index < samples.length; index++) {
        const { event, layers, time: start, endTime, cutTime } = samples[index];
        const time = start - offset;
        if (time >= blockDuration) break;
        const elapsed = Math.max(0, -time);
        const duration = endTime - Math.max(start, offset);
        if (time < 0 && (event.instrument === 'drums' || duration <= 0)) continue;
        const limit = Math.min(cutTime - offset, endFrame === frames ? blockDuration : Infinity);
        const destination = strips.get(event.trackId!)!.input;
        for (const { sample, buffer, weight } of layers) {
          schedule(ctx, destination, buffer, sample, event.pitch, Math.max(0, time), duration,
            event.level * weight, elapsed, limit, cleanups);
        }
      }
      return await ctx.startRendering();
    } finally {
      // Sources that extend beyond an offline block may never dispatch ended.
      for (const cleanup of cleanups) cleanup();
      for (const { input, panner } of strips.values()) { input.disconnect(); panner.disconnect(); }
      disconnect();
    }
  }
  if (frames <= offlineBlockFrames) return renderBlock(0, frames, compress, master, room);

  // Use a fresh graph for each block. Discard the preroll so entering sustains
  // and percussion tails are already established at each splice.
  const assembled = new AudioBuffer({ numberOfChannels: 2, length: frames, sampleRate: WAVE_SAMPLE_RATE });
  const finalEffects = compress || room > 0;
  for (let frame = 0; frame < frames; frame += offlineBlockFrames) {
    const first = Math.max(0, frame - offlinePrerollFrames);
    const last = Math.min(frames, frame + offlineBlockFrames);
    const block = await renderBlock(first, last, false, finalEffects ? 100 : master, 0);
    for (const channel of [0, 1]) assembled.copyToChannel(block.getChannelData(channel).subarray(frame - first), channel, frame);
  }
  if (!finalEffects) return assembled;

  // Apply shared effects once so their tails and envelope span the block boundaries.
  const ctx = new OfflineAudioContext(2, frames, WAVE_SAMPLE_RATE);
  const { bus } = mixBus(ctx, compress, master, room, 1);
  const source = ctx.createBufferSource();
  source.buffer = assembled;
  source.connect(bus);
  source.start();
  return ctx.startRendering();
}

interface PlaybackOptions { loop?: boolean; metronome?: boolean; span?: BarSpan }
export interface PlaybackPosition {
  position: () => number;
  subscribe: (listener: () => void) => () => void;
}

export function usePlayback(onError: (message: string) => void) {
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);
  const active = useRef<PlaybackSession | null>(null);
  const tickRef = useRef(0);
  const viewTick = useRef(0);
  const listeners = useRef(new Set<() => void>());
  const position = useCallback(() => viewTick.current, []);
  const subscribe = useCallback((listener: () => void) => {
    listeners.current.add(listener);
    return () => { listeners.current.delete(listener); };
  }, []);
  const seek = useCallback((tick: number) => {
    tickRef.current = Math.max(0, tick);
    if (viewTick.current === tickRef.current) return;
    viewTick.current = tickRef.current;
    for (const listener of listeners.current) listener();
  }, []);
  const jump = useCallback((tick: number) => {
    if (active.current) active.current.jump(tick);
    else seek(tick);
  }, [seek]);
  const setLoop = useCallback((enabled: boolean) => active.current?.setLoop(enabled), []);
  const setMetronome = useCallback((enabled: boolean) => active.current?.setMetronome(enabled), []);
  const stop = useCallback((reset = false) => {
    active.current?.cancel();
    if (reset) seek(0);
  }, [seek]);
  const outputChanged = useCallback(() => {
    if (active.current) active.current.recover(true);
    else resetAudioContext();
  }, []);
  const updateMix = useCallback((tracks: readonly Track[], master: number, room: number) => active.current?.updateMix(tracks, master, room), []);
  const readLevels = useCallback(() => active.current?.readLevels() ?? null, []);
  const stopMetering = useCallback(() => active.current?.stopMetering(), []);
  useEffect(() => () => { active.current?.cancel(); }, []);
  const play = useCallback(async (score: Score, { loop: initialLoop = false, metronome: initialClick = false, span }: PlaybackOptions = {}) => {
    stop();
    // A fresh desktop transport also recovers if a driver change went unreported.
    if (isTauri()) resetAudioContext();
    const bounds = playbackWindow(score, span);
    const timeline = tempoTimeline(score);
    const window = { start: timeline.secondsAt(bounds.start), end: timeline.secondsAt(bounds.end) };
    let loop = initialLoop;
    let metronome = initialClick;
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
    let mix: readonly Track[] = score.tracks;
    let master = masterVolume(score);
    let room = roomLevel(score);

    function setMix(tracks: readonly Track[], volume: number, ambience: number) {
      mix = tracks;
      master = volume;
      room = ambience;
      if (!graph) return;
      const audible = audibleTrackIds(tracks);
      const at = graph.ctx.currentTime;
      graph.output.gain.setTargetAtTime(master / 100, at, .012);
      graph.setRoom(room, at);
      for (const track of tracks) {
        const strip = graph.strips.get(track.id);
        if (strip) setStrip(strip, track, audible.has(track.id), at);
      }
    }

    function releaseGraph(mode: 'fade' | 'immediate' | 'natural') {
      cancelAnimationFrame(frame);
      clearInterval(scheduler);
      scheduler = undefined;
      const current = graph;
      stopMeters();
      graph = undefined;
      if (!current) return;
      current.ctx.removeEventListener('statechange', current.stateChanged);
      const disconnect = () => {
        for (const { input, panner } of current.strips.values()) { input.disconnect(); panner.disconnect(); }
        current.click.disconnect();
        current.disconnect();
      };
      if (mode === 'natural') {
        setTimeout(disconnect, room ? 300 + roomTail * 1000 : 300);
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

    function stopMeters() {
      graph?.meters?.disconnect();
      if (graph) graph.meters = undefined;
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

    function reposition(tick: number) {
      seek(tick);
      if (tick >= bounds.end) { cancel(); return; }
      clearTimeout(restartTimer);
      releaseGraph('fade');
      setLoading(true);
      setPlaying(false);
      void start();
    }

    async function prepare() {
      const bank = await fetchBank();
      const clickSample = sampleFor(bank, 'drums', 42);
      const notes = prepareSounds(bank, scoreSounds(score, score.tracks)
        .filter(event => event.tick < bounds.end && event.tick + event.duration > bounds.start));
      const [sounds, buffer] = await Promise.all([notes, getBuffer(clickSample)]);
      // Set the metronome levels relative to the sample peak so the quiet hi-hat cuts through the score.
      let peak = 0;
      for (const value of buffer.getChannelData(0)) peak = Math.max(peak, Math.abs(value));
      if (peak === 0) return sounds;

      const measureTicks = barTicks(score.meter);
      const beatTicks = score.meter === '6/8' ? PPQ * 1.5 : PPQ;
      for (let tick = bounds.start; tick < bounds.end; tick += beatTicks) sounds.push({
        event: {
          trackId: null,
          instrument: 'drums', pitch: 42, tick, duration: 60,
          level: (tick % measureTicks === 0 ? .3 : .16) / peak,
        },
        layers: [{ sample: clickSample, buffer, weight: 1 }],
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
        const { bus, output, dryInput, setRoom, disconnect } = mixBus(ctx, true, master, room);
        const click = ctx.createGain();
        click.gain.value = metronome ? scoreGain : 0;
        click.connect(dryInput);
        const audible = audibleTrackIds(mix);
        const strips = new Map(mix.map(track => {
          const strip = makeStrip(ctx, bus);
          setStrip(strip, track, audible.has(track.id));
          return [track.id, strip];
        }));
        const stateChanged = () => {
          if (isCurrent() && ctx.state !== 'running') recover(false);
        };
        const currentGraph: PlaybackGraph = { ctx, bus, output, setRoom, strips, click, disconnect, sources: new Set(), stateChanged };
        graph = currentGraph;
        ctx.addEventListener('statechange', stateChanged);
        if (ctx.state !== 'running') { recover(false); return; }

        const startTime = ctx.currentTime + .055;
        const startTick = positionInWindow();
        const startSeconds = timeline.secondsAt(startTick);
        const plan = new PlaybackPlan(sounds, bounds, startTick, loop, timeline.secondsAt);
        const currentTick = (time: number) => timeline.tickAt(playbackTick(window, startSeconds, time - startTime, loop));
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
          const position = currentTick(time);
          if (!loop && time - startTime >= window.end - startSeconds) {
            active.current = null;
            releaseGraph('natural');
            seek(bounds.start);
            setPlaying(false);
            return;
          }
          // Keep the resume point current even when the UI clock is suspended in the background.
          tickRef.current = position;
          const late = time + .003 - startTime;
          const horizon = time + lookaheadSeconds - startTime;
          try {
            for (const note of plan.take(horizon, late)) {
              const { event, layers } = note.sample;
              const at = startTime + note.at;
              const choke = event.cutAt === undefined ? Infinity : at + timeline.secondsAt(event.cutAt)
                - timeline.secondsAt(event.tick) - note.elapsed;
              const limit = Math.min(choke, span || loop ? startTime + note.passEnd : Infinity);
              const destination = event.trackId === null ? click : strips.get(event.trackId)?.input;
              if (!destination) continue;
              for (const { sample, buffer, weight } of layers) {
                const source = schedule(ctx, destination, buffer, sample, event.pitch, at,
                  note.remaining, event.level * weight, note.elapsed, limit);
                if (!source) continue;
                currentGraph.sources.add(source);
                source.addEventListener('ended', () => currentGraph.sources.delete(source), { once: true });
              }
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
          seek(currentTick(ctx.currentTime));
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

    const session: PlaybackSession = {
      cancel, recover, jump: reposition, updateMix: setMix, stopMetering: stopMeters,
      setLoop: enabled => {
        if (loop === enabled) return;
        loop = enabled;
        reposition(positionInWindow());
      },
      setMetronome: enabled => {
        metronome = enabled;
        if (graph) graph.click.gain.setTargetAtTime(enabled ? scoreGain : 0, graph.ctx.currentTime, .008);
      },
      readLevels: () => {
        if (!graph || graph.ctx.state !== 'running') return null;
        graph.meters ??= makePlaybackMeters(graph);
        return graph.meters.read();
      },
    };
    active.current = session;
    await start();
  }, [onError, seek, stop]);
  return { playing, loading, position, subscribe, seek, jump, setLoop, setMetronome, stop, play, outputChanged, updateMix, readLevels, stopMetering };
}
