import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { DELAYS, RATE, PAST, BLOCK, SampleForecast, history, render } from '../jinxycat/experiments/waveform/samples.mjs';

const weights = JSON.parse(readFileSync(new URL('../jinxycat/experiments/waveform/samples.json', import.meta.url)));
let Capture;
// Run the actual worklet with browser-sized quanta, including a cutoff inside a quantum.
globalThis.sampleRate = RATE;
globalThis.AudioWorkletProcessor = class {
  port = { postMessage: data => { if (data.actual) this.review = data; } };
};
globalThis.registerProcessor = (name, cls) => { Capture = cls; };
await import('../jinxycat/experiments/waveform/capture.mjs');

function run(audio, delay) {
  const worklet = new Capture({ processorOptions: { weights, delay } });
  for (let i = 0; i < audio.length; i += 128) {
    if (!worklet.process([[audio.subarray(i, i + 128)]])) break;
  }
  worklet.port.onmessage();
  return worklet.review;
}
const voice = Float32Array.from({ length: RATE }, (_, i) => 0.2 * Math.sin(i * 0.076 + 1e-7 * i * i));
for (const delay of DELAYS) {
  test(delay + ' ms forecast is causal and aligned to the first unseen target sample', () => {
    const { actual, predicted } = run(voice, delay);
    const warm = Math.ceil(PAST / BLOCK) * BLOCK;
    const first = warm + delay * RATE / 1000;
    assert.deepEqual(actual, voice.slice(first));
    assert.equal(predicted.length, actual.length);
    assert.ok(predicted.every(x => Number.isFinite(x) && Math.abs(x) <= 1));
    assert.ok(predicted.some(x => x !== 0));
    const cutoff = warm + BLOCK * 19;
    const changed = voice.slice();
    changed.fill(0, cutoff);
    const other = run(changed, delay);
    const offset = cutoff - warm;
    const end = offset + BLOCK;
    assert.deepEqual(predicted.slice(0, end), other.predicted.slice(0, end));
    assert.notDeepEqual(actual.slice(offset, end), other.actual.slice(offset, end));
    assert.deepEqual(predicted.slice(offset, end),
      render(history(voice.slice(cutoff - PAST, cutoff)), delay, weights[delay]));
    assert.ok(other.predicted.slice(end + PAST + BLOCK).every(x => x === 0));
  });
}
test('stop before warmup returns empty tracks and the automatic cap is eight seconds', () => {
  assert.equal(run(voice.slice(0, BLOCK), 500).actual.length, 0);
  const result = run(new Float32Array(RATE * 9), 10);
  assert.equal(result.actual.length, RATE * 8 - 13 * BLOCK - RATE / 100);
  assert.ok(result.predicted.every(x => x === 0));
});

import { Decimator, ForecastQueue, StopGate, loopback, timingReport } from '../jinxycat/experiments/waveform/timing.mjs';

test('48 kHz 128-frame quanta retain fractional phase and fail closed on a gap', () => {
  const filter = new Decimator(), peaks = [];
  let total = 0;
  for (let i = 0; i < 600*128; i++) {
    const y = filter.push(i % 24000 === 0 ? 1 : 0);
    if (y === null) continue;
    if (y > 0.19 && (!peaks.length || total-peaks.at(-1)>30)) peaks.push(total);
    total++;
  }
  assert.equal(total, 25600);
  assert.equal(peaks.length, 4);
  assert.deepEqual(peaks.slice(1).map((p,i)=>p-peaks[i]),[8000,8000,8000]);
  globalThis.sampleRate = 48000;
  try {
    const processor = new Capture({processorOptions:{weights,delay:100}});
    let error;
    processor.port.postMessage = msg => {error = msg.error;};
    globalThis.currentFrame = 0;
    assert.equal(processor.process([[new Float32Array(128)]]), true);
    globalThis.currentFrame = 384;
    assert.equal(processor.process([[new Float32Array(128)]]), false);
    assert.match(error,/discontinuity/);
  } finally {
    delete globalThis.currentFrame;
    globalThis.sampleRate = RATE;
  }
});

test('the digital stop gate fades in exactly 160 samples, without reading unwritten predictions', () => {
  const gate = new StopGate();
  const predicted = new Float32Array(1600).fill(NaN);
  predicted.set(voice.slice(0,800));
  assert.equal(gate.inspect(voice.slice(720,800), predicted,720,0,800),false);
  for(let i=0;i<160;i++)gate.sample(1);
  assert.equal(gate.inspect(new Float32Array(80),predicted,720,0,800),true);
  for(let i=0;i<159;i++)assert.ok(gate.sample(1)>0);
  assert.equal(gate.sample(1),0);
  assert.equal(gate.stops,1);
});

test('known recorded loopback offsets and the wired path warning',()=>{
  const reference = new Float32Array(18000);
  for(let i=0;i<950;i++)reference[800+i] = Math.sin(i*i*0.00142);
  for(const ms of [18,35,70]){
    const returned = new Float32Array(reference.length);
    returned.set(reference.slice(0,2000),ms*48);
    assert.equal(loopback(reference,returned),ms);
    const message = timingReport({sampleRate:48000,baseLatency:0.002,outputLatency:0.01},ms);
    assert.equal(message.includes('wired'),ms>45);
  }
  assert.throws(()=>loopback(reference,reference),/unique/);
  assert.throws(()=>timingReport({sampleRate:44100}),/48 kHz/);
});

function roomNoise(length, rmsLevel, seed = 1) {
  let state = seed >>> 0, y = 0;
  const out = new Float32Array(length);
  let sum = 0;
  for (let i = 0; i < length; i++) {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    const u = (state / 4294967296) * 2 - 1;
    y = 0.95 * y + u;
    out[i] = y;
    sum += y * y;
  }
  const scale = rmsLevel / Math.sqrt(sum / length);
  for (let i = 0; i < length; i++) out[i] *= scale;
  return out;
}

function voicedWave(i, f0 = 220) {
  const ph = 2 * Math.PI * f0 * i / RATE;
  return 0.12 * (Math.sin(ph) + 0.5 * Math.sin(3 * ph) + 0.3 * Math.sin(5 * ph) + 0.2 * Math.sin(8 * ph));
}

function runQueuePair(live, fc, delay = 100, playAhead = 0) {
  const offset = delay * RATE / 1000;
  let at = 0;
  const events = [];
  const queue = new ForecastQueue({
    push() {
      at += BLOCK;
      return at + offset + BLOCK <= fc.length ? fc.subarray(at + offset, at + offset + BLOCK) : null;
    },
  }, delay, {
    seconds: live.length / RATE + 0.1,
    onStop: (reason, sample) => events.push({ reason, sample }),
    playAhead,
  });
  for (let i = 0; i < live.length; i++) queue.push(live[i]);
  return { gated: queue.gated.subarray(0, live.length), played: queue.played.subarray(0, live.length), events };
}

test('stop gate stops promptly in room noise, DC, and 60 Hz hum', () => {
  const total = RATE * 2, cutAt = RATE;
  const speech = Float32Array.from({ length: total }, (_, i) => voicedWave(i, 240));
  const noise = roomNoise(total, 0.002, 17);
  for (const [label, bg] of [
    ['room noise', noise],
    ['DC + noise', Float32Array.from(noise, v => v + 0.01)],
    ['60 Hz hum + noise', Float32Array.from(noise, (v, i) => v + 0.01 * Math.sin(2 * Math.PI * 60 * i / RATE))],
  ]) {
    const live = new Float32Array(total);
    for (let i = 0; i < total; i++) live[i] = (i < cutAt ? speech[i] : 0) + bg[i];
    const { gated, events } = runQueuePair(live, speech, 100);
    const stop = events.find(e => e.sample > cutAt);
    assert.ok(stop, `${label}: expected stop after cut`);
    assert.ok((stop.sample - cutAt) / RATE * 1000 <= 15, `${label}: slow stop ${(stop.sample - cutAt) / RATE * 1000} ms`);
    let tail = 0;
    for (let i = cutAt + 320; i < cutAt + 3200; i++) tail += gated[i] * gated[i];
    assert.equal(tail, 0, `${label}: expected silence after 20 ms fade`);
  }
});

test('stop gate does not false-stop on short mid-word closures even with a 20 ms late forecast', () => {
  const total = RATE * 2, closureStart = RATE, closureLen = 40 * RATE / 1000; // 40 ms closure
  const noise = roomNoise(total, 0.0015, 29);
  const speech = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    const closed = i >= closureStart && i < closureStart + closureLen;
    speech[i] = closed ? 0 : voicedWave(i, 220);
  }
  const live = Float32Array.from(speech, (v, i) => v + noise[i]);
  for (const lateMs of [0, 10, 20]) {
    const shift = lateMs * RATE / 1000;
    const fc = new Float32Array(total);
    for (let i = shift; i < total; i++) fc[i] = speech[i - shift];
    const { events } = runQueuePair(live, fc, 100);
    const falseStop = events.find(e => e.sample >= closureStart - 160 && e.sample <= closureStart + closureLen + 480);
    assert.equal(falseStop, undefined, `late=${lateMs}ms: unexpected stop on mid-word closure`);
  }
});

test('stop gate emits no sound for a forecast that starts while the talker is quiet', () => {
  const total = RATE * 2, falseStart = RATE, falseLen = 200 * RATE / 1000;
  const live = roomNoise(total, 0.0015, 43);
  const fc = new Float32Array(total);
  for (let i = falseStart; i < falseStart + falseLen; i++) fc[i] = voicedWave(i, 260);
  const { gated } = runQueuePair(live, fc, 100);
  let energy = 0;
  for (let i = falseStart; i < falseStart + falseLen; i++) energy += gated[i] * gated[i];
  assert.equal(energy, 0, 'false start while talker is quiet should stay muted');
});

test('stop gate recovers after a pause for both matched and steadily too-loud forecasts', () => {
  const total = RATE * 3, cutAt = RATE, resumeAt = Math.round(RATE * 1.25); // 250 ms pause
  const noise = roomNoise(total, 0.0015, 61);
  const continuous = Float32Array.from({ length: total }, (_, i) => voicedWave(i, 210));
  const live = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    const paused = i >= cutAt && i < resumeAt;
    live[i] = (paused ? 0 : continuous[i]) + noise[i];
  }
  for (const [label, gain] of [['matched', 1], ['too-loud (+16 dB)', 6.3]]) {
    const fc = Float32Array.from(continuous, v => Math.max(-1, Math.min(1, v * gain)));
    const { gated, events } = runQueuePair(live, fc, 100);
    assert.ok(events.some(e => e.sample > cutAt && e.sample < resumeAt), `${label}: should stop during pause`);
    let pauseEnergy = 0, postEnergy = 0;
    for (let i = cutAt + 400; i < resumeAt; i++) pauseEnergy += gated[i] * gated[i];
    for (let i = resumeAt + 8000; i < total - 1600; i++) postEnergy += gated[i] * gated[i];
    assert.equal(pauseEnergy, 0, `${label}: should stay quiet during pause`);
    assert.ok(Math.sqrt(postEnergy / (total - 1600 - (resumeAt + 8000))) > 0.05, `${label}: should recover after pause`);
  }
});

test('stop gate falls back to near-silence on a very weak forecast and counts waiting mutes separately', () => {
  // Weak forecast (-35 dB below speech, similar to SampleForecast at 100/250 ms) still stops on digital silence.
  const total = RATE * 2, cutAt = RATE;
  const speech = Float32Array.from({ length: total }, (_, i) => voicedWave(i, 230));
  const live = Float32Array.from(speech, (v, i) => i < cutAt ? v : 0);
  const weakFc = Float32Array.from(speech, v => v * 0.018);
  const { gated, events } = runQueuePair(live, weakFc, 100);
  const stop = events.find(e => e.sample > cutAt);
  assert.ok(stop && (stop.sample - cutAt) / RATE * 1000 <= 15, 'weak forecast should still stop promptly in silence');
  let tail = 0;
  for (let i = cutAt + 320; i < cutAt + 3200; i++) tail += gated[i] * gated[i];
  assert.equal(tail, 0, 'weak forecast should stay silent after 20 ms fade');

  // A false-start wait while output is open increments waits without inflating stops.
  const live2 = roomNoise(total, 0.0015, 89);
  for (let i = 0; i < cutAt - 3200; i++) live2[i] += speech[i];
  const fc2 = roomNoise(total, 0.0015, 91);
  for (let i = 0; i < cutAt - 3200; i++) fc2[i] += speech[i];
  for (let i = cutAt; i < cutAt + 3200; i++) fc2[i] += speech[i];
  const offset = 100 * RATE / 1000;
  let at = 0;
  const q = new ForecastQueue({
    push() { at += BLOCK; return at + offset + BLOCK <= fc2.length ? fc2.subarray(at + offset, at + offset + BLOCK) : null; },
  }, 100, { seconds: 2.1 });
  for (let i = 0; i < total; i++) q.push(live2[i]);
  const rev = q.review();
  assert.ok(rev.waits >= 1, `expected waits >= 1, got ${rev.waits}`);
  assert.equal(rev.stops, 0, `expected stops === 0 on false-start wait, got ${rev.stops}`);
});

test('play-ahead defaults to 0, validates range, aligns review().played, and writes queue.played before next push', () => {
  const noop = { push: () => null };
  assert.throws(() => new ForecastQueue(noop, 100, { playAhead: -5 }), RangeError);
  assert.throws(() => new ForecastQueue(noop, 100, { playAhead: 120 }), RangeError);
  assert.throws(() => new ForecastQueue(noop, 100, { playAhead: Number.NaN }), RangeError);

  const total = RATE * 2;
  const speech = Float32Array.from({ length: total }, (_, i) => voicedWave(i, 230));
  const zero = runQueuePair(speech, speech, 100);
  assert.deepEqual(zero.played, zero.gated);

  const delay = 100, playAhead = 50, offset = delay * RATE / 1000, lead = playAhead * RATE / 1000;
  let at = 0;
  const q = new ForecastQueue({
    push() {
      at += BLOCK;
      return at + offset + BLOCK <= speech.length ? speech.subarray(at + offset, at + offset + BLOCK) : null;
    },
  }, delay, { seconds: 2.1, playAhead });
  let checkedBlocks = 0;
  for (let t = 0; t < total; t++) {
    q.push(speech[t]);
    const c = q.cursor;
    if (c % BLOCK === 0 && c >= 4000 && c + lead + BLOCK <= total) {
      let maxErr = 0;
      for (let j = 0; j < BLOCK; j++) {
        maxErr = Math.max(maxErr, Math.abs(q.played[c + j] - speech[c + lead + j]));
      }
      assert.ok(maxErr < 1e-6, `wall-clock played[${c}] mismatch: ${maxErr}`);
      checkedBlocks++;
    }
  }
  assert.ok(checkedBlocks > 100);
  const rev = q.review();
  assert.equal(rev.played.length, rev.actual.length);
});

test('play-ahead stop fades what is playing, drops queued predictions, never recalls played audio, and catches stops right after reopen', () => {
  const total = RATE * 2, cutAt = RATE;
  const speech = Float32Array.from({ length: total }, (_, i) => voicedWave(i, 240));
  const noise = roomNoise(total, 0.0015, 73);
  const live = Float32Array.from(speech, (v, i) => (i < cutAt ? v : 0) + noise[i]);

  for (const playAhead of [0, 20, 50, 100]) {
    const lead = playAhead * RATE / 1000;
    const offset = 100 * RATE / 1000;
    let at = 0;
    const events = [];
    const q = new ForecastQueue({
      push() {
        at += BLOCK;
        return at + offset + BLOCK <= speech.length ? speech.subarray(at + offset, at + offset + BLOCK) : null;
      },
    }, 100, { seconds: 2.1, playAhead, onStop: (r, s) => events.push({ r, s }) });
    let preCutSnapshot = null;
    for (let i = 0; i < total; i++) {
      if (i === cutAt) preCutSnapshot = q.played.slice(0, cutAt);
      q.push(live[i]);
    }
    assert.deepEqual(q.played.slice(0, cutAt), preCutSnapshot, `lead=${playAhead}: pre-cut audio altered`);
    if (lead > 0) {
      let preFalse = 0;
      for (let i = cutAt - lead; i < cutAt; i++) preFalse += q.played[i] * q.played[i];
      assert.ok(preFalse > 0.1, `lead=${playAhead}: expected pre-cut play-ahead energy`);
    }
    const stop = events.find(e => e.s > cutAt);
    assert.ok(stop && (stop.s - cutAt) / RATE * 1000 <= 15, `lead=${playAhead}: stop not noticed within 15 ms`);
    let postFade = 0;
    for (let i = cutAt + 320; i < cutAt + 4000; i++) postFade += q.played[i] * q.played[i];
    assert.equal(postFade, 0, `lead=${playAhead}: queued predictions were not dropped`);
  }

  // Stop 180 ms after a brief pause in a -50 dBFS room at 250 ms lead (inside the reopen window) still catches promptly.
  const total2 = RATE * 3, pause1 = Math.round(RATE * 0.8), resume1 = Math.round(RATE * 0.84), cut2 = Math.round(RATE * 1.02);
  const sp2 = Float32Array.from({ length: total2 }, (_, i) => voicedWave(i, 230));
  const room50 = roomNoise(total2, 0.0032, 97); // -50 dBFS
  const live2 = new Float32Array(total2);
  for (let i = 0; i < total2; i++) {
    const active = i < pause1 || (i >= resume1 && i < cut2);
    live2[i] = (active ? sp2[i] : 0) + room50[i];
  }
  const { played, events } = runQueuePair(live2, sp2, 250, 250);
  const stop2 = events.find(e => e.sample > cut2);
  assert.ok(stop2 && (stop2.sample - cut2) / RATE * 1000 <= 20, '250 ms lead should catch -50 dBFS stop inside reopen window');
  let postFade2 = 0;
  for (let i = cut2 + 400; i < cut2 + 4000; i++) postFade2 += played[i] * played[i];
  assert.equal(postFade2, 0, '250 ms lead should stay silent after post-reopen stop');
});

test('play-ahead pause and restart drops pre-pause queue with zero opposite-phase leak and recovers', () => {
  const warm = Math.ceil(PAST / BLOCK) * BLOCK;
  const total = Math.round(RATE * 2.2), cutAt = RATE, resumeAt = Math.round(RATE * 1.04);
  const build = (phase) => {
    const x = new Float32Array(total);
    for (let i = 0; i < total; i++) {
      if (i < cutAt) {
        const ph = 2 * Math.PI * 180 * (i / RATE) + phase;
        x[i] = 0.22 * (Math.sin(ph) + 0.25 * Math.sin(3 * ph));
      } else if (i >= resumeAt) {
        const ph = 2 * Math.PI * 210 * (i / RATE) + 0.3;
        x[i] = 0.22 * (Math.sin(ph) + 0.25 * Math.sin(3 * ph));
      }
    }
    return x;
  };
  for (const [delay, playAhead] of [[100, 50], [100, 100], [250, 100]]) {
    const runOne = (audio) => {
      const q = new ForecastQueue(new SampleForecast(weights, delay), delay, { seconds: 2.3, playAhead });
      for (let i = 0; i < audio.length; i++) q.push(audio[i]);
      return q.played.subarray(0, total);
    };
    const pos = runOne(build(0));
    const neg = runOne(build(Math.PI));
    const fadeEnd = cutAt + 320;
    const coldWallEnd = resumeAt + warm + (delay - playAhead) * RATE / 1000;
    let stale = 0, phaseDiff = 0, post = 0;
    for (let i = fadeEnd; i < coldWallEnd; i++) stale += pos[i] * pos[i];
    for (let i = fadeEnd; i < total; i++) phaseDiff = Math.max(phaseDiff, Math.abs(pos[i] - neg[i]));
    for (let i = coldWallEnd + 160; i < coldWallEnd + 1600; i++) post += pos[i] * pos[i];
    assert.equal(stale, 0, `delay=${delay} playAhead=${playAhead}: stale pre-pause audio played`);
    assert.equal(phaseDiff, 0, `delay=${delay} playAhead=${playAhead}: opposite-phase leak`);
    assert.ok(Math.sqrt(post / 1440) > 1e-4, `delay=${delay} playAhead=${playAhead}: failed to recover`);
  }
});
