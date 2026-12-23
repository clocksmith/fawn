// Runs compiled shaders on a device and compares every word they write.
import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { BEHAVIOURS, DATA, FILL } from './tests/wgsl-behaviour.js';
import { openDevice, runCompute } from './tests/wgsl-device.js';
import { wholeObjectCases } from './tests/wgsl-whole-objects.js';

const NO_LIBRARY = 'no native library for this machine';
const INPUT_BINDING = /\bdata\b/;

const device = await openDevice();
after(() => device?.destroy());
const skip = device ? false : NO_LIBRARY;

for (const { name, code, expected } of BEHAVIOURS) {
  test(name, { skip }, async () => {
    const out = new Uint32Array(expected.length).fill(FILL);
    const body = code.slice(code.indexOf('array<u32>;') + 'array<u32>;'.length);
    assert.deepEqual(await runCompute(device, code, INPUT_BINDING.test(body) ? [out, DATA] : [out]), expected);
  });
}

for (const { space, cases } of wholeObjectCases()) {
  test(`whole objects pass through ${space} pointers`, { skip }, async () => {
    for (const { type, code, buffers, options, wrongSlots } of cases) {
      assert.deepEqual(wrongSlots(await runCompute(device, code, buffers, options)), [], type);
    }
  });
}
