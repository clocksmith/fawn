// One measuring process: runs every workload on the runtime DOE_WEBGPU_RUNTIME names and prints JSON.
// Started by run.js. Arguments: a JSON object { workloads, rounds, warmups }.
import { randomInt } from 'node:crypto';
import { create, globals, providerInfo } from '../../src/index.js';
import { WORKLOADS } from './workloads.js';

// A number no other process used makes every shader new to every cache.
const SALT_LIMIT = 2 ** 30;

const { workloads, rounds, warmups } = JSON.parse(process.argv[2]);
Object.assign(globalThis, globals);
const gpu = create();

/** Time one workload on a device of its own. Any WebGPU error fails it. */
async function measure({ name, prepare }) {
  const device = await (await gpu.requestAdapter()).requestDevice();
  const errors = [];
  device.addEventListener('uncapturederror', event => errors.push(event.error.message));
  try {
    const run = await prepare({ device, salt: randomInt(SALT_LIMIT) });
    const times = [];
    for (let round = -warmups; round < rounds; round += 1) {
      const time = await run();
      if (errors.length) break;
      if (round >= 0) times.push(time);
    }
    if (errors.length) throw new Error(errors[0]);
    return { name, times };
  } catch (error) {
    return { name, error: errors[0] ?? error.message };
  } finally {
    device.destroy();
  }
}

const results = [];
for (const workload of WORKLOADS) {
  if (workloads.includes(workload.name)) results.push(await measure(workload));
}
console.log(JSON.stringify({ runtime: providerInfo().runtime, results }));
