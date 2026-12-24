// Many small submissions in one turn give what they give one by one, whether or not the runtime hands them to the
// driver together: each sees the writes before it, a refused one takes no other with it, and buffers destroyed right
// after their submission still serve it.
import assert from 'node:assert/strict';
import { requestNativeDeviceOrSkip } from './native-device-test-helper.js';

const device = await requestNativeDeviceOrSkip('many submissions');
device.addEventListener('uncapturederror', event => assert.fail(event.error.message));
const WORDS = 256, SUBMISSIONS = 700;
const U = GPUBufferUsage;
const module = device.createShaderModule({ code: `
  @group(0) @binding(0) var<storage, read_write> result: array<u32>;
  @group(0) @binding(1) var<uniform> factors: vec4u;
  @group(0) @binding(2) var<storage, read> term: array<u32>;
  @compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
    result[id.x] = result[id.x] * factors.x + factors.y + term[id.x];
  }` });
const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module } });
const result = device.createBuffer({ size: WORDS * 4, usage: U.STORAGE | U.COPY_SRC | U.COPY_DST });
const factors = device.createBuffer({ size: 16, usage: U.UNIFORM | U.COPY_DST });
const readback = device.createBuffer({ size: WORDS * 4, usage: U.MAP_READ | U.COPY_DST });
const model = new Uint32Array(WORDS);

function dispatch(step) {
  const term = device.createBuffer({ size: WORDS * 4, usage: U.STORAGE | U.COPY_DST });
  device.queue.writeBuffer(term, 0, Uint32Array.from(model, (_, i) => i * step));
  device.queue.writeBuffer(factors, 0, Uint32Array.of(3, step, 0, 0));
  const encoder = device.createCommandEncoder(), pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
    entries: [result, factors, term].map((buffer, binding) => ({ binding, resource: { buffer } })) }));
  pass.dispatchWorkgroups(WORDS / 64);
  pass.end();
  device.queue.submit([encoder.finish()]);
  term.destroy();
  for (let i = 0; i < WORDS; i++) model[i] = Math.imul(model[i], 3) + step + i * step;
}

async function compare(label) {
  const encoder = device.createCommandEncoder();
  encoder.copyBufferToBuffer(result, 0, readback, 0, WORDS * 4);
  device.queue.submit([encoder.finish()]);
  await readback.mapAsync(GPUMapMode.READ);
  assert.deepEqual(new Uint32Array(readback.getMappedRange()), model, label);
  readback.unmap();
}

for (let step = 1; step <= SUBMISSIONS; step++) dispatch(step);
await compare('all in one turn');
for (let step = 1; step <= 200; step++) { dispatch(step); if (step % 7 === 0) await null; }
await compare('over many turns');
console.log('ok: many small submissions run in order');

const refused = [];
for (let step = 1; step <= 100; step++) {
  dispatch(step);
  if (step % 25) continue;
  device.pushErrorScope('validation');
  const gone = device.createBuffer({ size: 4, usage: U.COPY_SRC });
  const encoder = device.createCommandEncoder();
  encoder.copyBufferToBuffer(gone, 0, result, 0, 4);
  const commands = encoder.finish();
  gone.destroy();
  device.queue.submit([commands]);
  refused.push(device.popErrorScope());
}
for (const error of await Promise.all(refused)) assert.ok(error instanceof GPUValidationError, 'the scope around it reports the refused submission');
await compare('with refused submissions in between');
console.log('ok: a refused submission takes no other with it');

const order = [];
const waits = [];
for (let step = 1; step <= 20; step++) { dispatch(step); waits.push(device.queue.onSubmittedWorkDone().then(() => order.push(step))); }
await Promise.all(waits);
assert.deepEqual(order, Array.from({ length: 20 }, (_, i) => i + 1));
await compare('with a wait after each');
console.log('ok: waits between submissions finish in order');
device.destroy();
