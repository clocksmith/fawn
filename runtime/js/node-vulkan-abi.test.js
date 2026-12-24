// The Vulkan addon by itself: it refuses arguments that would make it read or write the wrong memory.
//   node build-host-library.js && node --test node-vulkan-abi.test.js
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolveHost } from './provider.js';
import { testUnless } from './tests/test-unless.js';
import { OP } from './vulkan-stream.js';

const ADAPTER_WORDS = 256, LIMITS = 128, NAME_BYTES = 256; // no less than the addon writes

function addonPath() {
  try {
    const { backend, libraryPath } = resolveHost();
    return backend === 'vulkan' ? { path: libraryPath } : { missing: 'this is not the Vulkan backend' };
  } catch (error) {
    return { missing: error.message };
  }
}
const { path, missing } = addonPath();
const addonTest = testUnless(missing);
const run = (name, body) => addonTest(name, () => {
  const vk = createRequire(import.meta.url)(path).openTransport();
  assert.notEqual(vk, null, 'this machine has no Vulkan');
  try {
    body(vk);
  } finally {
    vk.close();
  }
});

// Bun moves a small, fresh array's storage when an addon asks for its ArrayBuffer. An addon that keeps the data pointer
// it got before loses the write.
run('results arrive in small fresh arrays', vk => {
  assert.ok(vk.adapter_count() > 0);
  const format = new Uint32Array(3), rgba8unorm = 37;
  assert.equal(vk.format(0, rgba8unorm, format), 0);
  assert.notEqual(format[0], 0);
  assert.notEqual(format[1], 0);
});

run('arrays of the wrong type or length are refused before use', vk => {
  const words = new Uint32Array(ADAPTER_WORDS), limits = new Float64Array(LIMITS), name = new Uint8Array(NAME_BYTES);
  assert.equal(vk.adapter(0, words, limits, name, NAME_BYTES), 0);
  const wrong = /typed array has the wrong type or length/;
  assert.throws(() => vk.adapter(0, new Uint32Array(1), limits, name, NAME_BYTES), wrong);
  assert.throws(() => vk.adapter(0, new Int32Array(ADAPTER_WORDS), limits, name, NAME_BYTES), wrong);
  assert.throws(() => vk.adapter(0, words, limits, name, NAME_BYTES + 1), wrong, 'a count past the end of its array');
  assert.throws(() => vk.adapter(0, null, limits, name, NAME_BYTES), wrong);
  assert.throws(() => vk.reserve('8'), /unsigned 32-bit/);
  assert.throws(() => vk.submit(1, NaN, words, 0), /finite number/);
  assert.notEqual(vk.adapter(1000, words, limits, name, NAME_BYTES), 0);
  assert.match(vk.error(), /adapter index/);
});

run('objects and command streams need a device and known slots', vk => {
  const words = Uint32Array.of(OP.BARRIER, 1);
  assert.notEqual(vk.record(7, words, words.length), 0);
  assert.match(vk.error(), /submit slot/);
  assert.equal(vk.reserve(8), 0);
  assert.notEqual(vk.record(7, words, words.length), 0);
  assert.notEqual(vk.create(1, 1, words, words.length), 0);
  vk.destroy(Uint32Array.of(0, 7, 4000), 3); // empty and unknown slots do nothing
});

addonTest('a closed transport refuses every call that needs one', () => {
  const vk = createRequire(import.meta.url)(path).openTransport();
  vk.close();
  // An app may unmap after its device is gone, so the range functions still work: node-ranges-abi.test.js.
  const { create_range, release_range, ...needsTransport } = vk;
  assert.ok(create_range && release_range);
  for (const name of Object.keys(needsTransport)) assert.throws(() => vk[name](), /the Vulkan transport is closed/, name);
});
