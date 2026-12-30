// Offline digital Node regression suite for Jinxycat ForecastCapture abandonment flush,
// pause-restart invalidation (mature + early startup opposite-phase), and discontinuity aborts.
// Digital-only: zero browser audio playback, microphone, or physical latency claims.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { BLOCK, DELAYS, DIM, PAST, RATE } from '../jinxycat/experiments/waveform/samples.mjs';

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

// True period-wrapped copy weights: basis() puts the wrapped sample `a` in out[0].
function makeCopyWeights(delay) {
  const spec = new Array(DIM).fill(0);
  spec[0] = 1;
  return { [delay]: spec };
}

// Steadily too-loud clipped weights (all ones across the 12 basis features), verifying StopGate
// recovers from a forecast well above the input level without leaking stale pre-stop audio.
function makeAllOnesWeights(delay) {
  return { [delay]: new Array(DIM).fill(1) };
}

function makeTone(rate, totalSamples, { amp = 0.22, freqHz = 180, phase = 0, start = 0, end = totalSamples } = {}) {
  const out = new Float32Array(totalSamples);
  for (let i = Math.max(0, start); i < Math.min(totalSamples, end); i++) {
    const ph = 2 * Math.PI * freqHz * (i / rate) + phase;
    out[i] = amp * (Math.sin(ph) + 0.25 * Math.sin(3 * ph));
  }
  return out;
}

function runCapture(audio, { rate = RATE, delay = 100, customWeights = weights, trackFrames = true } = {}) {
  const prevRate = globalThis.sampleRate;
  globalThis.sampleRate = rate;
  try {
    const proc = new ForecastCapture({ processorOptions: { weights: customWeights, delay } });
    let frame = 0;
    for (let i = 0; i < audio.length; i += 128) {
      if (trackFrames) globalThis.currentFrame = frame;
      const chunk = audio.subarray(i, Math.min(audio.length, i + 128));
      const keep = proc.process([[chunk]]);
      frame += chunk.length;
      if (!keep) break;
    }
    proc.port.onmessage();
    return { review: proc.review ?? null, error: proc.error ?? null };
  } finally {
    delete globalThis.currentFrame;
    globalThis.sampleRate = prevRate;
  }
}

function rms(arr, start, end) {
  let sum = 0;
  const s = Math.max(0, start);
  const e = Math.min(arr.length, end);
  for (let i = s; i < e; i++) sum += arr[i] * arr[i];
  return Math.sqrt(sum / Math.max(1, e - s));
}

function maxAbsDiff(a, b, start, end) {
  let best = 0;
  for (let i = start; i < end; i++) {
    const d = Math.abs(a[i] - b[i]);
    if (d > best) best = d;
  }
  return best;
}

test('sustained abandonment flushes queued predictions within 20 ms across delays and 16/48 kHz', () => {
  for (const rate of [16000, 48000]) {
    const ratio = rate / RATE;
    const total = rate * 2;
    const cutInput = Math.round(rate * 1.0);
    const cut16k = Math.floor(cutInput / ratio);
    const signal = makeTone(rate, total, { end: cutInput });
    for (const delay of DELAYS) {
      const { review, error } = runCapture(signal, { rate, delay });
      assert.equal(error, null);
      assert.ok(review);
      const first = WARM + (delay * RATE) / 1000;
      const cutRel = cut16k - first;
      assert.ok(cutRel > 320, `cutRel too small for delay=${delay}`);
      assert.ok(rms(review.gated, cutRel - 320, cutRel) > 1e-4, `inactive before cut at ${rate}/${delay}`);
      const lastNonZero = review.gated.findLastIndex((v) => Math.abs(v) > 0);
      const tailSamples = Math.max(0, lastNonZero - cutRel + 1);
      const tailMs = (tailSamples / RATE) * 1000;
      assert.ok(
        tailMs <= 20.0,
        `tail ${tailMs.toFixed(3)} ms > 20 ms at rate=${rate}, delay=${delay}`,
      );
      assert.ok(review.stops >= 1);
    }
  }
});

test('mature pause and restart invalidates pre-stop queued predictions with zero opposite-phase leak', () => {
  for (const rate of [16000, 48000]) {
    const ratio = rate / RATE;
    for (const delay of [100, 250]) {
      const copyW = makeCopyWeights(delay);
      const allOnesW = makeAllOnesWeights(delay);
      for (const [label, w] of [['real', weights], ['copy', copyW], ['all-ones', allOnesW]]) {
        const total = Math.round(rate * 2.2);
        const cutAt = Math.round(rate * 1.0);
        const resumeAt = Math.round(rate * 1.04); // 40 ms pause
        const build = (phase) => {
          const x = new Float32Array(total);
          const pre = makeTone(rate, total, { phase, end: cutAt });
          const post = makeTone(rate, total, { freqHz: 210, phase: 0.3, start: resumeAt });
          for (let i = 0; i < total; i++) x[i] = i < cutAt ? pre[i] : post[i];
          return x;
        };
        const pos = runCapture(build(0), { rate, delay, customWeights: w }).review;
        const neg = runCapture(build(Math.PI), { rate, delay, customWeights: w }).review;
        const first = WARM + (delay * RATE) / 1000;
        const cut16k = Math.floor(cutAt / ratio) - first;
        const resume16k = Math.floor(resumeAt / ratio) - first;
        const fadeEnd = cut16k + 320; // <= 20 ms fade window
        const coldEnd = resume16k + WARM + (delay * RATE) / 1000;

        // Zero stale predictions during quiet/invalidated window before cold restart completes.
        assert.equal(
          rms(pos.gated, fadeEnd, coldEnd),
          0,
          `stale leak (${label} ${rate}/${delay})`,
        );
        // Zero opposite-phase difference from abandoned speech after fade ends.
        assert.equal(
          maxAbsDiff(pos.gated, neg.gated, fadeEnd, pos.gated.length),
          0,
          `phase leak (${label} ${rate}/${delay})`,
        );
        // Positive recovery after fresh warmup + horizon.
        assert.ok(
          rms(pos.gated, coldEnd + 160, coldEnd + 1600) > 1e-4,
          `failed to recover (${label} ${rate}/${delay})`,
        );
      }
    }
  }
});

test('early startup pause before first output leaks zero opposite-phase abandoned speech', () => {
  for (const preMs of [30, 80]) {
    for (const rate of [16000, 48000]) {
      const ratio = rate / RATE;
      for (const delay of [100, 250]) {
        const copyW = makeCopyWeights(delay);
        const allOnesW = makeAllOnesWeights(delay);
        for (const [label, w] of [['real', weights], ['copy', copyW], ['all-ones', allOnesW]]) {
          const total = Math.round(rate * 1.4);
          const cutAt = Math.round((rate * preMs) / 1000);
          const resumeAt = Math.round((rate * (preMs + 40)) / 1000);
          const build = (phase) => {
            const x = new Float32Array(total);
            const pre = makeTone(rate, total, { phase, end: cutAt });
            const post = makeTone(rate, total, { freqHz: 195, phase: 0.4, start: resumeAt });
            for (let i = 0; i < total; i++) x[i] = i < cutAt ? pre[i] : post[i];
            return x;
          };
          const pos = runCapture(build(0), { rate, delay, customWeights: w }).review;
          const neg = runCapture(build(Math.PI), { rate, delay, customWeights: w }).review;
          assert.equal(
            maxAbsDiff(pos.gated, neg.gated, 0, pos.gated.length),
            0,
            `startup phase leak preMs=${preMs} ${label} ${rate}/${delay}`,
          );
          const first = WARM + (delay * RATE) / 1000;
          const resume16k = Math.floor(resumeAt / ratio) - first;
          const coldEnd = Math.max(0, resume16k + WARM + (delay * RATE) / 1000);
          assert.ok(
            rms(pos.gated, coldEnd + 160, coldEnd + 1600) > 1e-4,
            `startup failed to recover preMs=${preMs} ${label} ${rate}/${delay}`,
          );
        }
      }
    }
  }
});

test('trailing and mid-stream dropouts, empty quanta, frame jumps, and non-finite inputs abort fail-closed', () => {
  const prevRate = globalThis.sampleRate;
  globalThis.sampleRate = 48000;
  try {
    const valid = makeTone(48000, 128 * 10);
    const runMalformed = (inject) => {
      const proc = new ForecastCapture({ processorOptions: { weights, delay: 100 } });
      let frame = 0;
      for (let q = 0; q < 8; q++) {
        globalThis.currentFrame = frame;
        assert.equal(proc.process([[valid.subarray(q * 128, (q + 1) * 128)]]), true);
        frame += 128;
      }
      const keep = inject(proc, frame);
      assert.equal(keep, false);
      proc.port.onmessage();
      return { error: proc.error ?? null, review: proc.review ?? null };
    };

    const cases = [
      ['trailing missing mic', (proc, frame) => { globalThis.currentFrame = frame; return proc.process([[]]); }],
      ['trailing empty Float32Array', (proc, frame) => { globalThis.currentFrame = frame; return proc.process([[new Float32Array(0)]]); }],
      ['empty inputs array', (proc, frame) => { globalThis.currentFrame = frame; return proc.process([]); }],
      ['mid missing mic without currentFrame', (proc) => { delete globalThis.currentFrame; return proc.process([[]]); }],
      ['frame jump discontinuity', (proc, frame) => { globalThis.currentFrame = frame + 256; return proc.process([[valid.subarray(0, 128)]]); }],
      ['NaN input sample', (proc, frame) => {
        globalThis.currentFrame = frame;
        const bad = new Float32Array(128);
        bad[17] = Number.NaN;
        return proc.process([[bad]]);
      }],
    ];

    for (const [name, fn] of cases) {
      const res = runMalformed(fn);
      assert.equal(res.review, null, `${name}: expected no review payload`);
      assert.match(res.error ?? '', /discarded/i, `${name}: expected abort error`);
    }
  } finally {
    delete globalThis.currentFrame;
    globalThis.sampleRate = prevRate;
  }
});
