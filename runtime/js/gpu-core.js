// The device-side record behind a GPUDevice: driver, limits, error scopes, loss, and native object lifetime.
// Every frontend state record points to one of these.
import { LOCAL_COMPILER } from './compiler-local.js';
import { DRIVER_ERROR, DriverError } from './driver-contract.js';
import { DriverFence } from './driver-fence.js';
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
  constructor({
    driver, features, limits, isSoftware, shaderStore = null, wgslCompiler = LOCAL_COMPILER, isSwitchable = false,
  }) {
    this.fence = isSwitchable ? new DriverFence(driver, this) : null;
    this.driver = this.fence?.front ?? driver;
    this.features = features;
    this.limits = limits;
    this.isSoftware = isSoftware;
    this.shaderStore = shaderStore;
    this.wgslCompiler = wgslCompiler; // of new shader modules
    this.target = null; // the public GPUDevice, set once
    this.lostInfo = null;
    this.lost = new Promise(resolve => { this.resolveLost = resolve; });
    this.scopes = []; // innermost last: { filter, error, order, open, finish }, see noteCall()
    this.calls = 0; // numbers the calls that can fail, for the order of their errors
    this.resumed = null; // the note of the held call that runs now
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
    const { scopes, order } = this.resumed ?? { scopes: this.scopes, order: ++this.calls };
    for (let i = scopes.length - 1; i >= 0; i--) {
      const scope = scopes[i];
      if (scope.filter !== kind) continue;
      // The first call that failed, which a held call can still turn out to be.
      if (order < scope.order) Object.assign(scope, { error: new ERROR_CLASSES[kind](message), order });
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

  pushScope(filter) { this.scopes.push({ filter, error: null, order: Infinity, open: 0, finish: null }); }

  popScope() {
    if (this.lostInfo !== null) {
      this.scopes.pop();
      return Promise.resolve(null);
    }
    if (this.scopes.length === 0) return Promise.reject(operationError('There is no error scope to pop'));
    const scope = this.scopes.pop();
    if (scope.open === 0) return Promise.resolve(scope.error);
    return new Promise(resolve => { scope.finish = () => resolve(scope.error); });
  }

  // === Calls whose outcome comes later, see driver-fence.js ===

  /** Remember which scopes are open at this call. They give no answer before conclude(). */
  noteCall() {
    const note = { order: ++this.calls, scopes: [...this.scopes] };
    for (const scope of note.scopes) scope.open++;
    return note;
  }

  /** Run a noted call. Its errors go to the scopes of the note. */
  resume(note, run, isPromised) {
    this.resumed = note;
    try {
      run();
    } catch (error) {
      if (isPromised) this.breakPromise(error);
      // Anything else would stop the calls behind this one, and there is no caller to throw it at.
      else this.capture(String(error?.code).startsWith('DOE_JS_') ? error : new DriverError(DRIVER_ERROR.INTERNAL, String(error)));
    } finally {
      this.resumed = null;
      this.conclude(note);
    }
  }

  /** The outcome of a noted call is known. Does nothing the second time. */
  conclude(note) {
    for (const scope of note.scopes.splice(0)) if (--scope.open === 0) scope.finish?.();
  }

  /**
   * The driver refused work that the app was told is taken. The app can no longer react, so the device is lost. The driver
   * may have reported that itself. A scope that the app popped before gets the error. One that is still open gives null, like
   * all scopes after a loss; the message of the loss names the reason in both cases.
   */
  breakPromise(error) {
    const isKnown = error?.code === DRIVER_ERROR.DEVICE_LOST || error?.code === DRIVER_ERROR.OUT_OF_MEMORY;
    const cause = isKnown ? error : new DriverError(DRIVER_ERROR.INTERNAL, error?.message ?? String(error), { cause: error });
    if (cause.code === DRIVER_ERROR.DEVICE_LOST) this.lose('unknown', cause.message);
    else this.lose('unknown', `an accepted submission could not run: ${cause.message}`, cause);
  }

  // === Loss ===

  /** `cause` is an error of the driver that the app has not seen. It gets that error first. */
  lose(reason, message, cause = null) {
    if (this.lostInfo !== null) return;
    if (cause !== null) this.report(errorKind(cause), cause.message);
    this.lostInfo = createLostInfo(reason, message);
    if (this.resumed !== null) this.conclude(this.resumed);
    this.fence?.drop(message);
    this.resolveLost(this.lostInfo); // after the scopes that waited for held calls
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
