// Where buffers go in shared Vulkan memory, with a stand-in for the driver. Runs everywhere: node --test vulkan-memory.test.js
import assert from 'node:assert/strict';
import test from 'node:test';
import { PLACEMENT, VulkanMemory } from './vulkan-memory.js';
import { DRIVER_ERROR, DriverError } from './driver-contract.js';
import { VulkanObjects } from './vulkan-objects.js';
import { VulkanQueue } from './vulkan-queue.js';

const HOST_COHERENT = 2 | 4;
const TYPE_BITS = 1;

/** Memory whose buffers need `size` bytes at `alignment`. A slot stands for its own needs. */
function memoryFor(slots) {
  let made = 0;
  const native = {
    requirements(slot, words) { words.set([slots[slot].size, 0, slots[slot].alignment, 0, TYPE_BITS, 0]); },
    bind: () => 0,
  };
  const objects = { native, create: () => ++made, destroy() {}, sweep() {} };
  return new VulkanMemory(objects, { vendorID: 0, types: [{ flags: HOST_COHERENT, heap: 0 }], heaps: [2 ** 32] });
}

test('buffers of one alignment leave no gaps to search', () => {
  const slots = Array.from({ length: 200 }, (_, i) => ({ size: 4 + 4 * (i % 40), alignment: 64 }));
  const memory = memoryFor(slots);
  const slices = slots.map((_, slot) => memory.allocate(slot, PLACEMENT.UPLOAD));
  assert.equal(slices[0].block.free.length, 1);
  assert.equal(new Set(slices.map(({ block }) => block)).size, 1);
});

test('slices are aligned, never overlap and all come back', () => {
  const slots = Array.from({ length: 64 }, (_, i) => ({ size: 4 * (1 + i * 7 % 61), alignment: 4 << i % 6 }));
  const memory = memoryFor(slots), live = new Map();
  let random = 1, block;
  for (let step = 0; step < 2000; step++) {
    random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
    const slot = (random >>> 16) % slots.length, held = live.get(slot);
    if (held) {
      memory.release(held);
      live.delete(slot);
      continue;
    }
    const slice = memory.allocate(slot, PLACEMENT.UPLOAD);
    block = slice.block;
    assert.equal(slice.offset % slots[slot].alignment, 0);
    assert.ok(slice.size >= slots[slot].size);
    for (const other of live.values()) assert.ok(slice.offset + slice.size <= other.offset || other.offset + other.size <= slice.offset);
    live.set(slot, slice);
  }
  for (const slice of live.values()) memory.release(slice);
  assert.deepEqual(block.free, [{ offset: 0, size: block.size }]);
});

const MIB = 1024 * 1024;

test('a small overflow and the first large image reserve only what their own pools need', () => {
  const memory = memoryFor([
    { size: 480000, alignment: 64 },
    { size: 3840000, alignment: 64 },
    { size: 4 * MIB + 1, alignment: 65536 },
  ]);
  const a = memory.allocate(0, PLACEMENT.READBACK);
  const b = memory.allocate(1, PLACEMENT.READBACK);
  const image = memory.allocate(2, PLACEMENT.IMAGE);
  assert.notEqual(a.block, b.block);
  assert.equal(a.block.size + b.block.size, 8 * MIB);
  assert.notEqual(image.block.pool, a.block.pool);
  assert.equal(image.size, 4 * MIB + 65536);
  assert.equal(image.block.size, image.size);
});

test('growing pools stay bounded in block size and reuse space before growing', () => {
  const memory = memoryFor([{ size: 4 * MIB, alignment: 64 }]);
  const allocate = () => memory.allocate(0, PLACEMENT.BUFFER);
  const slices = Array.from({ length: 160 }, allocate);
  const pool = slices[0].block.pool.blocks;
  assert.deepEqual([...new Set(pool.map(block => block.size / MIB))], [4, 8, 16, 32, 64]);
  const count = pool.length;
  memory.release(slices[0]);
  assert.equal(allocate().block, slices[0].block);
  assert.equal(pool.length, count);
});

test('an idle block reaches the driver after its resources even if the queue never submits again', () => {
  const freed = [];
  const native = {
    reserve: () => 0, create: () => 0, bind: () => 0,
    requirements(slot, words) { words.set([4 * MIB, 0, 64, 0, TYPE_BITS, 0]); },
    destroy(slots, count) { freed.push(...slots.slice(0, count)); },
  };
  const objects = new VulkanObjects(native);
  const memory = new VulkanMemory(objects, { types: [{ flags: HOST_COHERENT }], heaps: [] });
  const queue = Object.assign(Object.create(VulkanQueue.prototype), {
    objects, memory, submitted: 1, completed: 0, stream: [], retired: [], retiredStart: 0, staging: { collect() {} },
  });
  const a = objects.take(), b = objects.take();
  const first = memory.allocate(a, PLACEMENT.READBACK), second = memory.allocate(b, PLACEMENT.READBACK);
  queue.retire(a, first);
  queue.collect();
  assert.deepEqual(freed, []);
  queue.completed = 1;
  queue.collect();
  assert.deepEqual(freed, [a]);
  queue.retire(b, second);
  assert.deepEqual(freed, [a, b, second.block.memory]);
  assert.deepEqual(first.block.pool.blocks, [first.block]);
});

test('dedicated memory is returned immediately after its last completed use', () => {
  const memory = memoryFor([{ size: 33 * MIB, alignment: 64 }]);
  const slice = memory.allocate(0, PLACEMENT.BUFFER);
  const calls = [];
  memory.objects.destroy = slot => calls.push(slot);
  memory.objects.sweep = () => calls.push('sweep');
  assert.equal(slice.block.pool, null);
  memory.release(slice);
  assert.deepEqual(calls, [slice.block.memory, 'sweep']);
});

test('varying buffer sizes stop allocating after warmup and leave only one idle block', () => {
  for (const reverse of [false, true]) {
    const frames = [[5, 7, 6], [6, 8, 5]];
    const memory = memoryFor(Array.from({ length: 9 }, (_, size) => ({ size: size * MIB, alignment: 64 })));
    const blocks = new Set();
    let warm;
    for (let i = 0; i < 120; i++) {
      const live = frames[i % 2].map(slot => memory.allocate(slot, PLACEMENT.BUFFER));
      for (const slice of live) blocks.add(slice.block);
      if (reverse) live.reverse();
      for (const slice of live) memory.release(slice);
      const { pool } = live[0].block;
      assert.equal(pool.blocks.length, 1);
      assert.ok(pool.blocks[0].size <= 64 * MIB);
      if (i === 9) warm = blocks.size;
    }
    assert.equal(blocks.size, warm);
  }
});

test('a large alignment cannot inflate a small allocation beyond the pool limit', () => {
  const memory = memoryFor([{ size: 1024, alignment: 128 * MIB }]);
  const slice = memory.allocate(0, PLACEMENT.BUFFER);
  assert.equal(slice.offset, 0);
  assert.equal(slice.block.size, 1024);
  assert.equal(slice.block.pool, null);
});

test('a reserve miss retries only out-of-memory, in the same pool without the hint', () => {
  for (const code of [DRIVER_ERROR.OUT_OF_MEMORY, DRIVER_ERROR.DEVICE_LOST]) {
    const memory = memoryFor([{ size: 4 * MIB, alignment: 64 }]);
    const allocate = () => memory.allocate(0, PLACEMENT.BUFFER);
    const first = allocate(), second = allocate();
    memory.release(first);
    memory.release(second);
    const reused = allocate(), calls = [];
    assert.equal(reused.block, first.block);
    const create = memory.objects.create;
    memory.objects.create = (kind, words) => {
      calls.push(words[0] / MIB);
      if (calls.length === 1) throw new DriverError(code, 'injected allocation failure');
      return create(kind, words);
    };
    if (code === DRIVER_ERROR.OUT_OF_MEMORY) {
      assert.equal(allocate().block.size, 4 * MIB);
      assert.deepEqual(calls, [8, 4]);
    } else {
      assert.throws(allocate, { code });
      assert.deepEqual(calls, [8]);
    }
    assert.equal(first.block.pool.reserve, 0);
  }
});
