// Browser entry for the fixed-shape buffer plan and a standard WebGPU command encoder.
import schema from '../assets/compute-program.schema.json' with { type: 'json' };
import { globals } from './vendor/webgpu/webgpu-constants.js';
import { normalizeComputeProgram, programError } from './compute-program-contract.js';
import { compileComputeProgram } from './compute-program-plan.js';
import { encodeComputeCommands, prepareComputeSteps } from './compute-program-webgpu.js';

const { GPUBufferUsage } = globals;

/** Validate and plan a fixed-shape buffer descriptor without opening a device. */
function planComputeProgram(value) {
  return compileComputeProgram(normalizeComputeProgram(value, schema), schema);
}

/** Prepare commands over caller-owned buffers, using the supplied browser GPU device. */
async function prepareComputeProgramCommands(device, descriptor, buffers) {
  const plan = planComputeProgram(descriptor);
  if (typeof buffers?.get !== 'function') {
    throw programError('DOE_PROGRAM_INPUT', 'buffers', 'map of declared buffers', buffers);
  }
  const attached = new Map();
  const claimed = new Set();
  const cleared = new Set(plan.clearedBuffers.map((buffer) => buffer.id));
  for (const declaration of plan.descriptor.buffers) {
    const { id, size, type } = declaration;
    const buffer = buffers.get(id);
    const path = `buffers.${id}`;
    if (buffer?.size !== size) {
      throw programError('DOE_PROGRAM_INPUT', path, `${size} bytes`, buffer?.size);
    }
    if (claimed.has(buffer)) {
      throw programError('DOE_PROGRAM_INPUT', path, 'distinct buffer handle', 'aliased buffer');
    }
    claimed.add(buffer);
    attached.set(id, buffer);
    const bindingUsage = type === 'uniform' ? GPUBufferUsage.UNIFORM : GPUBufferUsage.STORAGE;
    const usage = cleared.has(id) ? bindingUsage | GPUBufferUsage.COPY_DST : bindingUsage;
    if ((buffer.usage & usage) !== usage) {
      throw programError('DOE_PROGRAM_INPUT', `${path}.usage`, usage, buffer.usage);
    }
  }

  const cache = new Map();
  const steps = await prepareComputeSteps(device, plan, attached, (key, allocate) => {
    if (!cache.has(key)) cache.set(key, allocate());
    return cache.get(key);
  }, (key) => key);
  const metadata = {
    encoderDescriptor: { label: plan.descriptor.id },
    clearedBuffers: plan.clearedBuffers.map((buffer) => attached.get(buffer.id)),
    steps,
  };
  return Object.freeze({ plan, encode: () => encodeComputeCommands(device, metadata) });
}

export { planComputeProgram, prepareComputeProgramCommands };
