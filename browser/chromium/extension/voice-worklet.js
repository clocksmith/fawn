// The microphone plus one optional companion. The microphone path never waits, scales or
// resamples; the companion is added on top.
import { LiveCompanion } from './companion.js';
const MIX_POLICY = Object.freeze({ companionGain: 0.8, fadeS: 0.02, warmS: 0.6 });

class FawnVoice extends AudioWorkletProcessor {
  constructor() {
    super();
    this.on = false;
    this.gain = 0;
    this.companion = new LiveCompanion(sampleRate);
    // Run once on a vowel-like tone, so compiling never lands on live audio.
    for (let i = 0; i < MIX_POLICY.warmS * sampleRate; i++)
      this.companion.sample(0.1 * Math.sin(i * 880 / sampleRate) ** 5);
    this.companion.reset();
    this.port.onmessage = ({ data }) => {
      if (data.close) this.closed = true;
      if ('on' in data) {
        if (data.on && !this.on && this.gain === 0) this.companion?.reset();
        this.on = data.on;
      }
    };
    this.port.postMessage({ ready: true });
  }
  process([input], [output]) {
    if (this.closed) return false;
    const mic = input[0];
    if (!mic) return true;
    output.forEach((channel, index) => channel.set(input[index] ?? mic));
    const target = this.on && this.companion ? MIX_POLICY.companionGain : 0;
    if (!this.companion || (target === 0 && this.gain === 0)) return true;
    const step = MIX_POLICY.companionGain / (MIX_POLICY.fadeS * sampleRate);
    try {
      for (let i = 0; i < mic.length; i++) {
        this.gain += Math.max(-step, Math.min(step, target - this.gain));
        const companion = this.companion.sample(mic[i]) * this.gain;
        if (companion !== 0) for (const channel of output) {
          const sum = channel[i] + companion;
          channel[i] = Math.abs(sum) > 0.92 ? Math.tanh(sum) : sum;
        }
      }
    } catch (error) {
      this.companion = null;
      this.port.postMessage({ error: String(error) });
    }
    return true;
  }
}
registerProcessor('fawn-voice', FawnVoice);
