class VoiceRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frameSize = Math.round(sampleRate * 0.02);
    this.frame = new Float32Array(this.frameSize);
    this.used = 0;
  }

  process(inputs) {
    const samples = inputs[0]?.[0];
    if (!samples) return true;
    let offset = 0;
    while (offset < samples.length) {
      const count = Math.min(this.frameSize - this.used, samples.length - offset);
      this.frame.set(samples.subarray(offset, offset + count), this.used);
      this.used += count;
      offset += count;
      if (this.used === this.frameSize) {
        this.port.postMessage(this.frame.buffer, [this.frame.buffer]);
        this.frame = new Float32Array(this.frameSize);
        this.used = 0;
      }
    }
    return true;
  }
}

registerProcessor('rhythm-voice-recorder', VoiceRecorder);
