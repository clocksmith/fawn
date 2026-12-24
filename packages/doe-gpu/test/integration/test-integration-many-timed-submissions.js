// Small submissions that write the same timestamps again and again: each resolve sees the ones written last before it.
import assert from 'node:assert/strict';
import { requestNativeDeviceOrSkip } from './native-device-test-helper.js';

const NAME = 'many timed submissions', FEATURE = 'timestamp-query';
(await requestNativeDeviceOrSkip(NAME)).destroy();
const adapter = await navigator.gpu.requestAdapter();
if (!adapter.features.has(FEATURE)) {
  console.log(`skipped: ${NAME} (the adapter has no ${FEATURE})`);
  process.exit(0);
}
const device = await adapter.requestDevice({ requiredFeatures: [FEATURE] });
device.addEventListener('uncapturederror', event => assert.fail(event.error.message));
const SUBMISSIONS = 40, STAMPS = 2, STAMP_BYTES = 8, RESOLVE_STEP = 256;
const U = GPUBufferUsage;
const stamps = device.createQuerySet({ type: 'timestamp', count: STAMPS });
const resolved = device.createBuffer({ size: SUBMISSIONS * RESOLVE_STEP, usage: U.QUERY_RESOLVE | U.COPY_SRC });
const readback = device.createBuffer({ size: SUBMISSIONS * RESOLVE_STEP, usage: U.MAP_READ | U.COPY_DST });
const counter = device.createBuffer({ size: 4, usage: U.STORAGE | U.COPY_SRC });
const total = device.createBuffer({ size: 4, usage: U.MAP_READ | U.COPY_DST });
const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code: `
  @group(0) @binding(0) var<storage, read_write> counter: u32;
  @compute @workgroup_size(1) fn main() { counter += 1; }` }) } });
const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: counter } }] });

function submit(record) {
  const encoder = device.createCommandEncoder();
  record(encoder);
  device.queue.submit([encoder.finish()]);
}
function count(encoder, timestampWrites) {
  const pass = encoder.beginComputePass({ timestampWrites });
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, group);
  pass.dispatchWorkgroups(1);
  pass.end();
}

for (let i = 0; i < SUBMISSIONS; i++) {
  submit(encoder => count(encoder));
  submit(encoder => count(encoder, { querySet: stamps, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 }));
  submit(encoder => count(encoder));
  submit(encoder => encoder.resolveQuerySet(stamps, 0, STAMPS, resolved, i * RESOLVE_STEP));
}
submit(encoder => {
  encoder.copyBufferToBuffer(resolved, 0, readback, 0, readback.size);
  encoder.copyBufferToBuffer(counter, 0, total, 0, 4);
});
await Promise.all([readback.mapAsync(GPUMapMode.READ), total.mapAsync(GPUMapMode.READ)]);
assert.equal(new Uint32Array(total.getMappedRange())[0], SUBMISSIONS * 3);
const ticks = new BigUint64Array(readback.getMappedRange());
for (let i = 0; i < SUBMISSIONS; i++) {
  const [begin, end] = ticks.subarray(i * RESOLVE_STEP / STAMP_BYTES);
  assert.ok(end >= begin, `the pass of round ${i} ends after it begins`);
  if (i) assert.ok(begin > ticks[(i - 1) * RESOLVE_STEP / STAMP_BYTES], `round ${i} reads its own timestamps`);
}
console.log('ok: timestamps written again by later submissions');
device.destroy();
