// doe-gpu/native - explicit WebGPU provider surface.

import * as full from './vendor/webgpu/index.js';
import { createRuntimeSurface } from './runtime-surface.js';
import { createDoeNamespace } from './vendor/doe-namespace.js';

const surface = createRuntimeSurface(full);
let cachedGpuNamespace = null;

function currentGpuNamespace() {
  if (cachedGpuNamespace === null) {
    cachedGpuNamespace = createDoeNamespace({
      requestDevice: surface.requestDevice,
      createDoeRuntime: surface.createDoeRuntime,
    });
  }
  return cachedGpuNamespace;
}

export const createGpuNamespace = createDoeNamespace;

// Explicit names remove the historical ambiguity between the root raw-device
// function and gpu.requestDevice(), which returns a helper bound to its device.
export const requestRawDevice = surface.requestDevice;
export async function requestBoundDevice(options = {}) {
  return currentGpuNamespace().requestDevice(options);
}

export const gpu = new Proxy({}, {
  get(_target, property, receiver) {
    return Reflect.get(currentGpuNamespace(), property, receiver);
  },
  has(_target, property) {
    return Reflect.has(currentGpuNamespace(), property);
  },
  ownKeys() {
    return Reflect.ownKeys(currentGpuNamespace());
  },
  getOwnPropertyDescriptor(_target, property) {
    const descriptor = Reflect.getOwnPropertyDescriptor(currentGpuNamespace(), property);
    if (!descriptor) {
      return undefined;
    }
    return {
      ...descriptor,
      configurable: true,
    };
  },
});

export * from './vendor/webgpu/index.js';
// These names shadow the C provider's own, so every one follows the choice.
export const {
  create,
  createInstance,
  createNativeDirect,
  createCanvasContext,
  setNativeTimeoutMs,
  globals,
  setupGlobals,
  requestAdapter,
  requestDevice,
  providerInfo,
  nativeFastPathInfo,
  providerDiagnostics,
  prewarmPreparedDispatches,
  nativeQueueSyncInfo,
  nativePipelineCacheInfo,
  packagePipelineCacheFlush,
  preflightShaderSource,
  createDoeRuntime,
} = surface;
export { createDoeNamespace } from './vendor/doe-namespace.js';

export default {
  ...full,
  ...surface,
  gpu,
  createGpuNamespace: createDoeNamespace,
  requestRawDevice,
  requestBoundDevice,
};
