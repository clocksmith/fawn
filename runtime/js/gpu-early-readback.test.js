// A readback of early work arrives while later work still runs, also when somebody already waits for the later work.
//   node build-host-library.js && node --test gpu-early-readback.test.js
import assert from 'node:assert/strict';
import { GPUBufferUsage as B, GPUMapMode } from './gpu-constants.js';
import { gpuWithDriver, skipReason } from './tests/frontend-fixture.js';
import { testUnless } from './tests/test-unless.js';

// Dispatches: the first submission still runs when its readback is asked for, the second ends well after it, and both
// before a driver that sleeps in slices of 100 ms looks again.
const EARLY = 8, LATER = 32;
const ROUNDS = 5; // most of them count: a busy processor may answer late, or ask late when nothing is left to wait for
const BYTES = 4096;
const SPIN = `@group(0) @binding(0) var<storage, read_write> data: array<u32>;
  @compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
    var x = data[id.x];
    for (var i = 0u; i < 20000u; i++) { x = x * 1664525u + i; }
    data[id.x] = x;
  }`;

/** Time for a driver's thread to wake up or fall asleep. A timer can take 16 ms on Windows, longer than the work. */
function pause() {
  for (const start = performance.now(); performance.now() - start < 1;);
}

/** Work before `last` ends while JavaScript is on its way to the driver: `arm` begins when the driver knows that. */
function armLate(native, last) {
  return Object.create(native, {
    arm: { value: serial => {
      if (serial < last) {
        while (native.completed() < serial);
        pause();
      }
      return native.arm(serial);
    } },
  });
}

for (const [when, prepare] of [['', native => native], [', which ends just before the driver is asked', armLate]]) {
  testUnless(skipReason())(`a readback does not wait for later work${when}`, async () => {
    let queue;
    const adapter = await gpuWithDriver(driver => { queue = driver.queue; }).requestAdapter();
    const device = await adapter.requestDevice();
    const module = device.createShaderModule({ code: SPIN });
    const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module } });
    const data = device.createBuffer({ size: BYTES, usage: B.STORAGE | B.COPY_SRC });
    const early = device.createBuffer({ size: BYTES, usage: B.MAP_READ | B.COPY_DST });
    const entries = [{ binding: 0, resource: { buffer: data } }];
    const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries });
    const { native } = queue;
    let inTime = 0;
    for (let round = 0; round < ROUNDS; round++) {
      for (const dispatches of [EARLY, LATER]) {
        const encoder = device.createCommandEncoder(), pass = encoder.beginComputePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, group);
        for (let i = 0; i < dispatches; i++) pass.dispatchWorkgroups(16);
        pass.end();
        if (dispatches === EARLY) encoder.copyBufferToBuffer(data, 0, early, 0, BYTES);
        device.queue.submit([encoder.finish()]);
        queue.flush(); // work of its own, so that the GPU reports its end
      }
      const everything = device.queue.onSubmittedWorkDone();
      pause();
      queue.native = prepare(native, queue.submitted);
      const readback = early.mapAsync(GPUMapMode.READ);
      queue.native = native;
      await readback;
      if (queue.completed < queue.submitted) inTime++;
      early.unmap();
      await everything;
      // A late signal must not answer the next round.
      await new Promise(resolve => { setImmediate(() => setImmediate(resolve)); });
    }
    assert.ok(inTime > ROUNDS / 2, `the readback came before the later work ended in ${inTime} of ${ROUNDS} rounds`);
    device.destroy();
  });
}
