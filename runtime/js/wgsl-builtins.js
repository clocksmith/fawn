// Built-in function signatures and overload resolution. Evaluation lives in wgsl-const.js.
//
// A signature is { mustUse, stages, params, ... } where `resolve(types, constant)` returns
// { params, result } or null. `types` are argument types after loads; `constant` says whether every
// argument is a const-expression, which is the only case where abstract parameters are allowed.
import {
  ABSTRACT_FLOAT, ABSTRACT_INT, BOOL, F16, F32, I32, U32, conversionRank, elementOf, isScalar, isVector, matrixOf,
  structureOf, vectorOf, withElement,
} from './wgsl-type-system.js';
import { TEXTURE_BUILTINS } from './wgsl-texture-builtins.js';

// Listed from most to least preferred conversion, so the first element type that fits wins.
const NUMERIC = [ABSTRACT_INT, ABSTRACT_FLOAT, I32, U32, F32, F16];
const SIGNED = [ABSTRACT_INT, ABSTRACT_FLOAT, I32, F32, F16];
const FLOATS = [ABSTRACT_FLOAT, F32, F16];
const INTEGERS = [I32, U32];
const CONCRETE = [I32, U32, F32, F16];
const VALUES = [...NUMERIC, BOOL];

const FRAGMENT = ['fragment'];
const COMPUTE = ['compute'];
const SUBGROUP_STAGES = ['fragment', 'compute'];

/** Try each element type; `shape(element, types)` builds { params, result } or returns null. */
function overloads(elements, count, shape) {
  return (types, constant) => {
    if (types.length !== count) return null;
    for (const element of elements) {
      if (element.abstract && !constant) continue;
      const candidate = shape(element, types);
      if (candidate && candidate.params.every((type, i) => conversionRank(types[i], type) !== Infinity))
        return candidate;
    }
    return null;
  };
}
function fixed(params, result) {
  return types =>
    types.length === params.length && params.every((type, i) => conversionRank(types[i], type) !== Infinity)
      ? { params, result }
      : null;
}
function isValue(type) { return isScalar(type) || isVector(type); }
// A scalar or vector function whose parameters all have the type of the first argument.
function componentwise(elements, count) {
  return overloads(elements, count, (element, [first]) => {
    if (!isValue(first)) return null;
    const type = withElement(first, element);
    return { params: new Array(count).fill(type), result: type };
  });
}
function vectors(elements, count, result) {
  return overloads(elements, count, (element, [first]) => {
    if (!isVector(first)) return null;
    const type = withElement(first, element);
    return { params: new Array(count).fill(type), result: result(type) };
  });
}
const sameType = type => type;
const elementType = type => type.element;

const resultTypes = new Map();
// frexp and modf results are structures that cannot be named in WGSL.
function resultStructure(kind, type) {
  const key = `${kind}/${type.name}`;
  if (resultTypes.has(key)) return resultTypes.get(key);
  const element = elementOf(type);
  const suffix = (isVector(type) ? `vec${type.width}_` : '') + (element.abstract ? 'abstract' : element.name);
  const integer = withElement(type, element.abstract ? ABSTRACT_INT : I32);
  const members = kind === 'frexp' ? [{ name: 'fract', type }, { name: 'exp', type: integer }] :
    [{ name: 'fract', type }, { name: 'whole', type }];
  const structure = structureOf(`__${kind}_result_${suffix}`, members, { builtin: true });
  if (element.abstract) {
    structure.concrete = new Map([[resultStructure(kind, withElement(type, F32)), 1],
      [resultStructure(kind, withElement(type, F16)), 2]]);
  }
  resultTypes.set(key, structure);
  return structure;
}
function decomposition(kind) {
  return overloads(FLOATS, 1, (element, [first]) => {
    if (!isValue(first)) return null;
    const type = withElement(first, element);
    return { params: [type], result: resultStructure(kind, type) };
  });
}

function atomicResult(element) {
  const key = `atomic/${element.name}`;
  if (!resultTypes.has(key)) {
    resultTypes.set(key, structureOf(`__atomic_compare_exchange_result_${element.name}`,
      [{ name: 'old_value', type: element }, { name: 'exchanged', type: BOOL }], { builtin: true }));
  }
  return resultTypes.get(key);
}
// ptr<storage or workgroup, atomic<T>, read_write> followed by `count` values of T.
function atomic(count, result) {
  return types => {
    const [pointer, ...values] = types;
    if (pointer?.kind !== 'pointer' || pointer.store.kind !== 'atomic' || pointer.access !== 'read_write' ||
        values.length !== count) return null;
    const { element } = pointer.store;
    if (values.some(type => conversionRank(type, element) === Infinity)) return null;
    return { params: [pointer, ...values.map(() => element)], result: result(element) };
  };
}
function uniformLoad([pointer, ...rest]) {
  if (rest.length || pointer?.kind !== 'pointer' || pointer.space !== 'workgroup') return null;
  const { store } = pointer;
  if (store.kind === 'atomic') return { params: [pointer], result: store.element };
  return store.constructible ? { params: [pointer], result: store } : null;
}
function arrayLength([pointer, ...rest]) {
  if (rest.length || pointer?.kind !== 'pointer' || !pointer.store.runtime || pointer.store.kind !== 'array')
    return null;
  return { params: [pointer], result: U32 };
}

const constant = resolve => ({ resolve, mustUse: true, constant: true });
const BUILTINS = {
  // Logical
  all: constant(types =>
    types.length === 1 && isValue(types[0]) && elementOf(types[0]) === BOOL
      ? { params: types, result: BOOL }
      : null
  ),
  any: constant(types =>
    types.length === 1 && isValue(types[0]) && elementOf(types[0]) === BOOL
      ? { params: types, result: BOOL }
      : null
  ),
  select: constant((types, isConstant) => {
    const of = condition =>
      overloads(VALUES, 3, (element, [first]) => {
        if (!isValue(first)) return null;
        const type = withElement(first, element);
        return { params: [type, type, condition(type)], result: type };
      })(types, isConstant);
    return of(() => BOOL) ?? of(type => withElement(type, BOOL));
  }),
  arrayLength: { resolve: arrayLength, mustUse: true },

  // Numeric
  abs: constant(componentwise(NUMERIC, 1)),
  min: constant(componentwise(NUMERIC, 2)),
  max: constant(componentwise(NUMERIC, 2)),
  clamp: constant(componentwise(NUMERIC, 3)),
  sign: constant(componentwise(SIGNED, 1)),
  dot: constant(vectors(NUMERIC, 2, elementType)),
  cross: constant(
    overloads(FLOATS, 2, element => {
      const type = vectorOf(element, 3);
      return { params: [type, type], result: type };
    })
  ),
  normalize: constant(vectors(FLOATS, 1, sameType)),
  faceForward: constant(vectors(FLOATS, 3, sameType)),
  reflect: constant(vectors(FLOATS, 2, sameType)),
  refract: constant(
    overloads(FLOATS, 3, (element, [first]) => {
      if (!isVector(first)) return null;
      const type = withElement(first, element);
      return { params: [type, type, element], result: type };
    })
  ),
  length: constant(
    overloads(FLOATS, 1, (element, [first]) =>
      isValue(first) ? { params: [withElement(first, element)], result: element } : null
    )
  ),
  distance: constant(
    overloads(FLOATS, 2, (element, [first]) => {
      if (!isValue(first)) return null;
      const type = withElement(first, element);
      return { params: [type, type], result: element };
    })
  ),
  mix: constant(
    (types, isConstant) =>
      componentwise(FLOATS, 3)(types, isConstant) ??
      overloads(FLOATS, 3, (element, [first]) => {
        if (!isVector(first)) return null;
        const type = withElement(first, element);
        return { params: [type, type, element], result: type };
      })(types, isConstant)
  ),
  ldexp: constant(
    overloads(FLOATS, 2, (element, [first]) => {
      if (!isValue(first)) return null;
      const type = withElement(first, element);
      return { params: [type, withElement(type, element.abstract ? ABSTRACT_INT : I32)], result: type };
    })
  ),
  frexp: constant(decomposition('frexp')),
  modf: constant(decomposition('modf')),
  quantizeToF16: constant(componentwise([F32], 1)),
  determinant: constant(
    overloads(FLOATS, 1, (element, [m]) =>
      m.kind === 'matrix' && m.columns === m.rows
        ? { params: [withElement(m, element)], result: element }
        : null
    )
  ),
  transpose: constant(
    overloads(FLOATS, 1, (element, [m]) =>
      m.kind === 'matrix'
        ? { params: [withElement(m, element)], result: matrixOf(element, m.rows, m.columns) }
        : null
    )
  ),
  extractBits: constant(
    overloads(INTEGERS, 3, (element, [first]) => {
      if (!isValue(first)) return null;
      const type = withElement(first, element);
      return { params: [type, U32, U32], result: type };
    })
  ),
  insertBits: constant(
    overloads(INTEGERS, 4, (element, [first]) => {
      if (!isValue(first)) return null;
      const type = withElement(first, element);
      return { params: [type, type, U32, U32], result: type };
    })
  ),
  dot4U8Packed: constant(fixed([U32, U32], U32)),
  dot4I8Packed: constant(fixed([U32, U32], I32)),

  // Packing
  pack4x8snorm: constant(fixed([vectorOf(F32, 4)], U32)),
  pack4x8unorm: constant(fixed([vectorOf(F32, 4)], U32)),
  pack4xI8: constant(fixed([vectorOf(I32, 4)], U32)),
  pack4xU8: constant(fixed([vectorOf(U32, 4)], U32)),
  pack4xI8Clamp: constant(fixed([vectorOf(I32, 4)], U32)),
  pack4xU8Clamp: constant(fixed([vectorOf(U32, 4)], U32)),
  pack2x16snorm: constant(fixed([vectorOf(F32, 2)], U32)),
  pack2x16unorm: constant(fixed([vectorOf(F32, 2)], U32)),
  pack2x16float: constant(fixed([vectorOf(F32, 2)], U32)),
  unpack4x8snorm: constant(fixed([U32], vectorOf(F32, 4))),
  unpack4x8unorm: constant(fixed([U32], vectorOf(F32, 4))),
  unpack4xI8: constant(fixed([U32], vectorOf(I32, 4))),
  unpack4xU8: constant(fixed([U32], vectorOf(U32, 4))),
  unpack2x16snorm: constant(fixed([U32], vectorOf(F32, 2))),
  unpack2x16unorm: constant(fixed([U32], vectorOf(F32, 2))),
  unpack2x16float: constant(fixed([U32], vectorOf(F32, 2))),

  // Synchronization and workgroup memory
  workgroupBarrier: { resolve: fixed([], null), stages: COMPUTE, barrier: true, effect: true },
  storageBarrier: { resolve: fixed([], null), stages: COMPUTE, barrier: true, effect: true },
  textureBarrier: { resolve: fixed([], null), stages: COMPUTE, barrier: true, effect: true },
  workgroupUniformLoad: { resolve: uniformLoad, stages: COMPUTE, mustUse: true, barrier: true, effect: true },

  // Atomics
  atomicLoad: { resolve: atomic(0, sameType), effect: true, atomic: true, reads: true },
  atomicStore: { resolve: atomic(1, () => null), effect: true, atomic: true, writes: true },
  atomicCompareExchangeWeak: { resolve: atomic(2, atomicResult), effect: true, atomic: true, writes: true },
  ...TEXTURE_BUILTINS,
};

for (const name of ['Add', 'Sub', 'Max', 'Min', 'And', 'Or', 'Xor', 'Exchange']) {
  BUILTINS['atomic' + name] = { resolve: atomic(1, sameType), effect: true, atomic: true, writes: true };
}
for (const name of [
  'acos',
  'acosh',
  'asin',
  'asinh',
  'atan',
  'atanh',
  'ceil',
  'cos',
  'cosh',
  'degrees',
  'exp',
  'exp2',
  'floor',
  'fract',
  'inverseSqrt',
  'log',
  'log2',
  'radians',
  'round',
  'saturate',
  'sin',
  'sinh',
  'sqrt',
  'tan',
  'tanh',
  'trunc',
]) {
  BUILTINS[name] = constant(componentwise(FLOATS, 1));
}
for (const name of ['atan2', 'pow', 'step']) BUILTINS[name] = constant(componentwise(FLOATS, 2));
for (const name of ['fma', 'smoothstep']) BUILTINS[name] = constant(componentwise(FLOATS, 3));
for (const name of [
  'countLeadingZeros',
  'countOneBits',
  'countTrailingZeros',
  'firstLeadingBit',
  'firstTrailingBit',
  'reverseBits',
]) {
  BUILTINS[name] = constant(componentwise(INTEGERS, 1));
}
for (const name of ['dpdx', 'dpdy', 'fwidth']) {
  for (const precision of ['', 'Coarse', 'Fine']) {
    BUILTINS[name + precision] = {
      resolve: componentwise([F32], 1),
      stages: FRAGMENT,
      mustUse: true,
      derivative: true,
    };
  }
}

const subgroup = (resolve, extra) => ({ resolve, stages: SUBGROUP_STAGES, mustUse: true, subgroup: true, ...extra });
const byIndex = (types, elements) =>
  overloads(elements, 1, (element, [first]) =>
    isValue(first) ? { params: [withElement(first, element)], result: withElement(first, element) } : null
  )(types.slice(0, 1), false);
// A value and an index of type i32 or u32.
const indexed = indices => types => {
  if (types.length !== 2) return null;
  const value = byIndex(types, CONCRETE);
  const index = indices.find(type => conversionRank(types[1], type) !== Infinity);
  return value && index ? { params: [value.params[0], index], result: value.result } : null;
};
for (const name of [
  'Add',
  'Mul',
  'Max',
  'Min',
  'ExclusiveAdd',
  'ExclusiveMul',
  'InclusiveAdd',
  'InclusiveMul',
  'BroadcastFirst',
]) {
  BUILTINS['subgroup' + name] = subgroup(componentwise(CONCRETE, 1));
}
for (const name of ['And', 'Or', 'Xor']) BUILTINS['subgroup' + name] = subgroup(componentwise(INTEGERS, 1));
for (const name of ['All', 'Any']) BUILTINS['subgroup' + name] = subgroup(fixed([BOOL], BOOL));
Object.assign(BUILTINS, {
  subgroupElect: subgroup(fixed([], BOOL)), subgroupBallot: subgroup(fixed([BOOL], vectorOf(U32, 4))),
  subgroupBroadcast: subgroup(indexed([I32, U32]), { constantArgument: 1, maximum: 127 }),
  subgroupShuffle: subgroup(indexed([I32, U32])), subgroupShuffleXor: subgroup(indexed([U32])),
  subgroupShuffleUp: subgroup(indexed([U32])), subgroupShuffleDown: subgroup(indexed([U32])),
  quadBroadcast: subgroup(indexed([I32, U32]), { constantArgument: 1, maximum: 3 }),
  quadSwapX: subgroup(componentwise(CONCRETE, 1)), quadSwapY: subgroup(componentwise(CONCRETE, 1)),
  quadSwapDiagonal: subgroup(componentwise(CONCRETE, 1)),
});
for (const [name, builtin] of Object.entries(BUILTINS)) builtin.name = name;

export { BUILTINS };
