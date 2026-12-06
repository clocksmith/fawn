// Run once per adapter on Windows. Adapter identity and byte-verified output go to stdout.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { requestRawDevice } from './bun-d3d12.js';

const adapterKind = process.argv[2];
assert.ok(['hardware', 'warp'].includes(adapterKind), 'usage: bun d3d12-parity.js hardware|warp');
const device = await requestRawDevice({ adapterKind });
assert.equal(device.adapterInfo.software, adapterKind === 'warp');
const bytesPerFrame = 256, depth = 3;
const inputs = [], outputs = [], hash = createHash('sha256');
try {
  for (let i = 0; i < depth; i++) {
    inputs.push(device.createBuffer({ size: bytesPerFrame, usage: 4 | 8 }));
    outputs.push(device.createBuffer({ size: bytesPerFrame, usage: 1 | 8 }));
  }
  for (let wave = 0; wave < 2; wave++) {
    const snapshots = outputs.map((out, slot) => {
      const frame = wave * depth + slot;
      const input = Uint8Array.from({ length: bytesPerFrame }, (_, i) => (i * 17 + frame * 13 + 7) & 255);
      device.queue.writeBuffer(inputs[slot], 0, input);
      const encoder = device.createCommandEncoder();
      encoder.copyBufferToBuffer(inputs[slot], 12, out, 32, 80);
      encoder.copyBufferToBuffer(inputs[slot], 96, out, 160, 48);
      device.queue.submit([encoder.finish()]);
      const oracle = new Uint8Array(bytesPerFrame);
      oracle.set(input.subarray(12, 92), 32);
      oracle.set(input.subarray(96, 144), 160);
      return out.mapAsync(1).then(() => {
        try {
          const actual = new Uint8Array(out.getMappedRange()).slice();
          assert.deepEqual(actual, oracle);
          return actual;
        } finally { out.unmap(); }
      });
    });
    for (const actual of await Promise.all(snapshots)) hash.update(actual);
  }
  await device.queue.onSubmittedWorkDone();
  console.log(JSON.stringify({ provider: 'js-direct-d3d12', adapter: device.adapterInfo, depth, frames: 6,
    byteCount: bytesPerFrame * 6, sha256: hash.digest('hex') }));
} finally {
  for (const buffer of [...outputs, ...inputs]) buffer.destroy();
  device.destroy();
}
