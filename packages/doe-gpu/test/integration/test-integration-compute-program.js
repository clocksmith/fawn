// Physical-device regressions for command ordering, reset, and program lifetime.
import { isCRuntime, nativeTestBackend } from './native-device-test-helper.js';
import assert from 'node:assert/strict';
import { requestAdapter } from '../../src/native.js';
import { prepareComputeProgram, validateComputeProgram } from '../../src/compute-program.js';
import { prepareComputeProgram as prepareBrowserProgram } from '../../src/compute-program-browser.js';
import { globals } from '../../src/vendor/webgpu/webgpu-constants.js';

const { GPUBufferUsage: U, GPUMapMode: M } = globals;
const descriptor = {
  schemaVersion: 1, id: 'reset_probe',
  buffers: [
    { id: 'input', size: 16, type: 'storage', role: 'input' },
    { id: 'output', size: 16, type: 'storage', role: 'output' },
  ],
  shaders: [{ id: 'add', entryPoint: 'main', code: `
    @group(0) @binding(0) var<storage, read> a: array<u32>;
    @group(0) @binding(1) var<storage, read_write> b: array<u32>;
    @compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id: vec3<u32>) {
      b[id.x] = b[id.x] + a[id.x];
    }` }],
  steps: [{ shader: 'add', bindings: [
    { binding: 0, buffer: 'input' }, { binding: 1, buffer: 'output' },
  ], workgroups: [4, 1, 1] }],
  output: 'output',
};

const timed = process.argv.includes('--timestamps');
const adapter = await requestAdapter({ backend: nativeTestBackend() });
const device = await adapter.requestDevice({ requiredFeatures: timed ? ['timestamp-query'] : [] });
const timingOptions = { gpuTiming: timed ? 'timestamp-query' : 'off' };
const createBuffer = device.createBuffer.bind(device);
let abortDuringReadback = null;
device.createBuffer = (declaration) => {
  const buffer = createBuffer(declaration);
  if (declaration.usage & U.MAP_READ) {
    const map = buffer.mapAsync.bind(buffer);
    buffer.mapAsync = async (...args) => {
      await map(...args);
      abortDuringReadback?.abort();
      abortDuringReadback = null;
    };
  }
  return buffer;
};
try {
  const backend = nativeTestBackend();
  const firstDevice = await (await requestAdapter({ backend })).requestDevice();
  const secondDevice = await (await requestAdapter({ backend })).requestDevice();
  const code = descriptor.shaders[0].code;
  const firstShader = firstDevice.createShaderModule({ code });
  const secondShader = secondDevice.createShaderModule({ code });
  const cachedShader = secondDevice.createShaderModule({ code });
  const firstProgram = await prepareComputeProgram(firstDevice, descriptor, { execution: 'webgpu' });
  const secondProgram = await prepareComputeProgram(secondDevice, descriptor, { execution: 'webgpu' });
  try {
    // WebGPU reports it on the device and returns an invalid pipeline.
    secondDevice.pushErrorScope('validation');
    secondDevice.createComputePipeline({ layout: 'auto', compute: { module: firstShader, entryPoint: 'main' } });
    assert.match((await secondDevice.popErrorScope())?.message ?? '', /device/);
    firstDevice.destroy();
    await firstProgram.close();
    // WebGPU lets this resolve after the device is gone; the C runtime refuses it.
    if (isCRuntime()) await assert.rejects(firstShader.getCompilationInfo(), /GPUDevice was destroyed/);
    firstShader.destroy?.();
    const result = await secondProgram.run({ input: new Uint32Array([2, 3, 5, 7]) });
    assert.deepEqual([...new Uint32Array(result.output.buffer)], [2, 3, 5, 7]);
    assert.equal((await secondShader.getCompilationInfo()).messages.length, 0);
    assert.equal((await cachedShader.getCompilationInfo()).messages.length, 0);
  } finally {
    await firstProgram.close();
    await secondProgram.close();
    firstShader.destroy?.();
    secondShader.destroy?.();
    cachedShader.destroy?.();
    firstDevice.destroy();
    secondDevice.destroy();
  }
  console.log('ok: identical shaders on independent devices survive sibling teardown and reject foreign pipelines');
  const orderedArithmetic = {
    schemaVersion: 1, id: 'ordered_arithmetic',
    buffers: [{ id: 'output', size: 8, type: 'storage', role: 'output' }],
    shaders: [{ id: 'ordered', entryPoint: 'main', code: `
      var<private> counter: u32;
      @group(0) @binding(0) var<storage, read_write> output: array<f32>;
      fn a() -> f32 { counter += 1u; return f32(counter); }
      fn b() -> f32 { counter += 2u; return f32(counter); }
      fn c() -> f32 { counter += 3u; return f32(counter); }
      fn d() -> f32 { counter += 4u; return f32(counter); }
      @compute @workgroup_size(1) fn main() {
        output[0] = (a() + b() * c()) + d();
        output[1] = f32(counter);
      }` }],
    steps: [{ shader: 'ordered', bindings: [{ binding: 0, buffer: 'output' }], workgroups: [1, 1, 1] }],
    output: 'output',
  };
  for (const execution of ['webgpu', 'native-recorded', ...(process.platform === 'linux' ? ['gpu-recorded'] : [])]) {
    const program = await prepareComputeProgram(device, orderedArithmetic, { execution });
    try {
      const result = await program.run();
      assert.deepEqual([...new Float32Array(result.output.buffer)], [29, 10]);
    } finally { await program.close(); }
  }
  console.log('ok: arithmetic transformation preserves dynamic operand order and evaluates each call once');
  const dotWidth = 256;
  const dotRows = 4;
  const dotInputs = Float32Array.from({ length: dotWidth * (dotRows + 1) },
    (_, i) => ((i * 37) % 127 - 63) / 32);
  const dotExpected = Array.from({ length: dotRows }, (_, row) => {
    let sum = 0;
    for (let i = 0; i < dotWidth; i++) sum += dotInputs[i] * dotInputs[dotWidth * (row + 1) + i];
    return sum;
  });
  const dotSearch = {
    schemaVersion: 1, id: 'paired_dot_search',
    buffers: [
      { id: 'input', size: dotInputs.byteLength, type: 'storage', role: 'input' },
      { id: 'output', size: dotRows * Float32Array.BYTES_PER_ELEMENT, type: 'storage', role: 'output' },
    ],
    shaders: [{ id: 'search', entryPoint: 'main', code: `
      @group(0) @binding(0) var<storage, read> data: array<vec4<f32>>;
      @group(0) @binding(1) var<storage, read_write> output: array<f32>;
      @compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id: vec3<u32>) {
        let base = (id.x + 1u) * ${dotWidth / 4}u;
        var sum = 0.0;
        for (var i = 0u; i < ${dotWidth / 4}u; i += 2u) {
          sum = sum + dot(data[i], data[base+i]) + dot(data[i+1u], data[base+i+1u]);
        }
        output[id.x] = sum;
      }` }],
    steps: [{ shader: 'search', bindings: [
      { binding: 0, buffer: 'input' }, { binding: 1, buffer: 'output' },
    ], workgroups: [dotRows, 1, 1] }],
    output: 'output',
  };
  for (const execution of ['webgpu', 'native-recorded', ...(process.platform === 'linux' ? ['gpu-recorded'] : [])]) {
    const program = await prepareComputeProgram(device, dotSearch, { execution });
    try {
      const result = await program.run({ input: dotInputs });
      assert.deepEqual([...new Float32Array(result.output.buffer)], dotExpected);
    } finally { await program.close(); }
  }
  console.log('ok: paired dot-product search matches independent exact sums across execution modes');
  const multiStepProgram = {
    schemaVersion: 1, id: 'multi_step_pipeline',
    buffers: [
      { id: 'input', size: 16, type: 'storage', role: 'input' },
      { id: 'scratch', size: 16, type: 'storage', role: 'scratch' },
      { id: 'output', size: 16, type: 'storage', role: 'output' },
    ],
    shaders: [
      { id: 'add_const', entryPoint: 'main', code: `
        @group(0) @binding(0) var<storage, read> input: array<u32>;
        @group(0) @binding(1) var<storage, read_write> scratch: array<u32>;
        @compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id: vec3<u32>) {
          scratch[id.x] = input[id.x] + 10u;
        }` },
      { id: 'mul_const', entryPoint: 'main', code: `
        @group(0) @binding(0) var<storage, read> scratch: array<u32>;
        @group(0) @binding(1) var<storage, read_write> output: array<u32>;
        @compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id: vec3<u32>) {
          output[id.x] = scratch[id.x] * 3u;
        }` },
    ],
    steps: [
      { shader: 'add_const', bindings: [{ binding: 0, buffer: 'input' }, { binding: 1, buffer: 'scratch' }], workgroups: [4, 1, 1] },
      { shader: 'mul_const', bindings: [{ binding: 0, buffer: 'scratch' }, { binding: 1, buffer: 'output' }], workgroups: [4, 1, 1] },
    ],
    output: 'output',
  };
  for (const execution of ['webgpu', 'native-recorded', ...(process.platform === 'linux' ? ['gpu-recorded'] : [])]) {
    const program = await prepareComputeProgram(device, multiStepProgram, { execution });
    try {
      const firstResult = await program.run({ input: new Uint32Array([1, 2, 3, 4]) });
      assert.deepEqual([...new Uint32Array(firstResult.output.buffer)], [33, 36, 39, 42]);
      assert.equal(firstResult.receipt.dispatchCount, 2);
      assert.equal(firstResult.receipt.clearedBytes, 32);
      const secondResult = await program.run({ input: new Uint32Array([5, 6, 7, 8]) });
      assert.deepEqual([...new Uint32Array(secondResult.output.buffer)], [45, 48, 51, 54]);
      assert.equal(secondResult.receipt.dispatchCount, 2);
    } finally { await program.close(); }
  }
  console.log('ok: multi-step compute pipeline with scratch buffers passes across execution modes');
  // The wording is the compiler's own (WebGPU leaves it open), so the position shows that the cause is right.
  for (const [code, culprit] of [
    ['// source line one\nnot valid WGSL', 'not'],
    ['@compute @workgroup_size(1) fn main() {\n let value: u32 = missing_value;\n}', 'missing_value'],
    ['@vertex fn main() -> @builtin(position) vec4f {\n return missing_value;\n}', 'missing_value'],
  ]) {
    const bad = device.createShaderModule({ code });
    const info = await bad.getCompilationInfo();
    const diagnostic = info.messages.find((message) => message.type === 'error');
    assert(diagnostic?.message.length > 0, 'an error is reported');
    assert.equal(diagnostic.lineNum, 2);
    assert.equal(diagnostic.linePos, code.split('\n')[1].indexOf(culprit) + 1, `the error points at ${culprit}`);
    const good = device.createShaderModule({ code: '@compute @workgroup_size(1) fn main() {}' });
    assert.deepEqual((await bad.getCompilationInfo()).messages, info.messages);
    assert.equal((await good.getCompilationInfo()).messages.length, 0);
    bad.destroy?.();
    good.destroy?.();
  }
  console.log('ok: compute/graphics compiler cause and source locations survive subsequent compilations');
  // Encoding a clear must not alter a buffer before submission. Copy/clear/copy
  // in one submission must observe both sides of the clear, including its range.
  const buffer = device.createBuffer({ size: 16, usage: U.COPY_SRC | U.COPY_DST });
  const readback = device.createBuffer({ size: 32, usage: U.MAP_READ | U.COPY_DST });
  device.queue.writeBuffer(buffer, 0, new Uint32Array([1, 2, 3, 4]));
  const encoder = device.createCommandEncoder();
  encoder.copyBufferToBuffer(buffer, 0, readback, 0, 16);
  encoder.clearBuffer(buffer, 4, 8);
  encoder.copyBufferToBuffer(buffer, 0, readback, 16, 16);
  device.queue.writeBuffer(buffer, 0, new Uint32Array([5, 6, 7, 8]));
  device.queue.submit([encoder.finish()]);
  await device.queue.onSubmittedWorkDone();
  await readback.mapAsync(M.READ);
  assert.deepEqual([...new Uint32Array(readback.getMappedRange())], [5, 6, 7, 8, 5, 0, 0, 8]);
  readback.unmap();
  buffer.destroy();
  readback.destroy();
  console.log('ok: clear executes at submission in copy/clear/copy order');

  const pending = device.createBuffer({ size: 16, usage: U.COPY_DST | U.MAP_READ });
  const pendingEncoder = device.createCommandEncoder();
  pendingEncoder.clearBuffer(pending);
  const pendingCommands = pendingEncoder.finish();
  device.queue.writeBuffer(pending, 0, new Uint32Array([9, 9, 9, 9]));
  device.queue.submit([pendingCommands]);
  await device.queue.onSubmittedWorkDone();
  await pending.mapAsync(M.READ);
  assert.deepEqual([...new Uint32Array(pending.getMappedRange())], [0, 0, 0, 0]);
  pending.unmap();
  device.queue.writeBuffer(pending, 0, new Uint32Array([3]));
  await pending.mapAsync(M.READ);
  assert.deepEqual([...new Uint32Array(pending.getMappedRange())], [3, 0, 0, 0]);
  pending.unmap();
  pending.destroy();
  console.log('ok: submission invalidates later uploads; partial writes cannot validate stale bytes');

  const separateInput = device.createBuffer({ size: 4, usage: U.STORAGE | U.COPY_DST });
  const separateOutput = device.createBuffer({ size: 4, usage: U.STORAGE | U.COPY_SRC });
  const separateReadback = device.createBuffer({ size: 4, usage: U.COPY_DST | U.MAP_READ });
  const iterations = 65000; // llvmpipe, the software Vulkan driver, ends a loop after 65,535 rounds.
  const separateShader = device.createShaderModule({ code: `
    @group(0) @binding(0) var<storage, read> input: array<u32>;
    @group(0) @binding(1) var<storage, read_write> output: array<u32>;
    @compute @workgroup_size(1) fn main() {
      var value = input[0];
      for (var i = 0u; i < ${iterations}u; i++) { value = (value * 1664525u + 1013904223u) ^ i; }
      output[0] = value;
    }` });
  const separatePipeline = device.createComputePipeline({ layout: 'auto', compute: { module: separateShader, entryPoint: 'main' } });
  const separateBindings = device.createBindGroup({ layout: separatePipeline.getBindGroupLayout(0), entries: [
    { binding: 0, resource: { buffer: separateInput } }, { binding: 1, resource: { buffer: separateOutput } },
  ] });
  device.queue.writeBuffer(separateInput, 0, new Uint32Array([7]));
  const computeEncoder = device.createCommandEncoder();
  const separatePass = computeEncoder.beginComputePass();
  separatePass.setPipeline(separatePipeline);
  separatePass.setBindGroup(0, separateBindings);
  separatePass.dispatchWorkgroups(1);
  separatePass.end();
  device.queue.submit([computeEncoder.finish()]);
  const copyEncoder = device.createCommandEncoder();
  copyEncoder.copyBufferToBuffer(separateOutput, 0, separateReadback, 0, 4);
  device.queue.submit([copyEncoder.finish()]);
  await separateReadback.mapAsync(M.READ);
  let expectedSeparate = 7;
  for (let i = 0; i < iterations; i += 1) expectedSeparate = ((Math.imul(expectedSeparate, 1664525) + 1013904223) ^ i) >>> 0;
  assert.equal(new Uint32Array(separateReadback.getMappedRange())[0], expectedSeparate);
  separateReadback.unmap();
  separateInput.destroy();
  separateOutput.destroy();
  separateReadback.destroy();
  console.log('ok: separate copy submission waits for its preceding GPU producer');

  const modes = ['native-recorded', 'webgpu'];
  if (process.platform === 'linux') modes.push('gpu-recorded');
  for (const execution of modes) {
    const source = structuredClone(descriptor);
    const program = await prepareComputeProgram(device, source, { execution, ...timingOptions });
    source.steps[0].workgroups[0] = 1;
    source.shaders[0].code = 'invalid';
    assert.equal(program.descriptor.steps[0].workgroups[0], 4);
    assert.throws(() => program.run({ input: new Uint32Array([1]) }), { code: 'DOE_PROGRAM_INPUT' });
    assert.throws(() => program.run({ input: new Uint32Array(4), extra: new Uint32Array(4) }), { code: 'DOE_PROGRAM_INPUT' });
    for (const words of [[7, 9, 11, 13], [1, 2, 3, 4], [0, 0, 0, 0]]) {
      const input = new Uint32Array(words);
      const pending = program.run({ input });
      input.fill(99);
      assert.throws(() => program.run({ input }), { code: 'DOE_PROGRAM_BUSY' });
      const result = await pending;
      assert.deepEqual([...new Uint32Array(result.output.buffer)], words);
      assert.equal(result.receipt.dispatchCount, 1);
      assert.equal(result.receipt.completionMode, 'queue-and-map');
      if (timed) {
        assert.equal(result.receipt.schemaVersion, 5);
        assert.equal(result.receipt.gpuTiming.source, 'webgpu-nanoseconds');
        assert.equal(result.receipt.gpuTiming.periodNs, 1);
        assert.equal(result.receipt.gpuTiming.validBits, 64);
        assert(result.receipt.gpuTiming.elapsedNs > 0);
        assert(BigInt(result.receipt.gpuTiming.endTicks) > BigInt(result.receipt.gpuTiming.beginTicks));
      } else assert.equal(result.receipt.gpuTiming, null);
    }
    const abort = new AbortController();
    abort.abort();
    await assert.rejects(program.run({ input: new Uint32Array(4) }, { signal: abort.signal }), { code: 'DOE_PROGRAM_CANCELLED' });
    const during = new AbortController();
    const cancelled = program.run({ input: new Uint32Array([9, 9, 9, 9]) }, { signal: during.signal });
    during.abort();
    await assert.rejects(cancelled, { code: 'DOE_PROGRAM_CANCELLED' });
    abortDuringReadback = new AbortController();
    await assert.rejects(program.run({ input: new Uint32Array([9, 9, 9, 9]) },
      { signal: abortDuringReadback.signal }), { code: 'DOE_PROGRAM_CANCELLED' });
    const recovered = await program.run({ input: new Uint32Array([2, 3, 4, 5]) });
    assert.deepEqual([...new Uint32Array(recovered.output.buffer)], [2, 3, 4, 5]);
    assert.equal(await program.update(descriptor), program);
    const smaller = structuredClone(descriptor);
    smaller.buffers.forEach((declaration) => { declaration.size = 8; });
    smaller.steps[0].workgroups[0] = 2;
    const replacement = await program.update(smaller);
    assert.equal(program.state, 'closed');
    assert(replacement.preparation.reusedResources > 0);
    const changedOutput = await replacement.run({ input: new Uint32Array([19, 23]) });
    assert.equal(changedOutput.receipt.gpuTiming !== null, timed);
    assert.deepEqual([...new Uint32Array(changedOutput.output.buffer)], [19, 23]);
    const changedSource = structuredClone(smaller);
    changedSource.shaders[0].code = changedSource.shaders[0].code.replace('b[id.x] + a[id.x]', 'a[id.x] * 2u');
    const doubled = await replacement.update(changedSource);
    assert(doubled.preparation.reusedResources > 0);
    const invalidSource = structuredClone(changedSource);
    invalidSource.shaders[0].code = 'not valid WGSL';
    await assert.rejects(doubled.update(invalidSource));
    assert.equal(doubled.state, 'ready');
    const doubledOutput = await doubled.run({ input: new Uint32Array([19, 23]) });
    assert.deepEqual([...new Uint32Array(doubledOutput.output.buffer)], [38, 46]);
    await doubled.close();
    await replacement.close();
    await program.close();
    await program.close();
    assert.throws(() => program.run({ input: new Uint32Array(4) }), { code: 'DOE_PROGRAM_INVALIDATED' });
    console.log(`ok: ${execution} snapshots, reset, cancellation, shape/source update, reuse, rollback, close`);
  }
  if (process.platform === 'linux') {
    const first = await prepareComputeProgram(device, descriptor, { execution: 'gpu-recorded' });
    const otherDescriptor = structuredClone(descriptor);
    otherDescriptor.shaders[0].code = otherDescriptor.shaders[0].code.replace('b[id.x] + a[id.x]', 'a[id.x] * 3u');
    const second = await prepareComputeProgram(device, otherDescriptor, { execution: 'gpu-recorded' });
    const ordinary = await prepareComputeProgram(device, descriptor, { execution: 'webgpu' });
    for (const program of [first, ordinary, second, first, second]) {
      const result = await program.run({ input: new Uint32Array([2, 3, 4, 5]) });
      assert.deepEqual([...new Uint32Array(result.output.buffer)], program === second ? [6, 9, 12, 15] : [2, 3, 4, 5]);
    }
    await first.close();
    const remaining = await second.run({ input: new Uint32Array([4, 5, 6, 7]) });
    assert.deepEqual([...new Uint32Array(remaining.output.buffer)], [12, 15, 18, 21]);
    await second.close();
    await ordinary.close();
    console.log('ok: GPU recordings survive interleaved programs, ordinary cache changes, and independent close');
  }
  if (timed && process.platform === 'linux') {
    const createQuery = device.createQuerySet.bind(device);
    let retainedQuery;
    device.createQuerySet = (...args) => { retainedQuery = createQuery(...args); return retainedQuery; };
    const program = await prepareComputeProgram(device, descriptor,
      { execution: 'gpu-recorded', ...timingOptions });
    device.createQuerySet = createQuery;
    retainedQuery.destroy();
    await assert.rejects(program.run({ input: new Uint32Array([1, 2, 3, 4]) }), /DOE_PROGRAM_INVALIDATED/);
    await program.close();
    console.log('ok: destroyed timestamp query invalidates GPU recording before submission');
  }
  for (const execution of modes) {
    const strict = structuredClone(descriptor);
    strict.schemaVersion = 3;
    strict.buffers.forEach((buffer) => {
      buffer.lifetime = 'program';
      buffer.stateFormat = `${buffer.id}-u32-v1`;
    });
    const original = await prepareComputeProgram(device, strict, { execution, ...timingOptions });
    const values = new Uint32Array([1, 2, 3, 4]);
    await original.run({ input: values });
    const interpretation = structuredClone(strict);
    interpretation.buffers[1].stateFormat = 'output-u32-v2';
    const initialAssessment = original.assessUpdate(interpretation);
    assert.deepEqual(initialAssessment.retained.map((buffer) => buffer.id), ['input']);
    assert.deepEqual(initialAssessment.replaced.map(({ before }) => before.id), ['output']);
    assert.throws(() => original.update(interpretation), { code: 'DOE_PROGRAM_RESET_REQUIRED' });
    assert.equal(original.state, 'ready');
    assert.deepEqual([...new Uint32Array((await original.run()).output.buffer)], [2, 4, 6, 8]);
    assert.throws(() => original.update(interpretation, { assessment: initialAssessment, reset: 'approve' }),
      { code: 'DOE_PROGRAM_STALE_ASSESSMENT' });
    const broken = structuredClone(interpretation);
    broken.shaders[0].code = 'not WGSL';
    const brokenAssessment = original.assessUpdate(broken);
    await assert.rejects(original.update(broken, { assessment: brokenAssessment, reset: 'approve' }));
    assert.equal(original.state, 'ready');
    assert.deepEqual([...new Uint32Array((await original.run()).output.buffer)], [3, 6, 9, 12]);
    const approved = original.assessUpdate(interpretation);
    assert.throws(() => original.update(interpretation, { assessment: { ...approved }, reset: 'approve' }),
      { code: 'DOE_PROGRAM_STALE_ASSESSMENT' });
    assert.throws(() => original.update(strict, { assessment: approved, reset: 'approve' }),
      { code: 'DOE_PROGRAM_STALE_ASSESSMENT' });
    const reset = await original.update(interpretation, { assessment: approved, reset: 'approve' });
    assert.equal(original.state, 'closed');
    assert.deepEqual([...new Uint32Array((await reset.run()).output.buffer)], [1, 2, 3, 4]);
    const edit = structuredClone(interpretation);
    edit.shaders[0].code = edit.shaders[0].code.replace('b[id.x] + a[id.x]', 'b[id.x] + a[id.x] * 2u');
    assert.equal(reset.assessUpdate(edit).requiresReset, false);
    const continued = await reset.update(edit);
    assert.deepEqual([...new Uint32Array((await continued.run()).output.buffer)], [3, 6, 9, 12]);
    const smaller = structuredClone(edit);
    smaller.buffers.forEach((buffer) => { buffer.size = 8; });
    smaller.steps[0].workgroups[0] = 2;
    const resize = continued.assessUpdate(smaller);
    assert.equal(resize.replaced.length, 2);
    const legacy = structuredClone(smaller);
    legacy.schemaVersion = 2;
    legacy.buffers.forEach((buffer) => { delete buffer.stateFormat; });
    assert.throws(() => continued.update(legacy), { code: 'DOE_PROGRAM_RESET_REQUIRED' });
    const resized = await continued.update(smaller, { assessment: resize, reset: 'approve' });
    assert.throws(() => resized.run(), { code: 'DOE_PROGRAM_INPUT' });
    assert.deepEqual([...new Uint32Array((await resized.run({ input: new Uint32Array([5, 7]) })).output.buffer)], [10, 14]);
    await resized.close();
    await continued.close();
    await reset.close();
    await original.close();
    console.log(`ok: ${execution} strict update approval, state-format reset, stale approval and preparation rollback`);
  }
  for (const execution of modes) {
    const resident = structuredClone(descriptor);
    resident.schemaVersion = 2;
    resident.buffers.forEach((buffer) => { buffer.lifetime = 'program'; });
    const program = await prepareComputeProgram(device, resident, { execution, ...timingOptions });
    assert.throws(() => program.output(), { code: 'DOE_PROGRAM_INPUT' });
    assert.throws(() => program.run(), { code: 'DOE_PROGRAM_INPUT' });
    const before = new AbortController();
    before.abort();
    await assert.rejects(program.run({ input: new Uint32Array([1, 2, 3, 4]) },
      { signal: before.signal }), { code: 'DOE_PROGRAM_CANCELLED' });
    assert.equal(program.state, 'ready');
    assert.throws(() => program.run(), { code: 'DOE_PROGRAM_INPUT' });
    const first = await program.run({ input: new Uint32Array([1, 2, 3, 4]) });
    assert.deepEqual([...new Uint32Array(first.output.buffer)], [1, 2, 3, 4]);
    assert.equal(first.receipt.uploadedBytes, 16);
    assert.equal(first.receipt.clearedBytes, 0);
    assert.deepEqual(first.receipt.residentStateBefore.output, { kind: 'zero' });
    const oldOutput = program.output();
    const second = await program.run();
    assert.deepEqual([...new Uint32Array(second.output.buffer)], [2, 4, 6, 8]);
    assert.equal(second.receipt.uploadedBytes, 0);
    assert.equal(second.receipt.inputHashes.input, null);
    assert.equal(second.receipt.inputOrigins.input.kind, 'program-state');
    assert.equal(second.receipt.inputOrigins.input.generation, first.receipt.outputGeneration);
    assert.equal(second.receipt.residentStateBefore.output.programInstance, first.receipt.programInstance);

    const consumerDescriptor = structuredClone(resident);
    consumerDescriptor.buffers[1].lifetime = 'invocation';
    const consumer = await prepareComputeProgram(device, consumerDescriptor, { execution });
    assert.throws(() => consumer.run({ input: oldOutput }), { code: 'DOE_PROGRAM_INPUT' });
    assert.throws(() => consumer.run({ input: { ...program.output() } }), { code: 'DOE_PROGRAM_INPUT' });
    const pending = consumer.run({ input: program.output() });
    assert.throws(() => program.run(), { code: 'DOE_PROGRAM_BUSY' });
    assert.throws(() => program.update(resident), { code: 'DOE_PROGRAM_BUSY' });
    const copied = await pending;
    assert.deepEqual([...new Uint32Array(copied.output.buffer)], [2, 4, 6, 8]);
    assert.equal(copied.receipt.uploadedBytes, 0);
    assert.equal(copied.receipt.copiedInputBytes, 16);
    assert.equal(copied.receipt.inputHashes.input, null);
    assert.equal(copied.receipt.inputOrigins.input.kind, 'program-output');
    assert.equal(copied.receipt.inputOrigins.input.programInstance, second.receipt.programInstance);
    assert.equal(copied.receipt.submissionCount, execution === 'webgpu' ? 1 : 2);
    const reusedCopy = await consumer.run();
    assert.deepEqual([...new Uint32Array(reusedCopy.output.buffer)], [2, 4, 6, 8]);
    assert.equal(reusedCopy.receipt.copiedInputBytes, 0);
    await consumer.close();

    const changed = structuredClone(resident);
    changed.shaders[0].code = changed.shaders[0].code.replace('b[id.x] + a[id.x]', 'b[id.x] + a[id.x] * 2u');
    const updated = await program.update(changed);
    assert.equal(program.state, 'closed');
    const continued = await updated.run();
    assert.deepEqual([...new Uint32Array(continued.output.buffer)], [4, 8, 12, 16]);
    assert.equal(continued.receipt.uploadedBytes, 0);
    const broken = structuredClone(changed);
    broken.shaders[0].code = 'not WGSL';
    await assert.rejects(updated.update(broken));
    assert.equal(updated.state, 'ready');
    const rollback = await updated.run();
    assert.deepEqual([...new Uint32Array(rollback.output.buffer)], [6, 12, 18, 24]);
    const smaller = structuredClone(changed);
    smaller.buffers.forEach((buffer) => { buffer.size = 8; });
    smaller.steps[0].workgroups[0] = 2;
    const resized = await updated.update(smaller);
    assert.throws(() => resized.run(), { code: 'DOE_PROGRAM_INPUT' });
    const reset = await resized.run({ input: new Uint32Array([5, 7]) });
    assert.deepEqual([...new Uint32Array(reset.output.buffer)], [10, 14]);
    const cancelled = new AbortController();
    const inFlight = resized.run({}, { signal: cancelled.signal });
    cancelled.abort();
    await assert.rejects(inFlight, { code: 'DOE_PROGRAM_CANCELLED' });
    assert.equal(resized.state, 'invalid');
    assert.throws(() => resized.output(), { code: 'DOE_PROGRAM_INVALIDATED' });
    await resized.close();
    await updated.close();
    await program.close();

    const mutating = structuredClone(resident);
    mutating.shaders[0].code = mutating.shaders[0].code
      .replace('var<storage, read> a', 'var<storage, read_write> a')
      .replace('b[id.x] = b[id.x] + a[id.x];', 'b[id.x] = a[id.x]; a[id.x] += 1u;');
    const mutableInput = await prepareComputeProgram(device, mutating, { execution });
    await mutableInput.run({ input: new Uint32Array([1, 2, 3, 4]) });
    const mutated = await mutableInput.run();
    assert.deepEqual([...new Uint32Array(mutated.output.buffer)], [2, 3, 4, 5]);
    assert.equal(mutated.receipt.inputHashes.input, null);
    await mutableInput.close();

    const producer = await prepareComputeProgram(device, resident, { execution, readback: 'none' });
    const downstream = await prepareComputeProgram(device, descriptor, { execution });
    const generated = await producer.run({ input: new Uint32Array([7, 11, 13, 17]) });
    assert.equal(generated.output, null);
    assert.equal(generated.receipt.outputHash, null);
    assert.equal(generated.receipt.readbackPath, 'none');
    assert.equal(generated.receipt.completionMode, 'queue-only');
    assert.equal(generated.receipt.readbackBytes, 0);
    assert.equal(generated.receipt.allocatedBufferBytes, 32);
    const leased = downstream.run({ input: producer.output() });
    await producer.close();
    assert.deepEqual([...new Uint32Array((await leased).output.buffer)], [7, 11, 13, 17]);
    await downstream.close();
    if (timed) {
      const timedProducer = await prepareComputeProgram(device, resident,
        { execution, readback: 'none', ...timingOptions });
      const measured = await timedProducer.run({ input: new Uint32Array([1, 2, 3, 4]) });
      assert.equal(measured.output, null);
      assert.equal(measured.receipt.outputHash, null);
      assert.equal(measured.receipt.readbackBytes, 16);
      assert(measured.receipt.gpuTiming.elapsedNs > 0);
      await timedProducer.close();
    }
    console.log(`ok: ${execution} resident inputs/state, GPU output leases, stale references, cancellation and transactional update`);
  }
  const managed = await prepareBrowserProgram(device, descriptor);
  const managedInput = new Uint32Array([1, 2, 3, 4]);
  const pendingRun = managed.run({ input: managedInput });
  managedInput.fill(0);
  assert.throws(() => managed.update(descriptor), { code: 'DOE_PROGRAM_BUSY' });
  const managedResult = await pendingRun;
  assert.deepEqual([...new Uint32Array(managedResult.output.buffer)], [1, 2, 3, 4]);
  assert.equal(managedResult.receipt.programHash, validateComputeProgram(descriptor).programHash);
  const managedEdit = { ...descriptor, id: 'browser_session_update' };
  const managedAssessment = await managed.assessUpdate(managedEdit);
  assert.equal(managedAssessment.nextProgramHash, validateComputeProgram(managedEdit).programHash);
  const pendingUpdate = managed.update(managedEdit, { assessment: managedAssessment });
  assert.equal(managed.state, 'updating');
  assert.throws(() => managed.run({ input: managedInput }), { code: 'DOE_PROGRAM_INVALIDATED' });
  const managedReplacement = await pendingUpdate;
  assert.equal(managed.state, 'closed');
  assert(managedReplacement.preparation.reusedResources > 0);
  await managedReplacement.close();
  console.log('ok: browser session snapshots inputs and reserves asynchronous updates');

  // A closed program hands its bind groups back at once, on either runtime, though WebGPU gives them no destroy().
  for (const execution of modes) {
    const groups = [];
    const createBindGroup = device.createBindGroup;
    device.createBindGroup = function record(options) {
      const group = createBindGroup.call(this, options);
      groups.push(group);
      return group;
    };
    let program;
    try {
      program = await prepareComputeProgram(device, descriptor, { execution, ...timingOptions });
    } finally { device.createBindGroup = createBindGroup; }
    await program.run({ input: new Uint32Array([1, 2, 3, 4]) });
    await program.close();
    assert(groups.length > 0);
    for (const group of groups) {
      device.pushErrorScope('validation');
      let refused = false;
      try {
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginComputePass();
        pass.setBindGroup(0, group);
        pass.end();
        encoder.finish();
      } catch { refused = true; }
      assert(await device.popErrorScope() || refused, `${execution}: a closed program's bind group is still usable`);
    }
  }
  console.log('ok: a closed program releases its bind groups at once');

  const lost = [];
  for (const execution of modes) lost.push(await prepareComputeProgram(device, descriptor, { execution }));
  device.destroy();
  for (const program of lost) {
    assert.throws(() => program.run({ input: new Uint32Array(4) }), { code: 'DOE_PROGRAM_INVALIDATED' });
    await program.close();
  }
  console.log('ok: destroyed device invalidates prepared program');
  for (const execution of modes) {
    const ownedAdapter = await requestAdapter({ backend: nativeTestBackend() });
    const ownedDevice = await ownedAdapter.requestDevice({ requiredFeatures: timed ? ['timestamp-query'] : [] });
    const program = await prepareComputeProgram(ownedDevice, descriptor, { execution, ...timingOptions });
    await program.run({ input: new Uint32Array([1, 2, 3, 4]) });
    ownedDevice.destroy();
    assert.throws(() => program.run({ input: new Uint32Array(4) }), { code: 'DOE_PROGRAM_INVALIDATED' });
    await program.close();
    await program.close();
    ownedDevice.destroy();
    ownedAdapter.destroy?.();
  }
  console.log('ok: each recording mode releases live resources safely after its owning device is destroyed');
} finally {
  device.destroy();
}
