// Where buffers go in shared Vulkan memory, with a stand-in for the driver. Runs everywhere: node --test vulkan-memory.test.js
import assert from 'node:assert/strict';
import test from 'node:test';
import { PLACEMENT, VulkanMemory } from './vulkan-memory.js';

const HOST_COHERENT = 2 | 4;
const TYPE_BITS = 1;

/** Memory whose buffers need `size` bytes at `alignment`. A slot stands for its own needs. */
function memoryFor(slots) {
  let made = 0;
  const native = {
    requirements(slot, words) { words.set([slots[slot].size, 0, slots[slot].alignment, 0, TYPE_BITS, 0]); },
    bind: () => 0,
  };
  const objects = { native, create: () => ++made, destroy() {} };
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
