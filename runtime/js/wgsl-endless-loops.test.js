// Metal's compiler may drop an endless loop and then the bounds check after it. Each loop here never ends and stands
// before an access of a 4-word binding inside a larger buffer. Elsewhere such a loop would run until the driver's timeout.
import assert from 'node:assert/strict';
import { GPUBufferUsage } from './gpu-constants.js';
import { deviceTest, readWords, skipReason } from './tests/frontend-fixture.js';

const WORDS = 1024, BOUND = 4, OUTSIDE = 256, FILL = 0x5a5a5a5a, STORED = 7;
const LOOPS = Object.freeze({
  while: 'while (i >= 4) {}',
  'break in a loop': 'loop { if (i < 4) { break; } }',
  'called function': 'i = ended(i);',
  // Its only return is inside a loop. Without the inner loop, Apple's compiler keeps a loop that runs.
  'return from a loop': 'i = returned(i);',
});
const shader = (array, loop, access) => `
@group(0) @binding(0) var<storage, read_write> data: ${array};
@group(0) @binding(1) var<storage, read_write> control: array<u32, 4>;
fn ended(start: u32) -> u32 { var i = start; while (i >= 4) {} return i; }
fn returned(i: u32) -> u32 { loop { while (i >= 4) {} return i; } }
@compute @workgroup_size(1) fn main() { var i = control[0]; ${loop} ${access} }`;

const unless = skipReason() || (process.platform === 'darwin' ? '' : 'endless loops run on Metal only');
deviceTest('accesses after an endless loop stay inside the binding', async device => {
  const usage = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST;
  const start = Uint32Array.from({ length: WORDS }, (_, i) => i < BOUND ? 0 : FILL);
  for (const array of ['array<u32, 4>', 'array<u32>']) {
    for (const [name, loop] of Object.entries(LOOPS)) {
      for (const access of ['data[i] = 7;', 'control[1] = data[i];']) {
        const data = device.createBuffer({ size: start.byteLength, usage });
        const control = device.createBuffer({ size: BOUND * 4, usage });
        device.queue.writeBuffer(data, 0, start);
        device.queue.writeBuffer(control, 0, Uint32Array.of(OUTSIDE, 0, 0, 0));
        const module = device.createShaderModule({ code: shader(array, loop, access) });
        const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module } });
        const encoder = device.createCommandEncoder(), pass = encoder.beginComputePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [
          { binding: 0, resource: { buffer: data, size: BOUND * 4 } }, { binding: 1, resource: { buffer: control } }] }));
        pass.dispatchWorkgroups(1);
        pass.end();
        device.queue.submit([encoder.finish()]);
        const label = `${array}, ${name}, ${access}`;
        const found = await readWords(device, data), answer = await readWords(device, control);
        assert.deepEqual(found.slice(BOUND), [...start.slice(BOUND)], label);
        assert.ok(found.slice(0, BOUND).every(word => word === 0 || word === STORED), label);
        assert.equal(answer[1], 0, label);
        data.destroy();
        control.destroy();
      }
    }
  }
}, undefined, { unless });
