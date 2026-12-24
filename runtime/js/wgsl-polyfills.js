// Built-in functions some targets lack, written in WGSL. They are compiled like user code when needed.
// Templates get { T: argument type, E: element, U: unsigned type of the same shape, I: signed likewise }.
import { BUILTINS } from './wgsl-builtins.js';
import { checkWGSL } from './wgsl-check.js';
import { F16, F32, I32, U32, elementOf, withElement } from './wgsl-type-system.js';

// The target's own operators, which are only defined for some operands.
const RAW = {};
for (const name of ['rawQuotient', 'rawRemainder']) {
  RAW[name] = { name, resolve: types => ({ params: types, result: types[0] }), mustUse: true };
}
const INTERNAL_BUILTINS = { ...BUILTINS, ...RAW };

const divisor = ({ T, signed }) => `select(b, ${T}(1), (b == ${T}(0))${
  signed ? ` | ((a == ${T}(-2147483648)) & (b == ${T}(-1)))` : ''})`;
const lanes = 'vec4u(0, 8, 16, 24)';
const joined = type => `fn f(v: ${type}) -> u32 { let i = bitcast<vec4u>(v) & vec4u(255);
  return i.x | (i.y << 8) | (i.z << 16) | (i.w << 24); }`;
const join = { 8: 'return i.x | (i.y << 8) | (i.z << 16) | (i.w << 24);', 16: 'return i.x | (i.y << 16);' };
const pack = (bits, signed) => () => {
  const width = 32 / bits, scale = 2 ** (bits - (signed ? 1 : 0)) - 1;
  return `fn f(v: vec${width}f) -> u32 {
    let n = floor(0.5 + ${scale}.0 * clamp(v, vec${width}f(${signed ? -1 : 0}), vec${width}f(1)));
    let i = bitcast<vec${width}u>(vec${width}i(n)) & vec${width}u(${2 ** bits - 1}); ${join[bits]} }`;
};
const unpack = (bits, signed) => () => {
  const width = 32 / bits, scale = 2 ** (bits - (signed ? 1 : 0)) - 1;
  const parts = Array.from({ length: width }, (_, i) => (signed ? `x << ${32 - bits * (i + 1)}` : `x >> ${bits * i}`));
  const lanes = `vec${width}u(${parts.join(', ')})`;
  if (!signed) return `fn f(x: u32) -> vec${width}f {
    return vec${width}f(${lanes} & vec${width}u(${2 ** bits - 1})) / ${scale}.0; }`;
  return `fn f(x: u32) -> vec${width}f { let i = bitcast<vec${width}i>(${lanes}) >> vec${width}u(${32 - bits});
    return max(vec${width}f(i) / ${scale}.0, vec${width}f(-1)); }`;
};
const floatBits = 'let b = bitcast<U>(x); let e = (b >> U(23)) & U(255);';

const TEMPLATES = {
  divide: t => `fn f(a: T, b: T) -> T { return rawQuotient(a, ${divisor(t)}); }`,
  // A remainder of negative numbers is undefined on some targets, so signed values use the quotient.
  remainder: t =>
    t.signed
      ? `fn f(a: T, b: T) -> T { let d = ${divisor(t)}; return a - rawQuotient(a, d) * d; }`
      : `fn f(a: T, b: T) -> T { return rawRemainder(a, ${divisor(t)}); }`,
  floatRemainder: () => 'fn f(a: T, b: T) -> T { return a - b * trunc(a / b); }',
  fwidthFine: () => 'fn f(x: T) -> T { return abs(dpdxFine(x)) + abs(dpdyFine(x)); }',
  sign: () => 'fn f(x: T) -> T { return select(select(T(0), T(1), x > T(0)), T(-1), x < T(0)); }',
  firstLeadingBit: ({ signed }) => `fn f(x: T) -> T { let y = ${signed ? 'select(x, ~x, x < T(0))' : 'x'};
    return select(T(31) - countLeadingZeros(y), ~T(0), y == T(0)); }`,
  firstTrailingBit: () => 'fn f(x: T) -> T { return select(countTrailingZeros(x), ~T(0), x == T(0)); }',
  countLeadingZeros: ({ signed }) =>
    signed
      ? 'fn f(x: T) -> T { return bitcast<T>(countLeadingZeros(bitcast<U>(x))); }'
      : 'fn f(x: T) -> T { return select(T(31) - firstLeadingBit(x), T(32), x == T(0)); }',
  countTrailingZeros: () => 'fn f(x: T) -> T { return select(firstTrailingBit(x), T(32), x == T(0)); }',
  extractBits: () => `fn f(e: T, offset: u32, count: u32) -> T { let o = min(offset, 32u); let n = min(count, 32u - o);
    if n == 0 { return T(0); } return (e << U(32u - n - o)) >> U(32u - n); }`,
  insertBits: () => `fn f(e: T, bits: T, offset: u32, count: u32) -> T { let o = min(offset, 32u); let n = min(count, 32u - o);
    if n == 0 { return e; } let mask = T(E((0xffffffffu >> (32u - n)) << o));
    return (e & ~mask) | ((bits << U(o)) & mask); }`,
  smoothstep: () => `fn f(low: T, high: T, x: T) -> T { let t = clamp((x - low) / (high - low), T(0), T(1));
    return t * t * (T(3) - T(2) * t); }`,
  radians: () => 'fn f(x: T) -> T { return x * T(0.017453292519943295); }',
  degrees: () => 'fn f(x: T) -> T { return x * T(57.29577951308232); }',
  asinh: () => 'fn f(x: T) -> T { return sign(x) * log(abs(x) + sqrt(x * x + T(1))); }',
  acosh: () => 'fn f(x: T) -> T { return log(x + sqrt(x * x - T(1))); }',
  atanh: () => 'fn f(x: T) -> T { return T(0.5) * log((T(1) + x) / (T(1) - x)); }',
  // Three steps, because the exponent field cannot hold the power that takes the largest float to zero.
  ldexp: ({ element }) =>
    element === F16
      ? 'fn f(x: T, n: I) -> T { return T(ldexp(F(x), n)); }'
      : `fn f(x: T, n: I) -> T { let e = clamp(n, I(-280), I(280)); let a = e / I(3); let b = (e - a) / I(2);
      return x * bitcast<T>((a + I(127)) << U(23)) * bitcast<T>((b + I(127)) << U(23))
        * bitcast<T>((e - a - b + I(127)) << U(23)); }`,
  frexpExponent: ({ element }) =>
    element === F16
      ? 'fn f(x: T) -> I { return frexp(F(x)).exp; }'
      : `fn f(x: T) -> I { ${floatBits} return select(I(e) - I(126), I(0), e == U(0)); }`,
  frexpFraction: ({ element }) =>
    element === F16
      ? 'fn f(x: T) -> T { return T(frexp(F(x)).fract); }'
      : `fn f(x: T) -> T { ${floatBits}
      return select(bitcast<T>((b & U(0x807fffff)) | U(0x3f000000)), T(0), e == U(0)); }`,
  // A fragment position moved from its sample to the pixel center. Depth and 1/w are linear on the screen, so
  // their derivatives give the exact change. With one sample per pixel the distance is zero.
  pixelCenterXY: () => 'fn f(at: T) -> T { return T(floor(at.xy) + 0.5, at.zw); }',
  pixelCenterXYZ: () => `fn f(at: T) -> T { let center = floor(at.xy) + 0.5; let offset = center - at.xy;
    return T(center, at.z + dpdx(at.z) * offset.x + dpdy(at.z) * offset.y, at.w); }`,
  pixelCenterXYZW: () => `fn f(at: T) -> T { let center = floor(at.xy) + 0.5; let offset = center - at.xy;
    return T(center, at.zw + dpdx(at.zw) * offset.x + dpdy(at.zw) * offset.y); }`,
  pack4x8snorm: pack(8, true),
  pack4x8unorm: pack(8, false),
  pack2x16snorm: pack(16, true),
  pack2x16unorm: pack(16, false),
  unpack4x8snorm: unpack(8, true),
  unpack4x8unorm: unpack(8, false),
  unpack2x16snorm: unpack(16, true),
  unpack2x16unorm: unpack(16, false),
  pack4xI8: () => joined('vec4i'),
  pack4xU8: () => joined('vec4u'),
  pack4xI8Clamp: () => 'fn f(v: vec4i) -> u32 { return pack4xI8(clamp(v, vec4i(-128), vec4i(127))); }',
  pack4xU8Clamp: () => 'fn f(v: vec4u) -> u32 { return pack4xU8(min(v, vec4u(255))); }',
  unpack4xU8: () => `fn f(x: u32) -> vec4u { return (vec4u(x) >> ${lanes}) & vec4u(255); }`,
  unpack4xI8: () =>
    'fn f(x: u32) -> vec4i { return bitcast<vec4i>(vec4u(x) << vec4u(24, 16, 8, 0)) >> vec4u(24); }',
  dot4U8Packed: () => 'fn f(a: u32, b: u32) -> u32 { return dot(unpack4xU8(a), unpack4xU8(b)); }',
  dot4I8Packed: () => 'fn f(a: u32, b: u32) -> i32 { return dot(unpack4xI8(a), unpack4xI8(b)); }',
};

const checked = new Map(); // "name/type" -> typed function, shared by every program.

/** The typed function that implements built-in `name` for arguments of `type`. */
function polyfillFunction(name, type) {
  const key = `${name}/${type.name}`;
  let known = checked.get(key);
  if (!known) {
    const element = elementOf(type);
    const aliases = {
      T: type,
      E: element,
      U: withElement(type, U32),
      I: withElement(type, I32),
      F: withElement(type, F32),
    };
    const declared = Object.entries(aliases).map(([alias, target]) => `alias ${alias} = ${target.name};`).join(' ');
    const source = `enable f16; ${declared} ${TEMPLATES[name]({ T: 'T', element, signed: element === I32 })}`;
    [known] = checkWGSL(source, null, INTERNAL_BUILTINS).functions;
    known.name = name;
    checked.set(key, known);
  }
  return known;
}

export { polyfillFunction };
