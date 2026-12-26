#!/usr/bin/env node

// Write mappings: a buffer created mapped starts as zeroes, a later mapping shows
// what the buffer holds, and unmap keeps every byte that was not written.

import assert from 'node:assert/strict';
import { requestNativeDeviceOrSkip } from './native-device-test-helper.js';

const device = await requestNativeDeviceOrSkip('write mapping');
const usage = globalThis.GPUBufferUsage ?? (await import('../../src/index.js')).globals.GPUBufferUsage;
const WRITE = 2, READ = 1;

async function contents(buffer, size) {
  const target = device.createBuffer({ size, usage: usage.MAP_READ | usage.COPY_DST });
  const encoder = device.createCommandEncoder();
  encoder.copyBufferToBuffer(buffer, 0, target, 0, size);
  device.queue.submit([encoder.finish()]);
  await target.mapAsync(READ);
  const words = [...new Uint32Array(target.getMappedRange())];
  target.destroy();
  return words;
}

for (const [name, flags] of Object.entries({
  storage: usage.STORAGE | usage.COPY_SRC, index: usage.INDEX | usage.COPY_SRC, upload: usage.MAP_WRITE | usage.COPY_SRC,
})) {
  for (const words of [16, 65_537]) {
    const size = words * 4, expected = new Array(words).fill(0);
    const buffer = device.createBuffer({ size, usage: flags, mappedAtCreation: true });
    const first = new Uint32Array(buffer.getMappedRange(0, 8)), untouched = buffer.getMappedRange(16, 8), last = new Uint32Array(buffer.getMappedRange(size - size % 8 - 8, 8));
    assert.deepEqual([...first, ...new Uint32Array(untouched), ...last], [0, 0, 0, 0, 0, 0], `${name}: a new buffer holds zeroes`);
    first.set([1, 2]);
    last.set([3, 4]);
    expected.splice(0, 2, 1, 2);
    expected.splice((size - size % 8 - 8) / 4, 2, 3, 4);
    buffer.unmap();
    assert.equal(first.byteLength + untouched.byteLength, 0, `${name}: unmap detaches the ranges`);
    assert.deepEqual(await contents(buffer, size), expected, `${name}, ${words} words: created mapped`);
    if (flags & usage.MAP_WRITE) {
      for (const value of [7, 8]) {
        await buffer.mapAsync(WRITE, 0, 32);
        const range = new Uint32Array(buffer.getMappedRange(0, 16));
        assert.deepEqual([...range], expected.slice(0, 4), 'a later mapping shows what the buffer holds');
        range[1] = expected[1] = value;
        buffer.unmap();
        assert.deepEqual(await contents(buffer, size), expected, `${words} words: mapped again`);
      }
    }
    buffer.destroy();
  }
}

// Uploads that are destroyed while the GPU still copies them. Large ones are
// released in the background, small ones by a later call.
for (const size of [4096, 4 << 20]) {
  const target = device.createBuffer({ size, usage: usage.COPY_SRC | usage.COPY_DST });
  for (let round = 1; round <= 24; round += 1) {
    const upload = device.createBuffer({ size, usage: usage.COPY_SRC, mappedAtCreation: true });
    new Uint32Array(upload.getMappedRange()).fill(round);
    upload.unmap();
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(upload, 0, target, 0, size);
    device.queue.submit([encoder.finish()]);
    upload.destroy();
    if (round % 8 === 0) assert((await contents(target, size)).every(word => word === round), `${size} bytes: upload ${round} arrived whole`);
  }
  target.destroy();
}

// A mapped range cannot be sent to a worker by mistake: its writes would be lost. Node cannot refuse
// that before version 21, nor for a small range since 24.
const [nodeMajor] = process.versions.node.split('.').map(Number);
if (!process.versions.bun && nodeMajor >= 21 && nodeMajor < 24) {
  const { port1 } = new MessageChannel();
  for (const size of [1024, 1 << 20]) {
    const buffer = device.createBuffer({ size, usage: usage.COPY_SRC, mappedAtCreation: true });
    const range = buffer.getMappedRange();
    new Uint32Array(range).fill(9);
    assert.throws(() => port1.postMessage(range, [range]), { name: 'DataCloneError' }, `${size} bytes`);
    port1.postMessage(range);
    buffer.unmap();
    assert.equal(range.byteLength, 0, 'unmap detaches the range');
    assert((await contents(buffer, size)).every(word => word === 9), `${size} bytes: the writes arrived`);
    buffer.destroy();
  }
  port1.close();
}

// Destroying a mapped buffer, or its device, detaches the ranges and drops the writes.
const mapped = () => {
  const buffer = device.createBuffer({ size: 64, usage: usage.STORAGE, mappedAtCreation: true });
  const range = new Uint32Array(buffer.getMappedRange());
  range.fill(5);
  return [buffer, range];
};
const [destroyed, lost] = [mapped(), mapped()];
destroyed[0].destroy();
assert.equal(destroyed[1].byteLength, 0, 'destroy detaches the range');
destroyed[0].unmap();
device.destroy();
assert.equal(lost[1].byteLength, 0, 'destroying the device detaches the range');
lost[0].unmap();
console.log('ok: write mappings');
