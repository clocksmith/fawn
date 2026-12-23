// Metal text for expressions of the lowered program.
import { MetalTypes, isTriple } from './wgsl-msl-types.js';
import { BOOL, F16, I32, U32, elementOf, withElement } from './wgsl-type-system.js';

const LANES = 'xyzw';
// WGSL built-ins that have another name in Metal. The rest keep theirs.
const NAMES = Object.freeze({
  faceForward: 'faceforward',
  inverseSqrt: 'rsqrt',
  round: 'rint',
  countLeadingZeros: 'clz',
  countTrailingZeros: 'ctz',
  countOneBits: 'popcount',
  reverseBits: 'reverse_bits',
  dpdx: 'dfdx',
  dpdy: 'dfdy',
  dpdxFine: 'dfdx',
  dpdyFine: 'dfdy',
  fwidthFine: 'fwidth',
  dpdxCoarse: 'dfdx',
  dpdyCoarse: 'dfdy',
  fwidthCoarse: 'fwidth',
  pack4x8snorm: 'pack_float_to_snorm4x8',
  pack4x8unorm: 'pack_float_to_unorm4x8',
  pack2x16snorm: 'pack_float_to_snorm2x16',
  pack2x16unorm: 'pack_float_to_unorm2x16',
  unpack4x8snorm: 'unpack_snorm4x8_to_float',
  unpack4x8unorm: 'unpack_unorm4x8_to_float',
  unpack2x16snorm: 'unpack_snorm2x16_to_float',
  unpack2x16unorm: 'unpack_unorm2x16_to_float',
  subgroupAdd: 'simd_sum',
  subgroupMul: 'simd_product',
  subgroupMin: 'simd_min',
  subgroupMax: 'simd_max',
  subgroupAnd: 'simd_and',
  subgroupOr: 'simd_or',
  subgroupXor: 'simd_xor',
  subgroupInclusiveAdd: 'simd_prefix_inclusive_sum',
  subgroupExclusiveAdd: 'simd_prefix_exclusive_sum',
  subgroupInclusiveMul: 'simd_prefix_inclusive_product',
  subgroupExclusiveMul: 'simd_prefix_exclusive_product',
  subgroupElect: 'simd_is_first',
  subgroupAll: 'simd_all',
  subgroupAny: 'simd_any',
  subgroupBroadcastFirst: 'simd_broadcast_first',
});
// Built-ins whose second argument is an invocation number or distance, which Metal takes as ushort.
const LANE_NAMES = Object.freeze({
  subgroupBroadcast: 'simd_broadcast', subgroupShuffle: 'simd_shuffle', subgroupShuffleXor: 'simd_shuffle_xor',
  subgroupShuffleUp: 'simd_shuffle_up', subgroupShuffleDown: 'simd_shuffle_down', quadBroadcast: 'quad_broadcast',
});
const QUAD_SWAP = Object.freeze({ quadSwapX: 1, quadSwapY: 2, quadSwapDiagonal: 3 });
const WRAPPING = new Set(['+', '-', '*']);
// Metal address space of a WGSL variable.
const SPACES = Object.freeze({
  storage: 'device', uniform: 'constant', immediate: 'constant', constant: 'constant', workgroup: 'threadgroup',
  private: 'thread', function: 'thread',
});
// Memory where another invocation may write the vector's other components at the same time.
const isShared = ({ space }) => space === 'storage' || space === 'workgroup';

class MetalExpressions extends MetalTypes {
  constructor(program) {
    super(program);
    this.usesSizes = false;
  }

  value(node) {
    switch (node.kind) {
      case 'const': return this.constant(node.type, node.value);
      case 'zero': return this.zero(node.type);
      case 'temp': return this.nameOf(node);
      case 'input': return this.inputText(node);
      case 'load': return this.load(node.path);
      case 'arrayLength': return this.arrayLength(node);
      case 'unary': return this.unary(node);
      case 'binary': return this.binary(node);
      case 'convert': return this.convert(node);
      case 'splat': return `${this.type(node.type)}(${this.value(node.value)})`;
      case 'construct': return this.construct(node.type, this.values(node.args));
      case 'bitcast': return this.reinterpret(node.type, this.value(node.value));
      case 'extract': return this.extract(node);
      case 'component': return `${this.value(node.value)}[${this.bare(node.index)}]`;
      case 'swizzle': return `${this.value(node.value)}.${node.indices.map(i => LANES[i]).join('')}`;
      case 'native': return this.native(node);
      case 'invoke': return `${this.nameOf(node.target)}(${this.values(node.args).join(', ')})`;
      case 'texture': return this.texture(node);
      default: throw new Error(`no Metal text for ${node.kind}`);
    }
  }
  construct(type, items) {
    if (type.kind === 'array') return this.arrayText(type, items);
    return type.kind === 'struct' ? this.structText(type, items) : `${this.type(type)}(${items.join(', ')})`;
  }
  reinterpret(type, text) { return `as_type<${this.type(type)}>(${text})`; }

  // === Memory ===
  /** The variable a path starts at, as an lvalue. */
  rootText(root) {
    const name = this.nameOf(root);
    return root.kind !== 'global' || root.space === 'constant'
      ? name
      : root.space === 'handle'
      ? `doe.${name}`
      : `(*doe.${name})`;
  }
  stepText(text, { kind, index, of }) {
    if (kind === 'member') return `${text}.${this.memberName(of.members[index])}`;
    return `${text}${of.kind === 'array' ? '.items' : ''}[${this.bare(index)}]`;
  }
  pathText({ root, steps }) { return steps.reduce((text, step) => this.stepText(text, step), this.rootText(root)); }
  /** Whether the memory a path names holds a packed vector, which must be converted to a value. */
  endsPacked({ steps }) {
    const last = steps[steps.length - 1];
    return last?.kind === 'member' && this.isPacked(last.of, last.of.members[last.index]);
  }
  load(path) {
    const text = this.pathText(path);
    return this.endsPacked(path) ? `${this.type(path.type)}(${text})` : text;
  }
  storeText({ path, value }) {
    const { root, steps, type } = path;
    const last = steps[steps.length - 1];
    if (last?.kind === 'component' && isShared(root)) {
      const vector = this.pathText({ root, steps: steps.slice(0, -1) });
      return `((${SPACES[root.space]} ${this.type(type)}*)&${vector})[${this.bare(last.index)}] = ${this.bare(value)}`;
    }
    const target = this.pathText(path);
    if (this.endsPacked(path)) return `${target} = packed_${this.type(type)}(${this.bare(value)})`;
    // Metal writes four lanes for a vec3, and the fourth is not part of the value.
    if (isTriple(type) && root.space === 'storage') {
      const packed = `packed_${this.type(type)}`;
      return `*(device ${packed}*)&${target} = ${packed}(${this.bare(value)})`;
    }
    return `${target} = ${this.bare(value)}`;
  }
  extract({ value, index }) {
    const { type } = value;
    const text = this.value(value);
    if (type.kind === 'vector') return `${text}.${LANES[index]}`;
    if (type.kind === 'matrix') return `${text}[${index}]`;
    if (type.kind === 'array') return `${text}.items[${index}]`;
    const member = type.members[index];
    const found = `${text}.${this.memberName(member)}`;
    return this.isPacked(type, member) ? `${this.type(member.type)}(${found})` : found;
  }
  arrayLength({ root, offset, stride }) {
    this.usesSizes = true;
    const size = `doe.sizes[${this.slotOf(root)}]`;
    return `(${offset ? `(${size} - ${offset}u)` : size} / ${stride}u)`;
  }

  // === Operators ===
  unary({ op, type, value }) {
    const text = this.value(value);
    if (op === '-' && elementOf(type) === I32) return this.wrapped(type, `-${this.unsigned(value, text)}`);
    return `(${op}${text})`;
  }
  // Signed overflow is undefined in Metal and wraps in WGSL, so signed arithmetic runs on uint.
  wrapped(type, text) { return this.reinterpret(type, text); }
  unsigned({ type }, text) { return this.reinterpret(withElement(type, U32), text); }

  binary({ op, type, left, right }) {
    const a = this.value(left), b = this.value(right);
    const element = elementOf(left.type);
    if (element === I32 && WRAPPING.has(op))
      return this.wrapped(type, `${this.unsigned(left, a)} ${op} ${this.unsigned(right, b)}`);
    if (element === I32 && op === '<<') return this.wrapped(type, `${this.unsigned(left, a)} << ${b}`);
    if (element.float && op === '%') return `fmod(${this.filled(type, left, a)}, ${this.filled(type, right, b)})`;
    if (type === BOOL && (op === '&' || op === '|')) return `bool(${a} ${op} ${b})`; // Metal gives an int.
    return `(${a} ${op} ${b})`;
  }
  filled(type, node, text) { return node.type === type ? text : `${this.type(type)}(${text})`; }

  convert({ type, value }) {
    const text = this.bare(value);
    const sameBits = elementOf(type).integer && elementOf(value.type).integer;
    return sameBits ? this.reinterpret(type, text) : `${this.type(type)}(${text})`;
  }

  // === Built-in functions ===
  native({ name, type, args }) {
    const texts = this.values(args);
    const [a, b] = texts;
    if (name === 'select') {
      return args[2].type === BOOL ? `(${texts[2]} ? ${b} : ${a})` : `select(${texts.join(', ')})`;
    }
    if (name === 'quantizeToF16') return `${this.type(type)}(${this.type(withElement(type, F16))}(${a}))`;
    if (name === 'pack2x16float') return `as_type<uint>(half2(${a}))`;
    if (name === 'unpack2x16float') return `float2(as_type<half2>(${a}))`;
    if (name === 'subgroupBallot') return `uint4(as_type<uint2>((simd_vote::vote_t)simd_ballot(${a})), 0u, 0u)`;
    if (Object.hasOwn(QUAD_SWAP, name)) return `quad_shuffle_xor(${a}, ushort(${QUAD_SWAP[name]}))`;
    if (Object.hasOwn(LANE_NAMES, name)) return `${LANE_NAMES[name]}(${a}, ushort(${b}))`;
    return `${Object.hasOwn(NAMES, name) ? NAMES[name] : name}(${texts.join(', ')})`;
  }
}

export { MetalExpressions, SPACES };
