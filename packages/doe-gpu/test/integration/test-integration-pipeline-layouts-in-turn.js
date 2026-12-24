#!/usr/bin/env node
// Pipelines with different bind group layouts take turns while some bind groups stay set, as WebGPU allows. Every draw
// and dispatch must read the resources that are set at that moment. The order is random but always the same.

import assert from 'node:assert/strict';
import { requestNativeDeviceOrSkip } from './native-device-test-helper.js';

const NAME = 'pipeline layouts in turn', STEPS = 400, GROUPS = 3, OUTPUT_GROUP = 3;
const device = await requestNativeDeviceOrSkip(NAME);
const B = globalThis.GPUBufferUsage, T = globalThis.GPUTextureUsage, S = globalThis.GPUShaderStage;
const VISIBILITY = S.COMPUTE | S.FRAGMENT;

let seed = 12345;
const random = count => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 16) % count; // the low bits repeat soon

// Each shape is the entries of one bind group: a storage buffer with its length, a uniform buffer, or a texture.
const SHAPES = ['b', 'bb', 'u', 'ub', 'bt', 't', 'ttb', 'bbu'];
const LAYOUT = {
  b: { buffer: { type: 'read-only-storage' } }, u: { buffer: { type: 'uniform' } }, t: { texture: { sampleType: 'uint' } },
};
const layouts = SHAPES.map(shape => device.createBindGroupLayout({
  entries: [...shape].map((kind, binding) => ({ binding, visibility: VISIBILITY, ...LAYOUT[kind] })),
}));

let values = 0;
/** A resource and the number a shader gets from it: its value, and the length for a storage buffer. */
function resourceOf(kind) {
  const value = ++values;
  if (kind === 't') {
    const texture = device.createTexture({ size: [1, 1], format: 'r32uint', usage: T.TEXTURE_BINDING | T.COPY_DST });
    device.queue.writeTexture({ texture }, Uint32Array.of(value), {}, [1, 1]);
    return { resource: texture.createView(), number: value };
  }
  const words = kind === 'u' ? 4 : 1 + random(9);
  const buffer = device.createBuffer({ size: words * 4, usage: B.STORAGE | B.UNIFORM | B.COPY_DST });
  device.queue.writeBuffer(buffer, 0, Uint32Array.of(value));
  return { resource: { buffer }, number: kind === 'u' ? value : value + 1000 * words };
}
const groups = SHAPES.map((shape, i) => Array.from({ length: 3 }, () => {
  const resources = [...shape].map(resourceOf);
  return { shape: i, numbers: resources.map(({ number }) => number),
    group: device.createBindGroup({ layout: layouts[i], entries: resources.map(({ resource }, binding) => ({ binding, resource })) }) };
}));

const output = device.createBuffer({ size: (STEPS * 2 + 1) * 4, usage: B.STORAGE | B.COPY_SRC });
const outputLayout = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: VISIBILITY, buffer: { type: 'storage' } }] });
const outputGroup = device.createBindGroup({ layout: outputLayout, entries: [{ binding: 0, resource: { buffer: output } }] });

/** Two pipelines for the shapes of groups 0 to 2; null leaves one out. The sum gives every place its own weight. */
const pipelines = new Map();
function pipelinesOf(shapes) {
  const key = shapes.join();
  if (pipelines.has(key)) return pipelines.get(key);
  const declarations = [], terms = [];
  shapes.forEach((shape, group) => [...(shape === null ? '' : SHAPES[shape])].forEach((kind, binding) => {
    const name = `r${group}_${binding}`, type = { b: 'array<u32>', u: 'vec4u', t: 'texture_2d<u32>' }[kind];
    declarations.push(`@group(${group}) @binding(${binding}) var${{ b: '<storage>', u: '<uniform>', t: '' }[kind]} ${name}: ${type};`);
    const value = { b: `${name}[0] + 1000u * arrayLength(&${name})`, u: `${name}.x`, t: `textureLoad(${name}, vec2u(), 0).x` }[kind];
    terms.push(`${terms.length + 1}u * (${value})`);
  }));
  const module = device.createShaderModule({ code: `${declarations.join('\n')}
    struct Output { count: atomic<u32>, sums: array<u32> }
    @group(${OUTPUT_GROUP}) @binding(0) var<storage, read_write> output: Output;
    fn store() { output.sums[atomicAdd(&output.count, 1u)] = ${terms.join(' + ') || '0u'}; }
    @compute @workgroup_size(1) fn main() { store(); }
    @vertex fn vs() -> @builtin(position) vec4f { return vec4f(0.0, 0.0, 0.0, 1.0); }
    @fragment fn fs() -> @location(0) vec4f { store(); return vec4f(1.0); }` });
  const layout = device.createPipelineLayout({ bindGroupLayouts: [...shapes.map(shape => (shape === null ? null : layouts[shape])), outputLayout] });
  const pair = {
    compute: device.createComputePipeline({ layout, compute: { module } }),
    render: device.createRenderPipeline({ layout, vertex: { module }, primitive: { topology: 'point-list' },
      fragment: { module, targets: [{ format: 'rgba8unorm' }] } }),
  };
  pipelines.set(key, pair);
  return pair;
}

const expected = [];
/** Random steps in one pass. Only what a step needs and does not have yet is set, and now and then something more. */
function record(pass, kind) {
  pass.setBindGroup(OUTPUT_GROUP, outputGroup);
  const set = [null, null, null];
  for (let step = 0; step < STEPS; step++) {
    const shapes = Array.from({ length: GROUPS }, (_, i) => {
      const choice = random(4);
      return choice === 0 ? null : choice < 3 && set[i] ? set[i].shape : random(SHAPES.length);
    });
    pass.setPipeline(pipelinesOf(shapes)[kind]);
    shapes.forEach((shape, i) => {
      if (shape === null || (set[i]?.shape === shape && random(4))) return;
      set[i] = groups[shape][random(3)];
      pass.setBindGroup(i, set[i].group);
    });
    expected.push(shapes.flatMap((shape, i) => (shape === null ? [] : set[i].numbers))
      .reduce((sum, number, place) => sum + (place + 1) * number, 0));
    if (kind === 'compute') pass.dispatchWorkgroups(1);
    else pass.draw(1);
  }
  pass.end();
}

device.pushErrorScope('validation');
const encoder = device.createCommandEncoder();
record(encoder.beginComputePass(), 'compute');
const target = device.createTexture({ size: [1, 1], format: 'rgba8unorm', usage: T.RENDER_ATTACHMENT });
record(encoder.beginRenderPass({ colorAttachments: [{ view: target.createView(), loadOp: 'clear', storeOp: 'store' }] }), 'render');
const back = device.createBuffer({ size: output.size, usage: B.MAP_READ | B.COPY_DST });
encoder.copyBufferToBuffer(output, 0, back, 0, output.size);
device.queue.submit([encoder.finish()]);
assert.equal((await device.popErrorScope())?.message, undefined);
await back.mapAsync(globalThis.GPUMapMode.READ);
const [count, ...sums] = new Uint32Array(back.getMappedRange());
assert.equal(count, STEPS * 2);
assert.deepEqual(sums.slice(0, STEPS), expected.slice(0, STEPS), 'dispatches');
// The draws of a pass can run at the same time, so only their set of results is known.
const sorted = numbers => [...numbers].sort((a, b) => a - b);
assert.deepEqual(sorted(sums.slice(STEPS)), sorted(expected.slice(STEPS)), 'draws');
console.log(`ok: ${STEPS} dispatches and ${STEPS} draws with ${pipelines.size} pipeline layouts read what was set`);
device.destroy();
