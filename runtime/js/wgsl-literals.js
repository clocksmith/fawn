// Numeric literals. Returns { type, value }; `fail(message)` reports a value its type cannot hold.
import { ABSTRACT_FLOAT, ABSTRACT_INT, F16, F32, I32, U32 } from './wgsl-type-system.js';
import { roundTo } from './wgsl-const.js';

const MAX_I32 = 2147483647n, MAX_U32 = 4294967295n, MAX_I64 = (1n << 63n) - 1n;
const HEX_DIGITS = 16; // Significant hexadecimal digits that count; the rest are dropped.
const HEX_BITS = 4;

function integerLiteral(text, fail) {
  const suffix = text.at(-1);
  const typed = suffix === 'i' || suffix === 'u';
  const value = BigInt(typed ? text.slice(0, -1) : text);
  const [type, limit] = suffix === 'i' ? [I32, MAX_I32] : suffix === 'u' ? [U32, MAX_U32] : [ABSTRACT_INT, MAX_I64];
  if (value > limit) fail(`${text} does not fit in ${type.name}`);
  return { type, value: typed ? Number(value) : value };
}

function hexValue(text) {
  const [, whole, fraction = '', exponent = '0'] =
    /^0[xX]([0-9a-fA-F]*)(?:\.([0-9a-fA-F]*))?(?:[pP]([+-]?\d+))?/.exec(text);
  let digits = (whole + fraction).replace(/^0+/, '');
  let power = Number(exponent) - fraction.length * HEX_BITS;
  if (!digits) return { value: 0, exact: true };
  if (digits.length > HEX_DIGITS) {
    power += (digits.length - HEX_DIGITS) * HEX_BITS;
    digits = digits.slice(0, HEX_DIGITS);
  }
  let bits = BigInt('0x' + digits);
  while (!(bits & 1n)) { bits >>= 1n; power++; }
  // Scale in two steps: 2 ** power alone may leave the range of a double when the product does not.
  const half = Math.trunc(power / 2);
  const value = Number(bits) * 2 ** half * 2 ** (power - half);
  return { value, exact: BigInt.asUintN(64, bits) < 1n << 53n && value !== 0 };
}

function floatLiteral(text, fail) {
  const hex = /^0[xX]/.test(text);
  const suffix = text.at(-1);
  const typed = suffix === 'f' || suffix === 'h' ? (!hex || /[pP]/.test(text)) : false;
  const type = !typed ? ABSTRACT_FLOAT : suffix === 'f' ? F32 : F16;
  const { value, exact } = hex ? hexValue(text) : { value: Number(typed ? text.slice(0, -1) : text), exact: true };
  const rounded = roundTo(type, value, fail);
  if (hex && typed && (!exact || rounded !== value)) fail(`${text} cannot be represented exactly as ${type.name}`);
  return { type, value: rounded };
}

export { floatLiteral, integerLiteral };
