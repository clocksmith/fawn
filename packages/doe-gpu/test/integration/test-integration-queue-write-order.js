// Queue writes keep their place between submissions, however they reach the GPU: random writes, copies and
// dispatches, on busy and idle buffers, give what the same steps give in plain JavaScript.
import assert from 'node:assert/strict';
import { requestNativeDeviceOrSkip } from './native-device-test-helper.js';

const device = await requestNativeDeviceOrSkip('queue write order');
device.addEventListener('uncapturederror', event => assert.fail(event.error.message));
const WORDS = 4096;
const U = GPUBufferUsage;
const seedOption = Number(process.env.WRITE_ORDER_SEED ?? 1);
let seed = seedOption;
const random = below => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return Math.floor(seed / 2 ** 32 * below); };

const module = device.createShaderModule({ code: `
  @group(0) @binding(0) var<storage, read> source: array<u32>;
  @group(0) @binding(1) var<storage, read_write> result: array<u32>;
  @group(0) @binding(2) var<uniform> factors: vec4u;
  @compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {
    if (id.x < factors.z) { result[id.x] = result[id.x] * factors.x + source[id.x] + factors.y; }
  }` });
const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module } });
const buffers = Array.from({ length: 3 }, () => ({
  gpu: device.createBuffer({ size: WORDS * 4, usage: U.STORAGE | U.COPY_SRC | U.COPY_DST }), model: new Uint32Array(WORDS) }));
const factors = device.createBuffer({ size: 16, usage: U.UNIFORM | U.COPY_DST });
const readback = device.createBuffer({ size: WORDS * 4, usage: U.MAP_READ | U.COPY_DST });
const two = () => { const from = random(3); return [buffers[from], buffers[(from + 1 + random(2)) % 3]]; };
let encoder = null;
const record = () => (encoder ??= device.createCommandEncoder());

const steps = {
  write(most = 40) {
    const buffer = buffers[random(3)], count = 1 + random(most), offset = random(WORDS - count + 1);
    const words = Uint32Array.from({ length: count }, () => random(1000));
    device.queue.writeBuffer(buffer.gpu, offset * 4, words);
    buffer.model.set(words, offset);
  },
  largeWrite() { steps.write(WORDS); },
  burst() { for (let i = 0; i < 300; i++) steps.write(4); },
  // The commands of an open encoder run at its submission, so the model runs them there too.
  dispatch() {
    submit();
    const [from, to] = two(), values = Uint32Array.of(1 + random(5), random(100), 1 + random(WORDS), 0);
    device.queue.writeBuffer(factors, 0, values);
    const pass = record().beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0),
      entries: [from.gpu, to.gpu, factors].map((buffer, binding) => ({ binding, resource: { buffer } })) }));
    pass.dispatchWorkgroups(WORDS / 64);
    pass.end();
    submit();
    for (let i = 0; i < values[2]; i++) to.model[i] = Math.imul(to.model[i], values[0]) + from.model[i] + values[1];
  },
  copy() {
    const [from, to] = two(), count = 1 + random(WORDS), source = random(WORDS - count + 1), target = random(WORDS - count + 1);
    record().copyBufferToBuffer(from.gpu, source * 4, to.gpu, target * 4, count * 4);
    submit();
    to.model.set(from.model.slice(source, source + count), target);
  },
};

function submit() {
  if (encoder) device.queue.submit([encoder.finish()]);
  encoder = null;
}

async function compare(label) {
  for (const [index, buffer] of buffers.entries()) {
    record().copyBufferToBuffer(buffer.gpu, 0, readback, 0, WORDS * 4);
    submit();
    await readback.mapAsync(GPUMapMode.READ);
    const seen = new Uint32Array(readback.getMappedRange());
    const wrong = seen.findIndex((word, i) => word !== buffer.model[i]);
    assert.equal(wrong, -1, `${label}, seed ${seedOption}: buffer ${index}, word ${wrong} is ${seen[wrong]}, not ${buffer.model[wrong]}`);
    readback.unmap();
  }
}

const mix = ['write', 'write', 'write', 'write', 'dispatch', 'dispatch', 'dispatch', 'copy', 'copy', 'largeWrite', 'burst'];
for (let round = 0; round < 40; round++) {
  const done = [];
  for (let i = 0; i < 30; i++) { const name = mix[random(mix.length)]; steps[name](); done.push(name); }
  if (round % 4 === 3) await device.queue.onSubmittedWorkDone();
  await compare(`round ${round} (${done.join(' ')})`);
}
// More bytes than one staging buffer or one batch of writes holds, with nothing submitted in between.
steps.dispatch();
for (let i = 0; i < 1100; i++) steps.largeWrite();
await compare('many large writes');
console.log('ok: random queue writes, copies and dispatches run in order');

// A submission that is refused as a whole does not take earlier writes with it.
steps.dispatch();
steps.write();
device.pushErrorScope('validation');
const used = device.createBuffer({ size: 4, usage: U.COPY_SRC | U.COPY_DST });
record().copyBufferToBuffer(used, 0, buffers[0].gpu, 0, 4);
used.destroy();
submit();
assert.ok(await device.popErrorScope(), 'a destroyed buffer is an error at submit');
steps.write();
await compare('after a refused submission');
console.log('ok: writes before a refused submission still happen');
device.destroy();
