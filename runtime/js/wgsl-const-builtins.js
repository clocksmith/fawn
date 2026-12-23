// Constant evaluation of built-in functions, over the values described in wgsl-const.js.
import {
  BITS, dotColumns, evaluateBinary, exponentOf, f16Bits, f16FromBits, f32Bits, f32FromBits, narrowToF16,
  roundEven, roundTo, scalarBinary,
} from './wgsl-const.js';
import { ABSTRACT_FLOAT, ABSTRACT_INT, F16, F32, I32, U32, elementOf } from './wgsl-type-system.js';

function clampFloat(x, low, high) { return Math.min(Math.max(x, low), high); }
function integerClamp(x, low, high) { return x < low ? low : x > high ? high : x; }

const FLOAT_UNARY = {
  acos: Math.acos, acosh: Math.acosh, asin: Math.asin, asinh: Math.asinh, atan: Math.atan, atanh: Math.atanh,
  ceil: Math.ceil, cos: Math.cos, cosh: Math.cosh, degrees: x => x * (180 / Math.PI), exp: Math.exp,
  exp2: x => 2 ** x, floor: Math.floor, fract: x => x - Math.floor(x), inverseSqrt: x => 1 / Math.sqrt(x),
  log: Math.log, log2: Math.log2, radians: x => x * (Math.PI / 180), round: roundEven,
  saturate: x => clampFloat(x, 0, 1), sin: Math.sin, sinh: Math.sinh, sqrt: Math.sqrt, tan: Math.tan, tanh: Math.tanh,
  trunc: Math.trunc,
};

function reverseBits(x) {
  let result = 0;
  for (let i = 0; i < BITS; i++) result = (result << 1) | ((x >>> i) & 1);
  return result;
}
function onesCount(x) {
  let count = 0;
  for (let bits = x >>> 0; bits; bits = (bits & (bits - 1)) >>> 0) count++;
  return count;
}
const INTEGER_UNARY = {
  countLeadingZeros: x => Math.clz32(x),
  countOneBits: onesCount,
  countTrailingZeros: x => (x === 0 ? BITS : BITS - 1 - Math.clz32(x & -x)),
  firstLeadingBit: (x, type) => {
    const bits = type === I32 && x < 0 ? ~x : x;
    return bits === 0 ? -1 : BITS - 1 - Math.clz32(bits);
  },
  firstTrailingBit: x => (x === 0 ? -1 : BITS - 1 - Math.clz32(x & -x)),
  reverseBits,
};

function lanes(x, bits, signed) {
  const count = BITS / bits;
  return Array.from({ length: count }, (_, i) => {
    const raw = (x >>> (i * bits)) & (2 ** bits - 1);
    return signed && raw >= 2 ** (bits - 1) ? raw - 2 ** bits : raw;
  });
}
function packLanes(values, bits) {
  return values.reduce((word, value, i) => word | ((value & (2 ** bits - 1)) << (i * bits)), 0) >>> 0;
}
const normalizedPack = (bits, low, scale) => ([v]) =>
  packLanes(v.map(x => Math.floor(0.5 + scale * clampFloat(x, low, 1))), bits);
const normalizedUnpack = (bits, signed, scale) => ([x]) =>
  lanes(x, bits, signed).map(value => Math.fround(Math.max(value / scale, -1)));

const PACKING = {
  pack4x8snorm: normalizedPack(8, -1, 127), pack4x8unorm: normalizedPack(8, 0, 255),
  pack2x16snorm: normalizedPack(16, -1, 32767), pack2x16unorm: normalizedPack(16, 0, 65535),
  pack4xI8: ([v]) => packLanes(v, 8), pack4xU8: ([v]) => packLanes(v, 8),
  pack4xI8Clamp: ([v]) => packLanes(v.map(x => integerClamp(x, -128, 127)), 8),
  pack4xU8Clamp: ([v]) => packLanes(v.map(x => integerClamp(x, 0, 255)), 8),
  pack2x16float: ([v], fail) => packLanes(v.map(x => f16Bits(narrowToF16(x, fail))), 16),
  unpack4x8snorm: normalizedUnpack(8, true, 127), unpack4x8unorm: normalizedUnpack(8, false, 255),
  unpack2x16snorm: normalizedUnpack(16, true, 32767), unpack2x16unorm: normalizedUnpack(16, false, 65535),
  unpack4xI8: ([x]) => lanes(x, 8, true), unpack4xU8: ([x]) => lanes(x, 8, false),
  unpack2x16float: ([x], fail) => lanes(x, 16, false).map(bits => roundTo(F32, f16FromBits(bits), fail)),
  dot4U8Packed: ([a, b]) => lanes(a, 8, false).reduce((sum, x, i) => sum + x * lanes(b, 8, false)[i], 0),
  dot4I8Packed: ([a, b]) => lanes(a, 8, true).reduce((sum, x, i) => sum + x * lanes(b, 8, true)[i], 0),
};

function frexp(x) {
  if (x === 0) return [x, 0];
  let exponent = exponentOf(x);
  let scale = x;
  if (exponent === -1023) { // Subnormal in binary64.
    scale = x * 2 ** 64;
    exponent = exponentOf(scale) - 64;
    return [x * 2 ** 64 / 2 ** (exponent + 65), exponent + 1];
  }
  scale = exponent > 1000 ? x / 2 ** 512 / 2 ** (exponent + 1 - 512) : x / 2 ** (exponent + 1);
  return [scale, exponent + 1];
}

const EXPONENT_BIAS = new Map([[F16, 15], [F32, 127], [ABSTRACT_FLOAT, 1023]]);
function ldexp(type, x, power, fail) {
  const exponent = Number(power);
  if (exponent > EXPONENT_BIAS.get(type) + 1) fail('the ldexp exponent is too large');
  const half = Math.trunc(exponent / 2);
  return roundTo(type, x * 2 ** half * 2 ** (exponent - half), fail);
}

function checkBitRange(offset, count, fail) {
  if (offset + count > BITS) fail('offset and count exceed the bit width');
}
function extractBits(x, offset, count, signed) {
  if (count === 0) return 0;
  const up = x << (BITS - offset - count);
  return signed ? up >> (BITS - count) : up >>> (BITS - count);
}
function insertBits(x, bits, offset, count) {
  if (count === 0) return x;
  const mask = (count === BITS ? -1 : (1 << count) - 1) << offset;
  return (x & ~mask) | ((bits << offset) & mask);
}

function determinant(type, m, fail) {
  const op = (name, a, b) => scalarBinary(name, type, a, b, fail);
  if (m.length === 2) return op('-', op('*', m[0][0], m[1][1]), op('*', m[1][0], m[0][1]));
  let sum;
  for (let c = 0; c < m.length; c++) {
    const minor = m.filter((_, i) => i !== c).map(column => column.slice(1));
    const term = op('*', m[c][0], determinant(type, minor, fail));
    sum = c === 0 ? term : op(c % 2 ? '-' : '+', sum, term);
  }
  return sum;
}

// Bytes of a numeric scalar or vector, little endian, as 16-bit pieces for f16 and words otherwise.
function bitcastValue(from, to, value, fail) {
  if (from === to) return value;
  const list = from.kind === 'vector' ? value : [value];
  const source = elementOf(from), target = elementOf(to);
  let words;
  if (source === F16) {
    words = [];
    for (let i = 0; i < list.length; i += 2) words.push((f16Bits(list[i]) | (f16Bits(list[i + 1]) << 16)) >>> 0);
  } else words = list.map(x => (source === F32 ? f32Bits(x) : Number(BigInt.asUintN(BITS, BigInt(x)))));
  let result;
  if (target === F16) result = words.flatMap(word => [f16FromBits(word & 0xffff), f16FromBits(word >>> 16)]);
  else result = words.map(word => (target === F32 ? f32FromBits(word) : target === I32 ? word | 0 : word));
  if (target.float && !result.every(Number.isFinite)) fail('bitcast produces a value that is not finite');
  return to.kind === 'vector' ? result : result[0];
}

const COMPONENT = {
  abs(type, [x]) {
    if (type.float) return Math.abs(x);
    return type === ABSTRACT_INT ? (x < 0n ? BigInt.asIntN(64, -x) : x) : type === I32 ? Math.abs(x) | 0 : x;
  },
  sign: (type, [x]) => (type === ABSTRACT_INT ? (x > 0n ? 1n : x < 0n ? -1n : 0n) : x > 0 ? 1 : x < 0 ? -1 : 0),
  min: (type, [a, b]) => (b < a ? b : a),
  max: (type, [a, b]) => (a < b ? b : a),
  clamp(type, [x, low, high], fail) {
    if (low > high) fail('clamp requires low <= high');
    return integerClamp(x, low, high);
  },
  atan2: (type, [y, x], fail) => roundTo(type, Math.atan2(y, x), fail),
  pow(type, [x, y], fail) {
    // The result may be computed as exp2(y * log2(x)), so a zero base needs a positive exponent.
    if (x < 0 || (x === 0 && y <= 0)) fail('pow requires a positive base, or a zero base with a positive exponent');
    return roundTo(type, x ** y, fail);
  },
  step: (type, [edge, x]) => (edge <= x ? 1 : 0),
  fma: (type, [a, b, c], fail) => scalarBinary('+', type, scalarBinary('*', type, a, b, fail), c, fail),
  mix(type, [a, b, t], fail) {
    const op = (name, x, y) => scalarBinary(name, type, x, y, fail);
    return op('+', op('*', a, op('-', 1, t)), op('*', b, t));
  },
  smoothstep(type, [low, high, x], fail) {
    if (low === high) fail('smoothstep edges must differ');
    const op = (name, a, b) => scalarBinary(name, type, a, b, fail);
    const t = clampFloat(op('/', op('-', x, low), op('-', high, low)), 0, 1);
    return op('*', op('*', t, t), op('-', 3, op('*', 2, t)));
  },
  quantizeToF16: (type, [x], fail) => narrowToF16(x, fail),
};
for (const [name, evaluate] of Object.entries(FLOAT_UNARY)) {
  COMPONENT[name] = (type, [x], fail) => roundTo(type, evaluate(x), fail);
}
for (const [name, evaluate] of Object.entries(INTEGER_UNARY)) {
  COMPONENT[name] = (type, [x]) => { const r = evaluate(x, type); return type === U32 ? r >>> 0 : r | 0; };
}

function vectorLength(type, v, fail) {
  if (!Array.isArray(v)) return Math.abs(v);
  return roundTo(type, Math.sqrt(dotColumns(type, v, v, fail)), fail);
}

const WHOLE = {
  all: ([v]) => (Array.isArray(v) ? v.every(Boolean) : v),
  any: ([v]) => (Array.isArray(v) ? v.some(Boolean) : v),
  select: ([no, yes, condition]) => (Array.isArray(condition) ? condition.map((c, i) => (c ? yes[i] : no[i])) :
    condition ? yes : no),
  cross([a, b], types, fail) {
    const op = (name, x, y) => scalarBinary(name, types[0].element, x, y, fail);
    return [[1, 2], [2, 0], [0, 1]].map(([i, j]) => op('-', op('*', a[i], b[j]), op('*', a[j], b[i])));
  },
  dot: ([a, b], types, fail) => dotColumns(types[0].element, a, b, fail),
  determinant: ([m], types, fail) => determinant(types[0].element, m, fail),
  transpose: ([m]) => m[0].map((_, row) => m.map(column => column[row])),
  length: ([v], types, fail) => vectorLength(elementOf(types[0]), v, fail),
  distance: ([a, b], types, fail) =>
    vectorLength(elementOf(types[0]), evaluateBinary('-', types[0], types[1], a, b, fail), fail),
  normalize([v], types, fail) {
    const size = vectorLength(types[0].element, v, fail);
    if (size === 0) fail('normalize requires a vector that is not zero');
    return v.map(x => roundTo(types[0].element, x / size, fail));
  },
  faceForward: ([a, b, c], types, fail) => (dotColumns(types[0].element, b, c, fail) < 0 ? a : a.map(x => -x)),
  reflect([a, b], types, fail) {
    const type = types[0].element;
    const op = (name, x, y) => scalarBinary(name, type, x, y, fail);
    const scale = op('*', 2, dotColumns(type, b, a, fail));
    return a.map((x, i) => op('-', x, op('*', scale, b[i])));
  },
  refract([a, b, ratio], types, fail) {
    const type = types[0].element;
    const op = (name, x, y) => scalarBinary(name, type, x, y, fail);
    const d = dotColumns(type, b, a, fail);
    const k = op('-', 1, op('*', op('*', ratio, ratio), op('-', 1, op('*', d, d))));
    if (k < 0) return a.map(() => 0);
    const scale = op('+', op('*', ratio, d), roundTo(type, Math.sqrt(k), fail));
    return a.map((x, i) => op('-', op('*', ratio, x), op('*', scale, b[i])));
  },
  frexp([v], [type]) {
    const abstract = elementOf(type) === ABSTRACT_FLOAT;
    const split = x => { const [fract, exp] = frexp(x); return [fract, abstract ? BigInt(exp) : exp]; };
    if (!Array.isArray(v)) return split(v);
    const parts = v.map(split);
    return [parts.map(part => part[0]), parts.map(part => part[1])];
  },
  modf([v]) {
    const whole = Array.isArray(v) ? v.map(Math.trunc) : Math.trunc(v);
    return [Array.isArray(v) ? v.map((x, i) => x - whole[i]) : v - whole, whole];
  },
  ldexp([v, power], types, fail) {
    const type = elementOf(types[0]);
    return Array.isArray(v) ? v.map((x, i) => ldexp(type, x, power[i], fail)) : ldexp(type, v, power, fail);
  },
  extractBits([v, offset, count], types, fail) {
    checkBitRange(offset, count, fail);
    const signed = elementOf(types[0]) === I32;
    const extract = x => (signed ? extractBits(x, offset, count, true) : extractBits(x, offset, count, false) >>> 0);
    return Array.isArray(v) ? v.map(extract) : extract(v);
  },
  insertBits([v, bits, offset, count], types, fail) {
    checkBitRange(offset, count, fail);
    const fix = elementOf(types[0]) === I32 ? x => x | 0 : x => x >>> 0;
    return Array.isArray(v) ? v.map((x, i) => fix(insertBits(x, bits[i], offset, count))) :
      fix(insertBits(v, bits, offset, count));
  },
};

function hasConstantForm(name) {
  return Object.hasOwn(COMPONENT, name) || Object.hasOwn(WHOLE, name) || Object.hasOwn(PACKING, name);
}

/** Evaluate a built-in function on converted arguments. */
function evaluateBuiltin(name, types, values, fail) {
  if (Object.hasOwn(PACKING, name)) return PACKING[name](values, fail);
  if (Object.hasOwn(WHOLE, name)) return WHOLE[name](values, types, fail);
  const [type] = types;
  const evaluate = COMPONENT[name];
  if (type.kind === 'scalar') return evaluate(type, values, fail);
  return values[0].map((_, i) => evaluate(type.element, values.map(v => (Array.isArray(v) ? v[i] : v)), fail));
}

export { bitcastValue, checkBitRange, evaluateBuiltin, hasConstantForm };
