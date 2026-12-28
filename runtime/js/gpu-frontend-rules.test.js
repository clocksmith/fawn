// The rules of the WebGPU API that the shared frontend checks itself: argument conversion, mapping, error scopes, spent
// command buffers, pass and layout validation. Resources are real, so a refusal must also leave them usable.
//   node build-host-library.js && node --test gpu-frontend-rules.test.js
import assert from 'node:assert/strict';
import { GPUBufferUsage as B, GPUMapMode, GPUShaderStage, GPUTextureUsage as T } from './gpu-constants.js';
import { createGPU } from './provider.js';
import { deviceTest, readPixels, readWords, submit, validationError } from './tests/frontend-fixture.js';

const RED = [255, 0, 0, 255], CLEAR = [0, 0, 0, 0];
const COPY = `
@group(0) @binding(3) var<storage, read> source: array<u32>;
@group(0) @binding(7) var<storage, read_write> target_: array<u32>;
@compute @workgroup_size(4) fn main(@builtin(global_invocation_id) id: vec3u) { target_[id.x] = source[id.x]; }`;

const isRefused = async (device, action, message) =>
  assert.notEqual(await validationError(device, action), null, message);

/** The rejection of `mapAsync`, with the validation error that comes with it caught. */
async function mapFailure(device, buffer, ...values) {
  let name = null;
  await validationError(device, () => buffer.mapAsync(...values).catch(error => { name = error.name; }));
  return name;
}

async function openSecondDevice() {
  return (await createGPU().requestAdapter()).requestDevice();
}

// === Buffers ===

deviceTest('mapped ranges do not overlap, stay inside the mapping and detach on unmap', async device => {
  const source = device.createBuffer({ size: 32, usage: B.COPY_SRC | B.COPY_DST });
  const target = device.createBuffer({ size: 32, usage: B.MAP_READ | B.COPY_DST });
  const data = Uint16Array.of(11, 22, 33, 44, 55, 66);
  device.queue.writeBuffer(source, 0, data.subarray(1), 1, 2); // offsets of a typed array count its elements
  data.fill(0); // the bytes were taken at the call
  device.queue.writeBuffer(source, 8, new DataView(Uint8Array.of(4, 7, 8, 9, 6).buffer, 1), 0, 4);
  const first = device.createCommandEncoder(), second = device.createCommandEncoder();
  first.copyBufferToBuffer(source, 0, target, 8, 4);
  second.copyBufferToBuffer(source, 8, target, 16, 4);
  device.queue.submit([first.finish(), second.finish()]);
  await target.mapAsync(GPUMapMode.READ, 8, 16);
  assert.throws(() => target.getMappedRange(), { name: 'OperationError' }, 'the whole buffer is not mapped');
  const range = target.getMappedRange(8, 8);
  assert.deepEqual([...new Uint16Array(range)], [33, 44, 0, 0]);
  assert.throws(() => target.getMappedRange(8, 4), { name: 'OperationError' }, 'overlap');
  assert.deepEqual([...new Uint8Array(target.getMappedRange(16, 4))], [7, 8, 9, 6]);
  target.unmap();
  assert.throws(() => new Uint8Array(range), TypeError);

  await target.mapAsync(GPUMapMode.READ);
  target.getMappedRange(0, 16);
  assert.equal(target.getMappedRange(32, 0).byteLength, 0);
  assert.throws(() => target.getMappedRange(8, 0), { name: 'OperationError' }, 'an empty range inside another one');
});

deviceTest(
  'mapAsync refuses bad ranges and second maps, and a pending map keeps the buffer from the queue',
  async device => {
    const source = device.createBuffer({ size: 16, usage: B.COPY_SRC });
    const target = device.createBuffer({ size: 16, usage: B.MAP_READ | B.COPY_DST });
    assert.equal(await mapFailure(device, target, GPUMapMode.READ, 4), 'OperationError');
    assert.equal(await mapFailure(device, target, GPUMapMode.READ, 0, 2), 'OperationError');
    const pending = target.mapAsync(GPUMapMode.READ);
    assert.equal(await mapFailure(device, target, GPUMapMode.READ), 'OperationError');
    const copy = () => submit(device, encoder => encoder.copyBufferToBuffer(source, 0, target, 0, 4));
    await isRefused(device, copy);
    await isRefused(device, () => device.queue.writeBuffer(target, 0, new ArrayBuffer(4)));
    await pending;
    target.unmap();
    assert.equal(await validationError(device, copy), null);
    const destroyed = target.mapAsync(GPUMapMode.READ);
    target.destroy();
    await assert.rejects(destroyed, { name: 'AbortError' });
    assert.equal(await mapFailure(device, target, GPUMapMode.READ), 'OperationError');
  }
);

deviceTest('unmap wins over the validation error of the map it cancels', async device => {
  const buffer = device.createBuffer({ size: 16, usage: B.COPY_DST });
  assert.notEqual(await validationError(device, async () => {
    const pending = buffer.mapAsync(GPUMapMode.READ);
    assert.equal(buffer.mapState, 'pending');
    buffer.unmap();
    await assert.rejects(pending, { name: 'AbortError' });
  }), null);
  assert.equal(buffer.mapState, 'unmapped');
});

deviceTest('a map that fails settles before a later onSubmittedWorkDone', async device => {
  const buffer = device.createBuffer({ size: 16, usage: B.MAP_READ | B.COPY_DST });
  const order = [];
  const note = (name, promise) => promise.then(() => order.push(`${name} resolved`), () => order.push(`${name} rejected`));
  const cancelled = note('map', buffer.mapAsync(GPUMapMode.READ));
  buffer.unmap();
  await Promise.all([cancelled, note('work', device.queue.onSubmittedWorkDone())]);
  assert.deepEqual(order.splice(0), ['map rejected', 'work resolved'], 'cancelled by unmap()');
  await isRefused(device, () => Promise.all([note('map', buffer.mapAsync(GPUMapMode.WRITE)), note('work', device.queue.onSubmittedWorkDone())]));
  assert.deepEqual(order, ['map rejected', 'work resolved'], 'refused by validation');
});

deviceTest('taking a mapped range away is refused, or unmap reports the lost bytes', async device => {
  const ways = { structuredClone: range => structuredClone(range, { transfer: [range] }), transfer: range => range.transfer() };
  const silent = [];
  for (const [name, take] of Object.entries(ways)) {
    const buffer = device.createBuffer({ size: 16, usage: B.COPY_SRC, mappedAtCreation: true });
    const range = buffer.getMappedRange();
    new Uint32Array(range).fill(7);
    try { take(range); } catch { /* refused, so the bytes must arrive */ }
    const message = await validationError(device, () => buffer.unmap());
    const words = await readWords(device, buffer);
    if (message === null && words.some(word => word !== 7)) silent.push(name);
  }
  assert.deepEqual(silent, [], 'bytes lost without an error');
  // Only unmap() promises that the bytes arrive.
  const dropped = device.createBuffer({ size: 16, usage: B.COPY_SRC, mappedAtCreation: true });
  try { dropped.getMappedRange().transfer(); } catch { /* refused */ }
  assert.equal(await validationError(device, () => dropped.destroy()), null);
});

deviceTest('waits for the queue settle in the order they were asked for, also around destroy()', async () => {
  const device = await openSecondDevice(), order = [];
  const buffer = device.createBuffer({ size: 1 << 24, usage: B.COPY_SRC | B.COPY_DST }), read = device.createBuffer({ size: 4, usage: B.MAP_READ | B.COPY_DST });
  const encoder = device.createCommandEncoder();
  encoder.clearBuffer(buffer);
  device.queue.submit([encoder.finish()]);
  const note = (name, promise) => promise.then(() => order.push(name), () => order.push(`${name} rejected`));
  const settled = [note('map', read.mapAsync(GPUMapMode.READ)), note('first', device.queue.onSubmittedWorkDone())];
  device.destroy();
  settled.push(note('second', device.queue.onSubmittedWorkDone()));
  await Promise.all(settled);
  assert.deepEqual(order, ['map rejected', 'first', 'second']);
});

deviceTest('bad arguments throw at the call and are not validation errors', async device => {
  assert.throws(() => device.createBuffer({ size: 15, usage: B.COPY_SRC, mappedAtCreation: true }), RangeError);
  const label = { toString() { throw new Error('from the label'); } };
  assert.throws(() => device.createBuffer({ size: 4, usage: B.COPY_SRC, label }), /from the label/);
  const buffer = device.createBuffer({ size: 16, usage: B.COPY_DST });
  assert.throws(() => device.queue.writeBuffer(buffer, 0, new Uint16Array(2), 1, 2), { name: 'OperationError' });
  assert.throws(() => device.queue.writeBuffer(buffer, 0, new Uint16Array(2), 0, 1), { name: 'OperationError' });
  assert.throws(() => device.queue.writeBuffer(buffer, 0, new Uint32Array(1), -1), TypeError);
  const empty = device.createBuffer({ size: 0, usage: B.COPY_SRC, mappedAtCreation: true });
  assert.equal(empty.getMappedRange().byteLength, 0);
});

deviceTest('a copy without a size takes the rest of the source', async device => {
  const source = device.createBuffer({ size: 24, usage: B.COPY_SRC | B.COPY_DST });
  const target = device.createBuffer({ size: 24, usage: B.COPY_SRC | B.COPY_DST });
  device.queue.writeBuffer(source, 0, Uint32Array.of(1, 2, 3, 4, 5, 6));
  submit(device, encoder => {
    encoder.copyBufferToBuffer(source, target);
    encoder.copyBufferToBuffer(source, 16, target, 0);
  });
  assert.deepEqual(await readWords(device, target), [5, 6, 3, 4, 5, 6]);
});

// === Command buffers, scopes and a lost device ===

deviceTest('a refused submit spends its command buffers, and a bad argument does not', async device => {
  const finish = () => device.createCommandEncoder().finish();
  const twice = finish(), fresh = finish();
  await isRefused(device, () => device.queue.submit([twice, twice]));
  await isRefused(device, () => device.queue.submit([twice]));
  assert.throws(() => device.queue.submit([fresh, {}]), TypeError);
  assert.equal(await validationError(device, () => device.queue.submit([fresh])), null);
});

deviceTest('scopes nest deeply, take only their own kind, and events stay with their device', async device => {
  const DEPTH = 10_000;
  assert.throws(() => device.pushErrorScope('invalid'), TypeError);
  await assert.rejects(device.popErrorScope(), { name: 'OperationError' });
  device.pushErrorScope('validation');
  for (let i = 0; i < DEPTH; i++) device.pushErrorScope('out-of-memory');
  device.createBuffer({ size: 8, usage: 0 });
  for (let i = 0; i < DEPTH; i++) assert.equal(await device.popErrorScope(), null);
  assert.equal((await device.popErrorScope()).constructor.name, 'GPUValidationError');

  const other = await openSecondDevice();
  try {
    const event = new Promise(resolve => { other.onuncapturederror = resolve; });
    other.createBuffer({ size: 8, usage: 0 }); // this device's test fails if the event arrives here
    const { cancelable, error } = await event;
    assert.deepEqual([cancelable, error.constructor.name], [true, 'GPUValidationError']);
  } finally {
    other.destroy();
  }
});

deviceTest('a lost device keeps its promise, reports nothing and still hands out objects', async device => {
  const order = [];
  await Promise.all([0, 1, 2, 3].map(async i => { await device.queue.onSubmittedWorkDone(); order.push(i); }));
  assert.deepEqual(order, [0, 1, 2, 3]);
  const { lost } = device;
  device.destroy();
  assert.equal(device.lost, lost);
  assert.equal(await device.lost, await lost);
  const error = await validationError(device, async () => {
    const buffer = device.createBuffer({ size: 16, usage: B.MAP_READ | B.COPY_DST });
    const mapped = device.createBuffer({ size: 8, usage: B.COPY_SRC, mappedAtCreation: true });
    assert.deepEqual([buffer.size, mapped.getMappedRange().byteLength], [16, 8]);
    mapped.unmap();
    device.queue.writeBuffer(buffer, 0, Uint32Array.of(1, 2));
    submit(device, encoder => encoder.copyBufferToBuffer(mapped, 0, buffer, 0, 8));
    const refusal = assert.rejects(buffer.mapAsync(GPUMapMode.READ), { name: 'AbortError' });
    assert.equal(buffer.mapState, 'pending'); // the refusal comes after the app's own code
    await refusal;
    assert.equal(buffer.mapState, 'unmapped');
  });
  assert.equal(error, null);
});

deviceTest('debug groups need a label and must balance', async device => {
  const encoder = device.createCommandEncoder();
  assert.throws(() => encoder.pushDebugGroup(), TypeError);
  assert.throws(() => encoder.insertDebugMarker(), TypeError);
  encoder.pushDebugGroup('a');
  encoder.popDebugGroup();
  encoder.popDebugGroup();
  await isRefused(device, () => encoder.finish());
  const open = device.createCommandEncoder();
  open.pushDebugGroup('b');
  await isRefused(device, () => open.finish());
});

// === Textures and render passes ===

const createColor = (device, size = [5, 3]) =>
  device.createTexture({
    size,
    format: 'rgba8unorm',
    usage: T.COPY_SRC | T.COPY_DST | T.TEXTURE_BINDING | T.RENDER_ATTACHMENT,
  });

deviceTest('texture writes and copies take their arguments at the call', async device => {
  const texture = createColor(device), target = createColor(device);
  const data = Uint8Array.from({ length: 19 }, (_, i) => i + 1);
  device.queue.writeTexture({ texture }, data, { offset: 1, bytesPerRow: 10 }, [2, 2]); // neither is a multiple of 4
  data.fill(0);
  const from = { texture, origin: [1, 0] };
  submit(device, encoder => {
    encoder.copyTextureToTexture(from, { texture: target, origin: [0, 1] }, [1, 2]);
    from.origin[0] = 0;
  });
  const pixels = await readPixels(device, texture), copied = await readPixels(device, target);
  assert.deepEqual([pixels(0, 0), pixels(1, 0), pixels(0, 1), pixels(1, 1), pixels(2, 0)],
    [[2, 3, 4, 5], [6, 7, 8, 9], [12, 13, 14, 15], [16, 17, 18, 19], CLEAR]);
  assert.deepEqual(
    [copied(0, 0), copied(0, 1), copied(0, 2), copied(1, 1)],
    [CLEAR, [6, 7, 8, 9], [16, 17, 18, 19], CLEAR]
  );
});

deviceTest('bad texture copies are refused as a whole', async device => {
  const [a, b, c] = [0, 1, 2].map(() => createColor(device)), other = await openSecondDevice();
  const buffer = device.createBuffer({ size: 512, usage: B.COPY_DST | B.COPY_SRC });
  const toBuffer = (source, layout, size) => encoder =>
    encoder.copyTextureToBuffer(source, { buffer, ...layout }, size);
  try {
    assert.throws(() => device.queue.writeTexture({ texture: a }, {}, {}, [1, 1]), TypeError);
    await isRefused(device, () =>
      device.queue.writeTexture({ texture: a, origin: [4, 2] }, new Uint8Array(8), {}, [2, 1])
    );
    const refused = {
      'bytesPerRow': toBuffer({ texture: a }, { bytesPerRow: 5 }, [1, 2]),
      'buffer range': toBuffer({ texture: a }, { bytesPerRow: 256 }, [5, 3]),
      'another device': toBuffer({ texture: createColor(other) }, {}, [1, 1]),
      'the same subresource': encoder =>
        encoder.copyTextureToTexture({ texture: a }, { texture: a, origin: [3, 1] }, [1, 1]),
    };
    for (const [name, record] of Object.entries(refused)) {
      const encoder = device.createCommandEncoder();
      record(encoder);
      await isRefused(device, () => encoder.finish(), name);
    }
  } finally {
    other.destroy();
  }
  device.queue.writeTexture({ texture: a }, Uint8Array.from(RED), {}, [1, 1]);
  const encoder = device.createCommandEncoder();
  encoder.copyTextureToTexture({ texture: a }, { texture: b }, [2, 1]);
  encoder.copyTextureToTexture({ texture: b }, { texture: c }, [1, 2]);
  const commands = encoder.finish();
  c.destroy();
  await isRefused(device, () => device.queue.submit([commands]));
  assert.deepEqual((await readPixels(device, b))(0, 0), CLEAR, 'the copy before the bad one did not run');
});

deviceTest('render passes check their attachments and keep the clear value of the call', async device => {
  const texture = createColor(device), view = texture.createView(), other = await openSecondDevice();
  const color = { view, loadOp: 'clear', storeOp: 'store' };
  const encoder = device.createCommandEncoder();
  for (const change of [{ loadOp: 'invalid' }, { clearValue: [0, 0] }, { clearValue: { r: 0, g: 0, b: 0 } }]) {
    assert.throws(() => encoder.beginRenderPass({ colorAttachments: [{ ...color, ...change }] }), TypeError);
  }
  assert.throws(() => encoder.beginRenderPass({ colorAttachments: [color], depthStencilAttachment: {} }), TypeError);
  try {
    const refused = {
      'one view twice': [color, color],
      'resolve without samples': [{ ...color, resolveTarget: view }],
      'view usage': [{ ...color, view: texture.createView({ usage: T.COPY_SRC }) }],
      'another device': [{ ...color, view: createColor(other).createView() }],
    };
    for (const [name, colorAttachments] of Object.entries(refused)) {
      const bad = device.createCommandEncoder();
      bad.beginRenderPass({ colorAttachments }).end();
      let commands;
      await isRefused(device, () => { commands = bad.finish(); }, name);
      await isRefused(device, () => device.queue.submit([commands]), name);
    }
  } finally {
    other.destroy();
  }
  const nested = device.createCommandEncoder(), open = nested.beginRenderPass({ colorAttachments: [color] });
  await isRefused(
    device,
    () => nested.beginRenderPass({ colorAttachments: [color] }).end(),
    'a pass inside a pass never began'
  );
  open.end();
  await isRefused(device, () => nested.finish(), 'a pass inside a pass');
  const ended = device.createCommandEncoder(), pass = ended.beginRenderPass({ colorAttachments: [color] });
  pass.end();
  await isRefused(device, () => pass.end(), 'end() twice');
  assert.equal(await validationError(device, () => ended.finish()), null, 'the encoder is still good');

  const clearValue = [1, 0, 0, 1];
  const good = encoder.beginRenderPass({ colorAttachments: [{ ...color, clearValue }] });
  clearValue.fill(0);
  good.end();
  device.queue.submit([encoder.finish()]);
  assert.deepEqual((await readPixels(device, texture))(4, 2), RED);
});

// === Compute ===

const pipelineOf = (device, layout = 'auto', code = COPY) =>
  device.createComputePipeline({ layout, compute: { module: device.createShaderModule({ code }) } });

deviceTest('shader modules and pipelines report their errors and stay on their device', async device => {
  const module = device.createShaderModule({ code: COPY }), other = await openSecondDevice();
  try {
    let foreign;
    await isRefused(other, () => { foreign = other.createComputePipeline({ layout: 'auto', compute: { module } }); });
    await isRefused(other, () => foreign.getBindGroupLayout(0));
    assert.equal(
      await validationError(other, () =>
        assert.rejects(other.createComputePipelineAsync({ layout: 'auto', compute: { module } }), {
          name: 'GPUPipelineError',
          reason: 'validation',
        })
      ),
      null
    );
  } finally {
    other.destroy();
  }
  let broken;
  await isRefused(device, () => { broken = device.createShaderModule({ code: '@compute broken' }); });
  assert.equal((await broken.getCompilationInfo()).messages[0].type, 'error');
});

deviceTest('an automatic layout refuses a storage texture format whose feature is off', async device => {
  const store = format => device.createShaderModule({ code: `requires texture_formats_tier1;
    @group(0) @binding(0) var image: texture_storage_2d<${format}, write>;
    @compute @workgroup_size(1) fn main() { textureStore(image, vec2u(), vec4f()); }` });
  const create = format => device.createComputePipeline({ layout: 'auto', compute: { module: store(format) } });
  assert.equal(await validationError(device, () => create('rgba16float')), null);
  for (const format of ['r8unorm', 'rg16float', 'r16unorm', 'rg16snorm', 'rgba16unorm']) {
    await isRefused(device, () => create(format), format);
  }
});

deviceTest('a sampler of depth or integer textures must not filter, which automatic layouts respect', async device => {
  const visibility = GPUShaderStage.COMPUTE;
  for (const [sampleType, type, value] of [
    ['depth', 'texture_depth_2d', 'vec4f(textureSampleLevel(t, s, vec2f(), 0))'],
    ['sint', 'texture_2d<i32>', 'vec4f(textureGather(0, t, s, vec2f()))'],
  ]) {
    const module = device.createShaderModule({ code: `@group(0) @binding(0) var t: ${type}; @group(0) @binding(1) var s: sampler;
      @group(0) @binding(2) var<storage, read_write> o: vec4f; @compute @workgroup_size(1) fn main() { o = ${value}; }` });
    const create = layout => device.createComputePipeline({ layout, compute: { module } });
    const layoutWith = sampler => device.createPipelineLayout({ bindGroupLayouts: [device.createBindGroupLayout({ entries: [
      { binding: 0, visibility, texture: { sampleType } }, { binding: 1, visibility, sampler: { type: sampler } },
      { binding: 2, visibility, buffer: { type: 'storage' } }] })] });
    await isRefused(device, () => create(layoutWith('filtering')), sampleType);
    assert.equal(await validationError(device, () => create(layoutWith('non-filtering'))), null, sampleType);
    assert.equal(await validationError(device, () => create('auto')), null, sampleType);
  }
});

deviceTest('bind groups match their layout entry by entry, in any order', async device => {
  const storage = { binding: 7, visibility: 4, buffer: { type: 'storage', minBindingSize: 8 } };
  const readOnly = { binding: 3, visibility: 4, buffer: { type: 'read-only-storage' } };
  const declared = device.createBindGroupLayout({ entries: [storage, readOnly] });
  const layout = device.createBindGroupLayout({ entries: [readOnly, storage] });
  const pipeline = pipelineOf(device, device.createPipelineLayout({ bindGroupLayouts: [declared] }));
  storage.buffer.minBindingSize = 32; // too late to change either layout
  const source = device.createBuffer({ size: 16, usage: B.STORAGE | B.COPY_DST });
  const target = device.createBuffer({ size: 16, usage: B.STORAGE | B.COPY_SRC });
  const entries = [{ binding: 3, resource: source }, { binding: 7, resource: { buffer: target } }];
  const unaligned = device.createBuffer({ size: 19, usage: B.STORAGE });
  const refused = {
    'missing entry': [entries[1]],
    'duplicate entry': [entries[0], entries[0]],
    'range': [{ binding: 3, resource: { buffer: source, size: 20 } }, entries[1]],
    'unaligned size': [entries[0], { binding: 7, resource: { buffer: unaligned } }],
  };
  for (const [name, bad] of Object.entries(refused)) {
    await isRefused(device, () => device.createBindGroup({ layout, entries: bad }), name);
  }
  await isRefused(device, () => device.createBindGroupLayout({ entries: [readOnly, readOnly] }));
  await isRefused(
    device,
    () => pipelineOf(device, device.createPipelineLayout({ bindGroupLayouts: [] })),
    'the shader needs group 0'
  );

  device.queue.writeBuffer(source, 0, Uint32Array.of(1, 2, 3, 4));
  const group = device.createBindGroup({ layout, entries });
  const dispatch = (encoder, count) => {
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(count);
    return pass;
  };
  const tooMany = device.createCommandEncoder();
  dispatch(tooMany, device.limits.maxComputeWorkgroupsPerDimension + 1).end();
  await isRefused(device, () => tooMany.finish());
  const unfinished = device.createCommandEncoder();
  dispatch(unfinished, 1);
  await isRefused(device, () => unfinished.finish(), 'the pass is still open');
  submit(device, encoder => dispatch(encoder, 1).end());
  assert.deepEqual(await readWords(device, target), [1, 2, 3, 4]);
});

deviceTest('bind group conversion reads buffer members once in order before validating the layout', async device => {
  const layout = device.createBindGroupLayout({
    entries: [{ binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } }],
  });
  const buffer = device.createBuffer({ size: 16, usage: B.STORAGE });
  const calls = [];
  const resource = {
    get buffer() { calls.push('buffer'); return buffer; },
    get offset() { calls.push('offset'); return { valueOf() { calls.push('offset value'); return 0; } }; },
    get size() { calls.push('size'); return 16; },
  };
  const entry = {
    get binding() { calls.push('binding'); return 2; },
    get resource() { calls.push('resource'); return resource; },
  };
  device.createBindGroup({ entries: [entry], get layout() { calls.push('layout'); return layout; } });
  assert.deepEqual(calls, ['binding', 'resource', 'buffer', 'offset', 'offset value', 'size', 'layout']);
  // Argument conversion still fails before validation of the duplicate binding.
  assert.throws(() => device.createBindGroup({
    layout, entries: [entry, { binding: 2, resource: { buffer, size: -1 } }],
  }), /descriptor\.entries\[1\]\.resource\.size/);
});

deviceTest('an invalid group and a group created after loss cannot bind partially checked resources', async device => {
  const buffer = device.createBuffer({ size: 16, usage: B.STORAGE });
  const layout = device.createBindGroupLayout({ entries: [0, 1].map(binding => ({
    binding, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' },
  })) });
  const create = second => device.createBindGroup({ layout, entries: [
    { binding: 0, resource: buffer }, { binding: second, resource: buffer },
  ] });
  const encode = group => {
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass();
    pass.setBindGroup(0, group);
    pass.end();
    return encoder.finish();
  };
  let invalid;
  await isRefused(device, () => { invalid = create(0); });
  await isRefused(device, () => encode(invalid));
  device.destroy();
  await device.lost;
  assert.doesNotThrow(() => encode(create(1)));
});

deviceTest('direct dispatch checks repeated buffers, other groups and indirect arguments independently', async device => {
  const stride = Math.max(16, device.limits.minStorageBufferOffsetAlignment);
  const make = () => device.createBuffer({ size: stride + 16, usage: B.STORAGE | B.INDIRECT });
  const a = make(), b = make();
  const single = pipelineOf(device);
  const split = pipelineOf(device, 'auto', COPY.replace('@group(0) @binding(7)', '@group(1) @binding(7)'));
  function encode(pipeline, source, target, offset = 0, indirect = null) {
    const entries = [
      { binding: 3, resource: { buffer: source, size: 16 } },
      { binding: 7, resource: { buffer: target, offset, size: 16 } },
    ];
    const encoder = device.createCommandEncoder(), pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    const sets = pipeline === single ? [entries] : [[entries[0]], [entries[1]]];
    sets.forEach((bindings, index) => {
      const layout = pipeline.getBindGroupLayout(index);
      pass.setBindGroup(index, device.createBindGroup({ layout, entries: bindings }));
    });
    pass.dispatchWorkgroups(1);
    if (indirect) pass.dispatchWorkgroupsIndirect(indirect, 0);
    pass.end();
    return encoder.finish();
  }
  for (const pipeline of [single, split]) {
    assert.equal(await validationError(device, () => encode(pipeline, a, b)), null);
    assert.match(await validationError(device, () => encode(pipeline, a, a)), /overlap/);
    // Disjoint binding ranges still conflict when one buffer is both read-only and writable.
    assert.match(await validationError(device, () => encode(pipeline, a, a, stride)), /usage scope/);
  }
  assert.match(await validationError(device, () => encode(single, a, b, 0, b)), /usage scope/);
});
