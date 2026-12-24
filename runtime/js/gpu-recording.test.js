// Commands compiled once and run many times. Every expected value is exact.
//   node build-host-library.js && node --test gpu-recording.test.js
import assert from 'node:assert/strict';
import { GPUBufferUsage as B, GPUMapMode, GPUTextureUsage as T } from './gpu-constants.js';
import { canRecordCommands, isInvalid, recordCommands } from './provider.js';
import { deviceTest, readWords, skipReasonOf, submit, validationError } from './tests/frontend-fixture.js';

const COUNT = 64, BYTES = COUNT * 4, RUNS = 50;
const ADD = `
struct Step { amount: u32 }
@group(0) @binding(0) var<storage, read_write> data: array<u32>;
@group(0) @binding(1) var<uniform> step: Step;
@compute @workgroup_size(8) fn main(@builtin(global_invocation_id) id: vec3u) { data[id.x] += step.amount; }`;
const all = value => Array(COUNT).fill(value);

/** `data[i] += step`, twice per run, and a copy of the result. */
function counter(device, { mappable = false } = {}) {
  const pipeline = device.createComputePipeline({
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: ADD }) },
  });
  const data = device.createBuffer({ size: BYTES, usage: B.STORAGE | B.COPY_SRC | B.COPY_DST });
  const step = device.createBuffer({ size: 4, usage: B.UNIFORM | B.COPY_DST });
  const copy = device.createBuffer({
    size: BYTES,
    usage: mappable ? B.MAP_READ | B.COPY_DST : B.COPY_SRC | B.COPY_DST,
  });
  const group = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: [
      { binding: 0, resource: { buffer: data } },
      { binding: 1, resource: { buffer: step } },
    ],
  });
  const encode = (descriptor = {}) => {
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginComputePass(descriptor);
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(COUNT / 8);
    pass.dispatchWorkgroups(COUNT / 8); // depends on the first
    pass.end();
    encoder.copyBufferToBuffer(data, 0, copy, 0, BYTES);
    return encoder;
  };
  return { copy, data, encode, step };
}

const unless = await skipReasonOf((_, { queue }) => !canRecordCommands(queue) && 'this driver cannot record commands');
const recordingTest = (name, body, descriptor) => deviceTest(name, body, descriptor, { unless });

recordingTest('a recording runs many times in queue order, between other work and without waiting', async device => {
  const { copy, data, encode, step } = counter(device);
  const commands = encode().finish();
  const recording = recordCommands(device.queue, [commands]);
  assert.equal(isInvalid(commands), false);
  assert.match(await validationError(device, () => device.queue.submit([commands])), /already submitted/);
  let expected = 0;
  for (let run = 1; run <= RUNS; run++) {
    device.queue.writeBuffer(step, 0, Uint32Array.of(run)); // each run must see its own value
    assert.equal(recording.submit(), true);
    expected += run * 2;
  }
  assert.deepEqual(await readWords(device, copy), all(expected));
  submit(device, encoder => encoder.clearBuffer(data));
  recording.submit();
  recording.submit();
  assert.deepEqual(await readWords(device, data), all(RUNS * 4), 'work before and after a run is ordered with it');
  recording.release();
  recording.release();
  assert.throws(() => recording.submit(), { name: 'OperationError' });
});

recordingTest('new buffers are cleared once, not on each run', async device => {
  const { data, encode, step } = counter(device);
  const recording = recordCommands(device.queue, [encode().finish()]); // nothing has been written to any buffer yet
  device.queue.writeBuffer(step, 0, Uint32Array.of(3));
  recording.submit();
  recording.submit();
  assert.deepEqual(await readWords(device, data), all(12));
});

recordingTest('a mapped result holds the run before it, and a mapped buffer stops the next run', async device => {
  const { copy, encode, step } = counter(device, { mappable: true });
  const recording = recordCommands(device.queue, [encode().finish()]);
  device.queue.writeBuffer(step, 0, Uint32Array.of(1));
  for (let run = 1; run <= 3; run++) {
    recording.submit();
    await copy.mapAsync(GPUMapMode.READ);
    assert.deepEqual([...new Uint32Array(copy.getMappedRange())], all(run * 2));
    assert.match(await validationError(device, () => assert.equal(recording.submit(), false)), /is mapped/);
    copy.unmap();
  }
});

recordingTest('every run checks its resources again', async device => {
  const { data, encode } = counter(device);
  const recording = recordCommands(device.queue, [encode().finish()]);
  assert.equal(recording.submit(), true);
  data.destroy();
  assert.match(await validationError(device, () => assert.equal(recording.submit(), false)), /is destroyed/);
});

recordingTest('what cannot be compiled is refused, and nothing recorded before it is lost', async device => {
  const target = device.createTexture({ size: [4, 4], format: 'rgba8unorm', usage: T.RENDER_ATTACHMENT });
  const { data, encode } = counter(device);
  device.queue.writeBuffer(data, 0, new Uint32Array(COUNT).fill(5));
  const encoder = encode();
  encoder
    .beginRenderPass({ colorAttachments: [{ view: target.createView(), loadOp: 'clear', storeOp: 'store' }] })
    .end();
  const commands = encoder.finish();
  device.pushErrorScope('internal');
  assert.equal(recordCommands(device.queue, [commands]), null);
  assert.match((await device.popErrorScope()).message, /cannot record render passes/);
  device.queue.submit([commands]); // a refusal does not spend them
  assert.deepEqual(await readWords(device, data), all(5));
});

recordingTest('commands with an unfinished error are refused', async device => {
  const { encode } = counter(device);
  let commands;
  await validationError(device, () => {
    const encoder = encode();
    encoder.popDebugGroup();
    commands = encoder.finish();
  });
  assert.match(
    await validationError(device, () => assert.equal(recordCommands(device.queue, [commands]), null)),
    /is invalid/
  );
});
