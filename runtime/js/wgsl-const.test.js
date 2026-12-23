// Constant evaluation, overload resolution and the grammar, checked without a code generator.
import assert from 'node:assert/strict';
import test from 'node:test';
import { BUILTINS } from './wgsl-builtins.js';
import { convertScalar, evaluateBinary, evaluateUnary, f16Bits, roundTo } from './wgsl-const.js';
import { bitcastValue, evaluateBuiltin, hasConstantForm } from './wgsl-const-builtins.js';
import { evaluate } from './wgsl-fold.js';
import { parseWGSL } from './wgsl-syntax.js';
import {
  ABSTRACT_FLOAT, ABSTRACT_INT, BOOL, F16, F32, I32, U32, arrayOf, concretize, conversionRank, matrixOf, structureOf,
  vectorOf,
} from './wgsl-type-system.js';

const fail = message => { throw new RangeError(message); };
const binary = (op, type, a, b, right = type) => evaluateBinary(op, type, right, a, b, fail);
const builtin = (name, types, values) => evaluateBuiltin(name, types, values, fail);
const vec = (element, width) => vectorOf(element, width);

test('layout follows the WGSL alignment and size rules', () => {
  assert.deepEqual([vec(F32, 3).align, vec(F32, 3).size], [16, 12]);
  assert.deepEqual([matrixOf(F32, 3, 3).stride, matrixOf(F32, 3, 3).size], [16, 48]);
  assert.deepEqual([matrixOf(F16, 2, 3).align, matrixOf(F16, 2, 3).size], [8, 16]);
  const inner = structureOf('Inner', [{ name: 'a', type: vec(F32, 3) }, { name: 'b', type: F32 }]);
  assert.deepEqual([inner.members[1].offset, inner.size], [12, 16]);
  const outer = structureOf('Outer', [{ name: 'a', type: U32 }, { name: 'b', type: arrayOf(inner, 2) },
    { name: 'c', type: vec(F16, 2) }, { name: 'd', type: arrayOf(vec(U32, 3), null) }]);
  assert.deepEqual(outer.members.map(member => member.offset), [0, 16, 48, 64]);
  assert.equal(outer.members[3].type.stride, 16);
  assert.equal(outer.runtime, true);
  assert.equal(outer.constructible, false);
  assert.equal(arrayOf(inner, 2), outer.members[1].type);
});

test('abstract values convert by rank', () => {
  assert.ok(conversionRank(ABSTRACT_INT, I32) < conversionRank(ABSTRACT_INT, U32));
  assert.ok(conversionRank(ABSTRACT_INT, ABSTRACT_FLOAT) < conversionRank(ABSTRACT_INT, F32));
  assert.equal(conversionRank(ABSTRACT_FLOAT, I32), Infinity);
  assert.equal(conversionRank(I32, U32), Infinity);
  assert.equal(concretize(arrayOf(vec(ABSTRACT_FLOAT, 2), 3)), arrayOf(vec(F32, 2), 3));
});

test('integer operators wrap, and overflow only where WGSL says so', () => {
  assert.equal(binary('+', I32, 2147483647, 1), -2147483648);
  assert.equal(binary('*', U32, 4294967295, 4294967295), 1);
  assert.equal(binary('-', U32, 0, 1), 4294967295);
  assert.equal(binary('%', I32, -7, 3), -1);
  assert.equal(binary('/', ABSTRACT_INT, -7n, 2n), -3n);
  assert.throws(() => binary('/', I32, -2147483648, -1), RangeError);
  assert.throws(() => binary('/', U32, 1, 0), RangeError);
  assert.throws(() => binary('*', ABSTRACT_INT, 1n << 62n, 2n), RangeError);
  assert.equal(binary('<<', U32, 1, 31), 2147483648);
  assert.equal(binary('<<', I32, -1, 4, U32), -16);
  assert.throws(() => binary('<<', I32, 1, 31, U32), RangeError);
  assert.throws(() => binary('>>', U32, 1, 32), RangeError);
  assert.equal(evaluateUnary('~', U32, 0), 4294967295);
  assert.equal(evaluateUnary('-', I32, -2147483648), -2147483648);
  assert.equal(evaluateUnary('-', ABSTRACT_INT, -(1n << 63n)), -(1n << 63n));
});

test('float results are rounded to their type and must be finite', () => {
  assert.equal(binary('+', F32, Math.fround(0.1), Math.fround(0.2)), Math.fround(Math.fround(0.1) + Math.fround(0.2)));
  assert.throws(() => binary('*', F32, 3e38, 10), RangeError);
  assert.throws(() => binary('/', F32, 1, 0), RangeError);
  // Halfway cases round to even: 2049 -> 2048 and 2051 -> 2052 at f16 precision.
  assert.deepEqual([2049, 2051, 65519].map(x => roundTo(F16, x, fail)), [2048, 2052, 65504]);
  assert.throws(() => roundTo(F16, 65520, fail), RangeError);
  assert.equal(roundTo(F16, 2 ** -25, fail), 0);
  assert.equal(roundTo(F16, 2 ** -24, fail), 2 ** -24);
  assert.deepEqual([1, -2, 65504, 2 ** -24, 0.333251953125].map(f16Bits), [0x3c00, 0xc000, 0x7bff, 1, 0x3555]);
});

test('conversions clamp, reinterpret or fail as specified', () => {
  assert.equal(convertScalar(1e20, F32, I32, fail), 2147483520);
  assert.equal(convertScalar(-1.9, F32, I32, fail), -1);
  assert.equal(convertScalar(-1, F32, U32, fail), 0);
  assert.equal(convertScalar(-1, I32, U32, fail), 4294967295);
  assert.equal(convertScalar(4000000000n, ABSTRACT_INT, U32, fail), 4000000000);
  assert.throws(() => convertScalar(4000000000n, ABSTRACT_INT, I32, fail), RangeError);
  assert.equal(convertScalar(0n, ABSTRACT_INT, BOOL, fail), false);
  assert.equal(bitcastValue(F32, U32, 1, fail), 0x3f800000);
  assert.deepEqual(bitcastValue(U32, vec(F16, 2), 0xc0003c00, fail), [1, -2]);
  assert.throws(() => bitcastValue(U32, F32, 0x7f800000, fail), RangeError);
});

test('matrix products use columns', () => {
  const m = matrixOf(F32, 2, 3), v2 = vec(F32, 2), v3 = vec(F32, 3);
  const a = [[1, 2, 3], [4, 5, 6]];
  assert.deepEqual(binary('*', m, a, [1, 10], v2), [41, 52, 63]);
  assert.deepEqual(evaluateBinary('*', v3, m, [1, 0, 1], a, fail), [4, 10]);
  assert.deepEqual(evaluateBinary('*', m, matrixOf(F32, 3, 2), a, [[1, 0], [0, 1], [1, 1]], fail),
    [[1, 2, 3], [4, 5, 6], [5, 7, 9]]);
  assert.equal(builtin('determinant', [matrixOf(F32, 3, 3)], [[[2, 0, 0], [0, 3, 0], [1, 1, 4]]]), 24);
  assert.deepEqual(builtin('transpose', [m], [a]), [[1, 4], [2, 5], [3, 6]]);
});

test('built-in functions match their definitions', () => {
  const v4u = vec(U32, 4), v4i = vec(I32, 4);
  assert.deepEqual(builtin('firstLeadingBit', [v4u], [[0, 1, 0x80000000, 4294967295]]), [4294967295, 0, 31, 31]);
  assert.deepEqual(builtin('firstLeadingBit', [v4i], [[-1, -2, -3, -2147483648]]), [-1, 0, 1, 30]);
  assert.deepEqual(builtin('countTrailingZeros', [v4u], [[0, 1, 0x80000000, 4294967295]]), [32, 0, 31, 0]);
  assert.deepEqual(builtin('reverseBits', [v4u], [[0, 1, 0x80000000, 4294967295]]), [0, 2147483648, 1, 4294967295]);
  assert.equal(builtin('pack4xI8Clamp', [v4i], [[-129, -128, 127, 128]]), 0x7f7f8080);
  assert.equal(builtin('pack4xU8', [v4u], [[0, 255, 256, 4294967295]]), 0xff00ff00);
  assert.deepEqual(builtin('unpack4xI8', [U32], [0x807fff01]), [1, -1, 127, -128]);
  assert.equal(builtin('dot4I8Packed', [U32, U32], [0x807fff01, 0x02ff0380]), -514);
  assert.equal(builtin('dot4U8Packed', [U32, U32], [0x807fff01, 0x02ff0380]), 33534);
  assert.equal(builtin('pack4x8snorm', [vec(F32, 4)], [[-1, 0, 0.5, 1]]), 0x7f400081);
  assert.deepEqual(builtin('unpack2x16float', [U32], [0xc0003c00]), [1, -2]);
  assert.equal(builtin('extractBits', [I32, U32, U32], [-256, 4, 8]), -16);
  assert.equal(builtin('insertBits', [U32, U32, U32, U32], [0, 0xff, 8, 4]), 0xf00);
  assert.throws(() => builtin('extractBits', [U32, U32, U32], [0, 30, 3]), RangeError);
  assert.deepEqual(builtin('frexp', [F32], [-6]), [-0.75, 3]);
  assert.deepEqual(builtin('modf', [vec(F32, 2)], [[-1.5, 2.25]]), [[-0.5, 0.25], [-1, 2]]);
  assert.deepEqual([0.5, 1.5, 2.5, -0.5].map(x => builtin('round', [F32], [x])), [0, 2, 2, -0]);
  assert.throws(() => builtin('sqrt', [F32], [-1]), RangeError);
  assert.throws(() => builtin('clamp', [I32, I32, I32], [0, 2, 1]), RangeError);
  assert.deepEqual(builtin('cross', [vec(F32, 3), vec(F32, 3)], [[1, 0, 0], [0, 1, 0]]), [0, 0, 1]);
});

test('every built-in marked constant can be evaluated', () => {
  const missing = Object.values(BUILTINS).filter(item => item.constant && !hasConstantForm(item.name));
  assert.deepEqual(missing.map(item => item.name), []);
});

test('overloads pick the lowest conversion and refuse mixed types', () => {
  const pick = (name, types, constant) => BUILTINS[name].resolve(types, constant);
  assert.equal(pick('max', [ABSTRACT_INT, ABSTRACT_FLOAT], true).result, ABSTRACT_FLOAT);
  assert.equal(pick('max', [ABSTRACT_INT, U32], false).result, U32);
  assert.equal(pick('max', [ABSTRACT_INT, ABSTRACT_INT], false).result, I32);
  assert.equal(pick('max', [I32, U32], false), null);
  assert.equal(pick('mix', [U32, U32, U32], false), null);
  assert.equal(pick('select', [vec(F32, 3), vec(F32, 3), BOOL], false).result, vec(F32, 3));
  assert.equal(pick('sqrt', [ABSTRACT_INT], false).result, F32);
});

test('evaluation stops at a short circuit', () => {
  const constant = (type, value) => ({ kind: 'const', type, value, pos: 0 });
  const division = { kind: 'binary', op: '/', pos: 7, type: I32, left: constant(I32, 1), right: constant(I32, 0) };
  const compare = { kind: 'binary', op: '==', pos: 0, type: BOOL, left: division, right: constant(I32, 0) };
  const guarded = op => ({ kind: 'binary', op, pos: 0, type: BOOL, left: constant(BOOL, false), right: compare });
  const failAt = (message, pos) => { throw new RangeError(`${pos}: ${message}`); };
  assert.equal(evaluate(guarded('&&'), null, failAt), false);
  assert.throws(() => evaluate(guarded('||'), null, failAt), /^RangeError: 7: division by zero/);
});

test('invalid names are reported at the name', () => {
  const declarations = [
    name => `var<private> ${name}: u32;`, name => `override ${name}: u32 = 1u;`, name => `alias ${name} = u32;`,
    name => `struct ${name} { value: u32, }`, name => `struct Values { ${name}: u32, }`, name => `fn ${name}() {}`,
    name => `fn helper(${name}: u32) {}`, name => `fn main() { let ${name} = 1u; }`,
  ];
  for (const declare of declarations) {
    for (const name of ['alias', 'shared', 'target', '_', '__hidden']) {
      const code = `// comment\n${declare(name)}`;
      assert.throws(() => parseWGSL(code), { name: 'WGSLError', code: 'DOE_JS_WGSL_INVALID', line: 2,
        column: code.lastIndexOf(name) - code.indexOf('\n') }, code);
    }
  }
});

test('operators group as the grammar says', () => {
  const show = node =>
    node.kind === 'binary'
      ? `(${show(node.left)}${node.op}${show(node.right)})`
      : node.kind === 'unary'
      ? `${node.op}${show(node.value)}`
      : node.kind === 'paren'
      ? show(node.value)
      : node.name ?? node.text;
  const parse = text => show(parseWGSL(`const x = ${text};`).declarations[0].value);
  assert.equal(parse('a + b * c - d'), '((a+(b*c))-d)');
  assert.equal(parse('-a * b < c + d && e == f'), '(((-a*b)<(c+d))&&(e==f))');
  assert.equal(parse('a & b & c'), '((a&b)&c)');
  for (const text of ['a & b | c', 'a && b || c', 'a < b < c', 'a << b + c', 'a + b << c', 'a == b & c']) {
    assert.throws(() => parse(text), { name: 'WGSLError' }, text);
  }
  const { value } = parseWGSL(
    'const x = a < b, c > (d);'.replace('const x = ', 'const x = f(').replace(';', ');')
  ).declarations[0];
  assert.equal(value.args.length, 1, 'a<b, c>(d) is one templated call');
});
