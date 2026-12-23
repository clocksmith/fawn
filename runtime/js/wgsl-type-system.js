// WGSL types. Equal types are the same object, so type equality is `===`. Layout (align, size,
// stride, member offsets) follows the WGSL memory layout rules and is computed on construction.
const HALF_BYTES = 2;
const WORD_BYTES = 4;
const MAX_NESTING = 15; // WGSL limit for composite types.

function roundUp(alignment, value) { return Math.ceil(value / alignment) * alignment; }

const DEFAULTS = Object.freeze({
  align: 0, size: 0, depth: 0,
  plain: false, // scalar, atomic or composite
  constructible: false, // can be created, loaded, stored, passed and returned
  storable: false, hostShareable: false,
  fixed: false, // fixed footprint, possibly sized by an override
  creationFixed: false, // size known without overrides
  abstract: false, hasAtomic: false,
});

function makeType(fields) { return { ...DEFAULTS, ...fields }; }

function scalar(name, short, bytes, flags) {
  return makeType({ kind: 'scalar', name, short, align: bytes, size: bytes, plain: true, constructible: true,
    storable: true, hostShareable: true, fixed: true, creationFixed: true,
    numeric: false, integer: false, float: false, signed: false, vectors: [], matrices: [], ...flags });
}

const BOOL = scalar('bool', null, WORD_BYTES, { hostShareable: false });
const I32 = scalar('i32', 'i', WORD_BYTES, { numeric: true, integer: true, signed: true });
const U32 = scalar('u32', 'u', WORD_BYTES, { numeric: true, integer: true });
const F32 = scalar('f32', 'f', WORD_BYTES, { numeric: true, float: true, signed: true });
const F16 = scalar('f16', 'h', HALF_BYTES, { numeric: true, float: true, signed: true });
const ABSTRACT = { abstract: true, storable: false, hostShareable: false, numeric: true, signed: true };
const ABSTRACT_INT = scalar('abstract-int', null, 8, { ...ABSTRACT, integer: true });
const ABSTRACT_FLOAT = scalar('abstract-float', null, 8, { ...ABSTRACT, float: true });

function vectorOf(element, width) {
  const known = element.vectors[width];
  if (known) return known;
  const name = element.short ? `vec${width}${element.short}` : `vec${width}<${element.name}>`;
  const type = makeType({ ...element, kind: 'vector', name, element, width, depth: 1,
    align: element.size * (width === 2 ? 2 : 4), size: element.size * width, vectors: undefined, matrices: undefined });
  element.vectors[width] = type;
  return type;
}

function matrixOf(element, columns, rows) {
  const key = columns * 8 + rows;
  const known = element.matrices[key];
  if (known) return known;
  const column = vectorOf(element, rows);
  const stride = roundUp(column.align, column.size);
  const suffix = element.short ?? `<${element.name}>`;
  const type = makeType({ ...column, kind: 'matrix', name: `mat${columns}x${rows}${suffix}`, element, column, columns,
    rows, stride, size: stride * columns, depth: 2, width: undefined });
  element.matrices[key] = type;
  return type;
}

for (const element of [BOOL, I32, U32, F32, F16, ABSTRACT_INT, ABSTRACT_FLOAT]) {
  for (let width = 2; width <= 4; width++) vectorOf(element, width);
}
for (const element of [F32, F16, ABSTRACT_FLOAT]) {
  for (let columns = 2; columns <= 4; columns++) for (let rows = 2; rows <= 4; rows++) matrixOf(element, columns, rows);
}

// `count` is a number, null for a runtime-sized array, or an override expression `{ name, expression }`.
// Arrays sized by an override belong to one module, so the caller keeps them and they are not cached here.
function arrayOf(element, count) {
  const symbolic = count !== null && typeof count === 'object';
  element.arrays ??= new Map();
  const known = element.arrays.get(count);
  if (known) return known;
  const stride = roundUp(element.align || 1, element.size);
  const sized = typeof count === 'number';
  const shown = symbolic ? count.name : count;
  const type = makeType({ kind: 'array', element, count: sized ? count : null, countExpression: symbolic ? count : null,
    runtime: count === null, stride, align: element.align, size: sized ? stride * count : 0, depth: element.depth + 1,
    name: count === null ? `array<${element.name}>` : `array<${element.name}, ${shown}>`,
    plain: true, storable: element.storable, hostShareable: element.hostShareable && !symbolic,
    fixed: count !== null && element.fixed, creationFixed: sized && element.creationFixed,
    constructible: sized && element.constructible, abstract: element.abstract, hasAtomic: element.hasAtomic });
  if (!symbolic) element.arrays.set(count, type);
  return type;
}

function atomicOf(element) {
  element.atomic ??= makeType({
    kind: 'atomic',
    name: `atomic<${element.name}>`,
    element,
    align: element.size,
    size: element.size,
    plain: true,
    storable: true,
    hostShareable: true,
    fixed: true,
    creationFixed: true,
    hasAtomic: true,
  });
  return element.atomic;
}

// Members are { name, type, attributes } with optional explicit `align` and `size`; offsets are filled in.
function structureOf(name, members, extra) {
  let offset = 0, align = 1, depth = 0;
  const all = flag => members.every(member => member.type[flag]);
  members.forEach((member, index) => {
    member.index = index;
    member.align ??= member.type.align || 1;
    member.size ??= member.type.size;
    member.offset = roundUp(member.align, offset);
    offset = member.offset + member.size;
    align = Math.max(align, member.align);
    depth = Math.max(depth, member.type.depth);
  });
  const last = members[members.length - 1];
  const runtime = Boolean(last?.type.runtime);
  return makeType({ kind: 'struct', name, members, byName: new Map(members.map(member => [member.name, member])),
    align, size: runtime ? last.offset : roundUp(align, offset), depth: depth + 1, runtime, plain: true,
    storable: all('storable'), hostShareable: all('hostShareable'), fixed: all('fixed'),
    creationFixed: all('creationFixed'), constructible: all('constructible'),
    abstract: members.some(member => member.type.abstract), hasAtomic: members.some(member => member.type.hasAtomic),
    ...extra });
}

function memoryView(kind, space, store, access) {
  const key = `${kind}/${space}/${access}`;
  store.views ??= new Map();
  const known = store.views.get(key);
  if (known) return known;
  const shown = space === 'storage' || kind === 'reference' ? `, ${access}` : '';
  const type = makeType({ kind, space, store, access,
    name: `${kind === 'pointer' ? 'ptr' : 'ref'}<${space}, ${store.name}${shown}>` });
  store.views.set(key, type);
  return type;
}
function pointerTo(space, store, access) { return memoryView('pointer', space, store, access); }
function referenceTo(space, store, access) { return memoryView('reference', space, store, access); }

// A multi-letter swizzle of a writable vector in memory.
function swizzleOf(reference, count) {
  const { space, store, access } = reference;
  return makeType({ kind: 'swizzle', space, store, access, value: vectorOf(store.element, count),
    name: `swizzle<${space}, ${store.element.name}, ${store.width}, ${count}>` });
}

const SAMPLER = makeType({ kind: 'sampler', name: 'sampler', comparison: false, storable: true });
const SAMPLER_COMPARISON = makeType({ kind: 'sampler', name: 'sampler_comparison', comparison: true, storable: true });

const textures = new Map();
// `shape` is sampled, multisampled, depth, depth-multisampled, storage or external.
function textureOf(fields) {
  const { shape, dimension, sampled = null, format = null, access = null } = fields;
  const suffix = dimension.replace('-', '_');
  const name = {
    sampled: () => `texture_${suffix}<${sampled.name}>`,
    multisampled: () => `texture_multisampled_${suffix}<${sampled.name}>`,
    depth: () => `texture_depth_${suffix}`,
    'depth-multisampled': () => `texture_depth_multisampled_${suffix}`,
    storage: () => `texture_storage_${suffix}<${format}, ${access}>`,
    external: () => 'texture_external',
  }[shape]();
  if (!textures.has(name)) {
    textures.set(
      name,
      makeType({
        kind: 'texture',
        name,
        shape,
        dimension,
        sampled,
        format,
        access,
        storable: true,
        arrayed: dimension.endsWith('-array'),
        multisampled: shape.endsWith('multisampled'),
        depthTexture: shape.startsWith('depth'),
      })
    );
  }
  return textures.get(name);
}

// Texel format -> [channel type, needs the texture-formats-tier1 language feature].
const TEXEL_FORMATS = new Map([
  ...['rgba8unorm', 'rgba8snorm', 'rgba16float', 'rgba32float', 'rg32float', 'r32float', 'bgra8unorm'].map(
    name => [name, { channel: F32, tier1: false }]
  ),
  ...['rgba8uint', 'rgba16uint', 'rgba32uint', 'rg32uint', 'r32uint'].map(name => [
    name,
    { channel: U32, tier1: false },
  ]),
  ...['rgba8sint', 'rgba16sint', 'rgba32sint', 'rg32sint', 'r32sint'].map(name => [
    name,
    { channel: I32, tier1: false },
  ]),
  ...[
    'rgba16unorm',
    'rgba16snorm',
    'rg8unorm',
    'rg8snorm',
    'rg16unorm',
    'rg16snorm',
    'rg16float',
    'r8unorm',
    'r8snorm',
    'r16unorm',
    'r16snorm',
    'r16float',
    'rgb10a2unorm',
    'rg11b10ufloat',
  ].map(name => [name, { channel: F32, tier1: true }]),
  ...['rg8uint', 'rg16uint', 'r8uint', 'r16uint', 'rgb10a2uint'].map(name => [
    name,
    { channel: U32, tier1: true },
  ]),
  ...['rg8sint', 'rg16sint', 'r8sint', 'r16sint'].map(name => [name, { channel: I32, tier1: true }]),
]);

// === Queries ===
function elementOf(type) { return type.kind === 'scalar' ? type : type.element; }
function isScalar(type) { return type.kind === 'scalar'; }
function isVector(type) { return type.kind === 'vector'; }
function isMatrix(type) { return type.kind === 'matrix'; }
// Scalar or vector of the given element predicate.
function isNumericValue(type) { return (type.kind === 'scalar' || type.kind === 'vector') && type.numeric; }
function isIntegerValue(type) { return (type.kind === 'scalar' || type.kind === 'vector') && type.integer; }
function isBoolValue(type) { return elementOf(type) === BOOL && (type.kind === 'scalar' || type.kind === 'vector'); }

/** The same shape with another scalar element. */
function withElement(type, element) {
  if (type.kind === 'scalar') return element;
  if (type.kind === 'vector') return vectorOf(element, type.width);
  return matrixOf(element, type.columns, type.rows);
}

const RANK = new Map([
  [ABSTRACT_FLOAT, new Map([[F32, 1], [F16, 2]])],
  [ABSTRACT_INT, new Map([[I32, 3], [U32, 4], [ABSTRACT_FLOAT, 5], [F32, 6], [F16, 7]])],
]);

/** WGSL ConversionRank for value types; Infinity when no automatic conversion exists. */
function conversionRank(from, to) {
  if (from === to) return 0;
  if (!from.abstract || from.kind !== to.kind) return Infinity;
  switch (from.kind) {
    case 'scalar': return RANK.get(from)?.get(to) ?? Infinity;
    case 'vector': return from.width === to.width ? conversionRank(from.element, to.element) : Infinity;
    case 'matrix':
      return from.columns === to.columns && from.rows === to.rows ? conversionRank(from.element, to.element) : Infinity;
    case 'array': return from.count === to.count ? conversionRank(from.element, to.element) : Infinity;
    case 'struct': return from.concrete?.get(to) ?? Infinity; // frexp and modf results
    default: return Infinity;
  }
}

/** The concrete type an abstract value takes when nothing else decides. */
function concretize(type) {
  if (!type.abstract) return type;
  switch (type.kind) {
    case 'scalar': return type === ABSTRACT_INT ? I32 : F32;
    case 'array': return arrayOf(concretize(type.element), type.count);
    case 'struct': return type.concrete.keys().next().value;
    default: return withElement(type, concretize(type.element));
  }
}

export {
  ABSTRACT_FLOAT, ABSTRACT_INT, BOOL, F16, F32, I32, MAX_NESTING, SAMPLER, SAMPLER_COMPARISON, TEXEL_FORMATS, U32,
  arrayOf, atomicOf, concretize, conversionRank, elementOf, isBoolValue, isIntegerValue, isMatrix,
  isNumericValue, isScalar, isVector, matrixOf, pointerTo, referenceTo, roundUp, structureOf, swizzleOf, textureOf,
  vectorOf, withElement,
};
