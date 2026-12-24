#!/usr/bin/env node
// Buffers of many sizes share memory. Each keeps its own bytes while others come and go, and one that gets the memory of a
// destroyed buffer starts with zeros.

import assert from 'node:assert/strict';
import { setupGlobals } from '../../src/index.js';
import { isSkippableNativeAvailabilityError } from './native-device-test-helper.js';

const NAME = 'reused buffer memory', ROUNDS = 6, PER_ROUND = 60, PAGE = 65536;
const SIZES = [4, 16, 256, PAGE - 4, PAGE, PAGE + 4, 3 * PAGE, 16 * PAGE, 16 * PAGE + 4];

async function openDevice() {
  try {
    setupGlobals();
    return await (await navigator.gpu.requestAdapter())?.requestDevice() ?? null;
  } catch (error) {
    if (isSkippableNativeAvailabilityError(error)) return null;
    throw error;
  }
}

const device = await openDevice();
if (!device) {
  console.log(`${NAME}: skipped (no native device)`);
  process.exit(0);
}
const { queue } = device, B = globalThis.GPUBufferUsage;

/** The first and last word of each buffer, read by the GPU. */
async function ends(list) {
  const out = device.createBuffer({ size: list.length * 8, usage: B.MAP_READ | B.COPY_DST }), encoder = device.createCommandEncoder();
  list.forEach(({ buffer, size }, i) => {
    encoder.copyBufferToBuffer(buffer, 0, out, i * 8, 4);
    encoder.copyBufferToBuffer(buffer, size - 4, out, i * 8 + 4, 4);
  });
  queue.submit([encoder.finish()]);
  await out.mapAsync(globalThis.GPUMapMode.READ);
  const words = [...new Uint32Array(out.getMappedRange())];
  out.destroy();
  return words;
}

/** Three ways to fill a buffer: a queue write, a mapping at creation, or nothing. */
function make(serial) {
  const size = SIZES[serial % SIZES.length], way = serial % 4, value = way === 0 ? 0 : serial + 1;
  const buffer = device.createBuffer({ size, usage: B.COPY_SRC | B.COPY_DST | B.STORAGE, mappedAtCreation: way === 1 });
  if (way === 1) {
    new Uint32Array(buffer.getMappedRange()).fill(value);
    buffer.unmap();
  } else if (way !== 0) queue.writeBuffer(buffer, 0, new Uint32Array(size / 4).fill(value));
  return { buffer, size, value };
}

device.pushErrorScope('validation');
device.pushErrorScope('out-of-memory');
let serial = 0, alive = [];
for (let round = 0; round < ROUNDS; round++) {
  for (let i = 0; i < PER_ROUND; i++) alive.push(make(serial++));
  assert.deepEqual(await ends(alive), alive.flatMap(({ value }) => [value, value]), `round ${round}`);
  const gone = alive.filter((_, i) => i % 3 !== round % 3);
  alive = alive.filter((_, i) => i % 3 === round % 3);
  for (const { buffer } of gone) buffer.destroy();
}
assert.deepEqual(await ends(alive), alive.flatMap(({ value }) => [value, value]), 'the buffers that stayed');
assert.equal(await device.popErrorScope(), null);
assert.equal(await device.popErrorScope(), null);
console.log(`ok: ${serial} buffers of ${SIZES.length} sizes`);
device.destroy();
