// A CTS provider that only compiles. It runs `webgpu:shader,validation,*` without a GPU: the compiler decides
// every result, and anything that would need a device throws, so such a case fails instead of passing.
// Creating a pipeline evaluates its overrides and generates code. With `--gpu-provider-flag emit=DIR` every
// entry point of every valid module also goes through each generator, and the output is written to DIR.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { WGSLError, createWGSLModule, generateHLSL, generateMSL, generateSPIRV } from '../wgsl.js';
import { ENABLES, LANGUAGE_FEATURES } from '../wgsl-names.js';

class GPUError { constructor(message) { this.message = message; } }
class GPUValidationError extends GPUError {}
class GPUInternalError extends GPUError {}
class GPUOutOfMemoryError extends GPUError {}

const FEATURES = [
  ...Object.values(ENABLES),
  'core-features-and-limits',
  'texture-formats-tier1',
  'texture-formats-tier2',
];
// Large enough for every shader in the suite; the compiler does not read limits.
const LIMITS = new Proxy({}, { get: (_, name) => (typeof name === 'string' && name.startsWith('min') ? 256 : 65536) });
const unsupported = name => { throw new Error(`the compile-only provider has no ${name}`); };
const closed = object => new Proxy(object, {
  get(target, name) {
    if (name in target || typeof name === 'symbol' || name === 'then' || name === 'toJSON')
      return Reflect.get(target, name);
    return unsupported(name);
  },
});

/** Run each generator on one entry point. */
function generate(module, stage, directory) {
  const { spirv } = generateSPIRV(module, stage);
  const { msl } = generateMSL(module, stage);
  const { hlsl, targetProfile } = generateHLSL(module, stage);
  if (!directory) return;
  const name = createHash('sha256').update(spirv).digest('hex').slice(0, 24);
  writeFileSync(join(directory, `${name}.spv`), spirv);
  writeFileSync(join(directory, `${name}.metal`), msl);
  writeFileSync(join(directory, `${name}.${targetProfile}.hlsl`), hlsl);
}
function generateAll(module, directory) {
  const constants = Object.fromEntries(module.overrides.filter(item => !item.hasDefault)
    .map(({ name, id }) => [id === null ? name : String(id), 1]));
  for (const { name, stage } of module.entryPoints) {
    try {
      generate(module, { stage, entryPoint: name, constants }, directory);
    } catch (error) {
      if (!(error instanceof WGSLError)) throw error; // An override can still have a value WGSL refuses.
    }
  }
}

class CompileDevice extends EventTarget {
  #scopes = [];
  limits = LIMITS;
  label = '';
  #lose;
  #directory;
  lost = new Promise(resolve => { this.#lose = resolve; });
  queue = closed({ onSubmittedWorkDone: async () => {}, label: '' });
  onuncapturederror = null;
  constructor(features, directory) {
    super();
    this.#directory = directory;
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
    const module = createWGSLModule(code, { features: this.features });
    if (!module.valid) this.#report(module.messages[0].message);
    else if (this.#directory) generateAll(module, this.#directory);
    const info = { messages: module.messages.map(({ type, message, line, column, offset, length }) =>
      ({ type, message, lineNum: line, linePos: column, offset, length })) };
    return { module, label: '', getCompilationInfo: async () => info };
  }

  /** Compile the stages of a pipeline. An override value the shader refuses is a validation error. */
  #pipeline(descriptor) {
    for (const stage of ['compute', 'vertex', 'fragment']) {
      if (!descriptor[stage]) continue;
      const { module: { module }, entryPoint, constants } = descriptor[stage];
      if (!module.valid) return 'the shader module is invalid';
      const candidates = module.entryPoints.filter(item => item.stage === stage);
      if (entryPoint === undefined && candidates.length !== 1) return `select one ${stage} entry point`;
      try {
        generate(module, { stage, entryPoint: entryPoint ?? candidates[0].name, constants }, this.#directory);
      } catch (error) {
        if (!(error instanceof WGSLError)) throw error;
        return error.message;
      }
    }
    return null;
  }
  #create(descriptor) {
    const failure = this.#pipeline(descriptor);
    if (failure) this.#report(failure);
    return closed({ label: '' });
  }
  createComputePipeline(descriptor) { return this.#create(descriptor); }
  createRenderPipeline(descriptor) { return this.#create(descriptor); }
}

export function create(flags = []) {
  const directory = flags.find(flag => flag.startsWith('emit='))?.slice('emit='.length);
  Object.assign(globalThis, { GPUError, GPUValidationError, GPUInternalError, GPUOutOfMemoryError });
  const adapter = closed({
    features: new Set(FEATURES), limits: LIMITS, isFallbackAdapter: false,
    info: { vendor: 'doe', architecture: 'none', device: 'compile-only', description: '', isFallbackAdapter: false,
      subgroupMinSize: 4, subgroupMaxSize: 128 },
    requestDevice: async ({ requiredFeatures = [] } = {}) => new CompileDevice(requiredFeatures, directory),
  });
  return closed({ requestAdapter: async () => adapter, getPreferredCanvasFormat: () => 'bgra8unorm',
    wgslLanguageFeatures: new Set(LANGUAGE_FEATURES) });
}
