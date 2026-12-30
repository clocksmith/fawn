// Live side of the wired calibration rig. It never stores or reports input audio.
// In 'chirps' mode the input is the output, so a recorder can time the whole path. In 'stop' mode a
// 440 Hz tone goes through the lab's own forecast queue and fade, and stops by the chosen route. The tone
// starts at a random moment, so its length ties the log to one recording and shows if it was cut short.
import { BLOCK, RATE } from '../samples.mjs';
import { Decimator, ForecastQueue } from '../timing.mjs';
import { DEFAULT_ABANDON_CONFIG, generateAbandonStimulus } from './abandon_pulse.mjs';

export const ROUTES = Object.freeze(['silence', 'off', 'control']);
const FULL_RATE = 48000, RATIO = FULL_RATE / RATE;
const LEAD_MS = 100;            // how far ahead the tone is queued
const MAX_SECONDS = 60;
const HEARD_FRAMES = 4800;      // 100 ms of input before the tone is scheduled
const MIN_WAIT_MS = 300;        // lets the queue warm up and the gate open first
export const MAX_EXTRA_WAIT_MS = 700;
const LEVEL_FRAMES = 2400;      // report the input peak every 50 ms
const { toneHz, toneAmplitude } = DEFAULT_ABANDON_CONFIG;

// Forecast blocks of a steady tone, silent until startAt, on the queue's sample clock.
export class ToneForecast {
  startAt = Infinity;
  constructor(leadMs) { this.at = leadMs * RATE / 1000; }
  push() {
    this.at += BLOCK;
    return Float32Array.from({ length: BLOCK }, (_, i) => {
      const n = this.at + i - this.startAt;
      return n > 0 ? toneAmplitude * Math.sin(2 * Math.PI * toneHz * n / RATE) : 0;
    });
  }
}

// Find the 2 ms marker that ends the carrier. Input gain is unknown, so compare the match
// with the level of the carrier before it. Reports once.
export class CueFinder {
  static ARM_FRAMES = FULL_RATE / 2; // half a second of carrier first
  static MIN_ENERGY = 1e-6;
  static MIN_RATIO = 12;             // the marker scores about 48, the carrier below 1
  constructor() {
    const { pulseRef } = generateAbandonStimulus();
    const norm = Math.hypot(...pulseRef);
    this.ref = pulseRef.map(v => v / norm);
    this.recent = new Float32Array(pulseRef.length);
    this.pos = 0;
    this.energy = 0;
    this.heard = 0;
    this.found = false;
  }
  push(x) {
    if (this.found) return false;
    this.recent[this.pos++] = x;
    if (this.pos === this.recent.length) this.pos = 0;
    this.energy += (x * x - this.energy) / (FULL_RATE / 10);
    this.heard = this.energy > CueFinder.MIN_ENERGY ? this.heard + 1 : 0;
    if (this.heard < CueFinder.ARM_FRAMES) return false;
    let dot = 0;
    for (let i = 0, j = this.pos; i < this.ref.length; i++) {
      dot += this.ref[i] * this.recent[j];
      if (++j === this.recent.length) j = 0;
    }
    return this.found = Math.abs(dot) > CueFinder.MIN_RATIO * Math.sqrt(this.energy);
  }
}

export class Rig {
  constructor({ mode, route, extraWaitMs = 0 }, post) {
    if (mode !== 'chirps' && mode !== 'stop') throw Error('Unknown mode ' + mode);
    if (mode === 'stop' && !ROUTES.includes(route)) throw Error('Unknown route ' + route);
    if (!(extraWaitMs >= 0 && extraWaitMs <= MAX_EXTRA_WAIT_MS)) throw Error('Bad wait ' + extraWaitMs);
    this.mode = mode;
    this.post = post;
    this.start = null;   // context frame of the first input sample
    this.frames = 0;
    this.peak = 0;
    this.previous = 0;
    if (mode === 'chirps') return;
    this.converter = new Decimator();
    this.cue = new CueFinder();
    this.gain = 1;       // brings the carrier to the tone's level, locked when the tone starts
    this.gainLocked = false;
    this.power = 0;
    this.waitMs = MIN_WAIT_MS + extraWaitMs;
    this.tone = new ToneForecast(LEAD_MS);
    this.queue = new ForecastQueue(this.tone, LEAD_MS, {
      seconds: MAX_SECONDS, detect: route === 'silence',
      onStop: (reason, at, silentAt) => post({
        type: 'stop', reason, frame: this.start + at * RATIO, silentFrame: this.start + silentAt * RATIO,
      }),
    });
  }

  schedule() {
    this.tone.startAt = this.queue.cursor + Math.round(this.waitMs * RATE / 1000);
    this.post({ type: 'tone', frame: this.start + this.tone.startAt * RATIO });
  }

  off(frame) {
    if (this.mode !== 'stop') return;
    this.post({ type: 'off', frame });
    this.queue.off();
  }

  // Returns an error message, or null. Output is written in place.
  process(input, output, frame) {
    if (!input?.length) {
      output.fill(0);
      return this.start === null ? null : 'The input stopped. Start again.';
    }
    this.start ??= frame;
    if (frame !== this.start + this.frames) return 'Audio was interrupted. Start again.';
    for (let i = 0; i < input.length; i++) {
      const x = input[i];
      if (!Number.isFinite(x)) return 'Bad input sample. Start again.';
      this.peak = Math.max(this.peak, Math.abs(x));
      if (this.mode === 'chirps') { output[i] = x; continue; }
      if (this.cue.push(x)) this.post({ type: 'cue', frame: frame + i });
      if (this.cue.heard >= HEARD_FRAMES && this.tone.startAt === Infinity) this.schedule();
      const slow = this.converter.push(x);
      if (slow === null) continue;
      if (!this.gainLocked) {
        this.power += (slow ** 2 - this.power) / 400; // 25 ms
        if (this.queue.cursor + 2 * BLOCK >= this.tone.startAt) {
          this.gain = toneAmplitude * Math.SQRT1_2 / Math.sqrt(Math.max(this.power, 1e-9));
          this.gainLocked = true;
        }
      }
      if (!this.queue.push(slow * this.gain)) return `The run is limited to ${MAX_SECONDS} seconds.`;
    }
    if (this.mode === 'stop') this.play(output);
    this.frames += input.length;
    if (Math.floor(this.frames / LEVEL_FRAMES) > Math.floor((this.frames - input.length) / LEVEL_FRAMES)) {
      this.post({ type: 'level', frame: frame + input.length, peak: this.peak });
      this.peak = 0;
    }
    return null;
  }

  // The queue runs at 16 kHz. Draw a line between samples, which adds 1/16 ms.
  play(output) {
    const { gated } = this.queue;
    for (let i = 0; i < output.length; i++) {
      const at = this.frames + i, slot = Math.floor(at / RATIO), part = at % RATIO;
      const value = gated[slot];
      output[i] = this.previous + (value - this.previous) * (part + 1) / RATIO;
      if (part === RATIO - 1) this.previous = value;
    }
  }
}

if (typeof registerProcessor === 'function' && typeof AudioWorkletProcessor === 'function') {
  registerProcessor('calibration-rig', class extends AudioWorkletProcessor {
    constructor({ processorOptions }) {
      super();
      if (sampleRate !== FULL_RATE) throw Error('The rig needs a 48 kHz audio context.');
      this.rig = new Rig(processorOptions, data => this.port.postMessage(data));
      this.port.onmessage = () => this.rig.off(currentFrame);
    }
    process(inputs, outputs) {
      if (this.failed) return false;
      const error = this.rig.process(inputs[0]?.[0], outputs[0][0], currentFrame);
      if (error === null) return true;
      this.failed = true;
      outputs[0][0].fill(0);
      this.port.postMessage({ type: 'error', message: error });
      return false;
    }
  });
}
