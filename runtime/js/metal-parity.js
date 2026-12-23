// Paired real-device check of independent JS and C providers, including in-flight reuse.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createBufferCore, MAP_READ, COPY_DST, COPY_SRC } from './buffer-core.js';

const [mode, count = '1'] = process.argv.slice(2);
assert.ok(['js', 'c'].includes(mode) && ['1', '2', '3'].includes(count),
  'usage: bun metal-parity.js js [1|2|3] | node metal-parity.js js|c [1|2|3]');
assert.equal(process.platform, 'darwin');
const depth = Number(count);
const size = 256;
// The shared addon runs on Node and Bun. The older dylib runs on Bun only.
const usesAddon = Boolean(process.env.DOE_JS_METAL_NODE_ABI);

function inputBytes(frame) {
  return Uint8Array.from({ length: size }, (_, i) => (17 * i + 7 + frame * 13) & 255);
}

function expected(frame) {
  const bytes = inputBytes(frame);
  const oracle = new Uint8Array(size);
  oracle.set(bytes.subarray(12, 92), 32);
  oracle.set(bytes.subarray(96, 144), 160);
  return oracle;
}

function encode(encoder, input, output) {
  encoder.copyBufferToBuffer(input, 12, output, 32, 80);
  encoder.copyBufferToBuffer(input, 96, output, 160, 48);
  return encoder.finish();
}

async function runSlots(createBuffer, submit, read) {
  const slots = [];
  const results = [];
  try {
    for (let i = 0; i < depth; i++) {
      const slot = {};
      slots.push(slot);
      slot.input = createBuffer(COPY_SRC | COPY_DST);
      slot.output = createBuffer(MAP_READ | COPY_DST);
    }
    // Preserve the original one-frame fixture. Reuse each double/triple slot
    // for a distinct second frame after the previous readback has completed.
    for (let wave = 0; wave < (depth === 1 ? 1 : 2); wave++) {
      for (const [i, { input, output }] of slots.entries()) {
        submit(input, output, inputBytes(wave * depth + i));
      }
      const frames = await Promise.all(slots.map(({ output }) => read(output)));
      for (const [i, frame] of frames.entries()) {
        assert.deepEqual(frame, expected(wave * depth + i));
        results.push(frame);
      }
    }
    return Buffer.concat(results);
  } finally {
    for (const { input, output } of slots) {
      output?.destroy();
      input?.destroy();
    }
  }
}

async function fromJs() {
  const driver = usesAddon ? (await import('./node-metal.js')).openLegacyDriver() :
    (await import('./metal-buffer-driver.js')).openMetalBufferDriver(process.env.DOE_JS_METAL_ABI);
  const core = createBufferCore(driver);
  try {
    return await runSlots(
      usage => core.createBuffer(size, usage),
      (input, output, bytes) => {
        core.writeBuffer(input, 0, bytes);
        core.submit(encode(core.createCommandEncoder(), input, output));
      },
      output => core.readBuffer(output, 0, size),
    );
  } finally { await core.close(); }
}

async function fromC() {
  assert.ok(process.env.DOE_WEBGPU_LIB, 'Set DOE_WEBGPU_LIB to an explicit Doe C provider');
  const { requestRawDevice, providerInfo } = await import('../../packages/doe-gpu/src/native.js');
  const device = await requestRawDevice();
  try {
    assert.equal(providerInfo().libraryFlavor, 'doe-c', 'only the C provider is a matched control');
    return await runSlots(
      usage => device.createBuffer({ size, usage }),
      (input, output, bytes) => {
        device.queue.writeBuffer(input, 0, bytes);
        device.queue.submit([encode(device.createCommandEncoder(), input, output)]);
      },
      async output => {
        await output.mapAsync(MAP_READ);
        try { return new Uint8Array(output.getMappedRange()).slice(); }
        finally { output.unmap(); }
      },
    );
  } finally { device.destroy(); }
}

const actual = await (mode === 'js' ? fromJs() : fromC());
console.log(JSON.stringify({
  provider: mode === 'c' ? 'doe-c' : usesAddon ? 'js-metal-addon' : 'js-direct-metal', backend: 'metal',
  depth, frames: actual.length / size, byteCount: actual.length,
  sha256: createHash('sha256').update(actual).digest('hex'),
}));
