#!/usr/bin/env node
// A range mapped for reading is the memory of the buffer itself. Whatever an app does with the range, after unmap()
// or destroy() it must not show, or change, what another buffer holds.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as workerThreads from 'node:worker_threads';
import { requestNativeDeviceOrSkip } from './native-device-test-helper.js';

const MAP_READ = 1;
const OLD = 7, NEW = 0xabcd00, CHANGED = 0xdead;
const { transfer, transferToFixedLength } = ArrayBuffer.prototype;
const isMarking = process.argv.includes('--marked');
// A polyfill can only copy memory that an addon lent. It must not pass for the real method.
if (process.argv.includes('--polyfill')) {
  if (transfer) {
    console.log('skip: this host has ArrayBuffer.prototype.transfer');
    process.exit(0);
  }
  ArrayBuffer.prototype.transfer = function () { return structuredClone(this, { transfer: [this] }); };
}

const device = await requestNativeDeviceOrSkip('range escape');
const usage = GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST;

async function mapped(size, value) {
  const buffer = device.createBuffer({ size, usage });
  device.queue.writeBuffer(buffer, 0, new Uint32Array(size / 4).fill(value));
  await buffer.mapAsync(MAP_READ);
  return buffer;
}

/** Maps new buffers of the same size, which reuse freed memory, and checks that `memory` is none of theirs. */
async function assertApart(memory, size, name) {
  const old = memory.byteLength > 0 ? new Uint32Array(memory) : [];
  const buffers = [];
  for (let round = 0; round < 24; round += 1) {
    const buffer = await mapped(size, NEW + round);
    const range = new Uint32Array(buffer.getMappedRange());
    if (old.length > 0) old[0] = CHANGED;
    assert.equal(range[0], NEW + round, `${name}: a new buffer keeps its own contents`);
    if (old.length > 1) assert.equal(old[1], OLD, `${name}: the old memory shows no new buffer`);
    buffers.push(buffer);
  }
  for (const buffer of buffers) buffer.destroy();
}

async function errorOf(action) {
  device.pushErrorScope('validation');
  action();
  return device.popErrorScope();
}

const escapes = {
  'prototype transfer': transfer && ((range) => transfer.call(range)),
  'prototype transferToFixedLength': transferToFixedLength && ((range) => transferToFixedLength.call(range)),
  kept: (range) => range,
};
if (isMarking) {
  for (const way of Object.keys(escapes)) delete escapes[way];
  escapes.marked = (range) => { workerThreads.markAsUntransferable(range); return range; };
}

for (const size of [1024, 1 << 20]) {
  for (const method of [transfer && 'transfer', transferToFixedLength && 'transferToFixedLength'].filter(Boolean)) {
    const reading = await mapped(size, OLD);
    const writing = device.createBuffer({ size, usage: GPUBufferUsage.COPY_SRC, mappedAtCreation: true });
    for (const buffer of [reading, writing]) {
      const range = buffer.getMappedRange();
      assert.throws(() => range[method](), TypeError, `${method} on a mapped range`);
      assert.deepEqual(Object.keys(range), []);
      assert.equal(range.byteLength, size, `${method}: a refused range stays`);
      assert.equal(await errorOf(() => buffer.unmap()), null);
      assert.equal(range.byteLength, 0, `${method}: unmap detaches it`);
      buffer.destroy();
    }
  }
  for (const [way, escape] of Object.entries(escapes)) {
    if (!escape) continue;
    for (const ending of ['unmap', 'destroy']) {
      const name = `${size} bytes, ${way}, ${ending}`;
      const buffer = await mapped(size, OLD);
      const first = buffer.getMappedRange(0, size / 2);
      const second = buffer.getMappedRange(size / 2);
      const memory = escape(first);
      const error = await errorOf(() => buffer[ending]());
      const isKept = memory.byteLength > 0;
      assert.equal(second.byteLength, 0, `${name}: the other range is detached`);
      assert.equal(buffer.mapState, 'unmapped', name);
      assert.equal(error !== null, isKept && ending === 'unmap', `${name}: unmap says that the memory was kept`);
      if (way === 'kept') assert(!isKept, `${name}: detached`);
      if (isKept && ending === 'unmap') {
        for (const length of [0, size]) {
          device.pushErrorScope('validation');
          await assert.rejects(buffer.mapAsync(MAP_READ, 0, length), { name: 'OperationError' }, `${name}: no new mapping`);
          assert(await device.popErrorScope(), name);
        }
        assert.throws(() => buffer._mapReadCopyUnmap(MAP_READ), /cannot be used again/, name);
        assert.equal(await errorOf(() => buffer.unmap()), null, `${name}: a second unmap has nothing to do`);
      }
      buffer.destroy();
      await assertApart(memory, size, name);
    }
  }
}

if (isMarking) {
  // A marked range of a write mapping is the app's own memory: unmap still copies it and does not fail.
  for (const size of [1024, 1 << 20]) {
    const upload = device.createBuffer({ size, usage: GPUBufferUsage.COPY_SRC, mappedAtCreation: true });
    const range = upload.getMappedRange();
    new Uint32Array(range).fill(OLD);
    workerThreads.markAsUntransferable(range);
    assert.equal(await errorOf(() => upload.unmap()), null);
    const target = device.createBuffer({ size, usage });
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(upload, 0, target, 0, size);
    device.queue.submit([encoder.finish()]);
    await target.mapAsync(MAP_READ);
    assert(new Uint32Array(target.getMappedRange()).every((word) => word === OLD), `${size} bytes: a marked write range arrives`);
    target.destroy();
    upload.destroy();
  }

  const lost = await mapped(1024, OLD);
  const kept = lost.getMappedRange();
  workerThreads.markAsUntransferable(kept);
  device.destroy();
  assert.equal(lost.mapState, 'unmapped', 'destroying the device ends the mapping');
  if (kept.byteLength > 0) assert.equal(new Uint32Array(kept)[1], OLD, 'the memory outlives the device');
  console.log('ok: marked ranges');
} else {
  device.destroy();
  // Since Node 24 a marked ArrayBuffer cannot be detached, and Node itself aborts at the end of a process that marked
  // memory lent by any addon. So those cases run in a process of their own, which only has to get to its end.
  const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--marked'], { encoding: 'utf8' });
  assert.match(child.stdout, /^ok: marked ranges$/m, child.stderr);
  if (Number(process.versions.node.split('.')[0]) < 24) assert.equal(child.status, 0, child.stderr);
  console.log('ok: mapped memory does not escape');
}
