// One parsed shader module, shared by reflection and by every code generator.
//
//   const module = createWGSLModule(code, { features, target });   // once per shader module
//   const reflection = reflectWGSL(module, stage);          // once per pipeline stage
//   generateSPIRV(module, stage), generateMSL(module, stage, options), generateHLSL(module, stage, options)
//
// `stage` is { stage: 'vertex' | 'fragment' | 'compute', entryPoint, constants }.
import { checkWGSL } from './wgsl-check.js';
import { WGSLError, sourcePosition } from './wgsl-error.js';
import { buildProgram } from './wgsl-program.js';
import { reflectProgram } from './wgsl-reflect.js';
import { SPIRV_TARGET } from './wgsl-spirv-target.js';

const PROGRAM_CACHE_LIMIT = 16;
const MAX_U32 = 0xffffffff;
const NO_MODULE = 'expected a module from createWGSLModule';
const state = new WeakMap();

function diagnostic(code, { type, pos, message }) {
  return Object.freeze({ type, message: `WGSL ${Object.values(sourcePosition(code, pos)).join(':')}: ${message}`,
    ...sourcePosition(code, pos), offset: pos, length: pos < code.length ? 1 : 0 });
}
function errorMessage(error, code) {
  return Object.freeze({ type: 'error', message: error.message, line: error.line, column: error.column,
    offset: error.offset, length: error.offset < code.length ? 1 : 0 });
}

/**
 * Parse and validate WGSL once. Invalid source does not throw: `valid` is false and `messages` says why.
 * `features` holds the WebGPU feature names enabled on the device; omit it for none. `target` names the language that
 * will be generated, so that reflection can share its work with the generator.
 */
function createWGSLModule(code, { features = [], target = SPIRV_TARGET } = {}) {
  if (typeof code !== 'string') throw new TypeError('WGSL source must be a string');
  if (typeof target?.layout !== 'function') throw new TypeError('target must be one of the *_TARGET objects of wgsl.js');
  let checked = null, invalid = null, messages;
  try {
    checked = checkWGSL(code, new Set(features));
    messages = checked.messages.map(item => diagnostic(code, item));
  } catch (error) {
    if (!(error instanceof WGSLError)) throw error;
    invalid = error;
    messages = [errorMessage(error, code)];
  }
  const entryPoints = (checked?.entryPoints ?? []).map(({ name, stage }) => ({ name, stage }));
  const overrides = (checked?.overrides ?? []).map(({ name, id, type, init }) =>
    ({ name, id, type: type.name, hasDefault: Boolean(init) }));
  const module = Object.freeze({ code, valid: checked !== null, messages: Object.freeze(messages),
    entryPoints: Object.freeze(entryPoints), overrides: Object.freeze(overrides) });
  state.set(module, { checked, error: invalid, programs: new Map(), target, latest: target });
  return module;
}

function constantsKey(constants) {
  if (!constants) return '';
  return Object.keys(constants).sort().map(key => `${JSON.stringify(key)}=${constants[key]}`).join();
}

// One pipeline stage as one target sees it. The last few are kept, so that reflection and a generator, or
// two pipelines, share the work.
function cachedProgram(module, { stage, entryPoint, constants }, name, build) {
  const owned = state.get(module);
  if (!owned) throw new TypeError(NO_MODULE);
  if (!module.valid) throw owned.error;
  const key = `${name}/${stage}/${entryPoint}/${constantsKey(constants)}`;
  let program = owned.programs.get(key);
  if (!program) {
    program = build(owned);
    if (owned.programs.size >= PROGRAM_CACHE_LIMIT) owned.programs.delete(owned.programs.keys().next().value);
    owned.programs.set(key, program);
  }
  return program;
}
function entryProgram(module, stage, target) {
  return cachedProgram(module, stage, target.name, owned => {
    owned.latest = target;
    return buildProgram(owned.checked, stage, target);
  });
}

/** The target the module was made for. */
function moduleTarget(module) {
  const owned = state.get(module);
  if (!owned) throw new TypeError(NO_MODULE);
  return owned.target;
}

// A 32-bit generator option that only makes sense for one stage. Returns undefined when it was not given.
function stageOption({ stage }, required, name, value) {
  if (value === undefined) return undefined;
  if (stage !== required) throw new TypeError(`${name} applies to the ${required} stage, not ${stage}`);
  if (!Number.isInteger(value) || value < 0 || value > MAX_U32) {
    throw new TypeError(`${name} must be an unsigned 32-bit integer`);
  }
  return value;
}

/**
 * The interface of one entry point after override evaluation. Throws WGSLError for an unknown, missing or
 * out-of-range constant.
 */
function reflectWGSL(module, stage) {
  const owned = state.get(module);
  if (!owned) throw new TypeError(NO_MODULE);
  // Any target gives the same answer, so use the one whose program is most likely needed next.
  return reflectProgram(entryProgram(module, stage, owned.latest));
}

export { createWGSLModule, entryProgram, moduleTarget, reflectWGSL, stageOption };
