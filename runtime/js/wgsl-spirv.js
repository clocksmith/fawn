// SPIR-V 1.3 binary instructions for Vulkan 1.1 shader stages. Operand numbers are
// from the Khronos SPIR-V unified grammar and GLSL.std.450 instruction set.
import { ioKey } from './wgsl-interfaces.js';
import { vectorTypes } from './wgsl-types.js';
import { entryProgram } from './wgsl-module.js';
import { resolveWGSL, entryMetadata } from './wgsl-resolve.js';

const OP = Object.freeze({
  ExtInstImport: 11,
  ExtInst: 12,
  MemoryModel: 14,
  EntryPoint: 15,
  ExecutionMode: 16,
  Capability: 17,
  TypeVoid: 19,
  TypeBool: 20,
  TypeInt: 21,
  TypeFloat: 22,
  TypeVector: 23,
  TypeArray: 28,
  TypeRuntimeArray: 29,
  TypeStruct: 30,
  TypePointer: 32,
  TypeFunction: 33,
  ConstantTrue: 41,
  ConstantFalse: 42,
  Constant: 43,
  ConstantNull: 46,
  Function: 54,
  FunctionParameter: 55,
  FunctionCall: 57,
  ReturnValue: 254,
  FunctionEnd: 56,
  Variable: 59,
  Load: 61,
  Store: 62,
  AccessChain: 65,
  ArrayLength: 68,
  Decorate: 71,
  MemberDecorate: 72,
  VectorExtractDynamic: 77,
  VectorShuffle: 79,
  CompositeConstruct: 80,
  CompositeExtract: 81,
  ConvertFToU: 109,
  ConvertFToS: 110,
  ConvertSToF: 111,
  ConvertUToF: 112,
  Bitcast: 124,
  SNegate: 126,
  FNegate: 127,
  IAdd: 128,
  FAdd: 129,
  ISub: 130,
  FSub: 131,
  IMul: 132,
  FMul: 133,
  UDiv: 134,
  SDiv: 135,
  FDiv: 136,
  UMod: 137,
  LogicalOr: 166,
  LogicalAnd: 167,
  Select: 169,
  ControlBarrier: 224,
  LogicalEqual: 164,
  LogicalNotEqual: 165,
  LogicalNot: 168,
  IEqual: 170,
  INotEqual: 171,
  UGreaterThan: 172,
  SGreaterThan: 173,
  UGreaterThanEqual: 174,
  SGreaterThanEqual: 175,
  ULessThan: 176,
  SLessThan: 177,
  ULessThanEqual: 178,
  SLessThanEqual: 179,
  FOrdEqual: 180,
  FUnordNotEqual: 183,
  FOrdLessThan: 184,
  FOrdGreaterThan: 186,
  FOrdLessThanEqual: 188,
  FOrdGreaterThanEqual: 190,
  BitwiseOr: 197,
  BitwiseXor: 198,
  BitwiseAnd: 199,
  Not: 200,
  Phi: 245,
  LoopMerge: 246,
  SelectionMerge: 247,
  Label: 248,
  Branch: 249,
  BranchConditional: 250,
  Return: 253,
  Unreachable: 255,
});
const BUILTIN_INPUTS = Object.freeze({
  position: 15,
  front_facing: 17,
  vertex_index: 42,
  instance_index: 43,
  workgroup_id: 26,
  local_invocation_id: 27,
  global_invocation_id: 28,
  local_invocation_index: 29,
});
const STORAGE = Object.freeze({ input: 1, uniform: 2, output: 3, workgroup: 4, private: 6, local: 7, buffer: 12 });
const DECORATION = Object.freeze({
  block: 2,
  stride: 6,
  builtin: 11,
  nonWritable: 24,
  location: 30,
  binding: 33,
  set: 34,
  offset: 35,
});
const arith = {
  '&': ['BitwiseAnd', 'BitwiseAnd', null, 'LogicalAnd'],
  '|': ['BitwiseOr', 'BitwiseOr', null, 'LogicalOr'],
  '^': ['BitwiseXor', 'BitwiseXor'],
  '+': ['IAdd', 'IAdd', 'FAdd'],
  '-': ['ISub', 'ISub', 'FSub'],
  '*': ['IMul', 'IMul', 'FMul'],
  '/': [null, null, 'FDiv'],
  '<': ['ULessThan', 'SLessThan', 'FOrdLessThan'],
  '>': ['UGreaterThan', 'SGreaterThan', 'FOrdGreaterThan'],
  '<=': ['ULessThanEqual', 'SLessThanEqual', 'FOrdLessThanEqual'],
  '>=': ['UGreaterThanEqual', 'SGreaterThanEqual', 'FOrdGreaterThanEqual'],
  '==': ['IEqual', 'IEqual', 'FOrdEqual', 'LogicalEqual'],
  '!=': ['INotEqual', 'INotEqual', 'FUnordNotEqual', 'LogicalNotEqual'],
};
const typeIndex = { u32: 0, i32: 1, f32: 2, bool: 3 };
function instruction(words, name, ...operands) {
  const opcode = OP[name];
  if (opcode === undefined) throw new Error(`unknown SPIR-V opcode ${name}`);
  words.push(((operands.length + 1) << 16) | opcode, ...operands);
}
function stringWords(text) {
  const bytes = new TextEncoder().encode(text + '\0');
  const words = new Uint32Array(Math.ceil(bytes.length / 4));
  for (let i = 0; i < bytes.length; i++) words[i >> 2] |= bytes[i] << ((i % 4) * 8);
  return words;
}

/** SPIR-V 1.3 for one stage of a parsed module. Descriptor sets and bindings keep their WGSL numbers. */
export function generateSPIRV(module, stage) {
  return { spirv: emitSPIRV(entryProgram(module, stage)), entryPoint: 'doe_main' };
}

export function compileWGSLToSPIRV(source, entryPoint = 'main', stage = 'compute', overrides) {
  const ir = resolveWGSL(source, entryPoint, stage, overrides);
  return { spirv: emitSPIRV(ir), ...entryMetadata(ir) };
}

function emitSPIRV(ir) {
  const { stage } = ir;
  const preamble = [],
    decorations = [],
    types = [],
    variables = [],
    body = [];
  let next = 1;
  const id = () => next++;
  const emit = (name, ...args) => instruction(body, name, ...args);
  const decorate = (name, ...args) => instruction(decorations, name, ...args);
  function declare(name, ...args) {
    const result = id();
    instruction(types, name, result, ...args);
    return result;
  }
  const glsl = id(),
    main = id();
  const functions = new Map([...ir.functions.values()].map(fn => [fn.id, id()]));
  const functionTypes = new Map();
  let parameters = [], activeFunction;
  const inputIds = new Map(ir.inputs.map(input => [ioKey(input), id()]));
  const outputIds = ir.outputs.map(() => id());
  instruction(preamble, 'Capability', 1); // Shader
  instruction(preamble, 'ExtInstImport', glsl, ...stringWords('GLSL.std.450'));
  instruction(preamble, 'MemoryModel', 0, 1); // Logical, GLSL450
  const executionModel = { vertex: 0, fragment: 4, compute: 5 };
  const interfaces = [...inputIds.values(), ...outputIds];
  instruction(preamble, 'EntryPoint', executionModel[stage], main, ...stringWords('doe_main'), ...interfaces);
  if (stage === 'compute') instruction(preamble, 'ExecutionMode', main, 17, ...ir.workgroupSize);
  if (stage === 'fragment') instruction(preamble, 'ExecutionMode', main, 7); // OriginUpperLeft

  const scalar = {
    void: declare('TypeVoid'),
    bool: declare('TypeBool'),
    u32: declare('TypeInt', 32, 0),
    i32: declare('TypeInt', 32, 1),
    f32: declare('TypeFloat', 32),
  };
  function typeId(type) {
    if (!scalar[type]) {
      const structure = ir.valueTypes.get(type);
      const array = ir.arrayTypes.get(type);
      if (array) scalar[type] = declare('TypeArray', typeId(array.element), constant('u32', BigInt(array.count)));
      else if (structure) scalar[type] = declare('TypeStruct', ...structure.fields.map(field => typeId(field.type)));
      else {
        const { width, element } = vectorTypes.get(type);
        scalar[type] = declare('TypeVector', scalar[element], width);
      }
    }
    return scalar[type];
  }
  const memory = new Map();
  const pointers = new Map(),
    blocks = new Map(),
    buffers = new Map(),
    constants = new Map(),
    locals = new Map();
  function pointer(storage, target) {
    const key = storage + '/' + target;
    if (!pointers.has(key)) pointers.set(key, declare('TypePointer', storage, target));
    return pointers.get(key);
  }
  function constant(type, value) {
    const key = type + '/' + (Object.is(value, -0) ? '-0' : value);
    if (constants.has(key)) return constants.get(key);
    const result = id();
    if (type === 'bool')
      instruction(types, value ? 'ConstantTrue' : 'ConstantFalse', scalar.bool, result);
    else {
      const word =
        type === 'f32'
          ? new Uint32Array(Float32Array.of(value).buffer)[0]
          : Number(BigInt.asUintN(32, value));
      instruction(types, 'Constant', scalar[type], result, word);
    }
    constants.set(key, result);
    return result;
  }
  function op(name, type, ...args) {
    const result = id();
    emit(name, typeId(type), result, ...args);
    return result;
  }
  function interfaceVariable(io, variable, storage, builtin) {
    instruction(variables, 'Variable', pointer(storage, typeId(io.type)), variable, storage);
    if (io.builtin) decorate('Decorate', variable, DECORATION.builtin, builtin);
    else decorate('Decorate', variable, DECORATION.location, io.location);
  }
  for (const input of ir.inputs)
    interfaceVariable(input, inputIds.get(ioKey(input)), STORAGE.input, BUILTIN_INPUTS[input.builtin]);
  ir.outputs.forEach((output, i) => interfaceVariable(output, outputIds[i], STORAGE.output, 0)); // Position

  for (const b of ir.bindings) {
    const storage = b.bufferType === 'uniform' ? STORAGE.uniform : STORAGE.buffer;
    const key = storage + '/' + b.type + '/' + (b.elementCount ?? '');
    if (!blocks.has(key)) {
      const array = b.elementCount === undefined ? declare('TypeRuntimeArray', scalar[b.type]) :
        declare('TypeArray', typeId(b.type), constant('u32', BigInt(b.elementCount)));
      decorate('Decorate', array, DECORATION.stride, b.bufferType === 'uniform' ? 16 : 4);
      const block = declare('TypeStruct', array);
      decorate('Decorate', block, DECORATION.block);
      decorate('MemberDecorate', block, 0, DECORATION.offset, 0);
      blocks.set(key, block);
    }
    const variable = id();
    instruction(
      variables,
      'Variable',
      pointer(storage, blocks.get(key)),
      variable,
      storage,
    );
    decorate('Decorate', variable, DECORATION.set, b.group);
    decorate('Decorate', variable, DECORATION.binding, b.binding);
    if (b.access === 'read' && storage !== STORAGE.uniform) decorate('Decorate', variable, DECORATION.nonWritable);
    buffers.set(b, variable);
  }
  for (const v of ir.variables.values()) {
    const variable = id();
    instruction(variables, 'Variable', pointer(STORAGE[v.space], typeId(v.type)), variable, STORAGE[v.space]);
    memory.set(v.id, variable);
  }
  function barrier() {
    emit('ControlBarrier', constant('u32', 2n), constant('u32', 2n), constant('u32', 264n));
  }
  function length(binding) {
    if (binding.elementCount !== undefined) return constant('u32', BigInt(binding.elementCount));
    return op('ArrayLength', 'u32', buffers.get(binding), 0);
  }
  let currentLabel;
  const label = (block) => {
    emit('Label', block);
    currentLabel = block;
  };
  function address(binding, index) {
    const result = id();
    emit(
      'AccessChain',
      pointer(binding.bufferType === 'uniform' ? STORAGE.uniform : STORAGE.buffer, typeId(binding.type)),
      result,
      buffers.get(binding),
      constant('u32', 0n),
      index,
    );
    return result;
  }
  function toIndex(n) {
    const value = expr(n);
    return n.type === 'u32' ? value : op('Bitcast', 'u32', value);
  }
  // OpAccessChain and the memory operation both stay inside the in-bounds branch.
  function guardedAccess(n, stored) {
    const index = toIndex(n.index);
    const valid = op('ULessThan', 'bool', index, length(n.binding));
    const from = currentLabel,
      access = id(),
      merge = id();
    emit('SelectionMerge', merge, 0);
    emit('BranchConditional', valid, access, merge);
    label(access);
    const p = address(n.binding, index);
    let loaded;
    const wordType = n.binding.type;
    if (stored === undefined) {
      loaded = op('Load', wordType, p);
      if (wordType !== n.type) loaded = op('Bitcast', n.type, loaded);
    } else emit('Store', p, wordType === n.type ? stored : op('Bitcast', wordType, stored));
    emit('Branch', merge);
    label(merge);
    if (stored === undefined) {
      let zero;
      if (vectorTypes.has(n.type)) {
        if (!constants.has(n.type)) {
          const result = id();
          instruction(types, 'ConstantNull', typeId(n.type), result);
          constants.set(n.type, result);
        }
        zero = constants.get(n.type);
      } else zero = constant(n.type, n.type === 'f32' ? 0 : 0n);
      return op('Phi', n.type, zero, from, loaded, access);
    }
  }
  function arrayAddress(n) {
    let local, storage = STORAGE.local;
    if (n.base.kind === 'global-variable') {
      storage = STORAGE[n.base.space];
      local = memory.get(n.base.id);
    } else if (n.base.kind === 'array-index') {
      ({ address: local, storage } = arrayAddress(n.base));
    } else if (n.base.kind === 'local') local = locals.get(n.base.id);
    else {
      local = locals.get(n.temporary);
      emit('Store', local, expr(n.base));
    }
    // Clamp both loads and stores to the same element on a dynamic out-of-bounds access.
    const index = op('ExtInst', 'u32', glsl, 38, toIndex(n.index), constant('u32', BigInt(n.array.count - 1)));
    const result = id();
    emit('AccessChain', pointer(storage, typeId(n.type)), result, local, index);
    return { address: result, storage };
  }
  function logical(n) {
    const left = expr(n.left),
      from = currentLabel,
      rhs = id(),
      merge = id();
    emit('SelectionMerge', merge, 0);
    const and = n.op === '&&';
    emit('BranchConditional', left, and ? rhs : merge, and ? merge : rhs);
    label(rhs);
    const right = expr(n.right),
      rightEnd = currentLabel;
    emit('Branch', merge);
    label(merge);
    return op('Phi', 'bool', constant('bool', !and), from, right, rightEnd);
  }
  function integerDivision(type, operator, left, right) {
    let invalid = op('IEqual', 'bool', right, constant(type, 0n));
    if (type === 'i32') {
      const min = op('IEqual', 'bool', left, constant(type, -2147483648n));
      const minusOne = op('IEqual', 'bool', right, constant(type, -1n));
      invalid = op('LogicalOr', 'bool', invalid, op('LogicalAnd', 'bool', min, minusOne));
    }
    const divisor = op('Select', type, invalid, constant(type, 1n), right);
    if (type === 'u32') return op(operator === '/' ? 'UDiv' : 'UMod', type, left, divisor);
    const quotient = op('SDiv', type, left, divisor);
    return operator === '/' ? quotient :
      op('ISub', type, left, op('IMul', type, quotient, divisor));
  }
  function cast(from, to, v) {
    if (to === from) return v;
    if (to === 'bool') return op(from === 'f32' ? 'FUnordNotEqual' : 'INotEqual',
      'bool', v, constant(from, from === 'f32' ? 0 : 0n));
    if (from === 'bool') return op('Select', to, v,
      constant(to, to === 'f32' ? 1 : 1n), constant(to, to === 'f32' ? 0 : 0n));
    if (from === 'f32') {
      const unsigned = to === 'u32';
      const clamped = op('ExtInst', 'f32', glsl, 43, v, constant('f32', unsigned ? 0 : -2147483648),
        constant('f32', unsigned ? 4294967040 : 2147483520)); // GLSL FClamp
      return op(unsigned ? 'ConvertFToU' : 'ConvertFToS', to, clamped);
    }
    return op(
      to === 'f32' ? (from === 'u32' ? 'ConvertUToF' : 'ConvertSToF') : 'Bitcast',
      to,
      v,
    );
  }

  function expr(n) {
    switch (n.kind) {
      case 'literal':
        return constant(n.type, n.value);
      case 'global-variable':
        return op('Load', n.type, memory.get(n.id));
      case 'barrier':
        return barrier();
      case 'function-call':
        return op('FunctionCall', n.type, functions.get(n.id), ...n.args.map(expr));
      case 'parameter':
        return parameters[n.id];
      case 'builtin':
        return op('Load', n.type, inputIds.get(n.builtin));
      case 'field': {
        const base = expr(n.base);
        return n.indices.length === 1 ? op('CompositeExtract', n.type, base, n.indices[0]) :
          op('VectorShuffle', n.type, base, base, ...n.indices);
      }
      case 'array':
        if (n.values.length) return op('CompositeConstruct', n.type, ...n.values.map(expr));
        if (!constants.has(n.type)) {
          const result = id();
          instruction(types, 'ConstantNull', typeId(n.type), result);
          constants.set(n.type, result);
        }
        return constants.get(n.type);
      case 'vector-index': {
        const value = expr(n.base);
        const index = op('ExtInst', 'u32', glsl, 38, toIndex(n.index), constant('u32', BigInt(n.width - 1)));
        return op('VectorExtractDynamic', n.type, value, index);
      }
      case 'array-index':
        return op('Load', n.type, arrayAddress(n).address);
      case 'structure':
        return op('CompositeConstruct', n.type, ...n.values.map(expr));
      case 'member':
        return op('CompositeExtract', n.type, expr(n.base), n.index);
      case 'vector': {
        const parts = n.values.map(expr);
        const components = n.splat ? Array(vectorTypes.get(n.type).width).fill(parts[0]) : parts;
        return op('CompositeConstruct', n.type, ...components);
      }
      case 'local':
        return op('Load', n.type, locals.get(n.id));
      case 'index':
        return guardedAccess(n);
      case 'length':
        return length(n.binding);
      case 'unary':
        if (n.op === '~') return op('Not', n.type, expr(n.value));
        return op(
          n.op === '!' ? 'LogicalNot' : n.type === 'f32' ? 'FNegate' : 'SNegate',
          n.type,
          expr(n.value),
        );
      case 'cast':
        return cast(n.value.type, n.type, expr(n.value));
      case 'vector-cast': {
        const value = expr(n.value);
        const from = vectorTypes.get(n.value.type), to = vectorTypes.get(n.type);
        const lanes = Array.from({ length: to.width }, (_, i) =>
          cast(from.element, to.element, op('CompositeExtract', from.element, value, i)));
        return op('CompositeConstruct', n.type, ...lanes);
      }
      case 'call': {
        const opcodes = n.name === 'min' ? [38, 39, 37] : [41, 42, 40]; // GLSL UMin/SMin/FMin and UMax/SMax/FMax
        return op('ExtInst', n.type, glsl, opcodes[typeIndex[n.type]], ...n.args.map(expr));
      }
      case 'binary': {
        if (n.op === '&&' || n.op === '||') return logical(n);
        const left = expr(n.left);
        const right = expr(n.right);
        if (['i32', 'u32'].includes(n.type) && ['/', '%'].includes(n.op))
          return integerDivision(n.type, n.op, left, right);
        return op(arith[n.op][typeIndex[n.left.type]], n.type, left, right);
      }
      default:
        throw new Error(`unhandled typed expression ${n.kind}`);
    }
  }
  function declareLocals(nodes) {
    for (const node of nodes) {
      if (node.kind === 'declare') {
        const variable = id();
        locals.set(node.variable.id, variable);
        emit(
          'Variable',
          pointer(STORAGE.local, typeId(node.variable.type)),
          variable,
          STORAGE.local,
        );
      } else if (node.kind === 'if') {
        declareLocals(node.yes);
        if (node.no) declareLocals(node.no);
      } else if (node.kind === 'while') declareLocals(node.body);
    }
  }
  function statements(nodes, loop) {
    for (const n of nodes) {
      if (n.kind === 'alias') continue;
      if (n.kind === 'phony' || n.kind === 'call-statement') expr(n.value);
      else if (n.kind === 'declare') emit('Store', locals.get(n.variable.id), expr(n.value));
      else if (n.kind === 'return') {
        if (n.value) {
          const value = expr(n.value);
          if (activeFunction) {
            emit('ReturnValue', value);
            return true;
          }
          ir.outputs.forEach((output, i) => emit('Store', outputIds[i],
            ir.resultStructure ? op('CompositeExtract', output.type, value, i) : value));
        }
        emit('Return');
        return true;
      } else if (n.kind === 'break' || n.kind === 'continue') {
        emit('Branch', n.kind === 'break' ? loop.merge : loop.continuing);
        return true;
      } else if (n.kind === 'while') {
        const header = id(), condition = id(), body = id(), continuing = id(), merge = id();
        emit('Branch', header);
        label(header);
        // Conditions can contain bounds checks and short-circuit branches. Keep
        // those blocks inside the loop, separate from its single merge header.
        emit('LoopMerge', merge, continuing, 0);
        emit('Branch', condition);
        label(condition);
        emit('BranchConditional', expr(n.condition), body, merge);
        label(body);
        if (!statements(n.body, { merge, continuing })) emit('Branch', continuing);
        label(continuing);
        emit('Branch', header);
        label(merge);
      } else if (n.kind === 'assign') {
        const value = expr(n.value);
        if (n.target.kind === 'index') guardedAccess(n.target, value);
        else if (n.target.kind === 'array-index') emit('Store', arrayAddress(n.target).address, value);
        else if (n.target.kind === 'global-variable') emit('Store', memory.get(n.target.id), value);
        else if (n.target.kind === 'member') {
          const member = id();
          emit('AccessChain', pointer(STORAGE.local, typeId(n.target.type)), member,
            locals.get(n.target.base.id), constant('u32', BigInt(n.target.index)));
          emit('Store', member, value);
        } else emit('Store', locals.get(n.target.id), value);
      } else if (n.kind === 'if') {
        const test = expr(n.condition),
          yes = id(),
          merge = id(),
          no = n.no ? id() : merge;
        emit('SelectionMerge', merge, 0);
        emit('BranchConditional', test, yes, no);
        label(yes);
        const yesTerminates = statements(n.yes, loop);
        if (!yesTerminates) emit('Branch', merge);
        let noTerminates = false;
        if (n.no) {
          label(no);
          noTerminates = statements(n.no, loop);
          if (!noTerminates) emit('Branch', merge);
        }
        label(merge);
        if (yesTerminates && noTerminates) {
          emit('Unreachable');
          return true;
        }
      } else throw new Error(`unhandled typed statement ${n.kind}`);
    }
    return false;
  }
  function writeFunction(functionId, fnBody, temporaries, fn) {
    activeFunction = fn;
    const resultType = typeId(fn?.resultType ?? 'void');
    const parameterTypes = (fn?.params ?? []).map(p => typeId(p.type));
    const signature = [resultType, ...parameterTypes];
    const key = signature.join('/');
    if (!functionTypes.has(key)) functionTypes.set(key, declare('TypeFunction', ...signature));
    emit('Function', resultType, functionId, 0, functionTypes.get(key));
    parameters = parameterTypes.map(type => {
      const parameter = id();
      emit('FunctionParameter', type, parameter);
      return parameter;
    });
    label(id());
    for (const temporary of temporaries) {
      const variable = id();
      emit('Variable', pointer(STORAGE.local, typeId(temporary.type)), variable, STORAGE.local);
      locals.set(temporary.id, variable);
    }
    declareLocals(fnBody);
    if (!fn) {
      const shared = [];
      for (const v of ir.variables.values()) {
        if (v.space === 'workgroup') shared.push(v);
        else emit('Store', memory.get(v.id), expr(v.initializer));
      }
      if (shared.length) {
        const lane = op('Load', 'u32', inputIds.get('local_invocation_index'));
        const first = op('IEqual', 'bool', lane, constant('u32', 0n));
        const init = id(), join = id();
        emit('SelectionMerge', join, 0);
        emit('BranchConditional', first, init, join);
        label(init);
        for (const v of shared) emit('Store', memory.get(v.id), expr(v.initializer));
        emit('Branch', join);
        label(join);
        barrier();
      }
    }
    if (!statements(fnBody)) emit('Return');
    emit('FunctionEnd');
  }
  for (const fn of ir.functions.values()) writeFunction(functions.get(fn.id), fn.body, fn.temporaries, fn);
  writeFunction(main, ir.body, ir.arrayTemporaries);
  return Uint32Array.from([
    0x07230203,
    0x00010300,
    0,
    next,
    0,
    ...preamble,
    ...decorations,
    ...types,
    ...variables,
    ...body,
  ]);
}
