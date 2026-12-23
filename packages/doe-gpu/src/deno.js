// doe-gpu — Deno entry

import * as full from './vendor/webgpu/index.js';
import { createRuntimeSurface } from './runtime-surface.js';
import { createDoeNamespace } from './vendor/doe-namespace.js';

export const createGpuNamespace = createDoeNamespace;

export const {
  create,
  createCanvasContext,
  setupGlobals,
  requestAdapter,
  requestDevice,
  providerInfo,
  preflightShaderSource,
  setNativeTimeoutMs,
  createDoeRuntime,
} = createRuntimeSurface(full);

export const gpu = createDoeNamespace({ requestDevice, createDoeRuntime });

export const globals = full.globals;
export const runDawnVsDoeCompare = full.runDawnVsDoeCompare;
