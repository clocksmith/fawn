// Browser entry for managed programs and caller-owned WebGPU commands.
import { globals } from './vendor/webgpu/webgpu-constants.js';
import { programError } from './compute-program-contract.js';
import {
  DEFAULT_DISPATCH_POLICY, normalizeDispatchPolicy, planDispatchBatches,
} from './compute-program-policy.js';
import { browserProgramPlatform } from './compute-program-platform-browser.js';
import { planProgram, prepareProgram } from './compute-program-session.js';
import { encodeComputeCommands, prepareComputeSteps } from './compute-program-webgpu.js';

const { GPUBufferUsage } = globals;

function planComputeProgram(descriptor) {
  return planProgram(descriptor, browserProgramPlatform.schema);
}

/** Own the resources of a prepared program on the caller's standard WebGPU device. */
async function prepareComputeProgram(device, descriptor, options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw programError('DOE_PROGRAM_INVALID', 'options', 'object', options);
  }
  return prepareProgram(browserProgramPlatform, device, descriptor, { execution: 'webgpu', ...options });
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

export {
  DEFAULT_DISPATCH_POLICY, normalizeDispatchPolicy, planDispatchBatches,
  planComputeProgram, prepareComputeProgram, prepareComputeProgramCommands,
};
