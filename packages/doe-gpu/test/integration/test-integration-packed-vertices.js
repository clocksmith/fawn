#!/usr/bin/env node
// Vertex formats of 10, 10, 10 and 2 bits reach the shader with the right values, whatever number of components it reads.
// Direct3D has no signed one, so there the shader decodes it. The values go on to the fragment stage, also as halves.

import assert from 'node:assert/strict';
import { setupGlobals } from '../../src/index.js';
import { isSkippableNativeAvailabilityError } from './native-device-test-helper.js';

const NAME = 'packed vertices', TOLERANCE = 1e-4;
const SIGNED = 'snorm10-10-10-2', UNSIGNED = 'unorm10-10-10-2';

async function openDevice() {
  try {
    setupGlobals();
    const adapter = await navigator.gpu.requestAdapter();
    const requiredFeatures = adapter?.features.has('shader-f16') ? ['shader-f16'] : [];
    return await adapter?.requestDevice({ requiredFeatures }) ?? null;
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

/** Four signed or unsigned codes in one word. Red is in the low bits. */
const pack = ([r, g, b, a]) => ((r & 1023) | (g & 1023) << 10 | (b & 1023) << 20 | (a & 3) << 30) >>> 0;
const CODES = [[511, 0, -511, 1], [-512, 255, -1, -2], [1, -256, 511, 0], [-300, 300, 0, -1]];

function meaning(format, codes) {
  if (format === SIGNED) return codes.map((code, i) => Math.max(code / (i < 3 ? 511 : 1), -1));
  return codes.map((code, i) => (i < 3 ? (code & 1023) / 1023 : (code & 3) / 3));
}

/** Draw a point for each vertex, and return the four values that the shader saw for each. */
async function fetch(format, type, components) {
  const vertices = device.createBuffer({ size: CODES.length * 8, usage: B.VERTEX | B.COPY_DST });
  queue.writeBuffer(vertices, 0, Uint32Array.from(CODES.flatMap((codes) => [0, pack(codes)])));
  const input = components === 1 ? type : `vec${components}<${type}>`;
  const value = components === 1 ? `vec4<${type}>(value, 0.0, 0.0, 1.0)`
    : `vec4<${type}>(value${', 0.0'.repeat(Math.max(3 - components, 0))}${components < 4 ? ', 1.0' : ''})`;
  const module = device.createShaderModule({ code: `${type === 'f16' ? 'enable f16;' : ''}
    struct Point { @builtin(position) position: vec4f, @location(0) @interpolate(flat, either) value: vec4<${type}> }
    @vertex fn vs(@builtin(vertex_index) i: u32, @location(5) value: ${input}) -> Point {
      return Point(vec4f((f32(i) + 0.5) * ${2 / CODES.length} - 1.0, 0.0, 0.0, 1.0), ${value});
    }
    @fragment fn fs(point: Point) -> @location(0) vec4f { return vec4f(point.value); }` });
  const pipeline = device.createRenderPipeline({
    layout: 'auto', primitive: { topology: 'point-list' },
    vertex: { module, buffers: [{ arrayStride: 8, attributes: [{ shaderLocation: 5, offset: 4, format }] }] },
    fragment: { module, targets: [{ format: 'rgba32float' }] },
  });
  const target = device.createTexture({ size: [CODES.length, 1], format: 'rgba32float', usage: T.RENDER_ATTACHMENT | T.COPY_SRC });
  const result = device.createBuffer({ size: CODES.length * 16, usage: B.COPY_DST | B.MAP_READ });
  const encoder = device.createCommandEncoder();
  const pass = encoder.beginRenderPass({ colorAttachments: [{ view: target.createView(), loadOp: 'clear', storeOp: 'store' }] });
  pass.setPipeline(pipeline);
  pass.setVertexBuffer(0, vertices);
  pass.draw(CODES.length);
  pass.end();
  encoder.copyTextureToBuffer({ texture: target }, { buffer: result }, [CODES.length, 1]);
  queue.submit([encoder.finish()]);
  await result.mapAsync(globalThis.GPUMapMode.READ);
  return new Float32Array(result.getMappedRange());
}

for (const type of device.features.has('shader-f16') ? ['f32', 'f16'] : ['f32']) {
  // A half has 11 significant bits, so a value below 1 is at most 2 ** -12 off.
  const tolerance = type === 'f16' ? 2 ** -11 : TOLERANCE;
  for (const format of [SIGNED, UNSIGNED]) for (const components of [1, 2, 3, 4]) {
    const seen = await fetch(format, type, components);
    CODES.forEach((codes, vertex) => {
      const expected = meaning(format, codes).map((value, i) => (i < components ? value : [0, 0, 0, 1][i]));
      const actual = [...seen.subarray(vertex * 4, vertex * 4 + 4)];
      assert(expected.every((value, i) => Math.abs(value - actual[i]) <= tolerance),
        `${format} as ${type} x ${components}, vertex ${vertex}: ${actual} instead of ${expected}`);
    });
  }
}
device.destroy();
console.log(`ok: ${NAME}`);
