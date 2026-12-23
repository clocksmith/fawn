// Times small dispatches, uploads and readback on one Metal runtime. Every timed result is checked.
//   DOE_JS_METAL_NODE_ABI=… node tests/metal-speed.js js       the addon driver behind the first frontend
//   DOE_JS_METAL_NODE_ABI=… node tests/metal-speed.js driver   the addon driver alone, without validation
//   DOE_JS_METAL_ABI=… bun tests/metal-speed.js old            the older Bun driver
//   DOE_WEBGPU_LIB=… node tests/metal-speed.js c               the C runtime through packages/doe-gpu
import assert from 'node:assert/strict';
import { COMMAND as C } from '../driver-contract.js';
import { createWGSLModule, reflectWGSL } from '../wgsl.js';

const mode = process.argv[2];
assert.ok(['js', 'driver', 'old', 'c'].includes(mode), 'usage: metal-speed.js js|driver|old|c');
const MAP_READ = 1, COPY_SRC = 4, COPY_DST = 8, STORAGE = 128, COMPUTE = 4;
const SMALL = 4096, LARGE = 16 << 20;
const DISPATCHES = 2000, ROUND_TRIPS = 300, WRITES = 2000, LARGE_RUNS = 12, WARMUPS = 100;
const CODE = `@group(0) @binding(0) var<storage, read_write> data: array<u32>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) { data[id.x] = data[id.x] + 1u; }`;

async function openPublic() {
  const path = { js: '../node-metal.js', old: '../bun-metal.js', c: '../../../packages/doe-gpu/src/native.js' }[mode];
  const device = await (await import(path)).requestRawDevice();
  const pipeline = device.createComputePipeline({ layout: 'auto',
    compute: { module: device.createShaderModule({ code: CODE }), entryPoint: 'main' } });
  return {
    buffer: (size, usage) => device.createBuffer({ size, usage }),
    bind: (buffer) => device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer } }] }),
    write: (buffer, bytes) => device.queue.writeBuffer(buffer, 0, bytes),
    submit(group, copy) {
      const encoder = device.createCommandEncoder();
      if (group) {
        const pass = encoder.beginComputePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, group);
        pass.dispatchWorkgroups(1);
        pass.end();
      }
      if (copy) encoder.copyBufferToBuffer(copy[0], 0, copy[1], 0, copy[2]);
      device.queue.submit([encoder.finish()]);
    },
    done: () => device.queue.onSubmittedWorkDone(),
    async read(buffer, size) {
      await buffer.mapAsync(MAP_READ, 0, size);
      const bytes = new Uint8Array(buffer.getMappedRange(0, size)).slice();
      buffer.unmap();
      return bytes;
    },
    close: () => device.destroy(),
  };
}

async function openDriver() {
  const { openAdapter } = await import('../metal-adapter.js');
  const adapter = openAdapter();
  const driver = adapter.openDevice({ features: new Set(), limits: adapter.limits, onLost: assert.fail });
  const stage = { stage: 'compute', module: createWGSLModule(CODE), entryPoint: 'main', constants: Object.create(null) };
  stage.reflection = reflectWGSL(stage.module, stage);
  const layout = driver.createBindGroupLayout({ entries: [{ binding: 0, visibility: COMPUTE, kind: 'buffer', type: 'storage',
    hasDynamicOffset: false, minBindingSize: 0 }] });
  const pipeline = driver.createComputePipeline({ compute: stage,
    layout: driver.createPipelineLayout({ bindGroupLayouts: [layout], immediateSize: 0 }) });
  const pass = { label: '', timestampWrites: null };
  return {
    buffer: (size, usage) => driver.createBuffer({ size, usage }),
    bind: (buffer) => driver.createBindGroup({ layout, entries: [{ binding: 0, buffer, offset: 0, size: buffer.size, sampler: null, view: null }] }),
    write: (buffer, bytes) => driver.writeBuffer(buffer, 0, bytes),
    submit(group, copy) {
      const commands = group ? [C.BEGIN_COMPUTE_PASS, pass, C.SET_COMPUTE_PIPELINE, pipeline, C.SET_BIND_GROUP, 0, group, 0,
        C.DISPATCH, 1, 1, 1, C.END_COMPUTE_PASS] : [];
      if (copy) commands.push(C.COPY_BUFFER_TO_BUFFER, copy[0], 0, copy[1], 0, copy[2]);
      driver.submit([{ label: '', commands }]);
    },
    done: () => driver.onSubmittedWorkDone(),
    async read(buffer, size) {
      await driver.mapBuffer(buffer, MAP_READ, 0, size);
      const bytes = new Uint8Array(size);
      driver.readMapped(buffer, 0, bytes);
      return bytes;
    },
    close: () => driver.close(),
  };
}

const median = (times) => times.sort((a, b) => a - b)[times.length >> 1];
const round = (value) => Number(value.toFixed(2));
const gpu = await (mode === 'driver' ? openDriver() : openPublic());
const data = gpu.buffer(SMALL, STORAGE | COPY_SRC | COPY_DST), small = gpu.buffer(SMALL, MAP_READ | COPY_DST);
const big = gpu.buffer(LARGE, COPY_SRC | COPY_DST), bigRead = gpu.buffer(LARGE, MAP_READ | COPY_DST);
const group = gpu.bind(data);
const first = (bytes) => new Uint32Array(bytes.buffer, 0, 1)[0];
let expected = 0;

for (let i = 0; i < WARMUPS; i++) { gpu.submit(group); expected++; }
await gpu.done();

let start = performance.now();
for (let i = 0; i < DISPATCHES; i++) { gpu.submit(group); expected++; }
const encoded = performance.now() - start;
await gpu.done();
const dispatched = performance.now() - start;

const trips = [];
for (let i = 0; i < ROUND_TRIPS; i++) {
  start = performance.now();
  gpu.submit(group, [data, small, SMALL]);
  const bytes = await gpu.read(small, SMALL);
  trips.push(performance.now() - start);
  assert.equal(first(bytes), ++expected);
}

const page = new Uint8Array(SMALL);
start = performance.now();
for (let i = 0; i < WRITES; i++) { page.fill(i & 255); gpu.write(data, page); }
const wrote = performance.now() - start;
gpu.submit(null, [data, small, SMALL]);
assert.ok((await gpu.read(small, SMALL)).every((byte) => byte === ((WRITES - 1) & 255)));

const uploads = [], readbacks = [], block = new Uint8Array(LARGE);
for (let i = 0; i < LARGE_RUNS; i++) {
  block.fill(i + 1);
  start = performance.now();
  gpu.write(big, block);
  gpu.submit(null, [big, bigRead, LARGE]);
  await gpu.done();
  uploads.push(performance.now() - start);
  start = performance.now();
  const bytes = await gpu.read(bigRead, LARGE);
  readbacks.push(performance.now() - start);
  assert.ok(bytes[0] === i + 1 && bytes[LARGE - 1] === i + 1);
}
console.log(JSON.stringify({ mode, host: typeof Bun === 'undefined' ? 'node' : 'bun',
  submitMicroseconds: round(encoded * 1000 / DISPATCHES), dispatchMicroseconds: round(dispatched * 1000 / DISPATCHES),
  roundTripMicroseconds: round(median(trips) * 1000), write4KiBMicroseconds: round(wrote * 1000 / WRITES),
  uploadCopy16MiBMilliseconds: round(median(uploads)), read16MiBMilliseconds: round(median(readbacks)) }));
await gpu.close();
