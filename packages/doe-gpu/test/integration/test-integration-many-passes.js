#!/usr/bin/env node
// One submission may hold any number of passes: all of them run, and the device goes on working.

import assert from 'node:assert/strict';
import { setupGlobals } from '../../src/index.js';
import { isSkippableNativeAvailabilityError } from './native-device-test-helper.js';

const NAME = 'many passes', PASSES = 70_000;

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
const { queue } = device, B = globalThis.GPUBufferUsage, T = globalThis.GPUTextureUsage;
device.lost.then(({ reason, message }) => { if (reason !== 'destroyed') console.error(`lost: ${reason}: ${message}`); });

const target = device.createTexture({ size: [1, 1], format: 'r32uint', usage: T.RENDER_ATTACHMENT | T.COPY_SRC });
const module = device.createShaderModule({ code: `
  @vertex fn vs() -> @builtin(position) vec4f { return vec4f(0.0, 0.0, 0.0, 1.0); }
  @fragment fn fs() -> @location(0) u32 { return 1u; }
  @group(0) @binding(0) var<storage, read_write> count: u32;
  @compute @workgroup_size(1) fn add() { count++; }` });
const drawing = device.createRenderPipeline({
  layout: 'auto', primitive: { topology: 'point-list' }, vertex: { module }, fragment: { module, targets: [{ format: 'r32uint' }] },
});
const adding = device.createComputePipeline({ layout: 'auto', compute: { module } });
const counter = device.createBuffer({ size: 4, usage: B.STORAGE | B.COPY_SRC });
const group = device.createBindGroup({ layout: adding.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: counter } }] });
const result = device.createBuffer({ size: 8, usage: B.COPY_DST | B.MAP_READ });

const encoder = device.createCommandEncoder(), view = target.createView();
for (let i = 0; i < PASSES; i++) {
  const isEnd = i === 0 || i === PASSES - 1;
  const pass = encoder.beginRenderPass({ colorAttachments: [{ view, loadOp: i === 0 ? 'clear' : 'load', storeOp: 'store' }] });
  if (i === PASSES - 1) {
    pass.setPipeline(drawing);
    pass.draw(1);
  }
  pass.end();
  if (!isEnd) continue;
  const compute = encoder.beginComputePass();
  compute.setPipeline(adding);
  compute.setBindGroup(0, group);
  compute.dispatchWorkgroups(1);
  compute.end();
}
encoder.copyBufferToBuffer(counter, 0, result, 0, 4);
encoder.copyTextureToBuffer({ texture: target }, { buffer: result, offset: 4 }, [1, 1]);
queue.submit([encoder.finish()]);
await result.mapAsync(globalThis.GPUMapMode.READ);
assert.deepEqual([...new Uint32Array(result.getMappedRange())], [2, 1]);
device.destroy();
console.log(`ok: ${NAME}`);
