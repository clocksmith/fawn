#!/usr/bin/env node
// Many timestamp query sets at the same time. Metal gives a process only 32 native sample buffers, so there the sets
// share them. Every set must keep its own results, also when others are destroyed and made anew.

import assert from 'node:assert/strict';
import { requestNativeDeviceOrSkip } from './native-device-test-helper.js';

const NAME = 'many query sets', FEATURE = 'timestamp-query';
(await requestNativeDeviceOrSkip(NAME)).destroy();
const adapter = await navigator.gpu.requestAdapter();
if (!adapter.features.has(FEATURE)) {
  console.log(`skipped: ${NAME} (the adapter has no ${FEATURE})`);
  process.exit(0);
}
const device = await adapter.requestDevice({ requiredFeatures: [FEATURE] });
const { GPUBufferUsage: B, GPUMapMode: M } = globalThis;
const SETS = 100, WORDS = 1 << 14, RESOLVE_ALIGNMENT = 256;

const module = device.createShaderModule({ code: `
  @group(0) @binding(0) var<storage, read_write> data: array<u32>;
  @compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) { data[id.x] = data[id.x] * 3u + 1u; }` });
const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module } });
const data = device.createBuffer({ size: WORDS * 4, usage: B.STORAGE });
const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: data } }] });
const results = device.createBuffer({ size: SETS * RESOLVE_ALIGNMENT, usage: B.QUERY_RESOLVE | B.COPY_SRC });
const readback = device.createBuffer({ size: results.size, usage: B.COPY_DST | B.MAP_READ });
const createSet = count => device.createQuerySet({ type: 'timestamp', count });

/** Time one pass with every set, then read all the results after the last pass. */
async function measure(sets) {
  const encoder = device.createCommandEncoder();
  for (const querySet of sets) {
    const last = querySet.count - 1;
    const pass = encoder.beginComputePass({ timestampWrites: { querySet, beginningOfPassWriteIndex: last - 1, endOfPassWriteIndex: last } });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(WORDS / 64);
    pass.end();
  }
  sets.forEach((set, i) => encoder.resolveQuerySet(set, set.count - 2, 2, results, i * RESOLVE_ALIGNMENT));
  encoder.copyBufferToBuffer(results, 0, readback, 0, results.size);
  device.queue.submit([encoder.finish()]);
  await readback.mapAsync(M.READ);
  const words = new BigUint64Array(readback.getMappedRange().slice(0));
  readback.unmap();
  const times = sets.map((_, i) => [...words.subarray(i * RESOLVE_ALIGNMENT / 8, i * RESOLVE_ALIGNMENT / 8 + 2)]);
  times.forEach(([begin, end], i) => assert.ok(begin > 0n && end >= begin, `set ${i}: ${begin} to ${end}`));
  for (let i = 1; i < times.length; i++) assert.ok(times[i][1] >= times[i - 1][1], `pass ${i} ends after pass ${i - 1}`);
  return times;
}

for (const filter of ['validation', 'internal', 'out-of-memory']) device.pushErrorScope(filter);
const sets = Array.from({ length: SETS }, (_, i) => createSet(i % 10 ? 2 + i : 4096));
const first = await measure(sets);
for (let i = 0; i < SETS; i += 2) {
  sets[i].destroy();
  sets[i] = createSet(2 + i % 7);
}
const second = await measure(sets);
assert.ok(second[0][1] >= first.at(-1)[1], 'the second round is later than the first');
for (const filter of ['out-of-memory', 'internal', 'validation']) assert.equal((await device.popErrorScope())?.message, undefined, filter);
for (const set of sets) set.destroy();
device.destroy();
console.log(`ok: ${SETS} timestamp query sets at the same time keep their own results`);
