// An encoder's dispatches and copies run in the order of the calls whatever they bind and however they are split into
// passes, and a pass does not see what an earlier pass has bound. The package may record all of them in one call.
import assert from 'node:assert/strict';
import { requestNativeDeviceOrSkip } from './native-device-test-helper.js';

const device = await requestNativeDeviceOrSkip('recorded commands');
const WORDS = 8, ENCODERS = 150, MOST_COMMANDS = 14, WORD_BYTES = 4;
const U = GPUBufferUsage;
let seed = 20261224;
const pick = count => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0, (seed >>> 8) % count);

const code = `
  @group(0) @binding(0) var<storage, read_write> own: array<u32>;
  @group(1) @binding(0) var<storage, read> other: array<u32>;
  override FACTOR: u32;
  @compute @workgroup_size(1) fn alone(@builtin(global_invocation_id) id: vec3u) { own[id.x] = own[id.x] * FACTOR + id.x; }
  @compute @workgroup_size(1) fn both(@builtin(global_invocation_id) id: vec3u) { own[id.x] = own[id.x] * FACTOR + other[id.x]; }`;
const module = device.createShaderModule({ code });
const layoutOf = type => device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type } }] });
const layouts = [layoutOf('storage'), layoutOf('read-only-storage')];
const pipelineOf = (entryPoint, FACTOR) => device.createComputePipeline({
  layout: device.createPipelineLayout({ bindGroupLayouts: layouts.slice(0, entryPoint === 'both' ? 2 : 1) }),
  compute: { module, entryPoint, constants: { FACTOR } } });
const FACTORS = [3, 5];
const alone = FACTORS.map(factor => pipelineOf('alone', factor)), both = FACTORS.map(factor => pipelineOf('both', factor));
const buffers = [0, 1, 2].map(() => device.createBuffer({ size: WORDS * WORD_BYTES, usage: U.STORAGE | U.COPY_SRC | U.COPY_DST }));
const groups = layouts.map(layout => buffers.map(buffer => device.createBindGroup({ layout, entries: [{ binding: 0, resource: { buffer } }] })));
const model = buffers.map((_, b) => Uint32Array.from({ length: WORDS }, (_, i) => b * 100 + i));
buffers.forEach((buffer, b) => device.queue.writeBuffer(buffer, 0, model[b]));

let pass = null, passUsesBoth = false;
function dispatch(encoder) {
  // A pass goes on with what it has bound, or a new one starts with nothing.
  const isNew = pass === null || pick(2) === 0;
  if (isNew) {
    pass?.end();
    pass = encoder.beginComputePass(pick(4) === 0 ? { label: 'named' } : undefined);
    passUsesBoth = false;
  }
  const own = pick(3), other = (own + 1 + pick(2)) % 3, f = pick(2), count = 1 + pick(WORDS), usesOther = pick(2) === 0;
  // A group stays bound in the pass and may be the target now, so bind it again once the pass has one.
  if (usesOther || passUsesBoth) pass.setBindGroup(1, groups[1][other]);
  passUsesBoth ||= usesOther;
  pass.setPipeline((usesOther ? both : alone)[f]);
  pass.setBindGroup(0, groups[0][own]);
  pass.dispatchWorkgroups(count);
  for (let i = 0; i < count; i++) model[own][i] = Math.imul(model[own][i], FACTORS[f]) + (usesOther ? model[other][i] : i);
}
function copy(encoder) {
  pass?.end();
  pass = null;
  const from = pick(3), to = (from + 1 + pick(2)) % 3, count = 1 + pick(WORDS), at = pick(WORDS - count + 1), into = pick(WORDS - count + 1);
  encoder.copyBufferToBuffer(buffers[from], at * WORD_BYTES, buffers[to], into * WORD_BYTES, count * WORD_BYTES);
  model[to].set(model[from].slice(at, at + count), into);
}
device.pushErrorScope('validation');
for (let e = 0; e < ENCODERS; e++) {
  const encoder = device.createCommandEncoder(pick(4) === 0 ? { label: 'named' } : undefined);
  for (let left = 1 + pick(MOST_COMMANDS); left > 0; left--) (pick(3) === 0 ? copy : dispatch)(encoder);
  pass?.end();
  pass = null;
  device.queue.submit([encoder.finish()]);
}
assert.equal((await device.popErrorScope())?.message, undefined);
const readback = device.createBuffer({ size: 3 * WORDS * WORD_BYTES, usage: U.MAP_READ | U.COPY_DST });
const encoder = device.createCommandEncoder();
buffers.forEach((buffer, b) => encoder.copyBufferToBuffer(buffer, 0, readback, b * WORDS * WORD_BYTES, WORDS * WORD_BYTES));
device.queue.submit([encoder.finish()]);
await readback.mapAsync(GPUMapMode.READ);
assert.deepEqual([...new Uint32Array(readback.getMappedRange())], model.flatMap(words => [...words]), 'every command ran in its place');

// The second pass has not bound group 1, though the pass before it has.
device.pushErrorScope('validation');
const leaking = device.createCommandEncoder();
for (const slots of [[0, 1], [0]]) {
  const next = leaking.beginComputePass();
  next.setPipeline(both[0]);
  for (const slot of slots) next.setBindGroup(slot, groups[slot][slot]);
  next.dispatchWorkgroups(1);
  next.end();
}
leaking.finish();
assert.ok(await device.popErrorScope(), 'a pass starts with nothing bound');
device.destroy();
console.log(`recorded commands: ${ENCODERS} encoders match the model, and no bind group outlives its pass`);
