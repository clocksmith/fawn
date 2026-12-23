// One parsed shader module, shared by reflection and by every code generator.
//
//   const module = createWGSLModule(code, { features });   // once per shader module
//   const reflection = reflectWGSL(module, stage);          // once per pipeline stage
//   generateSPIRV(module, stage), generateMSL(module, stage, options), generateHLSL(module, stage, options)
//
// `stage` is { stage: 'vertex' | 'fragment' | 'compute', entryPoint, constants }.
import { WGSLError } from './wgsl-parse.js';
import { inspectWGSL, resolveWGSL } from './wgsl-resolve.js';

const SCALAR_BYTES = 4;
const UNIFORM_STRIDE = 16;
const PROGRAM_CACHE_LIMIT = 16;
const MAX_U32 = 0xffffffff;
const state = new WeakMap();

function errorMessage(error, code) {
  return Object.freeze({ type: 'error', message: error.message, line: error.line, column: error.column,
    offset: error.offset, length: error.offset < code.length ? 1 : 0 });
}

/**
 * Parse and validate WGSL once. Invalid source does not throw: `valid` is false and `messages` says why.
 * `features` holds the WebGPU feature names enabled on the device; omit it for none.
 */
function createWGSLModule(code, { features = [] } = {}) {
  if (typeof code !== 'string') throw new TypeError('WGSL source must be a string');
  let messages = [], entryPoints = [], overrides = [];
  try { ({ entryPoints, overrides } = inspectWGSL(code)); }
  catch (error) {
    if (!(error instanceof WGSLError)) throw error;
    messages = [errorMessage(error, code)];
  }
  const module = Object.freeze({ code, valid: messages.length === 0, messages: Object.freeze(messages),
    entryPoints: Object.freeze(entryPoints), overrides: Object.freeze(overrides) });
  state.set(module, { features: new Set(features), programs: new Map() });
  return module;
}

function constantsKey(constants) {
  if (!constants) return '';
  return Object.keys(constants).sort().map(key => `${JSON.stringify(key)}=${constants[key]}`).join();
}

// Reflection and the generators of one pipeline stage share one evaluated program.
function entryProgram(module, { stage, entryPoint, constants }) {
  const owned = state.get(module);
  if (!owned) throw new TypeError('expected a module from createWGSLModule');
  if (!module.valid) throw new WGSLError(module.code, module.messages[0].offset, module.messages[0].message);
  const key = `${stage}/${entryPoint}/${constantsKey(constants)}`;
  let program = owned.programs.get(key);
  if (!program) {
    program = resolveWGSL(module.code, entryPoint, stage, constants);
    if (owned.programs.size >= PROGRAM_CACHE_LIMIT) owned.programs.delete(owned.programs.keys().next().value);
    owned.programs.set(key, program);
  }
  return program;
}

// A 32-bit generator option that only makes sense for one stage. Returns undefined when it was not given.
function stageMask({ stage }, required, name, value) {
  if (value === undefined) return undefined;
  if (stage !== required) throw new TypeError(`${name} applies to the ${required} stage, not ${stage}`);
  if (!Number.isInteger(value) || value < 0 || value > MAX_U32) {
    throw new TypeError(`${name} must be an unsigned 32-bit integer`);
  }
  return value;
}

function bindingReflection({ group, binding, name, access, elementCount, bufferType }) {
  const stride = bufferType === 'uniform' ? UNIFORM_STRIDE : SCALAR_BYTES;
  const type = bufferType === 'uniform' ? 'uniform' : access === 'read' ? 'read-only-storage' : 'storage';
  return { group, binding, name, kind: 'buffer', type, minBindingSize: (elementCount ?? 1) * stride };
}

function ioReflection({ builtin, location, type }, varying) {
  if (builtin !== undefined) return { builtin, type };
  return { location, type, interpolation: varying ? 'perspective' : null, sampling: varying ? 'center' : null,
    blendSrc: null };
}

/**
 * The interface of one entry point after override evaluation. Throws WGSLError for an unknown, missing or
 * out-of-range constant.
 */
function reflectWGSL(module, stage) {
  const program = entryProgram(module, stage);
  const memory = [...program.variables.values()].filter(variable => variable.space === 'workgroup');
  return {
    name: program.name,
    stage: program.stage,
    workgroupSize: program.workgroupSize ?? null,
    workgroupMemorySize: memory.reduce((sum, { bytes }) => sum + Math.ceil(bytes / 16) * 16, 0),
    bindings: program.bindings.map(bindingReflection),
    samplingPairs: [],
    inputs: program.inputs.map(io => ioReflection(io, program.stage === 'fragment')),
    outputs: program.outputs.map(io => ioReflection(io, program.stage === 'vertex')),
    immediateSize: 0,
    immediateMask: 0,
  };
}

export { createWGSLModule, entryProgram, reflectWGSL, stageMask };
