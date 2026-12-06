// Verify the shader interfaces, independently compile each target, and exercise both generated
// stages through the standalone Vulkan driver when a software ICD and binding are selected.
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync, execFileSync } from 'node:child_process';
import { compileWGSL, validateWGSL, validateWGSLEntryPoints, WGSLError } from './wgsl.js';
import { compileWGSLToHLSL } from './wgsl-hlsl.js';
import { compileWGSLToSPIRV } from './wgsl-spirv.js';
import { graphics } from './tests/wgsl-graphics.js';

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

const glslang = process.env.DOE_JS_GLSLANG ?? 'glslangValidator';
const programs = [
  { kind: 'SPIR-V', program: 'spirv-val', args: ['--version'] },
  { kind: 'MSL', program: 'xcrun', args: ['--find', 'metal'] },
  { kind: 'HLSL', program: glslang, args: ['--version'] },
];
for (const { kind, program, args } of programs) {
  const probe = spawnSync(program, args, { encoding: 'utf8' });
  test(`independent tool accepts emitted vertex and fragment ${kind}`, { skip: probe.status !== 0 }, () => {
    const directory = mkdtempSync(join(tmpdir(), 'doe-js-graphics-'));
    const spv = join(directory, 'stage.spv');
    try {
      for (const [entry, stage] of stages) {
        if (kind === 'MSL') {
          const source = join(directory, 'stage.metal');
          writeFileSync(source, compileWGSL(graphics, entry, stage).msl);
          execFileSync(probe.stdout.trim(), ['-c', source, '-o', join(directory, 'stage.air')]);
        } else if (kind === 'SPIR-V') {
          writeFileSync(spv, Buffer.from(compileWGSLToSPIRV(graphics, entry, stage).spirv.buffer));
          execFileSync(program, ['--target-env', 'vulkan1.1', spv]);
        } else {
          const source = join(directory, 'stage.hlsl');
          const shader = compileWGSLToHLSL(graphics, entry, stage);
          writeFileSync(source, shader.hlsl);
          execFileSync(program, ['-D', '-V', '-S', stage === 'vertex' ? 'vert' : 'frag',
            '-e', shader.entryPoint, '-o', spv, source]);
          execFileSync('spirv-val', ['--target-env', 'vulkan1.1', spv]);
        }
      }
    } finally { rmSync(directory, { recursive: true, force: true }); }
  });
}

const software = Boolean(process.env.VK_DRIVER_FILES && process.env.DOE_JS_VULKAN_NODE_ABI);
test('JS-compiled vertex and fragment WGSL render exact foreground and background pixels',
  { skip: !software }, async () => {
    const { openTransport } = await import('./node-vulkan.js');
    const { openVulkanBufferDriver } = await import('./vulkan-buffer-driver.js');
    const driver = openVulkanBufferDriver(openTransport({}), 'software');
    try {
      const vertices = Float32Array.of(-1, -1, 0, -1, -1, 1, 0, -1, 0, 1, -1, 1);
      const vertexBuffer = driver.allocate(vertices.byteLength, 32 | 8);
      driver.write(vertexBuffer, 0, new Uint8Array(vertices.buffer));
      const texture = driver.createTexture({ format: 'rgba8unorm', width: 4, height: 4, usage: 16 | 1 });
      const readback = driver.allocate(4 * 256, 1 | 8);
      driver.write(readback, 0, new Uint8Array(4 * 256).fill(0x5a));
      const pipeline = driver.createRenderPipeline({
        layout: driver.createPipelineLayout([]),
        vertex: { ...compileWGSLToSPIRV(graphics, 'vertices', 'vertex'),
          buffers: [{ arrayStride: 8, attributes: [{ format: 'float32x2', offset: 0, shaderLocation: 0 }] }] },
        fragment: { ...compileWGSLToSPIRV(graphics, 'colors', 'fragment'), targets: [{ format: 'rgba8unorm' }] },
        primitive: { topology: 'triangle-list' },
      });
      await driver.submitCommands([
        { renderPass: { colorAttachments: [{ view: driver.createView(texture), loadOp: 'clear', storeOp: 'store',
          clearValue: [0, 0, 1, 1] }], commands: [['setPipeline', pipeline], ['setVertexBuffer', 0, vertexBuffer],
          ['draw', 6, 1, 0, 0]] } },
        { textureCopy: { texture, buffer: readback, offset: 0, pitch: 256, width: 4, height: 4, upload: false } },
      ]);
      const expected = new Uint8Array(4 * 256).fill(0x5a);
      for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
        const rgb = x >= 2 ? [0, 0, 255] : y < 2 ? [255, 0, 0] : [0, 255, 0];
        expected.set([...rgb, 255], y * 256 + x * 4);
      }
      assert.deepEqual(new Uint8Array(driver.read(readback, 0, expected.byteLength)), expected);
    } finally { await driver.close(); }
  });
