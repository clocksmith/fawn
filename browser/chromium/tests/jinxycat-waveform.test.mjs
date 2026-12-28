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
