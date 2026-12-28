// The program of one pipeline stage: override values applied, unused code dropped, pointers and handles
// resolved to variables. Reflection reads it and the generators print it.
//
// A target says what its language needs:
//   layout(space, type)  how a buffer is read: 'direct', 'explicit' (no whole structures), 'words', 'bytes'
//   boundsBuffers        the device itself keeps accesses inside a buffer binding, so the shader need not
//   missing              built-in functions to replace by WGSL code
//   clampsTexels         texel coordinates must be kept inside the texture
//   countsRounds         loops need `isBounded`, because the compiler assumes that every loop ends
//   writesPadding        storing a whole structure or matrix can change the unused bytes inside it
//   emulatesDiscard      `discard` must not end the invocation, so a flag records it
//   positionAtSample     the coordinates of `position` that are at the sample when the shader runs per sample; WGSL wants
//                        the pixel center
import { WGSLError } from './wgsl-error.js';
import { convertValue } from './wgsl-const.js';
import { evaluate } from './wgsl-fold.js';
import { EntryLowering, FunctionLowering } from './wgsl-lower-statements.js';
import { binary, constant, extract, isConst, u32 } from './wgsl-lower-memory.js';
import { polyfillFunction } from './wgsl-polyfills.js';
import { BOOL, F16, F32, I32, U32, arrayOf, vectorOf } from './wgsl-type-system.js';

const VEC3U = vectorOf(U32, 3);
const MAX_F16 = 65504;
const INTEGER_LIMITS = new Map([[I32, [-2147483648, 2147483647]], [U32, [0, 4294967295]]]);
const DEFAULT_SIZE = 1;

/** The WGSL value of a pipeline constant given through the API. */
function pipelineConstant({ type }, number, fail) {
  if (!Number.isFinite(number)) fail('pipeline constants must be finite');
  if (type === BOOL) return number !== 0;
  if (type.float) {
    const limit = type === F16 ? MAX_F16 : 3.4028234663852886e38;
    if (Math.abs(number) > limit) fail(`pipeline constant ${number} is outside ${type.name} range`);
    return type === F32 ? Math.fround(number) : convertValue(number, F32, F16, fail);
  }
  const whole = Math.trunc(number) || 0;
  const [low, high] = INTEGER_LIMITS.get(type);
  if (whole < low || whole > high) fail(`pipeline constant ${number} is outside ${type.name} range`);
  return whole;
}

const overrideKey = ({ id, name }) => (id === null ? name : String(id));

class Program {
  constructor(checked, declaration, constants, target) {
    this.checked = checked;
    this.target = target;
    this.declaration = declaration;
    this.name = declaration.name;
    this.stage = declaration.stage;
    this.nextId = 1;
    this.writes = 0; // Number of writes to variables so far.
    this.waiting = []; // Bodies still to lower.
    this.constants = []; // Constant arrays and matrices that are indexed dynamically.
    this.specialized = new Map();
    this.known = new Map(); // Variable declaration -> global.
    this.constantRoots = new Map();
    this.types = new Map();
    this.interface = []; // Inputs the generated entry point declares.
    this.discarded = null;
    this.barriers = new Set(); // Kinds of memory some barrier orders: workgroup, storage or texture.
    this.samplingPairs = new Map();
    this.pairs = {
      add: (texture, sampler) => this.samplingPairs.set(`${texture.id}/${sampler.id}`, [texture, sampler]),
    };
    this.setOverrides(constants ?? {});
    this.build();
  }
  fail = (pos, message) => { throw new WGSLError(this.checked.source, pos, message); };

  // === Overrides ===
  setOverrides(constants) {
    this.overrides = new Map();
    const known = new Map(this.checked.overrides.map(declaration => [overrideKey(declaration), declaration]));
    for (const [key, number] of Object.entries(constants)) {
      const declaration = known.get(key);
      if (!declaration) this.fail(this.declaration.pos, `unknown pipeline constant '${key}'`);
      this.overrides.set(
        declaration,
        pipelineConstant(declaration, number, message => this.fail(declaration.pos, message))
      );
    }
  }
  overrideValue = declaration => {
    if (!this.overrides.has(declaration)) {
      if (!declaration.init) this.fail(declaration.pos, `missing pipeline constant '${overrideKey(declaration)}'`);
      this.overrides.set(declaration, this.evaluate(declaration.init));
    }
    return this.overrides.get(declaration);
  };
  evaluate(node) {
    return node.kind === 'const'
      ? node.value
      : evaluate(node, this.overrideValue, (message, pos) => this.fail(pos, message));
  }
  /** The converted value, or undefined when it does not fit. */
  convertConstant({ value, type }, to) {
    let fits = true;
    const result = convertValue(value, type, to, () => { fits = false; });
    return fits ? result : undefined;
  }
  positive(node, what) {
    const value = this.evaluate(node);
    if (value < 1) this.fail(node.pos, `${what} must be greater than zero, not ${value}`);
    return value;
  }

  // === Building ===
  build() {
    const { declaration, stage } = this;
    const reached = [...declaration.reached];
    // Every override the entry point can reach needs a valid value, even where the value is not used.
    for (const item of reached) if (item.kind === 'override') this.overrideValue(item);
    if (stage === 'compute') {
      const size = declaration.workgroupSize.map(node => this.positive(node, 'the workgroup size'));
      this.workgroupSize = [size[0], size[1] ?? DEFAULT_SIZE, size[2] ?? DEFAULT_SIZE];
      this.subgroupSize = declaration.subgroupSize
        ? this.positive(declaration.subgroupSize, 'the subgroup size')
        : null;
    }
    this.inputs = declaration.inputs;
    this.outputs = declaration.outputs;
    this.variables = reached
      .filter(item => item.kind === 'var')
      .sort((a, b) => a.pos - b.pos)
      .map(item => this.global(item));
    if (this.target.emulatesDiscard && reached.some(item => item.kind === 'fn' && item.discards)) {
      this.discarded = {
        kind: 'global',
        id: this.nextId++,
        name: 'discarded',
        space: 'private',
        access: 'read_write',
        type: BOOL,
        init: false,
      };
      this.variables.push(this.discarded);
    }
    const lowering = new EntryLowering(this, declaration);
    this.body = lowering.entry();
    while (this.waiting.length) this.waiting.pop()();
    this.functions = calleesFirst(lowering.calls);
    this.bindings = this.variables.filter(item => item.group !== null && item.group !== undefined)
      .sort((a, b) => a.group - b.group || a.binding - b.binding);
  }

  /** The module-scope variable of a declaration, with its final type. */
  global(declaration) {
    let known = this.known.get(declaration);
    if (!known) {
      const { name, space, access, group = null, binding = null, init } = declaration;
      const type = this.finalType(declaration.type);
      known = { kind: 'global', id: this.nextId++, name, space, access, type, group, binding,
        init: init ? this.evaluate(init) : null, layout: this.target.layout(space, type) };
      this.known.set(declaration, known);
    }
    return known;
  }
  finalType(type) {
    if (!type.countExpression) return type;
    return arrayOf(type.element, this.positive(type.countExpression.expression, 'an array size'));
  }

  /** Read-only memory holding a constant that is indexed dynamically. */
  constantRoot(type, value) {
    let root = this.constantRoots.get(value);
    if (!root) {
      root = { kind: 'global', id: this.nextId++, name: 'table', space: 'constant', access: 'read', type, init: value };
      this.constantRoots.set(value, root);
      this.constants.push(root);
    }
    return root;
  }

  // === Functions ===
  typeKey(type) {
    if (!this.types.has(type)) this.types.set(type, this.types.size);
    return this.types.get(type);
  }

  /**
   * The version of a function for these arguments. Each pointer to a module-scope variable and each handle
   * gives a version that names the variable; pointer indices become ordinary parameters.
   */
  specialize(declaration, args) {
    const values = [], shape = [];
    for (const arg of args) {
      if (arg.steps) {
        const local = arg.root.space === 'function';
        if (local) values.push({ kind: 'reference', root: arg.root });
        shape.push(local ? `l${this.typeKey(arg.root.type)}` : `g${arg.root.id}`);
        for (const { index } of arg.steps) {
          if (typeof index === 'number') shape.push(`m${index}`);
          else if (isConst(index)) shape.push(`c${index.value}`);
          else { shape.push('d'); values.push(index); }
        }
      } else if (arg.kind === 'global') shape.push(`h${arg.id}`);
      else { shape.push('v'); values.push(arg); }
    }
    if (!this.specialized.has(declaration)) this.specialized.set(declaration, new Map());
    const versions = this.specialized.get(declaration);
    const key = shape.join(' ');
    if (!versions.has(key)) versions.set(key, this.declareFunction(declaration, args));
    return { lowered: versions.get(key), values };
  }

  /** Give a function its parameters now. Its body waits, so a long chain of calls does not nest here. */
  declareFunction(declaration, args) {
    const lowering = new FunctionLowering(this, declaration);
    const params = [];
    const parameter = (type, name) => {
      const variable = lowering.temporary(type, name);
      params.push({ kind: 'value', variable });
      return variable;
    };
    declaration.params.forEach((param, i) => {
      const arg = args[i];
      if (arg.steps) {
        let { root } = arg;
        if (root.space === 'function') {
          root = { kind: 'parameter', id: this.nextId++, name: param.name, type: root.type, space: 'function' };
          params.push({ kind: 'reference', root, isWritten: declaration.writes.has(param) });
        }
        const steps = arg.steps.map(step => (typeof step.index === 'number' || isConst(step.index) ? step :
          { ...step, index: parameter(U32, `${param.name}_at`) }));
        lowering.values.set(param, { root, steps, type: arg.type });
      } else if (arg.kind === 'global') lowering.values.set(param, arg);
      else lowering.bind(param, parameter(arg.type, param.name));
    });
    const { name, result } = declaration;
    const lowered = { id: this.nextId++, name, params, result, body: lowering.out, calls: lowering.calls, pure: false };
    this.waiting.push(() => lowering.block(declaration.body));
    return lowered;
  }
  polyfill(name, type) {
    const declaration = polyfillFunction(name, type);
    const { lowered } = this.specialize(
      declaration,
      declaration.params.map(param => ({ kind: 'temp', type: param.type }))
    );
    lowered.pure = true; // It uses no variables of the module.
    return lowered;
  }

  // === Stage inputs ===
  /** A built-in or user input as a value; some built-in values are computed from others. */
  inputValue(lowering, item) {
    if (item.builtin === 'workgroup_index') {
      return this.linearIndex(lowering, this.builtinInput('workgroup_id', VEC3U), [1, 1]);
    }
    if (item.builtin === 'global_invocation_index') {
      return this.linearIndex(lowering, this.builtinInput('global_invocation_id', VEC3U), this.workgroupSize);
    }
    if (item.builtin === 'position' && this.target.positionAtSample && this.runsPerSample()) {
      return lowering.polyfill(`pixelCenter${this.target.positionAtSample}`, item.type, [this.builtinInput('position', item.type)]);
    }
    return item.builtin ? this.builtinInput(item.builtin, item.type) : this.input(item);
  }
  runsPerSample() {
    return this.inputs.some(({ builtin, sampling }) => builtin === 'sample_index' || sampling === 'sample');
  }
  linearIndex(lowering, id, scale) {
    const groups = this.builtinInput('num_workgroups', VEC3U);
    const times = (a, b) => binary('*', U32, a, b);
    const width = lowering.once(times(extract(U32, groups, 0), u32(scale[0])));
    const row = binary('+', U32, extract(U32, id, 0), times(extract(U32, id, 1), width));
    const slice = times(width, times(extract(U32, groups, 1), u32(scale[1])));
    return binary('+', U32, row, times(extract(U32, id, 2), slice));
  }
  builtinInput(builtin, type) {
    const index = this.interface.findIndex(item => item.builtin === builtin);
    return index < 0 ? this.input({ builtin, type }) : { kind: 'input', type, index, reads: false };
  }
  input({ builtin, location, type, interpolation = null, sampling = null }) {
    this.interface.push({ builtin, location, type, interpolation, sampling });
    return { kind: 'input', type, index: this.interface.length - 1, reads: false };
  }

  // === Workgroup memory ===
  /** Workgroup variables start as zero. The invocations of a group share the work, then wait for each other. */
  clearWorkgroupMemory(lowering) {
    const list = this.variables.filter(({ space }) => space === 'workgroup');
    if (!list.length) return;
    const lane = lowering.hoist(this.builtinInput('local_invocation_index', U32), 'lane');
    const invocations = this.workgroupSize.reduce((a, b) => a * b);
    const arrays = list.filter(({ type }) => type.kind === 'array');
    const single = list.filter(({ type }) => type.kind !== 'array');
    if (single.length) {
      lowering.emit({ kind: 'if', condition: binary('==', BOOL, lane, u32(0)), no: [],
        yes: lowering.nested(() => { for (const root of single) this.clear(lowering, lowering.rootPath(root)); }) });
    }
    for (const root of arrays) {
      lowering.countedLoop(lane, root.type.count, invocations, index =>
        this.clear(lowering, lowering.step(lowering.rootPath(root), { kind: 'index', index, of: root.type })));
    }
    lowering.emit({ kind: 'barrier', memory: 'workgroup' });
  }
  clear(lowering, path) {
    const { type } = path;
    // An explicit array row has no whole-value zero. Clear its elements with the same loop as an atomic array.
    const row = type.kind === 'array' && path.root.layout === 'explicit' && path.steps.every(step => step.of.kind === 'array');
    if (type.kind === 'atomic') {
      lowering.emit({
        kind: 'atomic',
        op: 'store',
        path,
        args: [constant(type.element, 0)],
        result: null,
        element: type.element,
      });
    } else if (!type.hasAtomic && !row) lowering.emit({ kind: 'store', path, value: { kind: 'zero', type, reads: false } });
    else if (type.kind === 'struct') type.members.forEach((_, i) => this.clear(lowering, lowering.member(path, i)));
    else {
      lowering.countedLoop(u32(0), type.count, 1, index =>
        this.clear(lowering, lowering.step(path, { kind: 'index', index, of: type })));
    }
  }
}

/** Every function reached from `calls`, each after the functions it calls. */
function calleesFirst(calls) {
  const ordered = [], seen = new Set();
  const stack = [{ fn: null, next: calls.values() }];
  while (stack.length) {
    const { fn, next } = stack[stack.length - 1];
    const { value, done } = next.next();
    if (done) {
      if (fn) ordered.push(fn);
      stack.pop();
    } else if (!seen.has(value)) {
      seen.add(value);
      stack.push({ fn: value, next: value.calls.values() });
    }
  }
  return ordered;
}

/** Build the program of one entry point, or throw WGSLError when it or a constant does not exist. */
function buildProgram(checked, { stage, entryPoint, constants }, target) {
  const declaration = checked.entryPoints.find(item => item.name === entryPoint && item.stage === stage);
  if (!declaration) throw new WGSLError(checked.source, 0, `${stage} entry point '${entryPoint}' does not exist`);
  return new Program(checked, declaration, constants, target);
}

export { buildProgram };
