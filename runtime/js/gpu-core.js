// The device-side record behind a GPUDevice: driver, limits, error scopes, loss, and native object lifetime.
// Every frontend state record points to one of these.
import { LOCAL_COMPILER } from './compiler-local.js';
import { DRIVER_ERROR } from './driver-contract.js';
import {
  ERROR_CLASSES, GPUUncapturedErrorEvent, ValidationFailure, createLostInfo, errorKind, failValidation, operationError,
} from './gpu-errors.js';
import { formatCapabilities, TEXTURE_FORMATS } from './texture-formats.js';
import { RangePool } from './gpu-range-pool.js';

const INTERFACE_LABELS = Object.freeze({
  validation: 'validation',
  'out-of-memory': 'out of memory',
  internal: 'internal',
});

class DeviceCore {
  constructor({ driver, features, limits, isSoftware, shaderStore = null, wgslCompiler = LOCAL_COMPILER }) {
    this.driver = driver;
    this.features = features;
    this.limits = limits;
    this.isSoftware = isSoftware;
    this.shaderStore = shaderStore;
    this.wgslCompiler = wgslCompiler; // of new shader modules
    this.target = null; // the public GPUDevice, set once
    this.lostInfo = null;
    this.lost = new Promise(resolve => { this.resolveLost = resolve; });
    this.scopes = [];
    this.isClosed = false;
    this.onClose = null;
    // Changes whenever a resource is destroyed, mapped or unmapped, so passed submit checks can be cached.
    this.resourceEpoch = 1;
    this.formats = new Map();
    this.layouts = new Map(); // bind group layout key -> WeakRef of the shared record
    this.registries = new Map();
    this.pendingMaps = new Set();
    this.pendingWaits = new Set(); // the `resolve` of every onSubmittedWorkDone() that still waits, oldest first
    this.mappedBuffers = new Set();
    this.ranges = new RangePool(driver);
    this.internal = null; // InternalPasses, set with the public device
  }

  get isLost() { return this.lostInfo !== null; }

  // === Errors ===

  /** Send a message to the innermost matching error scope, or to `uncapturederror`. */
  report(kind, message) {
    if (this.lostInfo !== null) return;
    const { scopes } = this;
    for (let i = scopes.length - 1; i >= 0; i--) {
      if (scopes[i].filter !== kind) continue;
      scopes[i].error ??= new ERROR_CLASSES[kind](message);
      return;
    }
    const error = new ERROR_CLASSES[kind](message);
    // Not inside the call that failed, but before anything the app awaits, so that a refused shader is on the console
    // before the wrong result it causes.
    queueMicrotask(() => this.dispatchUncaptured(kind, error));
  }

  /** Also delivers an error that was reported just before the device was lost. */
  dispatchUncaptured(kind, error) {
    const event = new GPUUncapturedErrorEvent('uncapturederror', { error, cancelable: true });
    this.target.dispatchEvent(event);
    if (!event.defaultPrevented) console.warn(`WebGPU uncaptured ${INTERFACE_LABELS[kind]} error: ${error.message}`);
  }

  /** Report whatever a validator or the driver threw. Anything that is not a device error is a bug and is rethrown. */
  capture(error) {
    if (error instanceof ValidationFailure) this.report('validation', error.message);
    else if (error?.code === DRIVER_ERROR.DEVICE_LOST) {
      this.lose('unknown', error.message);
    } else if (typeof error?.code === 'string' && error.code.startsWith('DOE_JS_')) {
      this.report(errorKind(error), error.message);
    } else {
      throw error;
    }
  }

  pushScope(filter) { this.scopes.push({ filter, error: null }); }

  popScope() {
    if (this.lostInfo !== null) {
      this.scopes.pop();
      return Promise.resolve(null);
    }
    if (this.scopes.length === 0) return Promise.reject(operationError('There is no error scope to pop'));
    return Promise.resolve(this.scopes.pop().error);
  }

  // === Loss ===

  /** `cause` is an error of the driver that the app has not seen. It gets that error first. */
  lose(reason, message, cause = null) {
    if (this.lostInfo !== null) return;
    if (cause !== null) this.report(errorKind(cause), cause.message);
    this.lostInfo = createLostInfo(reason, message);
    this.resolveLost(this.lostInfo);
    for (const cancel of [...this.pendingMaps]) cancel(message);
    this.pendingMaps.clear();
    for (const resolve of this.pendingWaits) resolve();
    this.pendingWaits.clear();
    // The driver may be in the middle of the call that found a loss, but never of destroy(). Closing at once then
    // matters: a loop that awaits nothing slower than a promise gets no later turn, and its devices would pile up.
    if (reason === 'destroyed') this.close();
    else setImmediate(() => this.close());
  }

  /** Free the driver. Later finalizers must not call into it. */
  close() {
    if (this.isClosed) return;
    this.isClosed = true;
    this.ranges.clear();
    this.onClose?.();
    this.driver.close().catch(error => console.warn(`Closing the device failed: ${error.message}`));
  }

  // === Native object lifetime ===

  /** Release `native` with the driver method once `state` is unreachable. */
  releaseWhenUnused(state, method, native) {
    // V8 keeps a registered object until a full collection, so register none for nothing.
    if (this.driver[method] === undefined) return;
    let registry = this.registries.get(method);
    if (registry === undefined) {
      registry = new FinalizationRegistry(handle => this.release(method, handle));
      this.registries.set(method, registry);
    }
    registry.register(state, native, state);
  }

  /** Release now, for destroy(). */
  releaseNow(state, method, native) {
    if (this.driver[method] === undefined) return;
    this.registries.get(method).unregister(state);
    this.release(method, native);
  }

  release(method, native) {
    if (this.isClosed) return;
    try {
      this.driver[method](native);
    } catch (error) {
      this.capture(error);
    }
  }

  // === Checks shared by all create calls ===

  /** Capabilities of a format on this device. */
  format(name) {
    let caps = this.formats.get(name);
    if (caps === undefined) {
      caps = formatCapabilities(TEXTURE_FORMATS[name], this.features);
      this.formats.set(name, caps);
    }
    return caps;
  }
}

/** Names an object in an error message: its label when the app gave one. */
function describe(state, name) {
  return state.label ? `${name} "${state.label}"` : name;
}

/** Fail unless `state` is valid and belongs to `core`. */
function requireUsable(state, core, path) {
  if (state.device !== core) failValidation(path, 'belongs to another device');
  if (!state.valid) failValidation(path, `${describe(state, 'object')} is invalid`);
}

/** A format the device has not enabled is a TypeError, per the spec's feature rule for enum values. */
function requireFormatFeature(core, name, path) {
  const { info, available } = core.format(name);
  if (!available) throw new TypeError(`${path}: "${name}" needs the feature "${info.feature}"`);
  return name;
}

export { DeviceCore, describe, requireFormatFeature, requireUsable };
