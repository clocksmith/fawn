// Offline Node tests for record-and-compare invariants (requirements a, b, c, d, honesty, 30s cap):
// - Main "What it predicted" track is strictly the raw causal forecast (`fullPredicted`), NEVER post-hoc
//   altered by later microphone sound (unlike StopGate muting `fullGated`).
// - Every predicted block matches exact offline causal rebuild from prior microphone samples only;
//   mutating microphone samples strictly after `madeAt` changes zero samples of any earlier forecast block.
// - Where there was no prediction (start-up `[0, first)` and any unwritten tail), `rawPresent === 0` and
//   `fullPredicted` is exact digital silence (never filled with real voice). Quiet active forecasts at
//   100 ms and 250 ms remain `rawPresent === 1`.
// - Capture worklet stays strictly silent, defaults to 8 s, and supports `seconds: 30` with `reachedCap`.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { BLOCK, DELAYS, PAST, RATE, history, render } from '../jinxycat/experiments/waveform/samples.mjs';
import { ForecastQueue } from '../jinxycat/experiments/waveform/timing.mjs';
import {
  DualTrackPlayer,
  encodeWavMono,
  formatSummarySentence,
  friendlyMicError,
} from '../jinxycat/experiments/waveform/compare.mjs';

const weights = JSON.parse(
  readFileSync(new URL('../jinxycat/experiments/waveform/samples.json', import.meta.url)),
);
const WARM = Math.ceil(PAST / BLOCK) * BLOCK; // 1040 samples (65 ms at 16 kHz)

let ForecastCapture;
globalThis.sampleRate = RATE;
globalThis.AudioWorkletProcessor = class {
  port = {
    postMessage: (data) => {
      if (data?.error) this.error = data.error;
      if (data?.actual) this.review = data;
    },
  };
};
globalThis.registerProcessor = (name, cls) => {
  if (name === 'forecast-capture') ForecastCapture = cls;
};
await import('../jinxycat/experiments/waveform/capture.mjs');

function makeVoice(length, { amp = 0.2, f0 = 190, start = 0, end = length } = {}) {
  const out = new Float32Array(length);
  for (let i = Math.max(0, start); i < Math.min(length, end); i++) {
    const ph = (2 * Math.PI * f0 * i) / RATE;
    out[i] = amp * (Math.sin(ph) + 0.35 * Math.sin(2 * ph) + 0.2 * Math.sin(3 * ph));
  }
  return out;
}

function runCapture(audio, { delay = 10, rate = RATE, seconds } = {}) {
  const prevRate = globalThis.sampleRate;
  globalThis.sampleRate = rate;
  try {
    const opts = seconds === undefined ? { weights, delay } : { weights, delay, seconds };
    const proc = new ForecastCapture({ processorOptions: opts });
    let frame = 0;
    let outputNonZero = false;
    for (let i = 0; i < audio.length; i += 128) {
      globalThis.currentFrame = frame;
      const chunk = audio.subarray(i, Math.min(audio.length, i + 128));
      const outBuf = new Float32Array(chunk.length);
      const keep = proc.process([[chunk]], [[outBuf]]);
      for (let j = 0; j < outBuf.length; j++) {
        if (outBuf[j] !== 0) outputNonZero = true;
      }
      frame += chunk.length;
      if (!keep) break;
    }
    proc.port.onmessage();
    return { review: proc.review ?? null, error: proc.error ?? null, outputNonZero };
  } finally {
    delete globalThis.currentFrame;
    globalThis.sampleRate = prevRate;
  }
}

test('a: raw main track changes 0 earlier samples after any later mic edit (including sudden stop at leads >= 20 ms) and matches exact causal rebuild', () => {
  const base = makeVoice(RATE * 2);
  for (const delay of DELAYS) {
    const leadSamples = (delay * RATE) / 1000;
    const { review, error, outputNonZero } = runCapture(base, { delay });
    assert.equal(error, null);
    assert.equal(outputNonZero, false, `capture worklet must stay silent at delay=${delay}`);
    assert.equal(review.fullActual.length, base.length);
    assert.equal(review.fullPredicted.length, base.length);
    assert.equal(review.fullGated.length, base.length);
    assert.equal(review.rawPresent.length, base.length);
    assert.equal(review.first, WARM + leadSamples);
    assert.equal(review.offset, leadSamples);

    // Every block in fullPredicted matches exact causal rebuild from prior microphone audio ONLY!
    for (let madeAt = WARM; madeAt + leadSamples + BLOCK <= base.length; madeAt += BLOCK) {
      const targetStart = madeAt + leadSamples;
      const rebuilt = render(history(review.fullActual.subarray(madeAt - PAST, madeAt)), delay, weights[delay]);
      assert.deepEqual(
        review.fullPredicted.subarray(targetStart, targetStart + BLOCK),
        rebuilt,
        `delay=${delay} madeAt=${madeAt}: fullPredicted differed from causal rebuild`,
      );
    }

    // Mutate microphone samples strictly after madeAt (including dropping to sudden silence, which triggers StopGate!).
    const madeAt = WARM + BLOCK * 25;
    const suddenStop = base.slice();
    suddenStop.fill(0, madeAt);
    const other = runCapture(suddenStop, { delay }).review;

    // Main track (fullPredicted) MUST be bit-identical through madeAt + leadSamples + BLOCK!
    const invariantEnd = madeAt + leadSamples + BLOCK;
    assert.deepEqual(
      review.fullPredicted.subarray(0, invariantEnd),
      other.fullPredicted.subarray(0, invariantEnd),
      `delay=${delay}: later mic edit changed an earlier sample on the main raw predicted track`,
    );
    assert.notDeepEqual(
      review.fullActual.subarray(madeAt, madeAt + BLOCK),
      other.fullActual.subarray(madeAt, madeAt + BLOCK),
    );
  }
});

test('b: rawPresent marks startup and unwritten tail as 0 (exact silence, never real voice) and keeps active & quiet predictions as 1', () => {
  // Voice [0..1.0s], silence pause [1.0..1.5s], voice [1.5..2.0s]
  const total = RATE * 2;
  const sig = new Float32Array(total);
  const seg1 = makeVoice(total, { start: 0, end: RATE });
  const seg2 = makeVoice(total, { f0: 230, start: Math.round(RATE * 1.5), end: total });
  for (let i = 0; i < total; i++) sig[i] = seg1[i] + seg2[i];

  for (const delay of [10, 100, 250]) {
    const { review, error } = runCapture(sig, { delay });
    assert.equal(error, null);
    const { fullActual, fullPredicted, rawPresent, first } = review;

    // 1. Start-up [0, first): rawPresent === 0, exact silence in fullPredicted even though fullActual is loud!
    let startupVoiceEnergy = 0;
    for (let i = 0; i < first; i++) {
      assert.equal(rawPresent[i], 0, `delay=${delay}: startup sample ${i} must have rawPresent 0`);
      assert.equal(Math.abs(fullPredicted[i]), 0, `delay=${delay}: startup sample ${i} must play silence`);
      startupVoiceEnergy += fullActual[i] * fullActual[i];
    }
    assert.ok(startupVoiceEnergy > 1, 'sanity check: startup microphone audio was non-silent');

    // 2. From first onward where causal blocks were produced (including quiet 100/250 ms & pause forecasts!): rawPresent === 1!
    for (let i = first; i < fullPredicted.length - BLOCK; i++) {
      assert.equal(rawPresent[i], 1, `delay=${delay}: expected rawPresent === 1 at ${i}`);
    }

    // 3. Universal invariant: EVERY sample with rawPresent !== 1 MUST be exact digital silence!
    for (let i = 0; i < fullPredicted.length; i++) {
      if (rawPresent[i] !== 1) {
        assert.equal(Math.abs(fullPredicted[i]), 0, `delay=${delay}: non-zero audio at no-prediction sample ${i}`);
      }
    }
  }

  // 4. Unwritten tail when a predictor returns null is marked rawPresent === 0 and plays exact silence!
  let pushed = 0;
  const q = new ForecastQueue(
    {
      push(block) {
        pushed += block.length;
        if (pushed < PAST || pushed > RATE) return null;
        return new Float32Array(BLOCK).fill(0.05);
      },
    },
    10,
    { seconds: 2.1 },
  );
  for (let i = 0; i < sig.length; i++) q.push(sig[i]);
  const rev = q.review();
  for (let i = RATE + 320; i < rev.fullPredicted.length; i++) {
    assert.equal(rev.rawPresent[i], 0, `tail sample ${i} must have rawPresent 0`);
    assert.equal(Math.abs(rev.fullPredicted[i]), 0, `tail sample ${i} must play silence`);
  }
});

test('phone: capture supports 30-second cap via processorOptions.seconds while keeping default 8 s unchanged', () => {
  const quiet31 = new Float32Array(RATE * 31);
  const res30 = runCapture(quiet31, { delay: 10, seconds: 30 }).review;
  assert.equal(res30.fullActual.length, RATE * 30);
  assert.equal(res30.reachedCap, true);
  assert.equal(res30.maxSeconds, 30);

  const quiet9 = new Float32Array(RATE * 9);
  const resDef = runCapture(quiet9, { delay: 10 }).review;
  assert.equal(resDef.fullActual.length, RATE * 8);
  assert.equal(resDef.reachedCap, true);
  assert.equal(resDef.maxSeconds, 8);
});

test('c/shared: DualTrackPlayer switches channel gains on one source without drifting position or changing volume, and friendlyMicError speaks plainly', () => {
  const actual = makeVoice(RATE);
  const predicted = makeVoice(RATE, { amp: 0.1 });
  let now = 10.0;
  const gainParams = [];
  const fakeCtx = {
    get currentTime() { return now; },
    state: 'running',
    destination: {},
    createBuffer(ch, len, rate) {
      const data = Array.from({ length: ch }, () => new Float32Array(len));
      return {
        duration: len / rate,
        copyToChannel(src, i) { data[i].set(src); },
      };
    },
    createBufferSource() {
      return {
        buffer: null,
        connect() {},
        disconnect() {},
        start(when, offset) { this.startedOffset = offset; },
        stop() {},
      };
    },
    createChannelSplitter() { return { connect() {} }; },
    createGain() {
      const g = {
        gain: {
          value: 1,
          ramps: [],
          cancelScheduledValues() {},
          setValueAtTime(v) { this.value = v; },
          linearRampToValueAtTime(v, t) { this.value = v; this.ramps.push([v, t]); },
        },
        connect() {},
      };
      gainParams.push(g.gain);
      return g;
    },
    close() { return Promise.resolve(); },
  };
  const prevCtx = globalThis.AudioContext;
  const sessionTypes = [];
  const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      audioSession: {
        _t: 'auto',
        get type() { return this._t; },
        set type(v) { this._t = v; sessionTypes.push(v); },
      },
    },
  });
  globalThis.AudioContext = function () { return fakeCtx; };
  try {
    const p = new DualTrackPlayer(actual, predicted, RATE);
    p.play(0.2);
    assert.equal(sessionTypes.at(-1), 'playback');
    now = 10.35; // 0.35 s elapsed -> position = 0.55 s
    const before = p.currentTime();
    assert.ok(Math.abs(before - 0.55) < 1e-9);
    assert.equal(gainParams[0].value, 1);
    assert.equal(gainParams[1].value, 1);
    assert.equal(gainParams[2].value, 0);
    p.select('predicted', 0.01);
    assert.equal(p.currentTime(), before, 'gain-switched A/B must keep exact same moment');
    assert.equal(gainParams[1].value, 0);
    assert.equal(gainParams[2].value, 1);
    assert.equal(gainParams[0].value, 1, 'master volume unchanged across switch');
    p.setVolume(0.75);
    assert.equal(gainParams[0].value, 0.75, 'volume change acts on both tracks equally');
    p.pause();
    assert.equal(sessionTypes.at(-1), 'auto', 'pause must reset audioSession.type to auto');
    assert.ok(Math.abs(p.currentTime() - 0.55) < 1e-9);
    p.dispose();
    assert.equal(sessionTypes.at(-1), 'auto', 'dispose must reset audioSession.type to auto');
  } finally {
    globalThis.AudioContext = prevCtx;
    if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav);
    else delete globalThis.navigator;
  }

  const wav = encodeWavMono(actual, RATE);
  assert.equal(wav.length, 44 + actual.length * 2);
  assert.equal(String.fromCharCode(...wav.subarray(0, 4)), 'RIFF');
  assert.match(formatSummarySentence(100, true), /100 ms.*100 ms or more/);
  assert.match(friendlyMicError({ name: 'NotAllowedError', message: 'Permission denied' }), /microphone was not allowed/i);
  assert.match(friendlyMicError({ name: 'NotFoundError', message: 'Requested device not found' }), /No microphone was found/i);
});
