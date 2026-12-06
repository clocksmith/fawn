// Entry point for the upstream CTS --gpu-provider option in its isolated test process.
import { createGPU, GPUAdapterInfo } from '../provider-adapter.js';
import { GPUDevice } from '../buffer-device.js';
import { GPUValidationError, GPUInternalError, GPUOutOfMemoryError } from '../device-errors.js';
import { globals } from '../../../packages/doe-gpu/src/vendor/webgpu/webgpu-constants.js';

export function create(flags) {
  const backend = flags.find(flag => flag.startsWith('backend='))?.slice('backend='.length) ?? 'vulkan';
  const adapterType = flags.find(flag => flag.startsWith('adapterType='))?.slice('adapterType='.length);
  Object.assign(globalThis, globals, { GPUDevice, GPUAdapterInfo, GPUValidationError, GPUInternalError, GPUOutOfMemoryError });
  return createGPU({ backend, adapterType });
}
