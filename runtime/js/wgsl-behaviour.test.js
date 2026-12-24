// Runs compiled shaders on a device and compares every word they write.
import assert from 'node:assert/strict';
import { after } from 'node:test';
import { skipReason } from './tests/frontend-fixture.js';
import { testUnless } from './tests/test-unless.js';
import { BEHAVIOURS, DATA, FILL } from './tests/wgsl-behaviour.js';
import { openDevice, runCompute } from './tests/wgsl-device.js';
import { wholeObjectCases } from './tests/wgsl-whole-objects.js';

const INPUT_BINDING = /\bdata\b/;

const device = await openDevice();
after(() => device?.destroy());
const test = testUnless(skipReason());

for (const { name, code, expected, alternatives = {} } of BEHAVIOURS) {
  test(name, async () => {
    const out = new Uint32Array(expected.length).fill(FILL);
    const body = code.slice(code.indexOf('array<u32>;') + 'array<u32>;'.length);
    const words = await runCompute(device, code, INPUT_BINDING.test(body) ? [out, DATA] : [out]);
    assert.deepEqual(words, expected.map((word, i) => (i in alternatives && words[i] === alternatives[i] ? words[i] : word)));
  });
}

for (const { space, cases } of wholeObjectCases()) {
  test(`whole objects pass through ${space} pointers`, async () => {
    for (const { type, code, buffers, options, wrongSlots } of cases) {
      assert.deepEqual(wrongSlots(await runCompute(device, code, buffers, options)), [], type);
    }
  });
}
