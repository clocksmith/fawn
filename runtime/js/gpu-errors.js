// WebGPU error interfaces and the per-device error scope stack.
import { DRIVER_ERROR } from './driver-contract.js';
import { defineInterface } from './gpu-object.js';
import { requireArguments, required, toDictionary, toEnum, toUSVString } from './webidl.js';

class GPUError {
  #message;

  constructor(message) {
    if (new.target === GPUError) throw new TypeError('Illegal constructor');
    requireArguments(arguments.length, 1, new.target.name);
    this.#message = toUSVString(message);
  }

  get message() { return this.#message; }
  toString() { return `${this.constructor.name}: ${this.#message}`; }
}
class GPUValidationError extends GPUError {}
class GPUOutOfMemoryError extends GPUError {}
class GPUInternalError extends GPUError {}
defineInterface(GPUError);
for (const Class of [GPUValidationError, GPUOutOfMemoryError, GPUInternalError]) defineInterface(Class);

const ERROR_CLASSES = Object.freeze({
  'validation': GPUValidationError, 'out-of-memory': GPUOutOfMemoryError, 'internal': GPUInternalError,
});
const ERROR_FILTERS = Object.freeze(new Set(Object.keys(ERROR_CLASSES)));
const PIPELINE_ERROR_REASONS = Object.freeze(new Set(['validation', 'internal']));

/** Bun gives a DOMException no stack. Web IDL asks for one wherever other errors have it. */
function ensureStack(error, caller) {
  if (typeof error.stack === 'string') return;
  const trace = {};
  Error.captureStackTrace(trace, caller);
  const frames = trace.stack.split('\n').slice(1);
  const value = [`${error.name}: ${error.message}`, ...frames].join('\n');
  Object.defineProperty(error, 'stack', { value, writable: true, configurable: true });
}

/** `options` is a name, or `{ name, cause }`. */
function domException(message, options) {
  const error = new DOMException(message, options);
  ensureStack(error, domException);
  return error;
}

class GPUPipelineError extends DOMException {
  #reason;

  constructor(message, options) {
    requireArguments(arguments.length, 2, 'GPUPipelineError');
    super(message === undefined ? '' : `${message}`, 'GPUPipelineError');
    ensureStack(this, GPUPipelineError);
    this.#reason = toEnum(required(toDictionary(options, 'options').reason, 'options.reason'), PIPELINE_ERROR_REASONS,
      'options.reason');
  }

  get reason() { return this.#reason; }
}
defineInterface(GPUPipelineError);

const LOST_INFO = Symbol('lost info');
class GPUDeviceLostInfo {
  #reason;
  #message;

  constructor(key, reason, message) {
    if (key !== LOST_INFO) throw new TypeError('Illegal constructor');
    this.#reason = reason;
    this.#message = message;
  }

  get reason() { return this.#reason; }
  get message() { return this.#message; }
}
defineInterface(GPUDeviceLostInfo);
const createLostInfo = (reason, message) => new GPUDeviceLostInfo(LOST_INFO, reason, message);

class GPUUncapturedErrorEvent extends Event {
  #error;

  constructor(type, init) {
    requireArguments(arguments.length, 2, 'GPUUncapturedErrorEvent');
    super(type, init);
    const error = required(toDictionary(init, 'init').error, 'init.error');
    if (!(error instanceof GPUError)) throw new TypeError('init.error: expected a GPUError');
    this.#error = error;
  }

  get error() { return this.#error; }
}
defineInterface(GPUUncapturedErrorEvent);
// Deno's Event constructor writes a tag on each event, which a read-only tag on this class would refuse.
if (Object.hasOwn(new Event('probe'), Symbol.toStringTag)) {
  Object.defineProperty(GPUUncapturedErrorEvent.prototype, Symbol.toStringTag,
    { value: 'GPUUncapturedErrorEvent', writable: true, configurable: true });
}

/**
 * A failed device-side check. Validators throw it and the calling API method turns it into an error scope
 * entry. It is not an Error: no stack is needed, and collecting one would dominate the cost.
 */
class ValidationFailure {
  constructor(message) { this.message = message; }
}
function failValidation(path, message) {
  throw new ValidationFailure(`${path}: ${message}`);
}

/** The error scope filter for something a validator or driver threw. */
function errorKind(error) {
  if (error instanceof ValidationFailure || error?.code === DRIVER_ERROR.VALIDATION) return 'validation';
  return error?.code === DRIVER_ERROR.OUT_OF_MEMORY ? 'out-of-memory' : 'internal';
}

const abortError = message => domException(message, 'AbortError');
const operationError = message => domException(message, 'OperationError');

export {
  ERROR_CLASSES, ERROR_FILTERS, GPUDeviceLostInfo, GPUError, GPUInternalError, GPUOutOfMemoryError, GPUPipelineError,
  GPUUncapturedErrorEvent, GPUValidationError, ValidationFailure, abortError, createLostInfo, domException, errorKind,
  failValidation, operationError,
};
