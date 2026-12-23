// doe-gpu/compute — compute-only surface

import * as native from './vendor/webgpu/compute.js';
import { createRuntimeSurface } from './runtime-surface.js';
import { createDoeNamespace } from './vendor/doe-namespace.js';

export const createGpuNamespace = createDoeNamespace;

export const {
  create,
  setupGlobals,
  requestAdapter,
  requestDevice,
  providerInfo,
  createDoeRuntime,
} = createRuntimeSurface(native);

export const gpu = createDoeNamespace({
  requestDevice,
  createDoeRuntime,
});

export { globals, runDawnVsDoeCompare } from './vendor/webgpu/compute.js';
export { createDoeNamespace } from './vendor/doe-namespace.js';

export default {
  create,
  globals: native.globals,
  setupGlobals,
  requestAdapter,
  requestDevice,
  providerInfo,
  createDoeRuntime,
  runDawnVsDoeCompare: native.runDawnVsDoeCompare,
  gpu,
  createGpuNamespace: createDoeNamespace,
};
