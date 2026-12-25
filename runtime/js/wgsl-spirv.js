// SPIR-V 1.3 output for Vulkan 1.1.
import { checkWGSL } from './wgsl-check.js';
import { entryProgram, generatedCode, moduleTarget } from './wgsl-module.js';
import { buildProgram } from './wgsl-program.js';
import { entryMetadata } from './wgsl-reflect.js';
import { SpirvTextures } from './wgsl-spirv-textures.js';
import { STORAGE, append } from './wgsl-spirv-binary.js';
import { SPIRV_TARGET, isSpirvTarget } from './wgsl-spirv-target.js';
import { F32, I32, U32, elementOf } from './wgsl-type-system.js';

const ENTRY_NAME = 'doe_main';
const MODEL = Object.freeze({ vertex: 0, fragment: 4, compute: 5 });
const MODE = Object.freeze({ OriginUpperLeft: 7, DepthReplacing: 12, LocalSize: 17 });
const SCOPE = Object.freeze({ device: 1, workgroup: 2 });
const ACQUIRE_RELEASE = 0x8;
const MEMORY = Object.freeze({ storage: 0x40, workgroup: 0x100, texture: 0x800 });
const NO_HINT = 0;
// Atomic operation -> instruction for i32 and u32.
const ATOMICS = Object.freeze({
  exchange: ['AtomicExchange', 'AtomicExchange'], add: ['AtomicIAdd', 'AtomicIAdd'], sub: ['AtomicISub', 'AtomicISub'],
  min: ['AtomicSMin', 'AtomicUMin'], max: ['AtomicSMax', 'AtomicUMax'], and: ['AtomicAnd', 'AtomicAnd'],
  or: ['AtomicOr', 'AtomicOr'], xor: ['AtomicXor', 'AtomicXor'],
});

class SpirvGenerator extends SpirvTextures {
  generate() {
    const { program } = this;
    this.declareVariables();
    this.declareInterface();
    for (const fn of program.functions) this.writeFunction(fn);
    const id = this.id();
    this.beginFunction(id, this.void(), []);
    if (this.pointSize) this.emit('Store', this.pointSize.id, this.constant(F32, 1));
    this.endFunction(program.body, null);
    const modes = [];
    if (this.stage === 'compute') modes.push([MODE.LocalSize, ...program.workgroupSize]);
    if (this.stage === 'fragment') modes.push([MODE.OriginUpperLeft]);
    if (program.outputs.some(item => item.builtin === 'frag_depth')) modes.push([MODE.DepthReplacing]);
    return this.assemble({ model: MODEL[this.stage], id, name: ENTRY_NAME, variables: this.entryVariables, modes });
  }

  // === Functions ===
  writeFunction(fn) {
    const id = this.id();
    this.functionIds.set(fn.id, id);
    this.beginFunction(id, fn.result ? this.type(fn.result) : this.void(), fn.params);
    this.endFunction(fn.body, fn.result);
  }
  beginFunction(id, result, params) {
    const types = params.map(param => (param.kind === 'value' ? this.type(param.variable.type) :
      this.pointer(STORAGE.function, this.type(param.root.type))));
    this.write(this.functions, 'Function', [result, id, 0, this.functionType(result, types)]);
    params.forEach((param, i) => {
      const parameter = this.id();
      this.write(this.functions, 'FunctionParameter', [types[i], parameter]);
      if (param.kind === 'value') this.temporaries.set(param.variable.id, parameter);
      else this.roots.set(param.root.id, { id: parameter, storage: STORAGE.function, explicit: false, wrapped: false });
    });
    this.write(this.functions, 'Label', [this.id()]);
    this.code = [];
  }
  // Variables go to the start of the function, before the instructions collected in `code`.
  endFunction(body, result) {
    this.loops = [];
    this.terminated = false;
    this.statements(body);
    if (!this.terminated) this.emit(result ? 'Unreachable' : 'Return');
    append(this.functions, this.code);
    this.write(this.functions, 'FunctionEnd', []);
  }

  // === Statements ===
  statements(list) {
    for (const item of list) {
      if (this.terminated) return;
      this.statement(item);
    }
  }
  label(id) {
    this.emit('Label', id);
    this.terminated = false;
  }
  terminate(op, ...operands) {
    this.emit(op, ...operands);
    this.terminated = true;
  }
  branch(target) { if (!this.terminated) this.terminate('Branch', target); }

  statement(node) {
    switch (node.kind) {
      case 'let': this.temporaries.set(node.variable.id, this.value(node.value)); return;
      case 'var': this.variable(node); return;
      case 'store': {
        const { pointer } = this.address(node.path);
        this.emit('Store', pointer, this.value(node.value));
        return;
      }
      case 'call': this.call(node); return;
      case 'atomic': this.atomic(node); return;
      case 'textureStore': this.textureStore(node); return;
      case 'barrier': this.barrier(node.memory); return;
      case 'if': this.branches(node); return;
      case 'switch': this.choose(node); return;
      case 'loop': this.loop(node); return;
      case 'break': this.terminate('Branch', this.loops[this.loops.length - 1].merge); return;
      case 'continue': this.terminate('Branch', this.loops.findLast(item => item.next).next); return;
      case 'output': this.output(node); return;
      case 'kill': this.terminate('Kill'); return;
      case 'return':
        if (node.value) this.terminate('ReturnValue', this.value(node.value));
        else this.terminate('Return');
        return;
      default: throw new Error(`no SPIR-V for statement ${node.kind}`);
    }
  }
  variable({ variable, init }) {
    const id = this.id();
    this.write(this.functions, 'Variable', [
      this.pointer(STORAGE.function, this.type(variable.type)),
      id,
      STORAGE.function,
    ]);
    this.roots.set(variable.id, { id, storage: STORAGE.function, explicit: false, wrapped: false });
    this.emit('Store', id, init ? this.value(init) : this.zero(variable.type));
  }
  output({ index, value }) {
    const { id, type, typeId } = this.outputVariables[index];
    let result = this.value(value);
    if (type.kind === 'array' && value.type.kind !== 'array') result = this.op('CompositeConstruct', typeId, result);
    else if (type !== value.type) result = this.op('FConvert', typeId, result);
    this.emit('Store', id, result);
  }
  call({ target, args, result }) {
    const ids = args.map(arg => (arg.kind === 'reference' ? this.roots.get(arg.root.id).id : this.value(arg)));
    const typeId = target.result ? this.type(target.result) : this.void();
    const id = this.op('FunctionCall', typeId, this.functionIds.get(target.id), ...ids);
    if (result) this.temporaries.set(result.id, id);
  }

  atomic({ op, path, args, result, element }) {
    const { pointer, typeId } = this.address(path);
    const scope = this.constant(U32, path.root.space === 'workgroup' ? SCOPE.workgroup : SCOPE.device);
    const relaxed = this.constant(U32, 0);
    const values = this.values(args);
    if (op === 'store') { this.emit('AtomicStore', pointer, scope, relaxed, ...values); return; }
    let id;
    if (op === 'load') id = this.op('AtomicLoad', typeId, pointer, scope, relaxed);
    else if (op === 'compareExchange') {
      const [comparator, value] = values;
      const old = this.op('AtomicCompareExchange', typeId, pointer, scope, relaxed, relaxed, value, comparator);
      const exchanged = this.op('IEqual', this.type(result.type.members[1].type), old, comparator);
      id = this.op('CompositeConstruct', this.type(result.type), old, exchanged);
    } else id = this.op(ATOMICS[op][elementOf(element) === I32 ? 0 : 1], typeId, pointer, scope, relaxed, ...values);
    if (result) this.temporaries.set(result.id, id);
  }
  barrier(memory) {
    const scope = this.constant(U32, SCOPE.workgroup);
    this.emit('ControlBarrier', scope, scope, this.constant(U32, ACQUIRE_RELEASE | MEMORY[memory]));
  }

  // === Control flow ===
  // An else-if chain can be long, so it is walked with a loop and its merge blocks are written last.
  branches(node) {
    const merges = [];
    for (let at = node; at;) {
      const condition = this.value(at.condition);
      const yes = this.id(), merge = this.id();
      const no = at.no.length ? this.id() : merge;
      this.emit('SelectionMerge', merge, NO_HINT);
      this.emit('BranchConditional', condition, yes, no);
      merges.push(merge);
      this.label(yes);
      this.statements(at.yes);
      this.branch(merge);
      if (no === merge) break;
      this.label(no);
      const last = at.no[at.no.length - 1];
      const chained = last.kind === 'if';
      this.statements(chained ? at.no.slice(0, -1) : at.no);
      at = chained && !this.terminated ? last : null;
    }
    while (merges.length) {
      const merge = merges.pop();
      this.branch(merge);
      this.label(merge);
    }
  }
  choose({ selector, clauses }) {
    const value = this.value(selector);
    const merge = this.id();
    const labels = clauses.map(() => this.id());
    const cases = clauses.flatMap(({ values }, i) => values.flatMap(item => [item >>> 0, labels[i]]));
    this.emit('SelectionMerge', merge, NO_HINT);
    this.emit('Switch', value, labels[clauses.findIndex(clause => clause.isDefault)], ...cases);
    this.loops.push({ merge, next: null });
    clauses.forEach(({ body }, i) => {
      this.label(labels[i]);
      this.statements(body);
      this.branch(merge);
    });
    this.loops.pop();
    this.label(merge);
  }
  loop({ condition, body, continuing, breakIf }) {
    const header = this.id(), inside = this.id(), next = this.id(), merge = this.id();
    this.branch(header);
    this.label(header);
    const test = condition && this.value(condition);
    this.emit('LoopMerge', merge, next, NO_HINT);
    if (condition) this.emit('BranchConditional', test, inside, merge);
    else this.emit('Branch', inside);
    this.loops.push({ merge, next });
    this.label(inside);
    this.statements(body);
    this.branch(next);
    this.label(next);
    this.statements(continuing);
    if (breakIf) this.terminate('BranchConditional', this.value(breakIf), merge, header);
    else this.branch(header);
    this.loops.pop();
    this.label(merge);
  }
}

/**
 * SPIR-V for one stage of a parsed module. Descriptor sets and bindings are the WGSL group and binding
 * numbers. Immediates are the push constant block at offset 0, in whole rows of 16 bytes. The device properties that
 * spirvTarget() names only count for a module that was made for them.
 */
function generateSPIRV(module, stage) {
  const own = moduleTarget(module), target = isSpirvTarget(own) ? own : SPIRV_TARGET;
  return generatedCode(module, stage, target, () => '', () =>
    ({ spirv: new SpirvGenerator(entryProgram(module, stage, target)).generate(), entryPoint: ENTRY_NAME }));
}

/** Parse, check and generate in one call. */
function compileWGSLToSPIRV(source, entryPoint = 'main', stage = 'compute', constants) {
  const program = buildProgram(checkWGSL(source), { stage, entryPoint, constants }, SPIRV_TARGET);
  return { spirv: new SpirvGenerator(program).generate(), ...entryMetadata(program) };
}

export { compileWGSLToSPIRV, generateSPIRV };
