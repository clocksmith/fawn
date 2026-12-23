// SPIR-V for expressions of the lowered program. Each method returns the id of a value in the current block.
import { SpirvInterface } from './wgsl-spirv-interface.js';
import { BOOL, F32, I32, U32, elementOf, vectorOf, withElement } from './wgsl-type-system.js';

// Operator -> instruction for [float, signed, unsigned, bool] operands.
const OPERATORS = Object.freeze({
  '+': ['FAdd', 'IAdd', 'IAdd'],
  '-': ['FSub', 'ISub', 'ISub'],
  '*': ['FMul', 'IMul', 'IMul'],
  '/': ['FDiv', 'SDiv', 'UDiv'],
  '%': ['FRem', 'SRem', 'UMod'],
  '==': ['FOrdEqual', 'IEqual', 'IEqual', 'LogicalEqual'],
  '!=': ['FUnordNotEqual', 'INotEqual', 'INotEqual', 'LogicalNotEqual'],
  '<': ['FOrdLessThan', 'SLessThan', 'ULessThan'],
  '<=': ['FOrdLessThanEqual', 'SLessThanEqual', 'ULessThanEqual'],
  '>': ['FOrdGreaterThan', 'SGreaterThan', 'UGreaterThan'],
  '>=': ['FOrdGreaterThanEqual', 'SGreaterThanEqual', 'UGreaterThanEqual'],
  '&': [null, 'BitwiseAnd', 'BitwiseAnd', 'LogicalAnd'],
  '|': [null, 'BitwiseOr', 'BitwiseOr', 'LogicalOr'],
  '^': [null, 'BitwiseXor', 'BitwiseXor', 'LogicalNotEqual'],
  '&&': [null, null, null, 'LogicalAnd'],
  '||': [null, null, null, 'LogicalOr'],
  '<<': [null, 'ShiftLeftLogical', 'ShiftLeftLogical'],
  '>>': [null, 'ShiftRightArithmetic', 'ShiftRightLogical'],
});
// GLSL.std.450: a number for every type, or [float, signed, unsigned].
const EXTENDED = Object.freeze({
  round: 2,
  trunc: 3,
  abs: [4, 5, 0],
  sign: [6, 7, 0],
  floor: 8,
  ceil: 9,
  fract: 10,
  radians: 11,
  degrees: 12,
  sin: 13,
  cos: 14,
  tan: 15,
  asin: 16,
  acos: 17,
  atan: 18,
  sinh: 19,
  cosh: 20,
  tanh: 21,
  asinh: 22,
  acosh: 23,
  atanh: 24,
  atan2: 25,
  pow: 26,
  exp: 27,
  log: 28,
  exp2: 29,
  log2: 30,
  sqrt: 31,
  inverseSqrt: 32,
  determinant: 33,
  min: [37, 39, 38],
  max: [40, 42, 41],
  mix: 46,
  step: 48,
  fma: 50,
  ldexp: 53,
  pack4x8snorm: 54,
  pack4x8unorm: 55,
  pack2x16snorm: 56,
  pack2x16unorm: 57,
  pack2x16float: 58,
  unpack2x16snorm: 60,
  unpack2x16unorm: 61,
  unpack2x16float: 62,
  unpack4x8snorm: 63,
  unpack4x8unorm: 64,
  length: 66,
  distance: 67,
  cross: 68,
  normalize: 69,
  faceForward: 70,
  reflect: 71,
  refract: 72,
  firstTrailingBit: 73,
  firstLeadingBit: [0, 74, 75],
});
// Core instructions that take the arguments in order.
const DIRECT = Object.freeze({
  all: 'All', any: 'Any', dot: 'Dot', transpose: 'Transpose', reverseBits: 'BitReverse', countOneBits: 'BitCount',
  quantizeToF16: 'QuantizeToF16', dpdx: 'DPdx', dpdy: 'DPdy', fwidth: 'Fwidth',
});
const FINE = Object.freeze({
  dpdxFine: 'DPdxFine', dpdyFine: 'DPdyFine', fwidthFine: 'FwidthFine',
  dpdxCoarse: 'DPdxCoarse', dpdyCoarse: 'DPdyCoarse', fwidthCoarse: 'FwidthCoarse',
});
const SUBGROUP_SCOPE = 3;
const GROUP_OPERATION = Object.freeze({ '': 0, Inclusive: 1, Exclusive: 2 });
const GROUP_ARITHMETIC = Object.freeze({
  Add: ['FAdd', 'IAdd', 'IAdd'],
  Mul: ['FMul', 'IMul', 'IMul'],
  Min: ['FMin', 'SMin', 'UMin'],
  Max: ['FMax', 'SMax', 'UMax'],
  And: [null, 'BitwiseAnd', 'BitwiseAnd'],
  Or: [null, 'BitwiseOr', 'BitwiseOr'],
  Xor: [null, 'BitwiseXor', 'BitwiseXor'],
});
const GROUP_PATTERN = /^subgroup(Inclusive|Exclusive|)(Add|Mul|Min|Max|And|Or|Xor)$/;
const QUAD_SWAP = Object.freeze({ quadSwapX: 0, quadSwapY: 1, quadSwapDiagonal: 2 });
const SHUFFLES = Object.freeze({
  subgroupShuffle: ['Shuffle', 'GroupNonUniformShuffle'], subgroupShuffleXor: ['ShuffleXor', 'GroupNonUniformShuffle'],
  subgroupShuffleUp: ['ShuffleUp', 'GroupNonUniformShuffleRelative'],
  subgroupShuffleDown: ['ShuffleDown', 'GroupNonUniformShuffleRelative'],
});

function typeIndex(type) {
  const element = elementOf(type);
  return element === BOOL ? 3 : element.float ? 0 : element === I32 ? 1 : 2;
}

class SpirvExpressions extends SpirvInterface {
  constructor(program) {
    super(program);
    this.temporaries = new Map(); // Temporary id -> SPIR-V id.
    this.functionIds = new Map(); // Lowered function id -> SPIR-V id.
  }

  values(list) { return list.map(item => this.value(item)); }
  value(node) {
    switch (node.kind) {
      case 'const':
        return this.constant(node.type, node.value);
      case 'zero':
        return this.zero(node.type);
      case 'temp':
        return this.temporaries.get(node.id);
      case 'input':
        return this.input(node);
      case 'load': {
        const { pointer, typeId } = this.address(node.path);
        return this.op('Load', typeId, pointer);
      }
      case 'uniformRow': {
        const root = this.roots.get(node.root.id);
        const type = this.type(node.type);
        const pointer = this.op(
          'AccessChain',
          this.pointer(root.storage, type),
          root.id,
          this.constant(U32, 0),
          this.value(node.index)
        );
        return this.op('Load', type, pointer);
      }
      case 'arrayLength':
        return this.arrayLength(node);
      case 'unary':
        return this.unary(node);
      case 'binary':
        return this.binary(node);
      case 'convert':
        return this.convert(node.type, node.value.type, this.value(node.value));
      case 'splat':
        return this.splat(node.type, this.value(node.value));
      case 'construct':
        return this.op('CompositeConstruct', this.type(node.type), ...this.values(node.args));
      case 'bitcast':
        return this.bitcast(node);
      case 'extract':
        return this.op('CompositeExtract', this.type(node.type), this.value(node.value), node.index);
      case 'component':
        return this.op(
          'VectorExtractDynamic',
          this.type(node.type),
          this.value(node.value),
          this.value(node.index)
        );
      case 'swizzle': {
        const value = this.value(node.value);
        return this.op('VectorShuffle', this.type(node.type), value, value, ...node.indices);
      }
      case 'native':
        return this.native(node);
      case 'invoke':
        return this.op(
          'FunctionCall',
          this.type(node.type),
          this.functionIds.get(node.target.id),
          ...this.values(node.args)
        );
      case 'texture':
        return this.texture(node);
      default:
        throw new Error(`no SPIR-V for ${node.kind}`);
    }
  }

  splat(type, value) { return this.op('CompositeConstruct', this.type(type), ...new Array(type.width).fill(value)); }

  // The type may be narrower than its interface variable: half floats, and the array that holds a sample mask.
  input({ index, type }) {
    const variable = this.inputVariables[index];
    let value = this.op('Load', variable.typeId, variable.id);
    if (variable.type.kind === 'array' && type.kind !== 'array')
      value = this.op('CompositeExtract', this.type(type), value, 0);
    else if (variable.type !== type) value = this.op('FConvert', this.type(type), value);
    return value;
  }

  // === Memory ===
  /** A pointer to a path, and the type id of what it points to. */
  address({ root, steps, type }) {
    const { id, storage, explicit, wrapped } = this.roots.get(root.id);
    const typeId = this.type(type, explicit);
    if (!steps.length && !wrapped) return { pointer: id, typeId };
    const indices = wrapped ? [this.constant(U32, 0)] : [];
    for (const { index } of steps)
      indices.push(typeof index === 'number' ? this.constant(U32, index) : this.value(index));
    return { pointer: this.op('AccessChain', this.pointer(storage, typeId), id, ...indices), typeId };
  }
  arrayLength({ root, member }) {
    return this.op('ArrayLength', this.type(U32), this.roots.get(root.id).id, member ?? 0);
  }

  // === Operators ===
  unary({ op, type, value }) {
    const operand = this.value(value);
    const name = op === '!' ? 'LogicalNot' : op === '~' ? 'Not' : elementOf(type).float ? 'FNegate' : 'SNegate';
    return this.op(name, this.type(type), operand);
  }

  binary({ op, type, left, right }) {
    const a = this.value(left), b = this.value(right);
    if (left.type.kind === 'matrix' || right.type.kind === 'matrix')
      return this.matrixOperation(op, type, left.type, right.type, a, b);
    const typeId = this.type(type);
    const mixed = left.type.kind !== right.type.kind && op !== '<<' && op !== '>>';
    if (mixed && op === '*' && elementOf(left.type).float) {
      return left.type.kind === 'vector'
        ? this.op('VectorTimesScalar', typeId, a, b)
        : this.op('VectorTimesScalar', typeId, b, a);
    }
    const x = mixed && left.type.kind === 'scalar' ? this.splat(right.type, a) : a;
    const y = mixed && right.type.kind === 'scalar' ? this.splat(left.type, b) : b;
    return this.op(OPERATORS[op][typeIndex(left.type)], typeId, x, y);
  }
  matrixOperation(op, type, left, right, a, b) {
    const typeId = this.type(type);
    if (op === '*') {
      if (left.kind === 'scalar') return this.op('MatrixTimesScalar', typeId, b, a);
      if (right.kind === 'scalar') return this.op('MatrixTimesScalar', typeId, a, b);
      if (right.kind === 'vector') return this.op('MatrixTimesVector', typeId, a, b);
      return this.op(left.kind === 'vector' ? 'VectorTimesMatrix' : 'MatrixTimesMatrix', typeId, a, b);
    }
    const column = this.type(type.column);
    const columns = Array.from({ length: type.columns }, (_, i) => this.op(op === '+' ? 'FAdd' : 'FSub', column,
      this.op('CompositeExtract', column, a, i), this.op('CompositeExtract', column, b, i)));
    return this.op('CompositeConstruct', typeId, ...columns);
  }

  convert(type, source, value) {
    const from = elementOf(source), to = elementOf(type);
    const typeId = this.type(type);
    if (from === to) return value;
    if (from.float && to.float) return this.op('FConvert', typeId, value);
    if (from.float) return this.op(to === I32 ? 'ConvertFToS' : 'ConvertFToU', typeId, value);
    if (to.float) return this.op(from === I32 ? 'ConvertSToF' : 'ConvertUToF', typeId, value);
    return this.op('Bitcast', typeId, value);
  }
  bitcast({ type, value }) { return this.op('Bitcast', this.type(type), this.value(value)); }

  // === Built-in functions ===
  native({ name, type, args }) {
    const typeId = this.type(type);
    if (name === 'select') return this.select(type, args);
    const ids = this.values(args);
    if (Object.hasOwn(EXTENDED, name)) {
      const number = EXTENDED[name];
      return this.extended(typeId, typeof number === 'number' ? number : number[typeIndex(args[0].type)], ids);
    }
    if (Object.hasOwn(DIRECT, name)) return this.op(DIRECT[name], typeId, ...ids);
    if (Object.hasOwn(FINE, name)) {
      this.capability('DerivativeControl');
      return this.op(FINE[name], typeId, ...ids);
    }
    return this.subgroup(name, typeId, args, ids);
  }
  extended(typeId, number, ids) {
    this.imported ||= this.id();
    return this.op('ExtInst', typeId, this.imported, number, ...ids);
  }
  select(type, [no, yes, condition]) {
    const a = this.value(no), b = this.value(yes);
    let c = this.value(condition);
    if (type.kind === 'vector' && condition.type === BOOL) c = this.splat(vectorOf(BOOL, type.width), c);
    return this.op('Select', this.type(type), c, b, a);
  }

  subgroup(name, typeId, args, ids) {
    const scope = this.constant(U32, SUBGROUP_SCOPE);
    const group = (op, capability, ...operands) => {
      this.capability('GroupNonUniform');
      if (capability) this.capability(capability);
      return this.op(`GroupNonUniform${op}`, typeId, scope, ...operands);
    };
    const arithmetic = GROUP_PATTERN.exec(name);
    if (arithmetic) {
      const op = GROUP_ARITHMETIC[arithmetic[2]][typeIndex(args[0].type)];
      return group(op, 'GroupNonUniformArithmetic', GROUP_OPERATION[arithmetic[1]], ...ids);
    }
    if (Object.hasOwn(SHUFFLES, name))
      return group(SHUFFLES[name][0], SHUFFLES[name][1], ids[0], this.asUnsigned(args[1], ids[1]));
    if (Object.hasOwn(QUAD_SWAP, name)) {
      return group('QuadSwap', 'GroupNonUniformQuad', ids[0], this.constant(U32, QUAD_SWAP[name]));
    }
    switch (name) {
      case 'subgroupElect':
        return group('Elect', null);
      case 'subgroupAll':
        return group('All', 'GroupNonUniformVote', ...ids);
      case 'subgroupAny':
        return group('Any', 'GroupNonUniformVote', ...ids);
      case 'subgroupBallot':
        return group('Ballot', 'GroupNonUniformBallot', ...ids);
      case 'subgroupBroadcastFirst':
        return group('BroadcastFirst', 'GroupNonUniformBallot', ...ids);
      case 'subgroupBroadcast':
        return group('Broadcast', 'GroupNonUniformBallot', ids[0], this.asUnsigned(args[1], ids[1]));
      case 'quadBroadcast':
        return group('QuadBroadcast', 'GroupNonUniformQuad', ids[0], this.asUnsigned(args[1], ids[1]));
      default:
        throw new Error(`no SPIR-V for built-in ${name}`);
    }
  }
  asUnsigned(node, id) {
    if (node.kind === 'const') return this.constant(U32, Number(node.value) >>> 0);
    return elementOf(node.type) === U32 ? id : this.op('Bitcast', this.type(withElement(node.type, U32)), id);
  }
}

export { F32, SpirvExpressions };
