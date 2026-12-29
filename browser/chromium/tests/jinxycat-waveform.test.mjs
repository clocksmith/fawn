import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { DELAYS, RATE, PAST, BLOCK, history, render } from '../jinxycat/experiments/waveform/samples.mjs';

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

import { Decimator, StopGate, loopback, timingReport } from '../jinxycat/experiments/waveform/timing.mjs';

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
