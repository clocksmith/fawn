// The shared WebGPU frontend on a real driver: buffers, compute, errors. Every expected value is exact.
//   node build-host-library.js && node --test gpu-frontend.test.js
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { GPUBufferUsage as B, GPUMapMode } from './gpu-constants.js';
import { isValidCommandBuffer, submitRecorded } from './gpu-queue.js';
import { createGPU } from './provider.js';
import { deviceTest, readWords, skipReason, submit, validationError } from './tests/frontend-fixture.js';
import { testUnless } from './tests/test-unless.js';

const COUNT = 64;
const DESCRIPTORS = '/proc/self/fd'; // Linux only
const BYTES = COUNT * 4;
const input = Uint32Array.from({ length: COUNT }, (_, i) => i * 3);
const STEP = `
@group(0) @binding(0) var<storage, read_write> data: array<u32>;
@compute @workgroup_size(8) fn main(@builtin(global_invocation_id) id: vec3u) { data[id.x] = data[id.x] * 2u + 1u; }`;
const once = value => value * 2 + 1;

/** A buffer holding `input`, and what it takes to run STEP over it. */
function stepSetup(device) {
  const pipeline = device.createComputePipeline({
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: STEP }) },
  });
  const buffer = device.createBuffer({ size: BYTES, usage: B.STORAGE | B.COPY_SRC | B.COPY_DST });
  device.queue.writeBuffer(buffer, 0, input);
  const group = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer } }],
  });
  const pass = (encoder, dispatch) => {
    const compute = encoder.beginComputePass();
    compute.setPipeline(pipeline);
    compute.setBindGroup(0, group);
    dispatch(compute);
    compute.end();
  };
  return { buffer, group, pass, pipeline };
}

deviceTest('writes, mapped creation and write mapping arrive in queue order', async device => {
  const written = device.createBuffer({ size: BYTES, usage: B.COPY_SRC | B.COPY_DST });
  device.queue.writeBuffer(written, 0, input);
  device.queue.writeBuffer(written, 8, Uint32Array.of(1000, 1001, 1002), 1, 2);
  const expected = [...input];
  expected.splice(2, 2, 1001, 1002);
  assert.deepEqual(await readWords(device, written), expected);

  const created = device.createBuffer({ size: BYTES, usage: B.COPY_SRC, mappedAtCreation: true });
  const range = created.getMappedRange();
  new Uint32Array(range).set(input);
  created.unmap();
  assert.equal(range.byteLength, 0);
  assert.deepEqual(await readWords(device, created), [...input]);

  const mapped = device.createBuffer({ size: BYTES, usage: B.COPY_SRC | B.MAP_WRITE });
  await mapped.mapAsync(GPUMapMode.WRITE, 8, 16);
  new Uint32Array(mapped.getMappedRange(8, 16)).set([7, 8, 9, 10]);
  mapped.unmap();
  assert.deepEqual((await readWords(device, mapped)).slice(0, 8), [0, 0, 7, 8, 9, 10, 0, 0]);
});

// The driver may leave this to the GPU, so the test covers the path that this device takes.
deviceTest('an index past a small binding stays inside it', async device => {
  const { minStorageBufferOffsetAlignment: start } = device.limits;
  const size = start * 3;
  const buffer = device.createBuffer({ size, usage: B.STORAGE | B.COPY_SRC | B.COPY_DST });
  const loads = device.createBuffer({ size: 16, usage: B.STORAGE | B.COPY_SRC });
  const before = Uint32Array.from({ length: size / 4 }, (_, i) => i + 1);
  device.queue.writeBuffer(buffer, 0, before);
  const module = device.createShaderModule({ code: `
    @group(0) @binding(0) var<storage, read_write> data: array<u32>;
    @group(0) @binding(1) var<storage, read_write> loads: array<u32>;
    @compute @workgroup_size(4) fn main(@builtin(local_invocation_index) i: u32) {
      let outside = array(arrayLength(&data), 0x3fffffffu, 0x40000000u - ${start / 4}u, 0xffffffffu)[i];
      loads[i] = data[outside];
      storageBarrier();
      data[outside] = 0xabcdefu;
    }` });
  const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module } });
  const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
    { binding: 0, resource: { buffer, offset: start, size: 16 } }, { binding: 1, resource: { buffer: loads } }] });
  submit(device, encoder => {
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(1);
    pass.end();
  });
  const first = start / 4;
  const isBound = i => i >= first && i < first + 4;
  const after = await readWords(device, buffer);
  after.forEach((value, i) => { if (!isBound(i)) assert.equal(value, before[i], `word ${i} is outside the binding`); });
  const allowed = new Set([0, 0xabcdef, ...before.filter((_, i) => isBound(i))]);
  for (const value of await readWords(device, loads)) assert.ok(allowed.has(value), `${value} is not in the binding`);
});

deviceTest('a new buffer reads as zero, and clearBuffer clears its range', async device => {
  const buffer = device.createBuffer({ size: 32, usage: B.COPY_SRC | B.COPY_DST });
  assert.deepEqual(await readWords(device, buffer), Array(8).fill(0));
  device.queue.writeBuffer(buffer, 0, new Uint32Array(8).fill(5));
  submit(device, encoder => encoder.clearBuffer(buffer, 4, 8));
  assert.deepEqual(await readWords(device, buffer), [5, 0, 0, 5, 5, 5, 5, 5]);
});

deviceTest('a new buffer never shows what a destroyed one held', async device => {
  for (const size of [256, 4 << 20]) {
    for (let round = 0; round < 6; round++) {
      const buffer = device.createBuffer({ size, usage: B.COPY_SRC | B.COPY_DST | B.STORAGE });
      const words = await readWords(device, buffer);
      assert.equal(words.findIndex(word => word !== 0), -1, `${size} bytes, round ${round}`);
      device.queue.writeBuffer(buffer, 0, new Uint32Array(size / 4).fill(0xdeadbeef));
      await device.queue.onSubmittedWorkDone();
      buffer.destroy();
    }
  }
});

deviceTest('each dispatch sees the one before it', async device => {
  const { buffer, pass } = stepSetup(device);
  submit(device, encoder => pass(encoder, compute => {
    compute.dispatchWorkgroups(8);
    compute.dispatchWorkgroups(8);
    compute.dispatchWorkgroups(0);
    compute.dispatchWorkgroups(1);
  }));
  assert.deepEqual(
    await readWords(device, buffer),
    [...input].map((value, i) => (i < 8 ? once(once(once(value))) : once(once(value))))
  );
});

deviceTest('indirect dispatch runs in range and does nothing above the limit', async device => {
  const { buffer, pass } = stepSetup(device);
  const tooMany = device.limits.maxComputeWorkgroupsPerDimension + 1;
  const indirect = device.createBuffer({ size: 28, usage: B.INDIRECT | B.COPY_DST });
  device.queue.writeBuffer(indirect, 4, Uint32Array.of(8, 1, 1, tooMany, 1, 1));
  const encoder = device.createCommandEncoder();
  pass(encoder, compute => {
    compute.dispatchWorkgroupsIndirect(indirect, 4);
    compute.dispatchWorkgroupsIndirect(indirect, 16);
    compute.dispatchWorkgroups(1); // the app's pipeline and bind group are back after the check
  });
  const recording = encoder.finish();
  assert.equal(submitRecorded(device.queue, [recording]), true);
  const first = [...input].map((value, i) => (i < 8 ? once(once(value)) : once(value)));
  assert.deepEqual(await readWords(device, buffer), first);
  // A recording runs again with its checks, and reads the arguments of that time.
  device.queue.writeBuffer(indirect, 4, Uint32Array.of(tooMany, 1, 1, 8, 1, 1));
  assert.equal(submitRecorded(device.queue, [recording]), true);
  assert.deepEqual(await readWords(device, buffer), first.map((value, i) => (i < 8 ? once(once(value)) : once(value))));
  device.queue.submit([recording]);
  assert.equal(isValidCommandBuffer(recording), false);
  assert.match(await validationError(device, () => device.queue.submit([recording])), /already submitted/);
});

deviceTest('errors reach the innermost matching scope, and invalid objects stay invalid', async device => {
  let bad;
  assert.match(
    await validationError(device, () => {
      bad = device.createBuffer({ size: 4, usage: B.MAP_READ | B.STORAGE });
    }),
    /MAP_READ can only be combined/
  );
  assert.match(await validationError(device, () => device.queue.writeBuffer(bad, 0, Uint32Array.of(1))), /is invalid/);
  device.pushErrorScope('validation');
  device.pushErrorScope('out-of-memory');
  device.createBuffer({ size: 4, usage: 0 });
  assert.equal(await device.popErrorScope(), null);
  assert.match((await device.popErrorScope()).message, /not a valid usage/);

  const { buffer, group, pass } = stepSetup(device);
  let commands;
  assert.match(await validationError(device, () => {
    const encoder = device.createCommandEncoder();
    const compute = encoder.beginComputePass();
    compute.setBindGroup(0, group);
    compute.dispatchWorkgroups(1);
    compute.end();
    commands = encoder.finish();
  }), /no pipeline is set/);
  assert.equal(isValidCommandBuffer(commands), false);
  assert.match(await validationError(device, () => device.queue.submit([commands])), /is invalid/);
  const encoder = device.createCommandEncoder();
  pass(encoder, compute => compute.dispatchWorkgroups(1));
  const late = encoder.finish();
  buffer.destroy();
  assert.match(await validationError(device, () => device.queue.submit([late])), /is destroyed/);
});

deviceTest('unmap cancels a pending map, and destroy() loses the device', async device => {
  const buffer = device.createBuffer({ size: 16, usage: B.MAP_READ | B.COPY_DST });
  const pending = buffer.mapAsync(GPUMapMode.READ);
  assert.equal(buffer.mapState, 'pending');
  buffer.unmap();
  await assert.rejects(pending, { name: 'AbortError' });
  await buffer.mapAsync(GPUMapMode.READ);
  assert.equal(buffer.mapState, 'mapped');
  device.destroy();
  assert.equal(buffer.mapState, 'unmapped');
  assert.equal((await device.lost).reason, 'destroyed');
});

deviceTest(
  'mapping a large buffer again gives current bytes in a new range, whatever the app did to the old one',
  async device => {
    const size = 1 << 18;
    const source = device.createBuffer({ size, usage: B.COPY_SRC | B.COPY_DST });
    const staging = device.createBuffer({ size, usage: B.MAP_READ | B.COPY_DST });
    const ranges = [];
    for (const value of [7, 8, 9]) {
      device.queue.writeBuffer(source, 0, new Uint32Array(size / 4).fill(value));
      submit(device, encoder => encoder.copyBufferToBuffer(source, 0, staging, 0, size));
      await staging.mapAsync(GPUMapMode.READ);
      const words = new Uint32Array(staging.getMappedRange());
      assert.ok(words.every(word => word === value));
      words.fill(1); // a write to a range mapped for reading is discarded
      ranges.push(words);
      staging.unmap();
      await staging.mapAsync(GPUMapMode.READ);
      assert.ok(new Uint32Array(staging.getMappedRange()).every(word => word === value));
      staging.unmap();
    }
    assert.deepEqual(
      ranges.map(({ length }) => length),
      [0, 0, 0]
    );
  }
);

deviceTest('an uncaptured error reported just before destroy() is still delivered', async device => {
  const messages = [];
  device.onuncapturederror = event => { messages.push(event.error.message); };
  device.createBuffer({ size: 4, usage: 0 });
  device.destroy();
  device.createBuffer({ size: 4, usage: 0 }); // a lost device reports nothing more
  await device.lost;
  assert.equal(messages.length, 1);
  assert.match(messages[0], /not a valid usage/);
}, undefined, { allowsUncaptured: true });

const uncounted = skipReason() || (!existsSync(DESCRIPTORS) && `this system has no ${DESCRIPTORS}`);
testUnless(uncounted)('destroy() frees the native device without waiting for the event loop', async () => {
  const gpu = createGPU();
  const openDescriptors = () => readdirSync(DESCRIPTORS).length;
  const cycle = async () => (await (await gpu.requestAdapter()).requestDevice()).destroy();
  await cycle();
  const before = openDescriptors();
  for (let i = 0; i < 20; i++) await cycle();
  assert.ok(openDescriptors() - before < 10, `${before} open descriptors became ${openDescriptors()}`);
  const device = await (await gpu.requestAdapter()).requestDevice(), open = openDescriptors();
  device.destroy();
  assert.ok(openDescriptors() < open, 'an idle device is closed when destroy() returns');
});

testUnless(skipReason())('destroy() right after work has finished answers the wait for it, and no late signal throws', async () => {
  const ROUNDS = 10, SIZE = 1 << 20, BUSY_MS = 10, SETTLE_MS = 100;
  const gpu = createGPU();
  for (let round = 0; round < ROUNDS; round++) {
    const device = await (await gpu.requestAdapter()).requestDevice();
    const [source, target] = [B.COPY_SRC, B.COPY_DST].map(usage => device.createBuffer({ size: SIZE, usage }));
    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(source, 0, target, 0, SIZE);
    device.queue.submit([encoder.finish()]);
    const done = device.queue.onSubmittedWorkDone();
    // The GPU finishes while JavaScript is busy, so its signal waits in the event loop when the device closes.
    for (const end = performance.now() + BUSY_MS; performance.now() < end;) {}
    source.destroy();
    target.destroy();
    device.destroy();
    await done;
  }
  await new Promise(resolve => { setTimeout(resolve, SETTLE_MS); }); // an uncaught error fails this test
});
