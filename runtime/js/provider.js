// Doe JS entry: explicit raw devices, and a GPU object that picks this machine's backend.
import { createGPU as createAdapterGPU, GPUAdapterInfo } from './provider-adapter.js';
import { GPUDevice } from './buffer-device.js';
import {
  GPUDeviceLostInfo, GPUError, GPUInternalError, GPUOutOfMemoryError, GPUUncapturedErrorEvent, GPUValidationError,
} from './device-errors.js';
import { currentHost, hostModule, platformBackend, resolveHostLibrary } from './host-library.js';
import { WGSLError, parseWGSL } from './wgsl-parse.js';
import { validateWGSL } from './wgsl.js';

const BACKENDS = Object.freeze(['metal', 'vulkan', 'd3d12']);
const ADAPTER_TYPES = Object.freeze(['hardware', 'software']);
// Metal exposes no CPU device, so a fallback adapter cannot exist there.
const SOFTWARE_BACKENDS = Object.freeze(['vulkan', 'd3d12']);
const PREFERRED_CANVAS_FORMAT = 'bgra8unorm';
// `navigator.gpu.wgslLanguageFeatures` is one object for the life of the GPU.
// The compiler does not publish its list yet, so none is claimed.
const WGSL_LANGUAGE_FEATURES = Object.freeze(new Set());

/** The host module that opens `backend` on this JavaScript host. */
async function loadHostModule(backend) {
  return import(`./${hostModule(backend)}`);
}

/** Open a device on an explicitly selected backend; `options` go to its host module. */
async function requestRawDevice(options) {
  if (!options || !BACKENDS.includes(options.backend)) {
    throw new TypeError('Select a Doe JS backend: metal, vulkan, or d3d12');
  }
  const host = await loadHostModule(options.backend);
  return host.requestRawDevice({ ...options, abiPath: resolveHostLibrary(options) });
}

/** Adapter discovery on an explicitly selected backend and adapter type. */
function createGPU(options) {
  if (BACKENDS.includes(options?.backend)) hostModule(options.backend);
  return createAdapterGPU(options);
}

/**
 * Settle the backend, adapter type and library once, from the options, then the
 * environment, then this machine. Throws when any of them cannot be used.
 */
function resolveHost(options = {}) {
  const backend = options.backend ?? (process.env.DOE_JS_BACKEND || platformBackend());
  if (!BACKENDS.includes(backend)) {
    throw new TypeError(`Doe JS backend must be one of ${BACKENDS.join(', ')}; got ${JSON.stringify(backend)}`);
  }
  const adapterType = options.adapterType ?? (process.env.DOE_JS_ADAPTER_TYPE || 'hardware');
  if (!ADAPTER_TYPES.includes(adapterType)) {
    throw new TypeError(`Doe JS adapterType must be one of ${ADAPTER_TYPES.join(', ')}; got ${JSON.stringify(adapterType)}`);
  }
  if (adapterType === 'software' && !SOFTWARE_BACKENDS.includes(backend)) {
    throw new TypeError(`Doe JS has no software adapter on ${backend}`);
  }
  const host = currentHost();
  hostModule(backend, host);
  return Object.freeze({ backend, adapterType, host, libraryPath: resolveHostLibrary({ backend, host, abiPath: options.abiPath }) });
}

/** Hardware adapters unless the host or the request asks for software. */
class GPU {
  #host;
  #adapters = new Map();

  constructor(host) {
    this.#host = host;
  }

  get wgslLanguageFeatures() {
    return WGSL_LANGUAGE_FEATURES;
  }

  getPreferredCanvasFormat() {
    return PREFERRED_CANVAS_FORMAT;
  }

  async requestAdapter(options) {
    const adapterType = options?.forceFallbackAdapter ? 'software' : this.#host.adapterType;
    if (adapterType === 'software' && !SOFTWARE_BACKENDS.includes(this.#host.backend)) return null;
    return this.#source(adapterType).requestAdapter(options);
  }

  #source(adapterType) {
    let source = this.#adapters.get(adapterType);
    if (!source) {
      source = createGPU({ backend: this.#host.backend, adapterType, abiPath: this.#host.libraryPath });
      this.#adapters.set(adapterType, source);
    }
    return source;
  }
}

/** A GPU for this machine. Options: backend, adapterType ("hardware" or "software") and abiPath. */
function createHostGPU(options) {
  return new GPU(resolveHost(options));
}

/** Check WGSL without a device, in the package's preflight result shape. */
function preflightShaderSource(code) {
  let stage = 'parser';
  try {
    parseWGSL(code);
    stage = 'sema';
    validateWGSL(code);
    return { ok: true, stage: '', kind: '', message: '', reasons: [] };
  } catch (error) {
    if (!(error instanceof WGSLError)) throw error;
    const { code: kind, message, line, column } = error;
    return { ok: false, stage, kind, message, reasons: [message], line, column };
  }
}

/** The interface objects WebGPU code expects as globals. */
const interfaces = Object.freeze({
  GPU, GPUAdapterInfo, GPUDevice, GPUDeviceLostInfo, GPUError, GPUInternalError, GPUOutOfMemoryError,
  GPUUncapturedErrorEvent, GPUValidationError,
});

export { createGPU, createHostGPU, interfaces, preflightShaderSource, requestRawDevice, resolveHost };
