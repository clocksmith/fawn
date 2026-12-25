// The application uses only ordinary WebGPU methods after adapter selection.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createGPU } from '../provider.js';
import { graphics, interpolatedGraphics } from './wgsl-graphics.js';

process.env.DOE_SHADER_CACHE_DIR ??= ''; // tests do not fill the user's own shader cache

const hardware = process.argv.includes('--hardware');
const adapterType = hardware ? 'hardware' : 'software';
const gpu = createGPU({ backend: 'vulkan', adapterType });
const adapter = await gpu.requestAdapter({ forceFallbackAdapter: !hardware });
assert.ok(adapter, 'The explicitly selected ' + adapterType + ' Vulkan adapter is required');
const device = await adapter.requestDevice();
assert.equal(adapter.info.isFallbackAdapter, !hardware);
try {
  device.pushErrorScope('validation');
  const formatArg = process.argv.find(arg => arg.startsWith('--format='));
  const format = formatArg?.slice('--format='.length) ?? 'rgba8unorm';
  assert.ok(['rgba8unorm', 'bgra8unorm', 'rgba32float'].includes(format));
  const interpolated = process.argv.includes('--interpolated');
  const bundled = process.argv.includes('--bundled');
  const indexedIndirect = process.argv.includes('--indexed-indirect');
  const shader = device.createShaderModule({ code: interpolated ? interpolatedGraphics : graphics });
  assert.deepEqual((await shader.getCompilationInfo()).messages, []);
  const vertexLayout = { arrayStride: 8, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x2' }] };
  // Omitted entry points are selected by stage in this mixed module.
  const descriptor = { layout: 'auto', vertex: { module: shader, buffers: [vertexLayout] },
    fragment: { module: shader, targets: [{ format }] } };
  const pipeline = device.createRenderPipeline(descriptor);
  const indexed = await device.createRenderPipelineAsync({ ...descriptor, layout: device.createPipelineLayout({ bindGroupLayouts: [] }) });
  const vertices = Float32Array.of(-1, -1, 0, -1, -1, 1, 0, -1, 0, 1, -1, 1);
  const vertexBuffer = device.createBuffer({ size: vertices.byteLength, usage: 32 | 8 });
  const indexBuffer = device.createBuffer({ size: 12, usage: 16 | 8 });
  device.queue.writeBuffer(vertexBuffer, 0, vertices);
  device.queue.writeBuffer(indexBuffer, 0, Uint16Array.of(0, 1, 2, 3, 4, 5));
  const texture = device.createTexture({ size: [4, 4], format, usage: 16 | 1 });
  const output = device.createBuffer({ size: 1024, usage: 1 | 8 });
  device.queue.writeBuffer(output, 0, new Uint8Array(1024).fill(0x5a));
  const encoder = device.createCommandEncoder();
  const indirect = device.createBuffer({ size: 112, usage: 128 | 256 });
  const producer = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({
    code: `@group(0) @binding(0) var<storage, read_write> args: array<u32>;
      @compute @workgroup_size(1) fn fill() {
        args[4u] = 3u; args[5u] = 1u;
        args[8u] = 6u; args[9u] = 1u; args[11u] = 1u;
        args[12u] = 6u; args[13u] = 1u;
        args[16u] = 3u; args[17u] = 1u; args[18u] = 3u; args[19u] = 0u;
        args[22u] = 6u; args[23u] = 1u; args[24u] = 0u; args[25u] = 0u;
      }` }), entryPoint: 'fill' } });
  const fill = encoder.beginComputePass();
  fill.setPipeline(producer);
  fill.setBindGroup(0, device.createBindGroup({ layout: producer.getBindGroupLayout(0),
    entries: [{ binding: 0, resource: { buffer: indirect } }] }));
  fill.dispatchWorkgroups(1);
  fill.end();
  const pass = encoder.beginRenderPass({ colorAttachments: [{ view: texture.createView(), loadOp: 'clear',
    clearValue: [0, 0, 1, 1], storeOp: 'store' }] });
  const emptyGroup = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [] });
  if (bundled) {
    const recorder = device.createRenderBundleEncoder({ colorFormats: [format] });
    assert.equal(recorder.setViewport, undefined);
    recorder.setPipeline(pipeline);
    recorder.setBindGroup(0, emptyGroup);
    recorder.setVertexBuffer(0, vertexBuffer);
    recorder.drawIndirect(indirect, 16);
    const bundle = recorder.finish({ label: 'left triangle' });
    assert.equal(bundle.label, 'left triangle');
    // Replay the same immutable draw twice with different dynamic state in the enclosing pass.
    pass.setScissorRect(0, 0, 4, 2);
    pass.executeBundles([bundle]);
    pass.setScissorRect(0, 2, 4, 2);
    pass.executeBundles([bundle]);
    pass.setScissorRect(0, 0, 4, 4);
  } else {
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, emptyGroup);
    pass.setVertexBuffer(0, vertexBuffer);
    pass.drawIndirect(indirect, 16);
  }
  pass.setPipeline(indexed);
  pass.setVertexBuffer(0, vertexBuffer, vertexBuffer.size, 0);
  pass.draw(0);
  pass.setVertexBuffer(0, vertexBuffer);
  pass.setIndexBuffer(indexBuffer, 'uint16', indexBuffer.size, 0);
  pass.drawIndexed(0);
  pass.setIndexBuffer(indexBuffer, 'uint16');
  if (indexedIndirect) pass.drawIndexedIndirect(indirect, 64);
  else pass.drawIndexed(3, 1, 3);
  pass.setViewport(2, 0, 4, 4, 0, 1);
  pass.setScissorRect(0, 0, 1, 4);
  pass.draw(6);
  pass.setViewport(2, 0, 0, 4, 0, 1);
  pass.setScissorRect(2, 0, 2, 4);
  pass.draw(6);
  pass.setViewport(2, 0, 4, 4, 0, 1);
  pass.drawIndirect(indirect, 32); // firstInstance is disabled. The right half stays blue.
  if (indexedIndirect) {
    pass.setIndexBuffer(indexBuffer, 'uint16', 0, 6);
    pass.drawIndexedIndirect(indirect, 88); // Six indices exceed the bound three-index slice.
  }
  pass.setVertexBuffer(0, vertexBuffer, 0, 24);
  pass.drawIndirect(indirect, 48); // The command exceeds this bound range.
  pass.setVertexBuffer(0, vertexBuffer);
  pass.setScissorRect(3, 0, 1, 1);
  pass.setViewport(2, 0, 4, 4, 0, 1);
  pass.setBlendConstant({ r: 0, g: 0.5, b: 1, a: 1 });
  pass.setStencilReference(7);
  pass.draw(6);
  pass.end();
  encoder.copyTextureToBuffer({ texture }, { buffer: output, bytesPerRow: 256 }, [4, 4]);
  device.queue.submit([encoder.finish()]);
  texture.destroy();
  vertexBuffer.destroy();
  indexBuffer.destroy();
  indirect.destroy();
  await output.mapAsync(1);
  const expected = new Uint8Array(1024).fill(0x5a);
  for (let y = 0; y < 4; y++) {
    for (let x = 0; x < 4; x++) {
      const shifted = x === 3 && y === 0;
      const covered = x < 2 || shifted;
      const red = interpolated ? x === 0 : y < 2;
      const rgb = !covered ? [0, 0, 255] : red ? [255, 0, 0] : [0, 255, 0];
      if (format === 'rgba32float') {
        new Float32Array(expected.buffer, y * 256 + x * 16, 4).set([...rgb.map(n => n / 255), 1]);
      } else {
        const channels = format === 'bgra8unorm' ? [rgb[2], rgb[1], rgb[0]] : rgb;
        expected.set([...channels, 255], y * 256 + x * 4);
      }
    }
  }
  const pixels = new Uint8Array(output.getMappedRange());
  assert.deepEqual(pixels, expected);
  const sha256 = createHash('sha256').update(pixels).digest('hex');
  output.unmap();
  assert.equal(await device.popErrorScope(), null);
  assert.throws(() => device.createRenderPipeline({ layout: 'auto' }), TypeError);
  device.pushErrorScope('validation');
  device.createRenderPipeline({ ...descriptor, vertex: { module: shader, buffers: [] } });
  assert.equal((await device.popErrorScope())?.constructor.name, 'GPUValidationError');
  if (process.argv.includes('--expect-no-indexed-indirect')) {
    const target = device.createTexture({ size: [4, 4], format, usage: 16 });
    const args = device.createBuffer({ size: 20, usage: 256 });
    const indices = device.createBuffer({ size: 6, usage: 16 });
    const positions = device.createBuffer({ size: 24, usage: 32 });
    const recording = device.createCommandEncoder();
    const pass = recording.beginRenderPass({ colorAttachments: [{ view: target.createView(), loadOp: 'clear', storeOp: 'store' }] });
    pass.setPipeline(pipeline);
    pass.setVertexBuffer(0, positions);
    pass.setIndexBuffer(indices, 'uint16');
    pass.drawIndexedIndirect(args, 0);
    pass.end();
    device.pushErrorScope('validation');
    recording.finish();
    assert.match((await device.popErrorScope())?.message ?? '', /unsupported by the selected transport/);
    args.destroy();
    indices.destroy();
    positions.destroy();
    target.destroy();
  }
  const invalidTexture = device.createTexture({ size: [4, 4], format, usage: 16 });
  const invalid = device.createCommandEncoder();
  const badPass = invalid.beginRenderPass({ colorAttachments: [{ view: invalidTexture.createView(),
    loadOp: 'clear', storeOp: 'store' }] });
  badPass.setPipeline(pipeline);
  if (bundled) {
    const unused = device.createBuffer({ size: 24, usage: 32 });
    badPass.setVertexBuffer(0, unused);
    badPass.executeBundles([]);
    unused.destroy();
  }
  badPass.draw(3);
  badPass.end();
  device.pushErrorScope('validation');
  const invalidCommands = invalid.finish();
  assert.equal((await device.popErrorScope())?.constructor.name, 'GPUValidationError');
  device.pushErrorScope('validation');
  device.queue.submit([invalidCommands]);
  assert.equal((await device.popErrorScope())?.constructor.name, 'GPUValidationError');
  if (bundled) {
    const unused = device.createBuffer({ size: 24, usage: 32 });
    const recorder = device.createRenderBundleEncoder({ colorFormats: [format] });
    recorder.setPipeline(pipeline);
    recorder.setVertexBuffer(0, unused);
    recorder.draw(3);
    const bundle = recorder.finish();
    const stage = device.createCommandEncoder();
    const recorded = stage.beginRenderPass({ colorAttachments: [{ view: invalidTexture.createView(), loadOp: 'load', storeOp: 'store' }] });
    recorded.executeBundles([bundle]);
    recorded.end();
    const commands = stage.finish();
    unused.destroy();
    device.pushErrorScope('validation');
    device.queue.submit([commands]);
    assert.equal((await device.popErrorScope())?.constructor.name, 'GPUValidationError');
  }
  invalidTexture.destroy();
  const otherFormat = format === 'bgra8unorm' ? 'rgba8unorm' : 'bgra8unorm';
  const otherTexture = device.createTexture({ size: [4, 4], format: otherFormat, usage: 16 });
  const mismatched = device.createCommandEncoder();
  const wrongPass = mismatched.beginRenderPass({ colorAttachments: [{ view: otherTexture.createView(),
    loadOp: 'clear', storeOp: 'store' }] });
  wrongPass.setPipeline(pipeline);
  wrongPass.end();
  device.pushErrorScope('validation');
  mismatched.finish();
  assert.equal((await device.popErrorScope())?.constructor.name, 'GPUValidationError');
  otherTexture.destroy();
  await assert.rejects(device.createRenderPipelineAsync({ ...descriptor,
    vertex: { ...descriptor.vertex, entryPoint: 'colors' } }), e => e.name === 'GPUPipelineError' && e.reason === 'validation');
  console.log(JSON.stringify({ provider: 'doe-js', host: process.versions.bun ? 'bun ' + process.versions.bun : 'node ' + process.version,
    adapter: device.adapterInfo, format, interpolated, indexedIndirect, bundled, sha256,
    bytesVerified: expected.length, draws: ['draw', 'drawIndirect', indexedIndirect ? 'drawIndexedIndirect' : 'drawIndexed'] }));
} finally {
  device.destroy();
}
