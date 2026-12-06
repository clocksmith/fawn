// Paired real-device check: the JS and C providers receive identical buffer work.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createBufferCore, MAP_READ, COPY_DST, COPY_SRC } from './buffer-core.js';

const mode = process.argv[2];
const original = Uint8Array.from({ length: 256 }, (_, i) => (17 * i + 7) & 255);
const oracle = new Uint8Array(256);
oracle.set(original.subarray(12, 92), 32);
oracle.set(original.subarray(96, 144), 160);

async function fromJs() {
  const { openMetalBufferDriver } = await import('./metal-buffer-driver.js');
  const driver = openMetalBufferDriver(process.env.DOE_JS_METAL_ABI);
  const core = createBufferCore(driver);
  try {
    const input = core.createBuffer(256, COPY_SRC | COPY_DST);
    const output = core.createBuffer(256, MAP_READ | COPY_DST);
    core.writeBuffer(input, 0, original);
    const command = core.createCommandEncoder();
    command.copyBufferToBuffer(input, 12, output, 32, 80);
    command.copyBufferToBuffer(input, 96, output, 160, 48);
    core.submit(command.finish());
    return { actual: core.readBuffer(output, 0, 256), provider: 'js-direct-metal' };
  } finally { core.close(); }
}

async function fromC() {
  assert.ok(process.env.DOE_WEBGPU_LIB, 'Set DOE_WEBGPU_LIB to an explicit Doe C provider');
  const { requestRawDevice, providerInfo } = await import('../../packages/doe-gpu/src/native.js');
  const device = await requestRawDevice();
  try {
    const identity = providerInfo();
    assert.equal(identity.libraryFlavor, 'doe-c', 'only the C provider is a matched control');
    const input = device.createBuffer({ size: 256, usage: COPY_SRC | COPY_DST });
    const output = device.createBuffer({ size: 256, usage: MAP_READ | COPY_DST });
    try {
      device.queue.writeBuffer(input, 0, original);
      const command = device.createCommandEncoder();
      command.copyBufferToBuffer(input, 12, output, 32, 80);
      command.copyBufferToBuffer(input, 96, output, 160, 48);
      device.queue.submit([command.finish()]);
      await output.mapAsync(MAP_READ);
      try {
        return { actual: new Uint8Array(output.getMappedRange()).slice(), provider: 'doe-c' };
      } finally { output.unmap(); }
    } finally {
      output.destroy();
      input.destroy();
    }
  } finally { device.destroy(); }
}

assert.ok(['js', 'c'].includes(mode), 'usage: bun metal-parity.js js | node metal-parity.js c');
assert.equal(process.platform, 'darwin');
const { actual, provider } = await (mode === 'js' ? fromJs() : fromC());
assert.deepEqual(actual, oracle);
console.log(JSON.stringify({
  provider, backend: 'metal', byteCount: actual.length,
  sha256: createHash('sha256').update(actual).digest('hex'),
}));
