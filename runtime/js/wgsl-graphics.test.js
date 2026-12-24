// Verify the shader interfaces, compile each target with an independent compiler where one is
// installed, and draw with both generated stages where a device can open.
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { compileWGSL, validateWGSL, validateWGSLEntryPoints, WGSLError } from './wgsl.js';
import { compileWGSLToHLSL } from './wgsl-hlsl.js';
import { createWGSLModule } from './wgsl-module.js';
import { compileWGSLToSPIRV, generateSPIRV } from './wgsl-spirv.js';
import { spirvTarget } from './wgsl-spirv-target.js';
import { GPUBufferUsage, GPUTextureUsage } from './gpu-constants.js';
import { deviceTest, readPixels, submit } from './tests/frontend-fixture.js';
import { arrayGraphics, graphics, interpolatedGraphics } from './tests/wgsl-graphics.js';

const stages = [['vertices', 'vertex'], ['colors', 'fragment']];
test('entry selection preserves each declared stage and its typed interface', () => {
  assert.deepEqual(validateWGSL(graphics), ['vertices', 'colors']);
  assert.deepEqual(validateWGSLEntryPoints(graphics), [
    { name: 'vertices', stage: 'vertex' }, { name: 'colors', stage: 'fragment' },
  ]);
  const vertex = compileWGSLToSPIRV(graphics, 'vertices', 'vertex');
  assert.deepEqual(vertex.inputs, [{ location: 0, type: 'vec2f' }, { builtin: 'vertex_index', type: 'u32' }]);
  assert.deepEqual(vertex.output, { type: 'vec4f', builtin: 'position' });
  for (const compile of [compileWGSLToSPIRV, compileWGSL, compileWGSLToHLSL]) {
    assert.throws(() => compile(graphics, 'colors'), WGSLError);
    assert.throws(() => compile(graphics, 'vertices', 'fragment'), WGSLError);
    for (const invalid of [
      graphics.replace('-> @builtin(position) vec4f', '-> @builtin(position) vec2f'),
      graphics.replace('return vec4f(point, 0.0, 1.0);', ''),
      graphics.replace('return vec4f(point, 0.0, 1.0);', 'return point;'),
      graphics.replace('@builtin(position) pixel', '@builtin(global_invocation_id) pixel'),
      graphics.replace('@builtin(vertex_index) index', '@location(0) index'),
    ]) assert.throws(() => compile(invalid, 'vertices', 'vertex'), WGSLError);
  }
});

test('stage interface structures preserve locations, member types and result order', () => {
  const vertex = compileWGSLToSPIRV(interpolatedGraphics, 'vertices', 'vertex');
  assert.deepEqual(vertex.outputs, [{ location: 1, type: 'f32' }, { builtin: 'position', type: 'vec4f' }]);
  const fragment = compileWGSLToSPIRV(interpolatedGraphics, 'colors', 'fragment');
  assert.deepEqual(fragment.inputs, [{ builtin: 'position', type: 'vec4f' }, { location: 1, type: 'f32' }]);
  for (const [before, after] of [
    ['@location(1) heat: f32', '@builtin(position) heat: f32'],
    ['@builtin(position) position: vec4f', '@location(5) position: vec4f'],
    ['result.heat = point.x + 1f', 'result.missing = point.x + 1f'],
    ['VertexResult(0, vec4f(2,2,0,1))', 'VertexResult(vec4f(2,2,0,1), 0)'],
    ['return result;', 'return result.position;'],
    ['var result: VertexResult', 'var result: doe_struct_0'],
    ['if input.heat', 'input.heat = 0f; if input.heat'],
  ]) assert.throws(() => validateWGSL(interpolatedGraphics.replace(before, after)), WGSLError);
});

test('local fixed-size array constructors and indexing check count, element and mutability', () => {
  assert.deepEqual(validateWGSL(arrayGraphics), ['vertices', 'colors']);
  for (const invalid of [
    arrayGraphics.replace('const count = 3', 'override count = 3'),
    arrayGraphics.replace('points[0] =', 'points[count] ='),
    arrayGraphics.replace('points[1] =', 'points[false] ='),
    arrayGraphics.replace('points[0] = vec2f(-1, -1)', 'points[0] = -1'),
    arrayGraphics.replace('points[0] =', 'array<vec2f, 1>(points[0])[0] ='),
    arrayGraphics.replace('vec4f(0,1,0,1))[i]', 'vec4f(0,1,0,1), vec4f())[i]'),
    arrayGraphics.replace('var points: array<vec2f, count>;', 'let points = array<vec2f, count>();'),
  ]) assert.throws(() => validateWGSL(invalid), WGSLError);
});

const glslang = process.env.DOE_JS_GLSLANG ?? 'glslangValidator';
const programs = [
  { kind: 'SPIR-V', program: 'spirv-val', args: ['--version'] },
  { kind: 'MSL', program: 'xcrun', args: ['--find', 'metal'] },
  { kind: 'HLSL', program: glslang, args: ['--version'] },
];
for (const { kind, program, args } of programs) {
  const probe = spawnSync(program, args, { encoding: 'utf8' });
  const toolTest = !probe.error && probe.status === 0 ? test : test.skip;
  toolTest(`independent tool accepts emitted vertex and fragment ${kind}`, () => {
    const directory = mkdtempSync(join(tmpdir(), 'doe-js-graphics-'));
    const spv = join(directory, 'stage.spv');
    try {
      for (const code of [graphics, interpolatedGraphics, arrayGraphics]) for (const [entry, stage] of stages) {
        if (kind === 'MSL') {
          const source = join(directory, 'stage.metal');
          writeFileSync(source, compileWGSL(code, entry, stage).msl);
          execFileSync(probe.stdout.trim(), ['-c', source, '-o', join(directory, 'stage.air')]);
        } else if (kind === 'SPIR-V') {
          writeFileSync(spv, Buffer.from(compileWGSLToSPIRV(code, entry, stage).spirv.buffer));
          execFileSync(program, ['--target-env', 'vulkan1.1', spv]);
        } else {
          const source = join(directory, 'stage.hlsl');
          const shader = compileWGSLToHLSL(code, entry, stage);
          writeFileSync(source, shader.hlsl);
          execFileSync(program, ['-D', '-V', '-S', stage === 'vertex' ? 'vert' : 'frag',
            '-e', shader.entryPoint, '-o', spv, source]);
          execFileSync('spirv-val', ['--target-env', 'vulkan1.1', spv]);
        }
      }
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
}

for (const [code, split] of [
  [graphics, 'row'],
  [interpolatedGraphics, 'interpolated column'],
  [arrayGraphics, 'local array'],
]) {
  deviceTest(`JS-compiled WGSL renders exact foreground and background pixels by ${split}`, async device => {
    const vertices = Float32Array.of(-1, -1, 0, -1, -1, 1, 0, -1, 0, 1, -1, 1);
    const vertexBuffer = device.createBuffer({
      size: vertices.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    device.queue.writeBuffer(vertexBuffer, 0, vertices);
    const texture = device.createTexture({
      format: 'rgba8unorm',
      size: [4, 4],
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
    });
    const module = device.createShaderModule({ code });
    const pipeline = device.createRenderPipeline({
      layout: 'auto',
      vertex: {
        module,
        entryPoint: 'vertices',
        buffers: [{ arrayStride: 8, attributes: [{ format: 'float32x2', offset: 0, shaderLocation: 0 }] }],
      },
      fragment: { module, entryPoint: 'colors', targets: [{ format: 'rgba8unorm' }] },
    });
    submit(device, encoder => {
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          { view: texture.createView(), loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 1, 1] },
        ],
      });
      pass.setPipeline(pipeline);
      pass.setVertexBuffer(0, vertexBuffer);
      pass.draw(split === 'local array' ? 3 : 6);
      pass.end();
    });
    const pixel = await readPixels(device, texture);
    for (let y = 0; y < 4; y++)
      for (let x = 0; x < 4; x++) {
        const red = split === 'interpolated column' ? x === 0 : y < 2;
        // With positions (-1,-1),(-1,3),(1,-1), the right edge moves half a pixel per row.
        const outside = split === 'local array' ? x + 0.5 > 2 + (y + 0.5) / 2 : x >= 2;
        assert.deepEqual(
          pixel(x, y),
          [...(outside ? [0, 0, 255] : red ? [255, 0, 0] : [0, 255, 0]), 255],
          `pixel ${x}, ${y}`
        );
      }
  });
}

const perSample = `
@group(0) @binding(0) var<storage, read_write> seen: array<vec4f, 4>;
@vertex fn vertices(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let at = vec2f(f32(i & 1u), f32(i >> 1u)) * 4 - 1; // One triangle that covers everything, with sloping depth and w.
  let w = 1 / (1 + at.x / 8 + at.y / 4 + 0.5);
  return vec4f(at, 0.25 + at.x / 16 + at.y / 8, 1) * w;
}
@fragment fn colors(@builtin(position) at: vec4f, @builtin(sample_index) i: u32) -> @location(0) vec4f {
  if all(vec2u(at.xy) == vec2u(1)) { seen[i] = at; }
  return at;
}`;
const DERIVATIVE_OPCODES = [207, 208];
const FIRST_INSTRUCTION = 5;

/** How often a SPIR-V module uses one of `opcodes`. */
function countOpcodes(words, opcodes) {
  let count = 0;
  for (let at = FIRST_INSTRUCTION; at < words.length; at += words[at] >>> 16) {
    if (opcodes.includes(words[at] & 0xffff)) count++;
  }
  return count;
}

test('SPIR-V moves the fragment position to the pixel center only when the shader runs per sample', () => {
  const derivatives = code => countOpcodes(compileWGSLToSPIRV(code, 'colors', 'fragment').spirv, DERIVATIVE_OPCODES);
  const sampled = '@fragment fn colors(@builtin(position) at: vec4f, @location(0) @interpolate(linear, sample) b: vec4f)';
  assert.equal(derivatives(perSample), 2);
  assert.equal(derivatives(`${sampled} -> @location(0) vec4f { return at + b; }`), 2);
  assert.equal(derivatives(`${sampled.replace('sample)', 'centroid)')} -> @location(0) vec4f { return at + b; }`), 0);
  assert.equal(derivatives(graphics), 0);
  const stage = { stage: 'fragment', entryPoint: 'colors' };
  for (const [positionAtSample, count] of [['XY', 0], ['XYZ', 2], ['XYZW', 2]]) {
    const module = createWGSLModule(perSample, { target: spirvTarget({ positionAtSample }) });
    assert.equal(countOpcodes(generateSPIRV(module, stage).spirv, DERIVATIVE_OPCODES), count, positionAtSample);
  }
});

deviceTest('every sample of a pixel sees the position of the pixel center', async device => {
  const module = device.createShaderModule({ code: perSample });
  const pipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module },
    fragment: { module, targets: [{ format: 'rgba8unorm' }] },
    multisample: { count: 4 },
  });
  const size = 64;
  const seen = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const result = device.createBuffer({ size, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  const texture = device.createTexture({
    format: 'rgba8unorm', size: [4, 4], sampleCount: 4, usage: GPUTextureUsage.RENDER_ATTACHMENT,
  });
  const group = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: seen } }],
  });
  submit(device, encoder => {
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: texture.createView(), loadOp: 'clear', storeOp: 'store' }],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.draw(3);
    pass.end();
    encoder.copyBufferToBuffer(seen, 0, result, 0, size);
  });
  await result.mapAsync(1);
  const values = new Float32Array(result.getMappedRange());
  // At (1.5, 1.5) of 4 by 4 pixels, clip space is (-0.25, 0.25).
  const depth = 0.25 - 0.25 / 16 + 0.25 / 8, perW = 1.5 - 0.25 / 8 + 0.25 / 4;
  for (let sample = 0; sample < 4; sample++) {
    const [x, y, z, w] = values.subarray(sample * 4);
    assert.deepEqual([x, y], [1.5, 1.5], `sample ${sample}`);
    assert.ok(Math.abs(z - depth) < 1e-6, `sample ${sample}: depth ${z}, expected ${depth}`);
    assert.ok(Math.abs(w - perW) < 1e-5, `sample ${sample}: 1/w ${w}, expected ${perW}`);
  }
});
