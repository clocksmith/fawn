// doe-gpu — the JavaScript engine behind the package's provider functions.
//
// create() is synchronous, so the engine is loaded with createRequire, which
// shares the module instances an ordinary import of the engine would get.
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { PACKAGE_ROOT, WORKSPACE_ROOT, isInstalledPackageRoot } from './vendor/webgpu/platform-package.js';
import { globalsWithInterfaces, setupGlobalsOnTarget, buildProviderInfo } from './vendor/webgpu/shared/public-surface.js';
import { addValidityCheck } from './command-recording.js';
import { createOptions, runtimeError } from './webgpu-runtime.js';

const ENGINE_PACKAGE = '@clocksmith/doe-gpu-js-core';
const SETUP_PAGE = 'https://github.com/clocksmith/fawn/blob/main/packages/doe-gpu/RUNTIMES.md';
const WORKSPACE_ENGINE = resolve(WORKSPACE_ROOT, 'runtime/js/provider.js');
const LIBRARY_FLAVOR = 'doe-js';
const require = createRequire(import.meta.url);

let engine = null;
let engineSource = '';
// The host of the first GPU created here; providerInfo() reports it.
let running = null;
addValidityCheck(object => isInvalid(object));

// A source checkout runs its own engine; an installed package runs the
// installed companion. Neither stands in for the other.
function loadEngine() {
  if (engine) return engine;
  const source = !isInstalledPackageRoot(PACKAGE_ROOT) && existsSync(WORKSPACE_ENGINE) ? WORKSPACE_ENGINE : ENGINE_PACKAGE;
  try {
    engine = require(source);
  } catch (cause) {
    const missing = cause?.code === 'MODULE_NOT_FOUND' && source === ENGINE_PACKAGE;
    const outdated = cause?.code === 'ERR_REQUIRE_ESM';
    let reason = cause.message;
    if (missing) {
      reason = `${ENGINE_PACKAGE} is not installed. `
        + `It is not on npm yet; ${SETUP_PAGE} says how to install it from source`;
    } else if (outdated) {
      reason = 'this Node.js cannot load ES modules synchronously; use 20.19, 22.12 or newer';
    }
    throw Object.assign(runtimeError('DOE_RUNTIME_UNAVAILABLE', `the JavaScript runtime cannot start: ${reason}.`), { cause });
  }
  engineSource = source;
  return engine;
}

function startEngine(use) {
  const loaded = loadEngine();
  try {
    return use(loaded);
  } catch (cause) {
    const message = `the JavaScript runtime cannot start: ${cause.message}`;
    throw Object.assign(runtimeError('DOE_RUNTIME_UNAVAILABLE', message), { cause });
  }
}

// Adapters of the C runtime have a destroy(), which is no part of WebGPU. So
// it goes on what this package hands out, not on the engine's GPUAdapter.
function addAdapterDestroy(gpu) {
  const request = gpu.requestAdapter;
  async function requestAdapter(options) {
    const adapter = await request.call(gpu, options);
    if (adapter) hide(adapter, 'destroy', function destroy() { engine.releaseAdapter(adapter); });
    return adapter;
  }
  return hide(gpu, 'requestAdapter', requestAdapter);
}

const hide = (target, name, value) =>
  Object.defineProperty(target, name, { value, writable: true, configurable: true });

function create(createArgs = null) {
  return startEngine(({ createGPU, resolveHost }) => {
    const host = resolveHost(createOptions(createArgs));
    const gpu = createGPU({ ...host, abiPath: host.libraryPath });
    running ??= host;
    return addAdapterDestroy(gpu);
  });
}

const globals = globalsWithInterfaces(() => loadEngine().interfaces);

function setupGlobals(target, gpu, options) {
  return setupGlobalsOnTarget(target, gpu, { ...globals, ...loadEngine().interfaces }, options);
}

function providerInfo() {
  let host = running;
  let loadError = '';
  try {
    host ??= startEngine(({ resolveHost }) => resolveHost());
  } catch (error) {
    loadError = error.message;
  }
  return {
    ...buildProviderInfo({
      loaded: host !== null,
      loadError,
      doeNative: false,
      libraryFlavor: LIBRARY_FLAVOR,
      doeLibraryPath: host?.libraryPath ?? '',
      buildMetadataSource: 'none',
      buildMetadataPath: '',
      leanVerifiedBuild: null,
      proofArtifactSha256: null,
    }),
    javascriptEngine: { source: engineSource, backend: host?.backend ?? null, adapterType: host?.adapterType ?? null },
  };
}

/** Whether the engine knows this WebGPU object to be invalid. */
function isInvalid(object) {
  return engine !== null && engine.isInvalid(object);
}

/** Whether a device of this engine is lost. */
function isLost(device) {
  return engine.isLost(device);
}

/** Run a finished command buffer without using it up. False when it was refused; the device has the error. */
function submitRecorded(device, commandBuffer) {
  return engine.submitRecorded(device.queue, [commandBuffer]);
}

/** Whether the device's driver compiles commands once and runs them many times. */
function canRecordCommands(device) {
  return engine.canRecordCommands(device.queue);
}

/** Compile a command buffer for repeated runs, which spends it. Null when it was refused; the device has the error. */
function recordCommands(device, commandBuffer) {
  return engine.recordCommands(device.queue, [commandBuffer]);
}

/**
 * Give a bind group this package made for itself a destroy(), as the C runtime's have. WebGPU leaves bind groups to
 * garbage collection. Other resources are returned as they are.
 */
function addBindGroupDestroy(resource) {
  if (!(resource instanceof engine.interfaces.GPUBindGroup)) return resource;
  return hide(resource, 'destroy', function destroy() { engine.releaseBindGroup(resource); });
}

/** Whether `device` came from the JavaScript engine in this process. */
function ownsDevice(device) {
  return engine !== null && engine.isDevice(device);
}

function preflightShaderSource(code) {
  return loadEngine().preflightShaderSource(code);
}

export {
  addBindGroupDestroy, canRecordCommands, create, globals, isInvalid, isLost, ownsDevice, preflightShaderSource,
  providerInfo, recordCommands, setupGlobals, submitRecorded,
};
