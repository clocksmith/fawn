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
const STORED_RESULTS = 16; // of each list in an entry; constants that change all the time must not fill the disk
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
 * will be generated, so that reflection can share its work with the generator. `store` keeps results for later processes.
 */
function createWGSLModule(code, { features = [], target = SPIRV_TARGET, store = null } = {}) {
  if (typeof code !== 'string') throw new TypeError('WGSL source must be a string');
  if (typeof target?.layout !== 'function') throw new TypeError('target must be one of the *_TARGET objects of wgsl.js');
  const enabled = new Set(features);
  const entry = store?.entry('wgsl', [target.name, [...enabled].sort().join(), code]) ?? null;
  const owned = { code, enabled, checked: null, error: null, programs: new Map(), target, latest: target, store, entry };
  let messages = [];
  if (!entry?.value) {
    try {
      messages = checkedSource(owned).messages.map(item => diagnostic(code, item));
    } catch (error) {
      if (!(error instanceof WGSLError)) throw error;
      owned.error = error;
      messages = [errorMessage(error, code)];
    }
  }
  const { entryPoints, overrides } = entry?.value ?? interfaceOf(owned.checked);
  const module = Object.freeze({ code, valid: owned.error === null, messages: Object.freeze(messages),
    entryPoints: Object.freeze(entryPoints), overrides: Object.freeze(overrides) });
  // Only a shader without any message is stored, so the messages of the others are always the compiler's own.
  if (messages.length > 0) owned.entry = null;
  else if (entry) entry.value ??= { entryPoints, overrides, reflections: new Map(), outputs: new Map() };
  state.set(module, owned);
  return module;
}

/** The syntax tree with its types. A module from the store has none until something is asked that was not stored. */
function checkedSource(owned) {
  owned.checked ??= checkWGSL(owned.code, owned.enabled);
  return owned.checked;
}

function interfaceOf(checked) {
  return {
    entryPoints: (checked?.entryPoints ?? []).map(({ name, stage }) => ({ name, stage })),
    overrides: (checked?.overrides ?? []).map(({ name, id, type, init }) =>
      ({ name, id, type: type.name, hasDefault: Boolean(init) })),
  };
}

function constantsKey(constants) {
  if (!constants) return '';
  const text = value => (Object.is(value, -0) ? '-0' : `${value}`);
  return Object.keys(constants).sort().map(key => `${JSON.stringify(key)}=${text(constants[key])}`).join();
}
const stageKey = ({ stage, entryPoint, constants }) => `${stage}/${entryPoint}/${constantsKey(constants)}`;

// One pipeline stage as one target sees it. The last few are kept, so that reflection and a generator, or
// two pipelines, share the work.
function cachedProgram(module, stage, name, build) {
  const owned = state.get(module);
  if (!owned) throw new TypeError(NO_MODULE);
  if (!module.valid) throw owned.error;
  const key = `${name}/${stageKey(stage)}`;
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
    return buildProgram(checkedSource(owned), stage, target);
  });
}

/** What `make` returned for this key before, also in an earlier process. An error is never kept. */
function stored(owned, list, key, make) {
  const results = owned.entry?.value[list];
  const known = results?.get(key);
  if (known) return known;
  const made = make();
  if (!results || results.size >= STORED_RESULTS) return made;
  results.set(key, made);
  // Written in a moment, with what is added until then. A reflection alone is not worth a file.
  if (list === 'outputs') owned.store.save(owned.entry);
  return made;
}

/**
 * The output of a generator for one stage. `options` returns a text that names everything else the output depends on. Not to
 * be changed by the caller, like a reflection.
 */
function generatedCode(module, stage, target, options, generate) {
  const owned = state.get(module);
  if (!owned?.entry) return generate();
  return stored(owned, 'outputs', `${target.name}/${stageKey(stage)}/${options()}`, generate);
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
  return stored(owned, 'reflections', stageKey(stage), () => reflectProgram(entryProgram(module, stage, owned.latest)));
}

export { createWGSLModule, entryProgram, generatedCode, moduleTarget, reflectWGSL, stageOption };
