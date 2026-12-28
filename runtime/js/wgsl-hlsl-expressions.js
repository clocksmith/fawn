// HLSL text for expressions of the lowered program.
import { HlslTypes } from './wgsl-hlsl-types.js';
import { WGSLError, UNSUPPORTED } from './wgsl-error.js';
import { BOOL, F16, F32, I32, U32, elementOf, withElement } from './wgsl-type-system.js';

const LANES = 'xyzw';
// WGSL built-ins that have another name in HLSL. The rest keep theirs.
const NAMES = Object.freeze({
  faceForward: 'faceforward',
  inverseSqrt: 'rsqrt',
  fract: 'frac',
  mix: 'lerp',
  fma: 'mad',
  countOneBits: 'countbits',
  reverseBits: 'reversebits',
  dpdx: 'ddx',
  dpdy: 'ddy',
  dpdxFine: 'ddx_fine',
  dpdyFine: 'ddy_fine',
  dpdxCoarse: 'ddx_coarse',
  dpdyCoarse: 'ddy_coarse',
  fwidthCoarse: 'fwidth',
  subgroupAdd: 'WaveActiveSum',
  subgroupMul: 'WaveActiveProduct',
  subgroupMin: 'WaveActiveMin',
  subgroupMax: 'WaveActiveMax',
  subgroupExclusiveAdd: 'WavePrefixSum',
  subgroupExclusiveMul: 'WavePrefixProduct',
  subgroupElect: 'WaveIsFirstLane',
  subgroupAll: 'WaveActiveAllTrue',
  subgroupAny: 'WaveActiveAnyTrue',
  subgroupBallot: 'WaveActiveBallot',
  subgroupBroadcast: 'WaveReadLaneAt',
  subgroupBroadcastFirst: 'WaveReadLaneFirst',
  subgroupShuffle: 'WaveReadLaneAt',
  quadBroadcast: 'QuadReadLaneAt',
  quadSwapX: 'QuadReadAcrossX',
  quadSwapY: 'QuadReadAcrossY',
  quadSwapDiagonal: 'QuadReadAcrossDiagonal',
});
const WAVE_BITS = Object.freeze({
  subgroupAnd: 'WaveActiveBitAnd',
  subgroupOr: 'WaveActiveBitOr',
  subgroupXor: 'WaveActiveBitXor',
});
const LANE_MOVES = Object.freeze({ subgroupShuffleXor: '^', subgroupShuffleUp: '-', subgroupShuffleDown: '+' });
// These return an integer type of their own in HLSL.
const NEEDS_CAST = new Set(['sign', 'firstLeadingBit', 'firstTrailingBit']);
const BIT_SEARCH = Object.freeze({ firstLeadingBit: 'firstbithigh', firstTrailingBit: 'firstbitlow' });
const WRAPPING = new Set(['+', '-', '*']);
// Functions that use an argument twice, written out when they are needed.
const HELPERS = Object.freeze({
  packHalves: [
    'uint doe_packHalves(float2 v) {',
    '  uint2 bits = f32tof16(v);',
    '  return bits.x | (bits.y << 16u);',
    '}',
  ],
  unpackHalves: ['float2 doe_unpackHalves(uint v) {', '  return f16tof32(uint2(v & 65535u, v >> 16u));', '}'],
  bits2: [
    'uint doe_bits2(float16_t2 v) {',
    '  uint2 bits = uint2(asuint16(v));',
    '  return bits.x | (bits.y << 16u);',
    '}',
  ],
  bits4: [
    'uint2 doe_bits4(float16_t4 v) {',
    '  uint4 bits = uint4(asuint16(v));',
    '  return bits.xz | (bits.yw << 16u);',
    '}',
  ],
  halves2: [
    'float16_t2 doe_halves2(uint v) {',
    '  return asfloat16(uint16_t2(uint2(v & 65535u, v >> 16u)));',
    '}',
  ],
  halves4: [
    'float16_t4 doe_halves4(uint2 v) {',
    '  return asfloat16(uint16_t4(uint4(v.x & 65535u, v.x >> 16u, v.y & 65535u, v.y >> 16u)));',
    '}',
  ],
});
const BITS = new Map([[F32, 'asfloat'], [I32, 'asint'], [U32, 'asuint']]);

class HlslExpressions extends HlslTypes {
  constructor(program) {
    super(program);
    this.helpers = new Map(); // Name -> lines.
  }
  unsupported(message) {
    const { checked, declaration } = this.program;
    throw new WGSLError(checked.source, declaration.pos, message, UNSUPPORTED);
  }
  helper(name, lines = HELPERS[name]) {
    this.helpers.set(name, lines);
    return `doe_${name}`;
  }

  value(node) {
    switch (node.kind) {
      case 'const': return this.constant(node.type, node.value);
      case 'zero': return this.zero(node.type);
      case 'temp': return this.nameOf(node);
      case 'input': return this.inputText(node);
      case 'load': return this.pathText(node.path);
      case 'loadBytes': return this.loadBytes(node);
      case 'uniformRow': return `${this.nameOf(node.root)}[${this.bare(node.index)}]`;
      case 'arrayLength': return this.arrayLength(node);
      case 'unary': return this.unary(node);
      case 'binary': return this.binary(node);
      case 'convert': return `${this.type(node.type)}(${this.bare(node.value)})`;
      case 'splat': return `((${this.type(node.type)})${this.value(node.value)})`;
      case 'construct': return this.construct(node.type, this.values(node.args));
      case 'bitcast': return this.bitcast(node.type, node.value.type, this.bare(node.value));
      case 'extract': return this.extract(node);
      case 'component': return `${this.value(node.value)}[${this.bare(node.index)}]`;
      case 'swizzle': return `${this.value(node.value)}.${node.indices.map(i => LANES[i]).join('')}`;
      case 'native': return this.native(node);
      case 'invoke': return `${this.nameOf(node.target)}(${this.values(node.args).join(', ')})`;
      case 'texture': return this.texture(node);
      default: throw new Error(`no HLSL text for ${node.kind}`);
    }
  }
  construct(type, items) {
    const callee = type.kind === 'array' || type.kind === 'struct' ? this.maker(type) : this.type(type);
    return `${callee}(${items.join(', ')})`;
  }
  extract({ value, index }) {
    const { type } = value;
    const text = this.value(value);
    if (type.kind === 'vector') return `${text}.${LANES[index]}`;
    if (type.kind === 'matrix') return `${text}[${index}]`;
    return type.kind === 'array' ? `${text}.items[${index}]` : `${text}.${this.memberName(type.members[index])}`;
  }

  /** Half floats convert in pairs, because there is no HLSL function for them and 32-bit values. */
  bitcast(to, from, text) {
    const target = elementOf(to), source = elementOf(from);
    if (target === source) return text;
    if (target === F16) return `${this.helper(`halves${to.width}`)}(${source === U32 ? text : `asuint(${text})`})`;
    if (source !== F16) return `${BITS.get(target)}(${text})`;
    const bits = `${this.helper(`bits${from.width}`)}(${text})`;
    return target === U32 ? bits : `${BITS.get(target)}(${bits})`;
  }

  // === Memory ===
  pathText({ root, steps }) {
    let text = this.nameOf(root), native = root.layout === 'explicit';
    for (const { kind, index, of } of steps) {
      if (kind === 'member') {
        text += `.${this.memberName(of.members[index])}`;
        native = false;
      } else {
        if (of.kind === 'array' && !native) text += '.items';
        text += `[${this.bare(index)}]`;
      }
    }
    return text;
  }
  loadBytes({ root, offset, type }) {
    const name = this.nameOf(root), at = this.bare(offset);
    const element = elementOf(type);
    if (element === F16) return `${name}.Load<${this.type(type)}>(${at})`;
    const words = `${name}.Load${type.width ?? ''}(${at})`;
    return element === U32 ? words : `${BITS.get(element)}(${words})`;
  }
  arrayLength({ root, offset, stride }) {
    const name = this.nameOf(root);
    const size = `${this.helper(`size_${name}`, [
      `uint doe_size_${name}() {`,
      '  uint bytes;',
      `  ${name}.GetDimensions(bytes);`,
      '  return bytes;',
      '}',
    ])}()`;
    return `(${offset ? `(${size} - ${offset}u)` : size} / ${stride}u)`;
  }

  // === Operators ===
  unary({ op, type, value }) {
    const text = this.value(value);
    if (op === '-' && elementOf(type) === I32) return this.wrapped(type, `0u - ${this.unsigned(value.type, text)}`);
    return `(${op}${text})`;
  }
  // The compiler may assume that signed arithmetic does not overflow, and in WGSL it wraps.
  wrapped(type, text) { return `${this.type(type)}(${text})`; }
  unsigned(type, text) { return `${this.type(withElement(type, U32))}(${text})`; }

  binary({ op, type, left, right }) {
    const a = this.value(left), b = this.value(right);
    const element = elementOf(left.type);
    if (op === '*' && (left.type.kind === 'matrix' || right.type.kind === 'matrix') &&
      left.type.kind !== 'scalar' && right.type.kind !== 'scalar') return `mul(${b}, ${a})`;
    if (element === I32 && WRAPPING.has(op))
      return this.wrapped(type, `${this.unsigned(left.type, a)} ${op} ${this.unsigned(right.type, b)}`);
    if (element === I32 && op === '<<') return this.wrapped(type, `${this.unsigned(left.type, a)} << ${b}`);
    if (element === BOOL && (op === '&' || op === '|')) {
      return type === BOOL ? `bool(${a} ${op} ${b})` : `${op === '&' ? 'and' : 'or'}(${a}, ${b})`;
    }
    return `(${a} ${op} ${b})`;
  }

  // === Built-in functions ===
  native({ name, type, args }) {
    const texts = this.values(args);
    const [a, b] = texts;
    if (name === 'select')
      return args[2].type === BOOL ? `(${texts[2]} ? ${b} : ${a})` : `select(${texts[2]}, ${b}, ${a})`;
    if (name === 'quantizeToF16') return `f16tof32(f32tof16(${a}))`;
    if (name === 'pack2x16float') return `${this.helper('packHalves')}(${a})`;
    if (name === 'unpack2x16float') return `${this.helper('unpackHalves')}(${a})`;
    if (Object.hasOwn(WAVE_BITS, name)) {
      const bits = `${WAVE_BITS[name]}(${this.unsigned(args[0].type, a)})`;
      return elementOf(type) === U32 ? bits : `${this.type(type)}(${bits})`;
    }
    if (Object.hasOwn(LANE_MOVES, name)) return `WaveReadLaneAt(${a}, WaveGetLaneIndex() ${LANE_MOVES[name]} ${b})`;
    const text = `${NAMES[name] ?? BIT_SEARCH[name] ?? name}(${texts.join(', ')})`;
    return NEEDS_CAST.has(name) ? `${this.type(type)}(${text})` : text;
  }
}

export { HlslExpressions, LANES };
