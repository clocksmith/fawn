// GPUShaderModule, compilation messages, and the checks that tie one shader stage to a pipeline layout.
// Each shader module keeps the compiler that parsed it, and so does each stage made from it.
import { failValidation } from './gpu-errors.js';
import { requireUsable } from './gpu-core.js';
import { CONSTRUCT, GPUObjectBase, KIND, defineInterface, requireState, stateOf } from './gpu-object.js';
import { required, toDictionary, toDouble, toLabel, toRecord, toUSVString } from './webidl.js';

const STAGE_BIT = Object.freeze({ vertex: 1, fragment: 2, compute: 4 });
const CREATE = Symbol('create');

class GPUCompilationMessage {
  #fields;

  constructor(key, fields) {
    if (key !== CREATE) throw new TypeError('Illegal constructor');
    this.#fields = fields;
  }

  get message() { return this.#fields.message; }
  get type() { return this.#fields.type; }
  get lineNum() { return this.#fields.line ?? 0; }
  get linePos() { return this.#fields.column ?? 0; }
  get offset() { return this.#fields.offset ?? 0; }
  get length() { return this.#fields.length ?? 0; }
}
defineInterface(GPUCompilationMessage);

class GPUCompilationInfo {
  #messages;

  constructor(key, messages) {
    if (key !== CREATE) throw new TypeError('Illegal constructor');
    this.#messages = Object.freeze(messages.map(fields => new GPUCompilationMessage(CREATE, fields)));
  }

  get messages() { return this.#messages; }
}
defineInterface(GPUCompilationInfo);

class GPUShaderModule extends GPUObjectBase {
  getCompilationInfo() {
    try {
      const state = stateOf(this, KIND.SHADER_MODULE);
      return Promise.resolve(new GPUCompilationInfo(CREATE, state.module?.messages ?? []));
    } catch (error) {
      return Promise.reject(error);
    }
  }
}
defineInterface(GPUShaderModule);

function createShaderModule(core, rawDescriptor) {
  const raw = toDictionary(rawDescriptor, 'descriptor');
  const label = toLabel(raw);
  const code = toUSVString(required(raw.code, 'descriptor.code'));
  const { wgslCompiler } = core;
  const state = { kind: KIND.SHADER_MODULE, label, device: core, valid: false, module: null, wgslCompiler };
  if (!core.isLost) {
    try {
      state.module = wgslCompiler.createModule(code,
        { features: core.features, target: core.driver.wgslTarget, store: core.shaderStore });
      state.valid = state.module.valid;
    } catch (error) {
      core.capture(error); // the compiler itself failed
    }
    if (state.module?.valid === false) {
      const first = state.module.messages.find(({ type }) => type === 'error');
      core.report('validation', `descriptor.code: ${first?.message ?? 'the shader is invalid'}`);
    }
  }
  return new GPUShaderModule(CONSTRUCT, state);
}

// === Programmable stages ===

function convertStage(value, path) {
  const raw = toDictionary(value, path);
  return {
    path,
    constants:
      raw.constants === undefined
        ? Object.create(null)
        : toRecord(raw.constants, `${path}.constants`, toDouble),
    entryPoint: raw.entryPoint === undefined ? undefined : toUSVString(raw.entryPoint),
    module: requireState(required(raw.module, `${path}.module`), KIND.SHADER_MODULE, `${path}.module`),
  };
}

function resolveEntryPoint(module, stage, requested, path) {
  const candidates = module.entryPoints.filter(entry => entry.stage === stage);
  if (requested !== undefined) {
    if (!candidates.some(({ name }) => name === requested)) {
      failValidation(`${path}.entryPoint`, `there is no ${stage} entry point "${requested}"`);
    }
    return requested;
  }
  if (candidates.length !== 1) {
    failValidation(
      `${path}.entryPoint`,
      `is required: the module has ${candidates.length} ${stage} entry points`
    );
  }
  return candidates[0].name;
}

/** Resolve and reflect one stage. Returns the `stage` object of the driver contract. */
function resolveStage(core, stage, { path, module: moduleState, entryPoint: requested, constants }) {
  requireUsable(moduleState, core, `${path}.module`);
  const { module, wgslCompiler } = moduleState;
  const entryPoint = resolveEntryPoint(module, stage, requested, path);
  const resolved = { stage, module, entryPoint, constants, reflection: null, wgslCompiler };
  try {
    resolved.reflection = wgslCompiler.reflect(module, resolved);
  } catch (error) {
    if (wgslCompiler.isShaderError(error)) failValidation(path, error.message);
    throw error;
  }
  return resolved;
}

// === Layout compatibility ===

const WGSL_KIND = Object.freeze({ 'external-texture': 'texture' });
const isFloatSampleType = type => type === 'float' || type === 'unfilterable-float';

function bindingProblem(entry, used) {
  if (entry.kind !== (WGSL_KIND[used.kind] ?? used.kind) || entry.external !== (used.kind === 'external-texture')) {
    return `the shader uses a ${used.kind}, the layout has a ${entry.external ? 'external-texture' : entry.kind}`;
  }
  switch (used.kind) {
  case 'buffer':
    if (entry.type !== used.type) return `the shader uses ${used.type}, the layout has ${entry.type}`;
    if (entry.minBindingSize !== 0 && entry.minBindingSize < used.minBindingSize) {
      return `the shader needs ${used.minBindingSize} bytes, minBindingSize is ${entry.minBindingSize}`;
    }
    return null;
  case 'sampler':
    return (entry.type === 'comparison') === (used.type === 'comparison')
      ? null
      : `the shader uses a ${used.type} sampler, the layout has ${entry.type}`;
  case 'texture':
    if (entry.multisampled !== used.multisampled) return 'only one of the shader and the layout is multisampled';
    if (entry.viewDimension !== used.viewDimension) {
      return `the shader uses ${used.viewDimension}, the layout has ${entry.viewDimension}`;
    }
    return entry.sampleType === used.sampleType ||
      (isFloatSampleType(entry.sampleType) && isFloatSampleType(used.sampleType))
      ? null
      : `the shader reads ${used.sampleType}, the layout has ${entry.sampleType}`;
  case 'storage-texture': {
    const isAccessAllowed =
      entry.access === used.access || (entry.access === 'read-write' && used.access === 'write-only');
    if (!isAccessAllowed) return `the shader uses ${used.access} access, the layout has ${entry.access}`;
    if (entry.format !== used.format) return `the shader uses ${used.format}, the layout has ${entry.format}`;
    return entry.viewDimension === used.viewDimension
      ? null
      : `the shader uses ${used.viewDimension}, the layout has ${entry.viewDimension}`;
  }
  default: return null;
  }
}

/** Check that a pipeline layout offers everything a stage uses. */
function validateStageLayout(layout, { stage, reflection }, path) {
  const entries = reflection.bindings.map(used => {
    const shared = layout.groups[used.group]?.shared;
    const index = shared?.indices.get(used.binding);
    const at = `${path}: @group(${used.group}) @binding(${used.binding})`;
    if (index === undefined) failValidation(at, 'is missing from the pipeline layout');
    const entry = shared.entries[index];
    if ((entry.visibility & STAGE_BIT[stage]) === 0) failValidation(at, `the layout hides it from the ${stage} stage`);
    const problem = bindingProblem(entry, used);
    if (problem !== null) failValidation(at, problem);
    return entry;
  });
  for (const [texture, sampler] of reflection.samplingPairs) {
    const { sampleType } = entries[texture];
    if (entries[sampler].type === 'filtering' && sampleType !== 'float') {
      const { group, binding } = reflection.bindings[texture];
      failValidation(`${path}: @group(${group}) @binding(${binding})`,
        `a texture with sampleType "${sampleType}" cannot be used with a filtering sampler`);
    }
  }
  if (reflection.immediateSize > layout.immediateSize) {
    failValidation(
      path,
      `the shader uses ${reflection.immediateSize} bytes of immediates, the layout has ${layout.immediateSize}`
    );
  }
}

/**
 * Binding sizes the shader needs where the layout left minBindingSize at zero. Checked at each draw or dispatch.
 * Returns { group, entry, bytes } records, with `entry` an index into the layout's entries.
 */
function lateSizeChecks(layout, stages) {
  const checks = new Map();
  for (const { reflection } of stages) {
    for (const { group, binding, kind, minBindingSize } of reflection.bindings) {
      if (kind !== 'buffer') continue;
      const { shared } = layout.groups[group];
      const index = shared.indices.get(binding);
      if (shared.entries[index].minBindingSize !== 0) continue;
      const key = `${group},${index}`;
      const known = checks.get(key);
      if (known === undefined) checks.set(key, { group, entry: index, bytes: minBindingSize });
      else known.bytes = Math.max(known.bytes, minBindingSize);
    }
  }
  return [...checks.values()];
}

export {
  GPUCompilationInfo, GPUCompilationMessage, GPUShaderModule, STAGE_BIT, convertStage, createShaderModule,
  lateSizeChecks, resolveStage, validateStageLayout,
};
