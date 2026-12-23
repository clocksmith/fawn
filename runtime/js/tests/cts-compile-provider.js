// A CTS provider that only compiles. It runs `webgpu:shader,validation,*` without a GPU: the compiler decides
// every result, and anything that would need a device throws, so such a case fails instead of passing.
import { WGSLError } from '../wgsl-error.js';
import { checkWGSL } from '../wgsl-check.js';
import { ENABLES, LANGUAGE_FEATURES } from '../wgsl-names.js';

class GPUError { constructor(message) { this.message = message; } }
class GPUValidationError extends GPUError {}
class GPUInternalError extends GPUError {}
class GPUOutOfMemoryError extends GPUError {}

const FEATURES = [...Object.values(ENABLES), 'core-features-and-limits'];
// Large enough for every shader in the suite; the compiler does not read limits.
const LIMITS = new Proxy({}, { get: (_, name) => (typeof name === 'string' && name.startsWith('min') ? 256 : 65536) });
const unsupported = name => { throw new Error(`the compile-only provider has no ${name}`); };
const closed = object => new Proxy(object, {
  get(target, name) {
    if (name in target || typeof name === 'symbol' || name === 'then' || name === 'toJSON') return Reflect.get(target, name);
    return unsupported(name);
  },
});

class CompileDevice extends EventTarget {
  #scopes = [];
  limits = LIMITS;
  label = '';
  #lose;
  lost = new Promise(resolve => { this.#lose = resolve; });
  queue = closed({ onSubmittedWorkDone: async () => {}, label: '' });
  onuncapturederror = null;
  constructor(features) {
    super();
    this.features = new Set(['core-features-and-limits', ...features]);
  }
  destroy() { this.#lose({ reason: 'destroyed', message: '' }); }
  pushErrorScope(filter) { this.#scopes.push({ filter, error: null }); }
  async popErrorScope() {
    if (!this.#scopes.length) throw new DOMException('no error scope to pop', 'OperationError');
    return this.#scopes.pop().error;
  }
  #report(message) {
    const scope = this.#scopes.findLast(item => item.filter === 'validation');
    if (!scope) throw new Error(`uncaptured validation error: ${message}`);
    scope.error ??= new GPUValidationError(message);
  }
  createShaderModule({ code }) {
    let messages = [], module = null;
    try {
      module = checkWGSL(code, this.features);
      messages = module.messages;
    } catch (error) {
      if (!(error instanceof WGSLError)) throw error;
      messages = [{ type: 'error', message: error.message, line: error.line, column: error.column }];
      this.#report(error.message);
    }
    const info = { messages: messages.map(({ type, message, line = 0, column = 0 }) =>
      ({ type, message, lineNum: line, linePos: column, offset: 0, length: 0 })) };
    return { module, label: '', getCompilationInfo: async () => info };
  }
}

export function create() {
  Object.assign(globalThis, { GPUError, GPUValidationError, GPUInternalError, GPUOutOfMemoryError });
  const adapter = closed({
    features: new Set(FEATURES), limits: LIMITS, isFallbackAdapter: false,
    info: { vendor: 'doe', architecture: 'none', device: 'compile-only', description: '', isFallbackAdapter: false,
      subgroupMinSize: 4, subgroupMaxSize: 128 },
    requestDevice: async ({ requiredFeatures = [] } = {}) => new CompileDevice(requiredFeatures),
  });
  return closed({ requestAdapter: async () => adapter, getPreferredCanvasFormat: () => 'bgra8unorm',
    wgslLanguageFeatures: new Set(LANGUAGE_FEATURES) });
}
