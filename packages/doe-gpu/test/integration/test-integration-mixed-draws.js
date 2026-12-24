#!/usr/bin/env node
// One pass that mixes every kind of draw. Each draw paints its own pixel with the vertex it read and the indices it saw;
// an indirect draw that asks for too many vertices or indices, or an index past the vertex buffer, spoils no other draw.

import assert from 'node:assert/strict';
import { setupGlobals } from '../../src/index.js';
import { isSkippableNativeAvailabilityError } from './native-device-test-helper.js';

const NAME = 'mixed draws', DRAWS = 300, VERTICES = 64, FIRST_VALUE = 1000, UNSEEN = 0xffff;
const FEATURE = 'indirect-first-instance', TEXEL_BYTES = 16, ROW_BYTES = Math.ceil(DRAWS * TEXEL_BYTES / 256) * 256;
const KINDS = ['draw', 'drawIndexed', 'drawIndirect', 'drawIndexedIndirect', 'tooMany', 'tooManyIndexed'];

async function openDevice() {
  try {
    setupGlobals();
    const adapter = await navigator.gpu.requestAdapter();
    return await adapter?.requestDevice({ requiredFeatures: adapter.features.has(FEATURE) ? [FEATURE] : [] }) ?? null;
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
const slotStride = device.limits.minUniformBufferOffsetAlignment;

function bufferOf(data, usage) {
  const buffer = device.createBuffer({ size: data.byteLength, usage: usage | B.COPY_DST });
  queue.writeBuffer(buffer, 0, data);
  return buffer;
}

const slotLayout = device.createBindGroupLayout({
  entries: [{ binding: 0, visibility: globalThis.GPUShaderStage.VERTEX, buffer: { hasDynamicOffset: true, minBindingSize: 16 } }],
});
const layout = device.createPipelineLayout({ bindGroupLayouts: [slotLayout] });

/** Only one of the two shaders asks which vertex and instance it is. */
function pipelineOf(seesIndices) {
  const module = device.createShaderModule({ code: `
    struct Point { @builtin(position) position: vec4f, @location(0) @interpolate(flat, either) seen: vec3u }
    @group(0) @binding(0) var<uniform> slot: vec4f;
    @vertex fn vs(@location(0) value: u32${seesIndices ? ', @builtin(vertex_index) v: u32, @builtin(instance_index) i: u32' : ''}) -> Point {
      return Point(vec4f((slot.x + 0.5) * ${2 / DRAWS} - 1.0, 0.0, 0.0, 1.0), vec3u(value, ${seesIndices ? 'v, i' : `${UNSEEN}, ${UNSEEN}`}));
    }
    @fragment fn fs(point: Point) -> @location(0) vec4u { return vec4u(point.seen, 1); }` });
  const attributes = [{ shaderLocation: 0, offset: 0, format: 'uint32' }];
  return device.createRenderPipeline({
    layout,
    vertex: { module, buffers: [{ arrayStride: 4, attributes }] },
    fragment: { module, targets: [{ format: 'rgba32uint' }] },
    primitive: { topology: 'point-list' },
  });
}

const vertices = bufferOf(Uint32Array.from({ length: VERTICES }, (_, i) => FIRST_VALUE + i), B.VERTEX);
const indexOf = i => (i * 7 + 20) % VERTICES;
const indices = { uint16: Uint16Array, uint32: Uint32Array };
for (const [format, Type] of Object.entries(indices)) indices[format] = bufferOf(Type.from({ length: VERTICES }, (_, i) => indexOf(i)), B.INDEX);

/** What draw number `i` does, and the pixel it leaves. WebGPU leaves open what a draw that asks for too much paints. */
function planOf(i) {
  const kind = KINDS[i % KINDS.length], isIndexed = kind.endsWith('Indexed') || kind === 'drawIndexedIndirect';
  const isDirect = i % KINDS.length < 2, first = (i * 5) % VERTICES, seesIndices = i % 4 < 2;
  const instance = isDirect || device.features.has(FEATURE) ? i % 3 : 0;
  const vertex = isIndexed ? i % VERTICES : first, base = isIndexed ? vertex - indexOf(first) : 0;
  const count = kind.startsWith('tooMany') ? VERTICES - first + 1 : 1;
  const args = isIndexed ? [count, 1, first, base, instance] : [count, 1, first, instance];
  const seen = seesIndices ? [vertex, instance] : [UNSEEN, UNSEEN];
  return { args, format: i % 2 ? 'uint16' : 'uint32', isDirect, isIndexed, seesIndices,
    pixel: count === 1 ? [FIRST_VALUE + vertex, ...seen, 1] : null };
}

const plans = Array.from({ length: DRAWS }, (_, i) => planOf(i)), pipelines = new Map([true, false].map(sees => [sees, pipelineOf(sees)]));
const slots = new Float32Array(DRAWS * slotStride / 4);
plans.forEach((_, i) => { slots[i * slotStride / 4] = i; });
const group = device.createBindGroup({ layout: slotLayout, entries: [{ binding: 0, resource: { buffer: bufferOf(slots, B.UNIFORM), size: 16 } }] });
const args = bufferOf(Int32Array.from(plans.flatMap(plan => [...plan.args, 0, 0].slice(0, 5))), B.INDIRECT);
const farIndex = bufferOf(Uint32Array.of(1 << 30), B.INDEX);

const texture = device.createTexture({ size: [DRAWS, 1], format: 'rgba32uint', usage: T.RENDER_ATTACHMENT | T.COPY_SRC });
const pixels = device.createBuffer({ size: ROW_BYTES, usage: B.COPY_DST | B.MAP_READ });
device.pushErrorScope('validation');
const encoder = device.createCommandEncoder();
const pass = encoder.beginRenderPass({ colorAttachments: [{ view: texture.createView(), loadOp: 'clear', storeOp: 'store' }] });
pass.setVertexBuffer(0, vertices);
plans.forEach((plan, i) => {
  pass.setPipeline(pipelines.get(plan.seesIndices));
  pass.setBindGroup(0, group, [i * slotStride]);
  if (plan.isIndexed) {
    pass.setIndexBuffer(farIndex, 'uint32');
    if (plan.pixel) pass.drawIndexed(1); // The draw after this one paints over whatever it leaves.
    pass.setIndexBuffer(indices[plan.format], plan.format);
  }
  const name = plan.isIndexed ? 'drawIndexed' : 'draw';
  if (plan.isDirect) pass[name](...plan.args);
  else pass[`${name}Indirect`](args, i * 20);
});
pass.end();
encoder.copyTextureToBuffer({ texture }, { buffer: pixels, bytesPerRow: ROW_BYTES }, [DRAWS, 1]);
queue.submit([encoder.finish()]);
assert.equal(await device.popErrorScope(), null);
await pixels.mapAsync(globalThis.GPUMapMode.READ);
const seen = new Uint32Array(pixels.getMappedRange());
plans.forEach((plan, i) => plan.pixel && assert.deepEqual([...seen.subarray(i * 4, i * 4 + 4)], plan.pixel, `draw ${i}: ${KINDS[i % KINDS.length]}(${plan.args})`));
console.log(`ok: ${DRAWS} draws of ${KINDS.length} kinds in one pass`);
device.destroy();
