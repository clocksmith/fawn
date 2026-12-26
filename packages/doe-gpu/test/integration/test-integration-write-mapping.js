#!/usr/bin/env node

// Mappings: a buffer created mapped starts as zeroes, a later mapping shows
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

// Sending a mapped range to a worker must never lose writes without an error. Node 21 to 23 refuse it. Another
// host may refuse it, copy the range, or move it; if it is moved, unmap() reports the lost writes.
const [nodeMajor] = process.versions.node.split('.').map(Number);
const mustRefuse = !process.versions.bun && nodeMajor >= 21 && nodeMajor < 24;
const { port1 } = new MessageChannel();
for (const words of [256, 1 << 18]) {
  const size = words * 4, sevens = new Uint32Array(words).fill(7), nines = new Uint32Array(words).fill(9);
  for (const mode of [READ, WRITE]) {
    const name = `${size} bytes, ${mode === READ ? 'read' : 'write'}`;
    const buffer = device.createBuffer({ size, usage: mode === READ ? usage.MAP_READ | usage.COPY_DST : usage.MAP_WRITE | usage.COPY_SRC });
    if (mode === READ) device.queue.writeBuffer(buffer, 0, sevens);
    await buffer.mapAsync(mode);
    const range = buffer.getMappedRange();
    if (mode === WRITE) new Uint32Array(range).set(nines);
    port1.postMessage(range);
    assert.equal(range.byteLength, size, `${name}: a copy leaves the range`);
    let isRefused = false;
    try { port1.postMessage(range, [range]); } catch (error) { assert.equal(error.name, 'DataCloneError', name); isRefused = true; }
    if (mustRefuse) assert(isRefused, `${name}: refused`);
    const isMoved = range.byteLength === 0;
    assert(!(isRefused && isMoved), `${name}: a refused range stays`);
    if (mode === READ && !isMoved) assert(new Uint32Array(range).every(word => word === 7), `${name}: still readable`);
    device.pushErrorScope('validation');
    buffer.unmap();
    const error = await device.popErrorScope();
    assert.equal(error !== null, mode === WRITE && isMoved, `${name}: only lost writes are an error`);
    assert.equal(range.byteLength, 0, `${name}: unmap detaches the range`);
    if (mode === WRITE && !isMoved) assert((await contents(buffer, size)).every(word => word === 9), `${name}: the writes arrived`);
    buffer.destroy();
  }
}
port1.close();

// Destroying a mapped buffer, or its device, detaches the ranges and drops the writes. A read range is Doe's own
// memory, so one that stayed would show, and change, what the memory holds next.
const mapped = () => {
  const buffer = device.createBuffer({ size: 64, usage: usage.STORAGE, mappedAtCreation: true });
  const range = new Uint32Array(buffer.getMappedRange());
  range.fill(5);
  return [buffer, range];
};
const readable = async () => {
  const buffer = device.createBuffer({ size: 64, usage: usage.MAP_READ | usage.COPY_DST });
  await buffer.mapAsync(READ);
  return [buffer, buffer.getMappedRange()];
};
for (const [buffer, range] of [mapped(), await readable()]) {
  buffer.destroy();
  assert.equal(range.byteLength, 0, 'destroy detaches the range');
  buffer.unmap();
}
const lost = [mapped(), await readable()];
device.destroy();
for (const [buffer, range] of lost) {
  assert.equal(range.byteLength, 0, 'destroying the device detaches the range');
  buffer.unmap();
}
console.log('ok: write mappings');
