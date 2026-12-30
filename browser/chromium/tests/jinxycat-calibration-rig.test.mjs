// The wired rig's audio path, run in Node on synthetic input. No audio device is opened.
import assert from 'node:assert/strict';
import test from 'node:test';

import { checkStop, stopInput } from '../jinxycat/experiments/waveform/calibration/check.mjs';
import { generateChirpTrain } from '../jinxycat/experiments/waveform/calibration/loopback_chirp.mjs';
import { Rig, ROUTES } from '../jinxycat/experiments/waveform/calibration/rig-worklet.mjs';

const QUANTUM = 128, RATE = 48000, START = 4096;
function noise(n, amp, seed = 7) {
  return Float32Array.from({ length: n }, () => ((seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2 ** 31 - 1) * amp);
}
function place(signal, offset, gain, seed) {
  const out = noise(Math.ceil((offset + signal.length) / QUANTUM) * QUANTUM, 0.0001, seed);
  signal.forEach((v, i) => { out[offset + i] += gain * v; });
  return out;
}
// offAfter is the delay, in render quanta, between the page seeing the cue and its off arriving.
function play(options, input, offAfter = 2) {
  const events = [], output = new Float32Array(input.length);
  let offAt = Infinity;
  const rig = new Rig(options, event => {
    events.push(event);
    if (event.type === 'cue' && options.route === 'off') offAt = Math.floor(event.frame / QUANTUM) * QUANTUM + offAfter * QUANTUM;
  });
  for (let i = 0; i < input.length; i += QUANTUM) {
    const frame = START + i;
    if (frame >= offAt) { rig.off(frame); offAt = Infinity; }
    assert.equal(rig.process(input.subarray(i, i + QUANTUM), output.subarray(i, i + QUANTUM), frame), null);
  }
  return { events, output };
}
const only = (events, type) => events.filter(e => e.type === type);

test('the delay check plays the input back unchanged', () => {
  const input = place(generateChirpTrain().signal, 5000, 0.5, 3);
  const { output, events } = play({ mode: 'chirps' }, input);
  assert.deepEqual(output, input);
  assert.ok(only(events, 'level').length > 100 && only(events, 'stop').length === 0);
});

test('each route stops for its own reason and the control never stops', () => {
  for (const gain of [0.02, 0.3, 1]) {
    for (const shift of [0, 37, 111, 200]) { // the marker can fall anywhere in a 5 ms block
      const marker = 9000 + shift + 2 * RATE, input = place(stopInput(), 9000 + shift, gain, 5 + shift);
      const floor = noise(input.length, 0.0005, 11); // the recorder's own analog noise
      for (const route of ROUTES) {
        const { events, output } = play({ mode: 'stop', route, extraWaitMs: 3 * shift }, input), label = `${route} ${gain} ${shift}`;
        const [cue, ...others] = only(events, 'cue'), stops = only(events, 'stop');
        assert.ok(cue && !others.length, label);
        const cueMs = (cue.frame - START - marker) / 48;
        assert.ok(cueMs >= 0 && cueMs <= 2, `${label} cue ${cueMs}`);
        const run = { schema: 'jinxycat.calibration-run/v1', sampleRate: RATE, route, events };
        const result = checkStop(input, output.map((v, i) => v + floor[i]), run);
        if (route === 'control') {
          assert.equal(stops.length, 0, label);
          assert.equal(result.ok, false, label);
          assert.ok(Math.max(...output.subarray(-RATE / 10)) > 0.2, label);
          continue;
        }
        assert.equal(stops.length, 1, label);
        assert.ok(route === 'off' ? stops[0].reason === 'off' : stops[0].reason !== 'off', label);
        assert.equal(result.ok, true, `${label} ${result.errors}`);
        assert.ok(result.decay.minus40dB.ms <= 22, `${label} ${result.decay.minus40dB.ms}`);
        assert.ok(Math.abs(result.appStop.lengthErrorMs) < 0.3, `${label} ${result.appStop.lengthErrorMs}`);
        const [tone] = only(events, 'tone'), silent = stops[0].silentFrame - START;
        assert.ok(output.subarray(0, tone.frame - START).every(v => v === 0) && output[tone.frame - START + 9] !== 0, label);
        assert.ok(output.subarray(silent + 6).every(v => v === 0), label);
        assert.ok(output.subarray(silent - 240, silent).some(v => v !== 0), label);
      }
    }
  }
});

test('gaps, bad samples and unknown options are refused', () => {
  const block = new Float32Array(QUANTUM), out = new Float32Array(QUANTUM), rig = () => new Rig({ mode: 'stop', route: 'control' }, () => {});
  const jumped = rig();
  assert.equal(jumped.process(undefined, out, 0), null); // the input may start late
  assert.equal(jumped.process(block, out, 128), null);
  assert.match(jumped.process(block, out, 512), /interrupted/);
  const ended = rig();
  ended.process(block, out, 0);
  assert.match(ended.process(new Float32Array(0), out, 128), /input stopped/);
  assert.match(rig().process(block.map((v, i) => i === 9 ? NaN : v), out, 0), /Bad input/);
  assert.throws(() => new Rig({ mode: 'stop', route: 'tone' }, () => {}), /Unknown route/);
  assert.throws(() => new Rig({ mode: 'stop', route: 'off', extraWaitMs: 900 }, () => {}), /Bad wait/);
  assert.throws(() => new Rig({ mode: 'live' }, () => {}), /Unknown mode/);
});
