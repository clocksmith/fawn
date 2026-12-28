// One process with a shader cache, for shader-store.test.js: run a shader through provider.js, and report what came out.
//   node tests/shader-store-process.js <number of rounds> [exit]
// With `exit` it only makes the pipelines, and calls process.exit() at once.
import { GPUBufferUsage as B } from '../gpu-constants.js';
import { createGPU } from '../provider.js';
import { openShaderStore } from '../shader-store.js';
import { readWords, submit } from './frontend-fixture.js';

const WORDS = 4;
const code = factor => `override offset = 1u;
@group(0) @binding(0) var<storage, read_write> data: array<u32>;
@compute @workgroup_size(${WORDS}) fn main(@builtin(local_invocation_index) i: u32) { data[i] = i * ${factor}u + offset; }`;

// A program may seed Math.random before asking for a device. Its inputs must
// be the same with an empty store, a populated store or no store.
Math.random = () => { throw new Error('runtime consumed application randomness'); };
const adapter = await createGPU().requestAdapter();
const device = await adapter.requestDevice();
const results = [], messages = [], rounds = Number(process.argv[2]);
if (process.argv[3] === 'exit') {
  for (let factor = 1; factor <= rounds; factor++) {
    const compute = { module: device.createShaderModule({ code: code(factor) }) };
    device.createComputePipeline({ layout: 'auto', compute });
    // The first ones are being written when it ends, the last ones not yet.
    if (factor * 2 === rounds) await device.queue.onSubmittedWorkDone();
  }
  process.exit(0);
}
device.addEventListener('uncapturederror', ({ error }) => { messages.push(error.message); });
for (let factor = 1; factor <= rounds; factor++) {
  const module = device.createShaderModule({ code: code(factor) });
  const compute = { module, constants: { offset: factor } };
  const pipeline = await device.createComputePipelineAsync({ layout: 'auto', compute });
  const buffer = device.createBuffer({ size: WORDS * 4, usage: B.STORAGE | B.COPY_SRC });
  const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer } }] });
  submit(device, encoder => {
    const pass = encoder.beginComputePass();
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group);
    pass.dispatchWorkgroups(1);
    pass.end();
  });
  results.push([...await readWords(device, buffer)]);
}
device.createShaderModule({ code: 'fn broken() { nonsense }' });
await device.queue.onSubmittedWorkDone();
device.destroy();
console.log(JSON.stringify({ results, messages, hasStore: openShaderStore() !== null }));
