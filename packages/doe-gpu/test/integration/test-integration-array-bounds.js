#!/usr/bin/env node

// Out-of-bounds indices into arrays that are not buffers. WGSL lets such a load
// give zero or any element of the array, and such a store be skipped or change
// any element. Nothing next to the array may be read or written.

import { requestNativeDeviceOrSkip } from './native-device-test-helper.js';

const device = await requestNativeDeviceOrSkip('array bounds');
const NEIGHBOUR = 9999, STORED = 7777;

const LOADS = {
  function: 'local.items[i]', private: 'own.items[i]', workgroup: 'shared_.items[i]',
  pointer: 'load(&local.items, i)', 'pointer element': '*(&local.items[i])', value: 'made[i]', vector: 'lanes[i]',
  matrix: 'u32(columns[i].x)', nested: 'grid[i].items[1]', 'nested inner': 'grid[1].items[i]', atomic: 'atomicLoad(&counters.items[i])',
};
const STORES = {
  function: ['local.items[i] = value;', 'local'], private: ['own.items[i] = value;', 'own'],
  workgroup: ['shared_.items[i] = value;', 'shared_'], pointer: ['store(&local.items, i, value);', 'local'],
};

async function run(indexType, LOADS, STORES) {
  const loads = Object.values(LOADS), stores = Object.values(STORES);
  const code = `
    struct Guarded { before: u32, items: array<u32, 4>, after: u32 }
    struct Counters { before: u32, items: array<atomic<u32>, 4>, after: u32 }
    @group(0) @binding(0) var<storage, read> indices: array<${indexType}>;
    @group(0) @binding(1) var<storage, read_write> output: array<u32>;
    var<private> own: Guarded;
    var<workgroup> shared_: Guarded;
    var<workgroup> counters: Counters;
    fn load(p: ptr<function, array<u32, 4>>, i: ${indexType}) -> u32 { return (*p)[i]; }
    fn store(p: ptr<function, array<u32, 4>>, i: ${indexType}, value: u32) { (*p)[i] = value; }
    fn fresh() -> Guarded { return Guarded(${NEIGHBOUR}u, array(1u, 2u, 3u, 4u), ${NEIGHBOUR}u); }
    @compute @workgroup_size(1) fn main() {
      var at = 0u;
      for (var n = 0u; n < arrayLength(&indices); n++) {
        let i = indices[n];
        let value = ${STORED}u;
        var local = fresh();
        own = fresh();
        shared_ = fresh();
        counters.before = ${NEIGHBOUR}u;
        counters.after = ${NEIGHBOUR}u;
        for (var k = 0u; k < 4u; k++) { atomicStore(&counters.items[k], k + 1u); }
        let made = fresh().items;
        let lanes = vec4u(1u, 2u, 3u, 4u);
        let columns = mat4x2f(1., 0., 2., 0., 3., 0., 4., 0.);
        var grid = array(fresh(), fresh(), fresh());
        ${loads.map(load => `output[at] = ${load}; at++;`).join('\n        ')}
        ${stores.map(([store, root]) => `${store}
        output[at] = ${root}.before; output[at + 1u] = ${root}.after; at += 2u;
        for (var k = 0u; k < 4u; k++) { output[at] = ${root}.items[k]; at++; }`).join('\n        ')}
      }
    }`;
  const indices = [0, 3, 4, 5, 6, 64, 1000, 0x40000000, 0x7fffffff, 0x80000000, 0xfffffffb, 0xffffffff];
  device.pushErrorScope('validation');
  const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code }), entryPoint: 'main' } });
  const width = loads.length + stores.length * 6, size = indices.length * width * 4;
  const input = device.createBuffer({ size: indices.length * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  const output = device.createBuffer({ size, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  const readback = device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  device.queue.writeBuffer(input, 0, new Uint32Array(indices));
  const encoder = device.createCommandEncoder(), pass = encoder.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
    { binding: 0, resource: { buffer: input } }, { binding: 1, resource: { buffer: output } }] }));
  pass.dispatchWorkgroups(1);
  pass.end();
  encoder.copyBufferToBuffer(output, 0, readback, 0, size);
  device.queue.submit([encoder.finish()]);
  const error = await device.popErrorScope();
  if (error) throw new Error(`array bounds (${indexType}): ${error.message}`);
  await readback.mapAsync(GPUMapMode.READ);
  const words = new Uint32Array(readback.getMappedRange().slice(0));
  indices.forEach((index, n) => {
    let at = n * width;
    const fail = (what, got) => { throw new Error(`array bounds (${indexType}, index ${index}): ${what} gave ${got}`); };
    for (const name of Object.keys(LOADS)) {
      const got = words[at++];
      // The inner element of a nested array is the second one of any row.
      const allowed = name === 'nested' ? [2, 0] : index < 4 ? [index + 1] : [0, 1, 2, 3, 4];
      if (!allowed.includes(got)) fail(`load from ${name}`, got);
    }
    for (const name of Object.keys(STORES)) {
      const [before, after, ...items] = words.subarray(at, at += 6);
      const changed = items.flatMap((item, k) => item === k + 1 ? [] : [k]);
      if (before !== NEIGHBOUR || after !== NEIGHBOUR) fail(`store to ${name}`, `neighbours ${before} and ${after}`);
      if (changed.length > 1 || changed.some(k => items[k] !== STORED) || (index < 4 && changed[0] !== index))
        fail(`store to ${name}`, items.join(', '));
    }
  });
}

// Small shaders: with all stores in one, LLVM 19's AVX-512 code generation fails
// under llvmpipe ("Cannot emit physreg copy instruction").
for (const indexType of ['u32', 'i32']) {
  await run(indexType, LOADS, {});
  for (const [name, store] of Object.entries(STORES)) await run(indexType, {}, { [name]: store });
}
device.destroy();
process.stdout.write('ok: out-of-bounds indices stay inside their array\n');
