// The microphone plus one optional companion. The microphone path never waits, scales or
// resamples; the companion is added on top.
import { LiveCompanion } from './live.mjs';
const MIX_POLICY = Object.freeze({ companionGain: 1.2, limitFrom: 0.8, fadeS: 0.02, warmS: 0.6 });
const { min, max, tanh, abs, sign } = Math;
// Two loud voices together bend smoothly towards full scale; nothing below limitFrom changes.
function limit(sum) {
  const from = MIX_POLICY.limitFrom, over = abs(sum) - from;
  return over > 0 ? sign(sum) * (from + (1 - from) * tanh(over / (1 - from))) : sum;
}

class FawnVoice extends AudioWorkletProcessor {
  constructor() {
    super();
    this.on = false;
    this.predict = false;
    this.gain = 0;
    this.companion = new LiveCompanion(sampleRate);
    // Run once on a vowel-like tone, so compiling never lands on live audio.
    for (let i = 0; i < MIX_POLICY.warmS * sampleRate; i++)
      this.companion.sample(0.1 * Math.sin(i * 880 / sampleRate) ** 5);
    this.companion.reset();
    this.port.onmessage = ({ data }) => {
      if (data.close) this.closed = true;
      if ('predict' in data) this.predict = data.predict === true;
      if ('leadS' in data) this.companion?.setLead(data.leadS);
      if ('on' in data) {
        if (data.on && !this.on && this.gain === 0) this.companion?.reset();
        this.on = data.on;
      }
    };
    this.port.postMessage({ ready: true });
  }
  process([input], [output, monitor]) {
    if (this.closed) return false;
    const mic = input[0];
    if (!mic) return true;
    for (let c = 0; c < output.length; c++) output[c].set(input[c] ?? mic);
    const speaker = monitor?.[0];
    const target = this.on && this.companion ? MIX_POLICY.companionGain : 0;
    if (!this.companion || (target === 0 && this.gain === 0)) return true;
    const step = MIX_POLICY.companionGain / (MIX_POLICY.fadeS * sampleRate);
    try {
      for (let i = 0; i < mic.length; i++) {
        this.gain += max(-step, min(step, target - this.gain));
        const follow = this.companion.sample(mic[i]);
        // Only an explicit Predict selection sends Jinxycat's led voice to the call.
        const companion = (this.predict ? this.companion.monitorOut : follow) * this.gain;
        // Optional second output for live playback: companion only, with steady-vowel lead when leadS > 0.
        if (speaker) speaker[i] = this.companion.monitorOut * this.gain;
        if (companion !== 0) for (let c = 0; c < output.length; c++) {
          output[c][i] = limit(output[c][i] + companion);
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
