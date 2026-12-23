// Constant evaluation of conversions and operators. wgsl-const-builtins.js has the built-in functions.
//
// Values: bool is a boolean, abstract-int a BigInt, every other scalar a number. Vectors, matrices (by
// column), arrays and structures are arrays of values. `fail(message)` reports an evaluation error.
import { ABSTRACT_INT, BOOL, F16, F32, I32, U32, elementOf } from './wgsl-type-system.js';

const MIN_I32 = -2147483648, MAX_I32 = 2147483647, MAX_U32 = 4294967295;
const MIN_I64 = -(1n << 63n), MAX_I64 = (1n << 63n) - 1n;
const MAX_F16 = 65504, F16_OVERFLOW = 65520;
const F16_FRACTION_BITS = 10, F16_MIN_EXPONENT = -14;
const BITS = 32;

const scratch = new DataView(new ArrayBuffer(8));

function exponentOf(x) {
  scratch.setFloat64(0, x);
  return ((scratch.getUint32(0) >>> 20) & 0x7ff) - 1023;
}

function roundEven(x) {
  if (!Number.isFinite(x)) return x;
  const low = Math.floor(x);
  const rest = x - low;
  const result = rest < 0.5 || (rest === 0.5 && low % 2 === 0) ? low : low + 1;
  return result === 0 && (x < 0 || Object.is(x, -0)) ? -0 : result;
}

function toF16(x) {
  if (x === 0 || !Number.isFinite(x)) return x;
  if (Math.abs(x) >= F16_OVERFLOW) return x > 0 ? Infinity : -Infinity;
  const quantum = 2 ** (Math.max(exponentOf(x), F16_MIN_EXPONENT) - F16_FRACTION_BITS);
  return roundEven(x / quantum) * quantum;
}

function f16Bits(x) {
  const sign = x < 0 || Object.is(x, -0) ? 0x8000 : 0;
  const magnitude = Math.abs(x);
  if (Number.isNaN(x)) return 0x7e00;
  if (magnitude > MAX_F16) return sign | 0x7c00;
  if (magnitude < 2 ** F16_MIN_EXPONENT) return sign | (magnitude * 2 ** 24);
  const exponent = exponentOf(magnitude);
  return sign | ((exponent + 15) << 10) | ((magnitude / 2 ** exponent - 1) * 1024);
}

function f16FromBits(bits) {
  const sign = bits & 0x8000 ? -1 : 1;
  const exponent = (bits >> 10) & 31;
  const fraction = bits & 0x3ff;
  if (exponent === 31) return fraction ? NaN : sign * Infinity;
  return exponent ? sign * (1 + fraction / 1024) * 2 ** (exponent - 15) : sign * fraction * 2 ** -24;
}

function f32Bits(x) { scratch.setFloat32(0, x); return scratch.getUint32(0); }
function f32FromBits(bits) { scratch.setUint32(0, bits); return scratch.getFloat32(0); }

/** Round to a float type; anything that is not finite is an evaluation error. */
function roundTo(type, x, fail) {
  const result = type === F32 ? Math.fround(x) : type === F16 ? toF16(x) : x;
  if (!Number.isFinite(result)) fail(`the value is not representable as a finite ${type.name}`);
  return result;
}

// Packing rejects every value beyond the largest f16, even one that would round down to it.
function narrowToF16(x, fail) {
  if (Math.abs(x) > MAX_F16) fail('the value is outside the range of f16');
  return toF16(x);
}

function checkAbstractInt(value, fail) {
  if (value < MIN_I64 || value > MAX_I64) fail('integer overflow in a constant expression');
  return value;
}

function clampToInteger(x, from, to) {
  const low = to === I32 ? MIN_I32 : 0;
  let high = to === I32 ? MAX_I32 : MAX_U32;
  if (from === F32) high = to === I32 ? 2147483520 : 4294967040; // Largest f32 below the limit.
  const value = Math.trunc(Math.min(Math.max(x, low), high));
  return value === 0 ? 0 : value;
}

function convertScalar(value, from, to, fail) {
  if (from === to) return value;
  if (to === BOOL) return from === ABSTRACT_INT ? value !== 0n : value !== 0;
  if (from === BOOL) return to === ABSTRACT_INT ? BigInt(value) : Number(value);
  if (from === ABSTRACT_INT) {
    if (to.float) return roundTo(to, Number(value), fail);
    if (to === I32 ? value < -2147483648n || value > 2147483647n : value < 0n || value > 4294967295n) {
      fail(`${value} is not representable as ${to.name}`);
    }
    return Number(value);
  }
  if (to.float) return roundTo(to, value, fail);
  if (from.float) return clampToInteger(value, from, to);
  return to === I32 ? value | 0 : value >>> 0;
}

/** Convert a value between types of equal shape. */
function convertValue(value, from, to, fail) {
  if (from === to) return value;
  if (from.kind === 'scalar') return convertScalar(value, from, to, fail);
  if (from.kind === 'struct')
    return value.map((item, i) => convertValue(item, from.members[i].type, to.members[i].type, fail));
  const source = from.kind === 'matrix' ? from.column : from.element;
  const target = to.kind === 'matrix' ? to.column : to.element;
  return value.map(item => convertValue(item, source, target, fail));
}

function zeroValue(type) {
  switch (type.kind) {
    case 'scalar': return type === BOOL ? false : type === ABSTRACT_INT ? 0n : 0;
    case 'vector': return new Array(type.width).fill(zeroValue(type.element));
    case 'matrix': return new Array(type.columns).fill(zeroValue(type.column));
    case 'array': return new Array(type.count).fill(zeroValue(type.element));
    default: return type.members.map(member => zeroValue(member.type));
  }
}

function isZeroValue(value) {
  if (Array.isArray(value)) return value.every(isZeroValue);
  return value === false || value === 0n || Object.is(value, 0);
}

// === Operators ===
function integerRemainderFails(type, a, b) {
  return type === I32 ? a === MIN_I32 && b === -1 : type === ABSTRACT_INT && a === MIN_I64 && b === -1n;
}

function shift(op, type, a, b, fail) {
  if (type === ABSTRACT_INT) {
    if (op === '>>') return a >> BigInt(b);
    if (b >= 64 && a !== 0n) fail('integer overflow in a constant shift');
    return checkAbstractInt(b >= 64 ? 0n : a << BigInt(b), fail);
  }
  if (b >= BITS) fail(`a shift of ${b} bits exceeds the bit width of ${type.name}`);
  if (op === '>>') return type === I32 ? a >> b : a >>> b;
  const result = type === I32 ? a << b : (a << b) >>> 0;
  if ((type === I32 ? result >> b : result >>> b) !== a) fail('bits are lost in a constant left shift');
  return result;
}

function scalarBinary(op, type, a, b, fail) {
  switch (op) {
    case '==': return a === b;
    case '!=': return a !== b;
    case '<': return a < b;
    case '<=': return a <= b;
    case '>': return a > b;
    case '>=': return a >= b;
    case '&&': return a && b;
    case '||': return a || b;
    case '<<': case '>>': return shift(op, type, a, b, fail);
    case '&': case '|': case '^': {
      if (type === BOOL) return op === '&' ? a && b : op === '|' ? a || b : a !== b;
      const result = op === '&' ? a & b : op === '|' ? a | b : a ^ b;
      return type === U32 ? result >>> 0 : result;
    }
    default:
  }
  if (type.float) {
    if ((op === '/' || op === '%') && b === 0) fail('division by zero in a constant expression');
    const result = op === '+' ? a + b : op === '-' ? a - b : op === '*' ? a * b : op === '/' ? a / b : a % b;
    return roundTo(type, result, fail);
  }
  if (op === '/' || op === '%') {
    if (type === ABSTRACT_INT ? b === 0n : b === 0) fail('division by zero in a constant expression');
    if (integerRemainderFails(type, a, b)) fail('integer overflow in a constant expression');
    if (type === ABSTRACT_INT) return op === '/' ? a / b : a % b;
    const result = op === '/' ? Math.trunc(a / b) : a % b;
    return result === 0 ? 0 : result;
  }
  if (type === ABSTRACT_INT) return checkAbstractInt(op === '+' ? a + b : op === '-' ? a - b : a * b, fail);
  const result = op === '+' ? a + b : op === '-' ? a - b : Math.imul(a, b);
  return type === I32 ? result | 0 : result >>> 0;
}

function dotColumns(type, a, b, fail) {
  let sum = scalarBinary('*', type, a[0], b[0], fail);
  for (let i = 1; i < a.length; i++)
    sum = scalarBinary('+', type, sum, scalarBinary('*', type, a[i], b[i], fail), fail);
  return sum;
}
function matrixTimesVector(element, matrix, vector, fail) {
  return matrix[0].map((_, row) => dotColumns(element, matrix.map(column => column[row]), vector, fail));
}

/** Evaluate a binary operator over operand types that already passed type checking. */
function evaluateBinary(op, left, right, a, b, fail) {
  const element = elementOf(left);
  const each = (x, y) => scalarBinary(op, element, x, y, fail);
  if (left.kind === 'matrix' || right.kind === 'matrix') {
    if (op !== '*') return a.map((column, c) => column.map((x, r) => each(x, b[c][r])));
    if (left.kind === 'scalar') return b.map(column => column.map(x => each(a, x)));
    if (right.kind === 'scalar') return a.map(column => column.map(x => each(x, b)));
    if (right.kind === 'vector') return matrixTimesVector(element, a, b, fail);
    if (left.kind === 'vector') return b.map(column => dotColumns(element, a, column, fail));
    return b.map(column => matrixTimesVector(element, a, column, fail));
  }
  if (left.kind === 'vector') {
    return right.kind === 'vector' ? a.map((x, i) => each(x, b[i])) : a.map(x => each(x, b));
  }
  return right.kind === 'vector' ? b.map(y => each(a, y)) : each(a, b);
}

function evaluateUnary(op, type, value) {
  if (type.kind === 'matrix') return value.map(column => evaluateUnary(op, type.column, column));
  if (type.kind === 'vector') return value.map(item => evaluateUnary(op, type.element, item));
  if (op === '!') return !value;
  if (op === '~') return type === ABSTRACT_INT ? ~value : type === U32 ? ~value >>> 0 : ~value;
  if (type === ABSTRACT_INT) return BigInt.asIntN(64, -value); // The lowest value negates to itself.
  return type === I32 ? -value | 0 : -value;
}

export {
  BITS, convertScalar, convertValue, dotColumns, evaluateBinary, evaluateUnary, exponentOf, f16Bits,
  f16FromBits, f32Bits, f32FromBits, isZeroValue, narrowToF16, roundEven, roundTo, scalarBinary, zeroValue,
};
