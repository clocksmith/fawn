// Device-local error scopes retain the stack from operation invocation through completion.
class GPUError extends Error {
  constructor(message) { super(message); this.name = new.target.name; }
}
class GPUValidationError extends GPUError {}
class GPUOutOfMemoryError extends GPUError {}
class GPUInternalError extends GPUError {}

function createDeviceErrors(target) {
  const scopes = [];
  let resolveLost;
  const lost = new Promise(resolve => { resolveLost = resolve; });
  const types = new Map([
    ['validation', GPUValidationError], ['out-of-memory', GPUOutOfMemoryError], ['internal', GPUInternalError],
  ]);

  function report(stack, kind, error) {
    const scope = stack.findLast(entry => entry.filter === kind);
    const value = new (types.get(kind))(error.message);
    if (scope) {
      scope.error ??= value;
    } else {
      queueMicrotask(() => {
        const event = new Event('uncapturederror', { cancelable: true });
        Object.defineProperty(event, 'error', { value, enumerable: true });
        target.dispatchEvent(event);
      });
    }
  }

  function classify(error) {
    if (error.code === 'DOE_JS_VALIDATION') return 'validation';
    if (error.code === 'DOE_JS_OUT_OF_MEMORY') return 'out-of-memory';
    return 'internal';
  }

  function track(promise, stack = scopes.slice()) {
    const settled = promise.then(undefined, error => report(stack, classify(error), error));
    for (const scope of stack) scope.pending.add(settled);
    settled.then(() => { for (const scope of stack) scope.pending.delete(settled); });
    return promise;
  }

  let listener = null;
  Object.defineProperty(target, 'onuncapturederror', {
    get() { return listener; },
    set(value) {
      if (listener) target.removeEventListener('uncapturederror', listener);
      listener = typeof value === 'function' ? value : null;
      if (listener) target.addEventListener('uncapturederror', listener);
    },
  });
  Object.assign(target, {
    lost,
    pushErrorScope(filter) {
      if (!types.has(filter)) throw new TypeError('Unknown GPUErrorFilter');
      scopes.push({ filter, error: null, pending: new Set() });
    },
    async popErrorScope() {
      const scope = scopes.pop();
      if (!scope) throw new DOMException('No error scope to pop', 'OperationError');
      await Promise.all(scope.pending);
      return scope.error;
    },
  });
  return {
    capture(error) { report(scopes, classify(error), error); },
    validation(message) { report(scopes, 'validation', new Error(message)); },
    track,
    lose(reason, message) { resolveLost(Object.freeze({ reason, message })); },
  };
}
export { createDeviceErrors, GPUError, GPUValidationError, GPUOutOfMemoryError, GPUInternalError };
