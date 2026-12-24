#!/usr/bin/env node
// The bound range of a vertex buffer may end right after the attributes of the last vertex. The rest of its stride need not
// be there, and every vertex is still read.

import assert from 'node:assert/strict';
import { setupGlobals } from '../../src/index.js';
import { isSkippableNativeAvailabilityError } from './native-device-test-helper.js';

const NAME = 'last vertex', VERTICES = 4, FIRST_VALUE = 100;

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

/** Draw one point for each vertex, and return the values that the vertices had. */
async function draw({ stride, offset, start, size, isIndexed }) {
  const words = new Uint32Array((start + size) / 4);
  for (let i = 0; i < VERTICES; i++) words[(start + i * stride + offset) / 4] = FIRST_VALUE + i;
  const vertices = device.createBuffer({ size: words.byteLength, usage: B.VERTEX | B.COPY_DST });
  queue.writeBuffer(vertices, 0, words);
  const module = device.createShaderModule({ code: `
    struct Point { @builtin(position) position: vec4f, @location(0) @interpolate(flat, either) value: u32 }
    @vertex fn vs(@builtin(vertex_index) i: u32, @location(0) value: u32) -> Point {
      return Point(vec4f((f32(i) + 0.5) * ${2 / VERTICES} - 1.0, 0.0, 0.0, 1.0), value);
    }
    @fragment fn fs(point: Point) -> @location(0) u32 { return point.value; }` });
  const pipeline = device.createRenderPipeline({
    layout: 'auto', primitive: { topology: 'point-list' },
    vertex: { module, buffers: [{ arrayStride: stride, attributes: [{ shaderLocation: 0, offset, format: 'uint32' }] }] },
    fragment: { module, targets: [{ format: 'r32uint' }] },
  });
  const target = device.createTexture({ size: [VERTICES, 1], format: 'r32uint', usage: T.RENDER_ATTACHMENT | T.COPY_SRC });
  const result = device.createBuffer({ size: VERTICES * 4, usage: B.COPY_DST | B.MAP_READ });
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginRenderPass({ colorAttachments: [{ view: target.createView(), loadOp: 'clear', storeOp: 'store' }] });
  pass.setPipeline(pipeline);
  pass.setVertexBuffer(0, vertices, start, size);
  if (isIndexed) {
    const indices = device.createBuffer({ size: VERTICES * 4, usage: B.INDEX | B.COPY_DST });
    queue.writeBuffer(indices, 0, Uint32Array.from({ length: VERTICES }, (_, i) => i));
    pass.setIndexBuffer(indices, 'uint32');
    pass.drawIndexed(VERTICES);
  } else pass.draw(VERTICES);
  pass.end();
  encoder.copyTextureToBuffer({ texture: target }, { buffer: result }, [VERTICES, 1]);
  queue.submit([encoder.finish()]);
  await result.mapAsync(globalThis.GPUMapMode.READ);
  return [...new Uint32Array(result.getMappedRange())];
}

const expected = Array.from({ length: VERTICES }, (_, i) => FIRST_VALUE + i);
for (const [stride, offset] of [[8, 0], [16, 4], [2048, 0], [12, 8]]) {
  for (const start of [0, 20]) for (const isIndexed of [false, true]) {
    const size = (VERTICES - 1) * stride + offset + 4; // up to the end of the last attribute
    assert.deepEqual(await draw({ stride, offset, start, size, isIndexed }), expected, JSON.stringify({ stride, offset, start, isIndexed }));
  }
}
device.destroy();
console.log(`ok: ${NAME}`);
