// Shared native-device admission for integration entrypoints.

import { providerInfo, setupGlobals } from '../../src/index.js';
import { isInvalid } from '../../src/js-runtime.js';

const SKIPPABLE_PROVIDER_FAILURE_REASON = 'native_addon_unavailable';
const NATIVE_BACKENDS = Object.freeze({ darwin: 'metal', linux: 'vulkan', win32: 'd3d12' });

function nativeTestBackend(platform = process.platform) {
  const backend = NATIVE_BACKENDS[platform];
  if (!backend) throw new Error(`No native integration backend for ${platform}`);
  return backend;
}

// Some behaviour tests also check a C runtime internal. Such a check asks this
// first; the WebGPU behaviour around it runs on every runtime.
function isCRuntime() {
  return providerInfo().runtime === 'c';
}

/** Whether the runtime holds this WebGPU object to be invalid, which WebGPU itself never shows directly. */
function isInvalidObject(object) {
  return isCRuntime() ? object._invalid === true : isInvalid(object);
}

/** The WebGPU interface an object belongs to. */
function interfaceName(object) {
  return isCRuntime() ? object._resourceLabel : object[Symbol.toStringTag];
}

function isSkippableNativeAvailabilityError(error) {
  return error?.providerFailureReason === SKIPPABLE_PROVIDER_FAILURE_REASON;
}

function exitSkipped(label, reason) {
  console.log(`${label}: skipped (${reason})`);
  process.exit(0);
}

async function requestNativeDeviceOrSkip(label) {
  try {
    setupGlobals();
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) {
      exitSkipped(label, 'GPU adapter unavailable');
    }
    return await adapter.requestDevice();
  } catch (error) {
    if (isSkippableNativeAvailabilityError(error)) {
      exitSkipped(label, 'native add-on unavailable');
    }
    throw error;
  }
}

export {
  interfaceName,
  isCRuntime,
  isInvalidObject,
  nativeTestBackend,
  isSkippableNativeAvailabilityError,
  requestNativeDeviceOrSkip,
};
