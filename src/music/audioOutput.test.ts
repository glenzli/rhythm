import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

class TestAudioContext extends EventTarget {
  static instances: TestAudioContext[] = [];
  static nextResume: ((context: TestAudioContext) => Promise<void>) | undefined;
  state = 'suspended';
  private resumeOverride = TestAudioContext.nextResume;

  constructor() {
    super();
    TestAudioContext.instances.push(this);
    TestAudioContext.nextResume = undefined;
  }

  resume = vi.fn(async () => {
    if (this.resumeOverride) await this.resumeOverride(this);
    else this.state = 'running';
  });
  close = vi.fn(async () => { this.state = 'closed'; });
}

describe('audio output lifecycle', () => {
  beforeEach(() => {
    vi.resetModules();
    TestAudioContext.instances = [];
    TestAudioContext.nextResume = undefined;
    vi.stubGlobal('AudioContext', TestAudioContext);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('releases a running context when the output device changes and opens a fresh one', async () => {
    const { audioContext, resetAudioContext, isCurrentAudioContext } = await import('./audioOutput');
    const original = await audioContext();
    expect(await audioContext()).toBe(original);
    resetAudioContext();
    const replacement = await audioContext();
    expect(replacement).not.toBe(original);
    expect(TestAudioContext.instances[0].state).toBe('closed');
    expect(TestAudioContext.instances[0].close).toHaveBeenCalledOnce();
    expect(isCurrentAudioContext(replacement)).toBe(true);
    expect(isCurrentAudioContext(original)).toBe(false);
  });

  it('replaces an interrupted context on the next audition or playback', async () => {
    const { audioContext } = await import('./audioOutput');
    const original = await audioContext();
    TestAudioContext.instances[0].state = 'interrupted';
    const replacement = await audioContext();
    expect(replacement).not.toBe(original);
    expect(TestAudioContext.instances[0].close).toHaveBeenCalledOnce();
    expect(replacement.state).toBe('running');
  });

  it('does not publish a context that was still opening during a route change', async () => {
    const { audioContext, resetAudioContext, AudioOutputChangedError } = await import('./audioOutput');
    let finishResume!: () => void;
    TestAudioContext.nextResume = context => new Promise(resolve => {
      finishResume = () => { context.state = 'running'; resolve(); };
    });
    const stale = audioContext();
    const rejected = expect(stale).rejects.toBeInstanceOf(AudioOutputChangedError);
    resetAudioContext();
    const fresh = await audioContext();
    finishResume();
    await rejected;
    expect(await audioContext()).toBe(fresh);
    expect(TestAudioContext.instances).toHaveLength(2);
  });

  it('times out a stuck audio resume and allows another playback attempt', async () => {
    vi.useFakeTimers();
    const { audioContext } = await import('./audioOutput');
    TestAudioContext.nextResume = () => new Promise(() => {});
    const stuck = expect(audioContext()).rejects.toThrow('音频输出暂时不可用');
    await vi.advanceTimersByTimeAsync(3000);
    await stuck;
    const fresh = await audioContext();
    expect(fresh.state).toBe('running');
    expect(TestAudioContext.instances).toHaveLength(2);
    expect(TestAudioContext.instances[0].close).toHaveBeenCalledOnce();
  });

  it('removes device notifications when the editor is disposed', async () => {
    const devices = new EventTarget();
    vi.stubGlobal('navigator', { mediaDevices: devices });
    vi.stubGlobal('isTauri', false);
    const { observeAudioOutputChanges } = await import('./audioOutput');
    const changed = vi.fn();
    const dispose = observeAudioOutputChanges(changed);
    devices.dispatchEvent(new Event('devicechange'));
    expect(changed).toHaveBeenCalledOnce();
    dispose();
    devices.dispatchEvent(new Event('devicechange'));
    expect(changed).toHaveBeenCalledOnce();
  });
});
