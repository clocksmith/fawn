// Driver-level binding, texture, pipeline and lifetime contracts on a selected Vulkan adapter.
// Node uses DOE_JS_VULKAN_NODE_ABI and Bun uses DOE_JS_VULKAN_ABI. The adapter class defaults
// to a CPU device; DOE_JS_VULKAN_TEST_ADAPTER=hardware selects a physical GPU instead.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { flatFragment, flatVertex } from './vulkan-spirv-parity.js';

const bun = typeof Bun !== 'undefined', deno = typeof Deno !== 'undefined';
const env = name => (deno ? Deno.env.get(name) : process.env[name]);
const configured = bun || deno ? env('DOE_JS_VULKAN_ABI') : env('DOE_JS_VULKAN_NODE_ABI');
const run = configured ? test : test.skip;
const TEX = { COPY_SRC: 1, BINDING: 4, STORAGE: 8, RENDER: 16 };
const rejectsValidation = (action, pattern) => assert.throws(action, error => error.code === 'DOE_JS_VALIDATION' && pattern.test(error.message));

async function openDriver() {
  const host = await (await import('./vulkan-host.js')).loadVulkanHost();
  const { openVulkanBufferDriver } = await import('./vulkan-buffer-driver.js');
  return openVulkanBufferDriver(host.openTransport({}), env('DOE_JS_VULKAN_TEST_ADAPTER') ?? 'software');
}
const flatBuffers = [{ arrayStride: 12, attributes: [{ format: 'float32x2', offset: 0, shaderLocation: 0 },
  { format: 'unorm8x4', offset: 8, shaderLocation: 1 }] }];

run('texture, view, layout and pipeline descriptors are validated before native calls', async () => {
  const driver = await openDriver();
  try {
    rejectsValidation(() => driver.createTexture({ format: 'astc-4x4-unorm', width: 4, height: 4, usage: TEX.BINDING }), /unsupported format/);
    rejectsValidation(() => driver.createTexture({ format: 'rgba8unorm', width: 4, height: 4, sampleCount: 4, mipLevelCount: 2,
      usage: TEX.RENDER }), /too many levels|multisampled/);
    rejectsValidation(() => driver.createTexture({ format: 'depth32float', width: 4, height: 4, usage: TEX.STORAGE }), /format/);
    const wide = driver.createTexture({ format: 'rgba8unorm', width: 8, height: 4, depthOrArrayLayers: 6, usage: TEX.BINDING });
    rejectsValidation(() => driver.createView(wide, { dimension: 'cube' }), /cube views/);
    rejectsValidation(() => driver.createView(wide, { baseMipLevel: 1 }), /range/);
    rejectsValidation(() => driver.createSampler({ maxAnisotropy: 4 }), /linear filters/);
    rejectsValidation(() => driver.createBindGroupLayout([{ binding: 1, visibility: 2, sampler: {} },
      { binding: 1, visibility: 2, sampler: {} }]), /duplicate/);
    rejectsValidation(() => driver.createBindGroupLayout([{ binding: 0, visibility: 1, buffer: { type: 'storage' } }]), /vertex stages/);
    const layout = driver.createBindGroupLayout([{ binding: 0, visibility: 2, buffer: { type: 'uniform' } },
      { binding: 1, visibility: 2, texture: {} }]);
    const uniform = driver.allocate(512, 0x40), storage = driver.allocate(512, 0x80);
    rejectsValidation(() => driver.createBindGroup(layout, [{ binding: 0, buffer: uniform, offset: 4, size: 16 },
      { binding: 1, view: driver.createView(wide, { dimension: '2d-array' }) }]), /range/);
    rejectsValidation(() => driver.createBindGroup(layout, [{ binding: 0, buffer: storage, size: 16 },
      { binding: 1, view: driver.createView(wide, { dimension: '2d', arrayLayerCount: 1 }) }]), /usage/);
    rejectsValidation(() => driver.createBindGroup(layout, [{ binding: 0, buffer: uniform, size: 16 }]), /exactly one/);
    const integers = driver.createTexture({ format: 'r32uint', width: 4, height: 4, usage: TEX.BINDING });
    rejectsValidation(() => driver.createBindGroup(layout, [{ binding: 0, buffer: uniform, size: 16 },
      { binding: 1, view: driver.createView(integers) }]), /sample type/);
    const empty = driver.createPipelineLayout([]);
    const stage = spirv => ({ spirv, entryPoint: 'main' });
    rejectsValidation(() => driver.createRenderPipeline({ layout: empty, vertex: { ...stage(flatVertex()), buffers: flatBuffers },
      fragment: { ...stage(flatFragment()), targets: [{ format: 'r32uint', blend: { color: {}, alpha: {} } }] } }), /blend/);
    rejectsValidation(() => driver.createRenderPipeline({ layout: empty, vertex: { ...stage(flatVertex()),
      buffers: [{ arrayStride: 8, attributes: [{ format: 'float32x4', offset: 0, shaderLocation: 0 }] }] },
      fragment: { ...stage(flatFragment()), targets: [{ format: 'rgba8unorm' }] } }), /vertex attribute/);
  } finally { await driver.close(); }
});

run('render passes reject unsafe draws and the driver keeps working afterwards', async () => {
  const driver = await openDriver();
  try {
    // An unused null group slot needs no bound descriptor set.
    const empty = driver.createPipelineLayout([null]);
    const stage = spirv => ({ spirv, entryPoint: 'main' });
    const pipeline = driver.createRenderPipeline({ layout: empty, vertex: { ...stage(flatVertex()), buffers: flatBuffers },
      fragment: { ...stage(flatFragment()), targets: [{ format: 'rgba8unorm' }] } });
    const target = driver.createTexture({ format: 'rgba8unorm', width: 4, height: 4, usage: TEX.RENDER | TEX.COPY_SRC });
    const other = driver.createTexture({ format: 'bgra8unorm', width: 4, height: 4, usage: TEX.RENDER });
    const vertices = driver.allocate(36, 0x20), indices = driver.allocate(8, 0x10), output = driver.allocate(1024, 0x8 | 1);
    const ndc = new Float32Array([-1, 1, -1, -1, 1, 1]);
    const bytes = new Uint8Array(36), view = new DataView(bytes.buffer);
    for (let i = 0; i < 3; i++) {
      view.setFloat32(i * 12, ndc[i * 2], true);
      view.setFloat32(i * 12 + 4, ndc[i * 2 + 1], true);
      view.setUint32(i * 12 + 8, 0xff3399cc, true);
    }
    driver.write(vertices, 0, bytes);
    const pass = (texture, commands) => ({ renderPass: { colorAttachments: [{ view: driver.createView(texture), loadOp: 'clear',
      storeOp: 'store', clearValue: [0, 0, 0, 0] }], commands } });
    const bound = [['setPipeline', pipeline], ['setVertexBuffer', 0, vertices]];
    const rejected = async (commands, pattern, texture = target) => {
      await assert.rejects(driver.submitCommands([pass(texture, commands)]), error => pattern.test(error.message));
    };
    await rejected([['draw', 3]], /no pipeline/);
    await rejected([['setPipeline', pipeline], ['draw', 3]], /vertex buffer 0 is unset/);
    await rejected([...bound, ['draw', 4]], /vertex range exceeds/);
    await rejected([...bound, ['setIndexBuffer', indices, 'uint16'], ['drawIndexed', 5]], /index range exceeds/);
    await rejected([...bound, ['setScissorRect', 2, 0, 3, 1]], /scissor/);
    await rejected([['setPipeline', pipeline]], /incompatible with the attachments/, other);
    await driver.submitCommands([pass(target, [...bound, ['draw', 3]]),
      { textureCopy: { texture: target, buffer: output, offset: 0, pitch: 256, width: 4, height: 4, upload: false } }]);
    const pixels = driver.read(output, 0, 1024);
    // Pixel (0, 0) lies inside the triangle; pixel (3, 3) lies outside and keeps the clear color.
    assert.deepEqual([...pixels.subarray(0, 4)], [0xcc, 0x99, 0x33, 0xff]);
    assert.deepEqual([...pixels.subarray(3 * 256 + 12, 3 * 256 + 16)], [0, 0, 0, 0]);
  } finally { await driver.close(); }
});

run('released objects survive in-flight submissions and bind-group holders', async () => {
  const driver = await openDriver();
  try {
    const live = () => driver.diagnostics().retained;
    const base = live();
    const layout = driver.createBindGroupLayout([{ binding: 0, visibility: 4, buffer: { type: 'read-only-storage' } }]);
    const storage = driver.allocate(256, 0x80);
    const group = driver.createBindGroup(layout, [{ binding: 0, buffer: storage, size: 256 }]);
    driver.releaseBindGroupLayout(layout);
    driver.release(storage);
    assert.equal(live(), base + 3, 'the group holds its layout and buffer');
    driver.releaseBindGroup(group);
    assert.equal(live(), base, 'releasing the holder destroys what it retained');

    const texture = driver.createTexture({ format: 'rgba8unorm', width: 4, height: 4, usage: TEX.RENDER | TEX.COPY_SRC });
    const output = driver.allocate(1024, 0x8);
    const work = driver.submitCommands([{ renderPass: { colorAttachments: [{ view: driver.createView(texture), loadOp: 'clear',
      storeOp: 'store', clearValue: [1, 0, 0, 1] }] } },
    { textureCopy: { texture, buffer: output, offset: 0, pitch: 256, width: 4, height: 4, upload: false } }]);
    driver.releaseTexture(texture);
    driver.release(output);
    assert.equal(live(), base + 2, 'the fence retains released attachments and copy targets');
    await work;
    assert.equal(live(), base, 'fence completion destroys released objects');
  } finally { await driver.close(); }
});
