#!/usr/bin/env node
// Queue writes are queue work: onSubmittedWorkDone waits for them, so a caller
// can pace uploads with it. A runtime may stage a write and send it later
// (D3D12 does), and an early return would let staging memory pile up. An empty
// submission must not mark earlier, unfinished work as done either.

import assert from 'node:assert/strict';
import { isCRuntime, requestNativeDeviceOrSkip } from './native-device-test-helper.js';

const device = await requestNativeDeviceOrSkip('queue write completion');
const { queue } = device;
const SIZE = 4096;
const usage = GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
const source = device.createBuffer({ size: SIZE, usage });
const target = device.createBuffer({ size: SIZE, usage });
const readback = device.createBuffer({ size: SIZE, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
const texture = device.createTexture({
  size: [4, 4], format: 'rgba8unorm', usage: GPUTextureUsage.COPY_DST | GPUTextureUsage.TEXTURE_BINDING,
});
const bytes = Uint8Array.from({ length: SIZE }, (_, i) => (i * 7) & 255);

// Only the C runtime exposes its pending count; elsewhere the waits and the
// final bytes are what can be observed.
const assertPending = (expected, message) => {
  if (isCRuntime()) assert.equal(queue.hasPendingSubmissions(), expected, message);
};

async function assertPendingUntilDone(label, write) {
  await queue.onSubmittedWorkDone();
  assertPending(false, `${label}: queue starts idle`);
  write();
  assertPending(true, `${label}: the write is pending work`);
  await queue.onSubmittedWorkDone();
  assertPending(false, `${label}: the wait covers the write`);
}

await assertPendingUntilDone('writeBuffer', () => queue.writeBuffer(source, 0, bytes));
await assertPendingUntilDone('writeTexture', () => queue.writeTexture(
  { texture }, new Uint8Array(4 * 4 * 4), { bytesPerRow: 16 }, [4, 4],
));

// A write of no bytes is no work.
queue.writeBuffer(source, 0, new Uint8Array(0));
assertPending(false, 'an empty write leaves the queue idle');

// An empty submission finishes only itself.
queue.submit([device.createCommandEncoder().finish()]);
queue.writeBuffer(source, 0, bytes);
queue.submit([device.createCommandEncoder().finish()]);
assertPending(true, 'an empty submission leaves the earlier write pending');

const encoder = device.createCommandEncoder();
encoder.copyBufferToBuffer(source, 0, target, 0, SIZE);
encoder.copyBufferToBuffer(target, 0, readback, 0, SIZE);
queue.submit([encoder.finish()]);
await readback.mapAsync(GPUMapMode.READ);
assert.deepEqual(new Uint8Array(readback.getMappedRange()), bytes);
readback.unmap();
for (const resource of [source, target, readback, texture]) resource.destroy();
device.destroy();
console.log('ok: writes stay pending until onSubmittedWorkDone; an empty submission finishes only itself');
