// doe-gpu — Bun entry

import { createRequire } from 'node:module';
import * as full from './vendor/webgpu/index.js';
import { createRuntimeSurface } from './runtime-surface.js';
import { createDoeNamespace } from './vendor/doe-namespace.js';
import { RUNTIME_VARIABLE, webgpuRuntime } from './webgpu-runtime.js';

const require = createRequire(import.meta.url);

// The C provider's Bun module opens its library when it is evaluated, so it is
// evaluated by the first call that needs C and never on the JavaScript runtime.
const native = new Proxy({}, {
  get: (_target, name) => Reflect.get(require('./vendor/webgpu/bun.js'), name),
});
const surface = createRuntimeSurface(native);

// An explicit C surface is honored or refused by the import, as it always was.
if (process.env.DOE_BUN_WEBGPU_BACKEND && process.env[RUNTIME_VARIABLE] !== 'js') Reflect.get(native, 'create');

export const {
  create,
  createInstance,
  globals,
  setupGlobals,
  requestAdapter,
  requestDevice,
  providerInfo,
  nativeFastPathInfo,
  prewarmPreparedDispatches,
  nativeQueueSyncInfo,
  nativePipelineCacheInfo,
  packagePipelineCacheFlush,
  preflightShaderSource,
  setNativeTimeoutMs,
  createDoeRuntime,
} = surface;

/** Counters of the C provider's fast paths; zero on the JavaScript runtime. */
export const fastPathStats = new Proxy(full.fastPathStats, {
  get: (counters, name) => Reflect.get(webgpuRuntime().runtime === 'js' ? counters : native.fastPathStats, name),
});

export const createGpuNamespace = createDoeNamespace;

export const gpu = createDoeNamespace({
  requestDevice,
  createDoeRuntime,
});

export {
  runDawnVsDoeCompare,
  CANVAS_ALPHA_MODES,
  CANVAS_TONE_MAPPING_MODES,
  CANVAS_COLOR_SPACES,
  normalizeOrigin2D,
  normalizeCanvasConfiguration,
  createBrowserSurfaceClasses,
  createNativeBrowserCanvasBackend,
} from './vendor/webgpu/index.js';
export { createDoeNamespace } from './vendor/doe-namespace.js';
