// doe-gpu — one provider surface over the runtime this process chose.
//
// Entry points pass the C provider they always had; every function here goes to
// it or to the JavaScript engine, by the choice in webgpu-runtime.js.
import * as js from './js-runtime.js';
import {
  globalsWithInterfaces, requestAdapterFromCreate, requestDeviceFromRequestAdapter,
} from './vendor/webgpu/shared/public-surface.js';
import { RUNTIME_VARIABLE, replacesGlobals, runtimeError, startWebgpuRuntime, webgpuRuntime } from './webgpu-runtime.js';

// The GPU objects this package made: any other navigator.gpu is the host's.
const created = new WeakSet();
let hasReportedHost = false;

const isJavaScript = () => webgpuRuntime().runtime === 'js';

function refuseOnJavaScript(name) {
  if (isJavaScript()) {
    throw runtimeError('DOE_RUNTIME_UNSUPPORTED',
      `${name} belongs to the C runtime; this process runs WebGPU on JavaScript (runtime "js").`);
  }
}

/** Say once that navigator.gpu is not ours, because nothing else would show it. */
function reportHostGpu() {
  if (hasReportedHost) return;
  hasReportedHost = true;
  console.warn("doe-gpu: navigator.gpu stays this host's own WebGPU, not Doe's. "
    + `To use Doe, set ${RUNTIME_VARIABLE} to c or js, or pass { globals: 'replace' } to setupGlobals().`);
}

/** Whose WebGPU an app gets from navigator.gpu now: "doe", "host", or null without one. */
function navigatorGpuOwner(navigator) {
  if (!navigator?.gpu) return null;
  return created.has(navigator.gpu) ? 'doe' : 'host';
}

/** Bind the package's provider functions to `native`, the entry's C provider. */
function createRuntimeSurface(native) {
  function create(createArgs = null) {
    const gpu = startWebgpuRuntime(createArgs, runtime => (runtime === 'js' ? js : native).create(createArgs));
    created.add(gpu);
    return gpu;
  }

  function setupGlobals(target = globalThis, createArgs = null) {
    const replace = replacesGlobals(createArgs) && navigatorGpuOwner(target.navigator) !== 'doe';
    const gpu = startWebgpuRuntime(createArgs, runtime => (runtime === 'js'
      ? js.setupGlobals(target, js.create(createArgs), { replace }) : native.setupGlobals(target, createArgs, { replace })));
    created.add(gpu);
    if (navigatorGpuOwner(target.navigator) === 'host') reportHostGpu();
    return gpu;
  }

  const globals = globalsWithInterfaces(() => (isJavaScript() ? js : native).globals);

  async function requestAdapter(adapterOptions = undefined, createArgs = null) {
    return requestAdapterFromCreate(create, adapterOptions, createArgs);
  }

  async function requestDevice(options = {}) {
    return requestDeviceFromRequestAdapter(requestAdapter, options);
  }

  /** How the selected runtime resolved, why it was selected, and whose WebGPU navigator.gpu is. */
  function providerInfo() {
    const { runtime, reason } = webgpuRuntime();
    const info = runtime === 'js' ? js.providerInfo() : native.providerInfo();
    return { ...info, runtime, runtimeSelectionReason: reason, navigatorGpu: navigatorGpuOwner(globalThis.navigator) };
  }

  // Facts about the C provider's native paths have no JavaScript counterpart:
  // the JavaScript runtime answers as a provider that lacks the fast path does.
  const nativeOnly = (name, absent) => (...args) => (isJavaScript() ? absent : native[name](...args));
  // Asking the JavaScript runtime to do one of these is an error.
  const nativeAction = name => (...args) => {
    refuseOnJavaScript(name);
    return native[name](...args);
  };

  return {
    create,
    createInstance: create,
    globals,
    setupGlobals,
    requestAdapter,
    requestDevice,
    providerInfo,
    preflightShaderSource: code => (isJavaScript() ? js : native).preflightShaderSource(code),
    nativeFastPathInfo: nativeOnly('nativeFastPathInfo', null),
    nativeQueueSyncInfo: nativeOnly('nativeQueueSyncInfo', null),
    nativePipelineCacheInfo: nativeOnly('nativePipelineCacheInfo', null),
    packagePipelineCacheFlush: nativeOnly('packagePipelineCacheFlush', false),
    prewarmPreparedDispatches: nativeOnly('prewarmPreparedDispatches',
      Object.freeze({ available: false, requestedCount: 0, preparedCount: 0 })),
    createNativeDirect: nativeAction('createNativeDirect'),
    createCanvasContext: nativeAction('createCanvasContext'),
    setNativeTimeoutMs: nativeAction('setNativeTimeoutMs'),
    providerDiagnostics: nativeAction('providerDiagnostics'),
    createDoeRuntime(options = {}) {
      // The command-line runner is a C program; naming it explicitly is allowed.
      if (options.runtime === undefined) refuseOnJavaScript('createDoeRuntime');
      return native.createDoeRuntime(options);
    },
  };
}

export { createRuntimeSurface };
