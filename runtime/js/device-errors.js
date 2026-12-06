// Device-local error scopes retain the stack from operation invocation through completion.
const EMPTY_STACK = Object.freeze([]);

class GPUError extends Error {
  constructor(message) { super(message); this.name = new.target.name; }
}
class GPUValidationError extends GPUError {}
class GPUOutOfMemoryError extends GPUError {}
class GPUInternalError extends GPUError {}
class GPUDeviceLostInfo {
  constructor(reason, message) {
    this.reason = reason ?? 'unknown';
    this.message = message ?? '';
  }
}
class GPUUncapturedErrorEvent extends Event {
  constructor(type, init = {}) {
    super(type, { cancelable: Boolean(init?.cancelable) });
    this.error = init?.error ?? null;
  }
}

function createDeviceErrors(target) {
  const scopes = [];
  let resolveLost;
  let lostInfo = null;
  const lost = new Promise(resolve => { resolveLost = resolve; });
  const types = new Map([
    ['validation', GPUValidationError], ['out-of-memory', GPUOutOfMemoryError], ['internal', GPUInternalError],
  ]);

  function report(stack, kind, error, fromTracked = false) {
    if (lostInfo !== null && !fromTracked) return;
    const scope = stack.findLast(entry => entry.filter === kind);
    const value = new (types.get(kind))(error.message);
    if (scope) {
      scope.error ??= value;
    } else if (lostInfo === null) {
      queueMicrotask(() => {
        if (lostInfo !== null) return;
        const event = new GPUUncapturedErrorEvent('uncapturederror', { error: value, cancelable: true });
        target.dispatchEvent(event);
      });
    }
  }

  function classify(error) {
    if (error?.code === 'DOE_JS_VALIDATION') return 'validation';
    if (error?.code === 'DOE_JS_OUT_OF_MEMORY') return 'out-of-memory';
    return 'internal';
  }

  function track(promise, stack = scopes.length ? scopes.slice() : EMPTY_STACK) {
    const settled = promise.then(undefined, error => report(stack, classify(error), error, true));
    if (stack.length > 0) {
      for (const scope of stack) {
        scope.pending ??= new Set();
        scope.pending.add(settled);
      }
      settled.then(() => {
        for (const scope of stack) scope.pending?.delete(settled);
      });
    }
    return promise;
  }

  let listener = null;
  const listenerWrapper = (event) => {
    listener?.call(target, event);
  };
  Object.defineProperty(target, 'onuncapturederror', {
    get() { return listener; },
    set(value) {
      const next = typeof value === 'function' ? value : null;
      if (next && !listener) target.addEventListener('uncapturederror', listenerWrapper);
      else if (!next && listener) target.removeEventListener('uncapturederror', listenerWrapper);
      listener = next;
    },
  });
  Object.assign(target, {
    lost,
    pushErrorScope(filter) {
      const key = String(filter);
      if (!types.has(key)) throw new TypeError('Unknown GPUErrorFilter');
      scopes.push({ filter: key, error: null, pending: null });
    },
    async popErrorScope() {
      if (lostInfo !== null) {
        scopes.pop();
        return null;
      }
      const scope = scopes.pop();
      if (!scope) throw new DOMException('No error scope to pop', 'OperationError');
      if (scope.pending && scope.pending.size > 0) {
        await Promise.all(scope.pending);
      }
      return scope.error;
    },
  });
  return {
    capture(error) { report(scopes, classify(error), error); },
    validation(message) { report(scopes, 'validation', new Error(message)); },
    track,
    isLost() { return lostInfo !== null; },
    lose(reason, message) {
      if (lostInfo !== null) return lostInfo;
      lostInfo = Object.freeze({ reason: reason ?? 'unknown', message: message ?? '' });
      resolveLost(lostInfo);
      return lostInfo;
    },
  };
}
export {
  createDeviceErrors,
  GPUError,
  GPUValidationError,
  GPUOutOfMemoryError,
  GPUInternalError,
  GPUDeviceLostInfo,
  GPUUncapturedErrorEvent,
};
