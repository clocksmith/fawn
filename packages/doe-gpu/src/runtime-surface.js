// doe-gpu — one provider surface over the runtime this process chose.
//
// Entry points pass the C provider they always had; every function here goes to
// it or to the JavaScript engine, by the choice in webgpu-runtime.js.
import * as js from './js-runtime.js';
import { requestAdapterFromCreate, requestDeviceFromRequestAdapter } from './vendor/webgpu/shared/public-surface.js';
import { runtimeError, startWebgpuRuntime, webgpuRuntime } from './webgpu-runtime.js';

const isJavaScript = () => webgpuRuntime().runtime === 'js';

function refuseOnJavaScript(name) {
  if (isJavaScript()) {
    throw runtimeError('DOE_RUNTIME_UNSUPPORTED',
      `${name} belongs to the C runtime; this process runs WebGPU on JavaScript (runtime "js").`);
  }
}

/** Bind the package's provider functions to `native`, the entry's C provider. */
function createRuntimeSurface(native) {
  function create(createArgs = null) {
    return startWebgpuRuntime(createArgs, runtime => (runtime === 'js' ? js : native).create(createArgs));
  }

  function setupGlobals(target = globalThis, createArgs = null) {
    return startWebgpuRuntime(createArgs, runtime => (runtime === 'js'
      ? js.setupGlobals(target, js.create(createArgs)) : native.setupGlobals(target, createArgs)));
  }

  async function requestAdapter(adapterOptions = undefined, createArgs = null) {
    return requestAdapterFromCreate(create, adapterOptions, createArgs);
  }

  async function requestDevice(options = {}) {
    return requestDeviceFromRequestAdapter(requestAdapter, options);
  }

  /** How the selected runtime resolved, with its name and why it was selected. */
  function providerInfo() {
    const { runtime, reason } = webgpuRuntime();
    const info = runtime === 'js' ? js.providerInfo() : native.providerInfo();
    return { ...info, runtime, runtimeSelectionReason: reason };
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
