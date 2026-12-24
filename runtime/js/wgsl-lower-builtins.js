// Built-in functions that are not passed straight to the target: expansions in simpler operations, memory
// built-ins, and texture built-ins with every coordinate inside the texture.
// Each entry is (lowering, args, result type, typed node) => value.
import {
  asUnsigned, binary, constant, construct, extract, isConst, native, raw, splat, u32,
} from './wgsl-lower-memory.js';
import { BOOL, F32, I32, U32, elementOf, vectorOf, withElement } from './wgsl-type-system.js';

const BIAS_LIMIT = [-16, 15.99];
const VEC2F = vectorOf(F32, 2);

const filled = (type, value) => splat(type, constant(elementOf(type), value));
const clamped = (value, low, high) => native('min', value.type, [native('max', value.type, [value, low]), high]);

function dot(lower, [a, b], type) {
  if (type.float) return native('dot', type, [a, b]);
  const x = lower.once(a), y = lower.once(b);
  const term = i => binary('*', type, extract(type, x, i), extract(type, y, i));
  let sum = term(0);
  for (let i = 1; i < a.type.width; i++) sum = binary('+', type, sum, term(i));
  return sum;
}

function select(lower, [no, yes, condition], type) {
  if (isConst(condition) && condition.type === BOOL) return condition.value ? yes : no;
  return native('select', type, [no, yes, condition]);
}

function mix(lower, [a, b, t], type) { return native('mix', type, [a, b, splat(type, t)]); }

/** An inclusive scan, made from the exclusive one on targets that only have that. */
function inclusive(exclusive, op) {
  return (lower, [value], type, { name }) => {
    if (!lower.target.missing.has(name)) return lower.hoist(native(name, type, [value]));
    const own = lower.once(value);
    return binary(op, type, lower.hoist(native(exclusive, type, [own])), own);
  };
}

// === Memory ===
function barrier(kind) {
  return lower => {
    lower.program.barriers.add(kind);
    lower.emit({ kind: 'barrier', memory: kind });
    return null;
  };
}
function workgroupUniformLoad(lower, [path], type) {
  lower.emit({ kind: 'barrier', memory: 'workgroup' });
  const stable = lower.stablePath(path);
  const value =
    path.type.kind === 'atomic'
      ? atomicOperation(lower, 'load', stable, [], type)
      : lower.hoist(lower.load(stable));
  lower.emit({ kind: 'barrier', memory: 'workgroup' });
  return value;
}
function atomicOperation(lower, op, path, args, type) {
  const result = type ? lower.temporary(type, 'old') : null;
  const { root } = path;
  const statement = { kind: 'atomic', op, path, args, result, element: path.type.element };
  if (root.layout === 'bytes') statement.offset = lower.byteOffset(path);
  return lower.effect(statement, op === 'load' ? 'workgroup' : root.space);
}
const atomic = op => (lower, [path, ...args], type) => atomicOperation(lower, op, path, args, type);

// === Textures ===
function shapedInteger(texture) {
  const width = texture.type.dimension === '1d' ? 1 : texture.type.dimension === '3d' ? 3 : 2;
  return width === 1 ? U32 : vectorOf(U32, width);
}
function query(name, texture, type, level = null) {
  return { kind: 'texture', name, type, texture, args: { level }, reads: level?.reads ?? false };
}
function byRole(node, args) {
  const found = {};
  node.roles.forEach((role, i) => { found[role] = args[i]; });
  return found;
}
/** An array layer as u32. A negative one becomes zero, and sampling limits it from above. */
function layerIndex(value) {
  if (!value) return null;
  return asUnsigned(
    elementOf(value.type) === I32 && !isConst(value) ? native('max', I32, [value, constant(I32, 0)]) : value
  );
}

function sample(lower, args, type, node) {
  const { texture, sampler, ...rest } = byRole(node, args);
  lower.program.pairs.add(texture, sampler);
  if (rest.array) rest.array = layerIndex(rest.array);
  if (rest.level && rest.level.type !== F32) rest.level = raw('convert', F32, rest.level);
  if (rest.level && isConst(rest.level)) rest.level = constant(F32, Number(rest.level.value));
  if (rest.bias) rest.bias = clamped(rest.bias, ...BIAS_LIMIT.map(limit => constant(F32, limit)));
  if (rest.component) rest.component = Number(rest.component.value);
  return { kind: 'texture', name: node.name, type, texture, sampler, args: rest,
    reads: Object.values(rest).some(arg => arg?.reads) };
}

function sampleClamped(lower, args, type, node) {
  const { texture, sampler, coords } = byRole(node, args);
  lower.program.pairs.add(texture, sampler);
  const size = lower.once(
    raw(
      'convert',
      VEC2F,
      query('textureDimensions', texture, vectorOf(U32, 2), sampled(texture) ? u32(0) : null)
    )
  );
  const half = lower.once(binary('/', VEC2F, filled(VEC2F, 0.5), size));
  const inside = clamped(coords, half, binary('-', VEC2F, filled(VEC2F, 1), half));
  return {
    kind: 'texture',
    name: 'textureSampleLevel',
    type,
    texture,
    sampler,
    args: { coords: inside, level: constant(F32, 0) },
    reads: coords.reads,
  };
}
const sampled = ({ type }) => type.shape === 'sampled' || type.shape === 'depth';

function dimensions(lower, args, type, node) {
  const { texture, level } = byRole(node, args);
  if (!sampled(texture)) return query('textureDimensions', texture, type);
  return query('textureDimensions', texture, type, level ? levelInside(lower, texture, level) : u32(0));
}
function levelInside(lower, texture, level) {
  if (isConst(level) && Number(level.value) === 0) return u32(0);
  return below(asUnsigned(level), query('textureNumLevels', texture, U32));
}
const below = (value, count) =>
  native('min', value.type, [value, binary('-', value.type, count, filled(value.type, 1))]);

/** Read a texel. Targets that do not define reads outside the texture get coordinates inside it. */
function load(lower, args, type, node) {
  const { texture, coords, array, level, sample: index } = byRole(node, args);
  const found = { coords: asUnsigned(coords), array: array && asUnsigned(array), level: level && asUnsigned(level),
    sample: index && asUnsigned(index) };
  if (sampled(texture)) found.level ??= u32(0);
  if (lower.target.clampsTexels) {
    if (found.level) found.level = lower.once(levelInside(lower, texture, found.level));
    found.coords = below(found.coords, query('textureDimensions', texture, shapedInteger(texture), found.level));
    if (found.array) found.array = below(found.array, query('textureNumLayers', texture, U32));
  }
  if (found.sample) found.sample = below(found.sample, query('textureNumSamples', texture, U32));
  return { kind: 'texture', name: 'textureLoad', type, texture, args: found,
    reads: texture.type.access === 'read_write' || Object.values(found).some(arg => arg?.reads) };
}

/** Write a texel, or nothing when the coordinates are outside the texture. */
function store(lower, args, type, node) {
  const { texture, coords, array, value } = byRole(node, args);
  const found = { coords: asUnsigned(coords), array: array && asUnsigned(array), value };
  const write = { kind: 'textureStore', texture, args: found, result: null };
  if (!lower.target.clampsTexels) { lower.effect(write, 'handle'); return null; }
  found.coords = lower.once(found.coords);
  const inside = binary('<', withElement(found.coords.type, BOOL), found.coords,
    query('textureDimensions', texture, shapedInteger(texture)));
  let condition = inside.type === BOOL ? inside : native('all', BOOL, [inside]);
  if (found.array) {
    found.array = lower.once(found.array);
    condition = binary('&&', BOOL, condition, binary('<', BOOL, found.array, query('textureNumLayers', texture, U32)));
  }
  found.value = lower.once(value);
  lower.emit({ kind: 'if', condition, yes: lower.nested(() => lower.effect(write, 'handle')), no: [] });
  return null;
}

const BUILTIN_LOWERING = {
  // Only the compiler's own functions use these; their operands are known to be safe.
  rawQuotient: (lower, [a, b], type) => binary('/', type, a, b),
  rawRemainder: (lower, [a, b], type) => binary('%', type, a, b),
  all: (lower, [value]) => (value.type === BOOL ? value : native('all', BOOL, [value])),
  any: (lower, [value]) => (value.type === BOOL ? value : native('any', BOOL, [value])),
  select,
  dot,
  mix,
  clamp: (lower, [value, low, high]) => clamped(value, low, high),
  saturate: (lower, [value]) => clamped(value, filled(value.type, 0), filled(value.type, 1)),
  abs: (lower, [value], type) => (elementOf(type) === U32 ? value : native('abs', type, [value])),
  length: (lower, [value], type) => native(value.type === type ? 'abs' : 'length', type, [value]),
  distance: (lower, [a, b], type) =>
    a.type === type ? native('abs', type, [binary('-', type, a, b)]) : native('distance', type, [a, b]),
  arrayLength: (lower, [path]) => lower.arrayLength(path),
  modf(lower, [value], type) {
    const x = lower.once(value),
      whole = lower.once(native('trunc', x.type, [x]));
    return construct(type, [binary('-', x.type, x, whole), whole]);
  },
  frexp(lower, [value], type) {
    const x = lower.once(value);
    return construct(type, [
      lower.polyfill('frexpFraction', x.type, [x]),
      lower.polyfill('frexpExponent', x.type, [x]),
    ]);
  },

  subgroupInclusiveAdd: inclusive('subgroupExclusiveAdd', '+'),
  subgroupInclusiveMul: inclusive('subgroupExclusiveMul', '*'),
  workgroupBarrier: barrier('workgroup'),
  storageBarrier: barrier('storage'),
  textureBarrier: barrier('texture'),
  workgroupUniformLoad,
  atomicLoad: atomic('load'),
  atomicStore: atomic('store'),
  atomicExchange: atomic('exchange'),
  atomicAdd: atomic('add'),
  atomicSub: atomic('sub'),
  atomicMin: atomic('min'),
  atomicMax: atomic('max'),
  atomicAnd: atomic('and'),
  atomicOr: atomic('or'),
  atomicXor: atomic('xor'),
  atomicCompareExchangeWeak: atomic('compareExchange'),

  textureDimensions: dimensions,
  textureLoad: load,
  textureStore: store,
  textureNumLayers: (lower, [texture], type) => query('textureNumLayers', texture, type),
  textureNumLevels: (lower, [texture], type) => query('textureNumLevels', texture, type),
  textureNumSamples: (lower, [texture], type) => query('textureNumSamples', texture, type),
  textureSampleBaseClampToEdge: sampleClamped,
};
for (const name of [
  'textureSample',
  'textureSampleBias',
  'textureSampleLevel',
  'textureSampleGrad',
  'textureSampleCompare',
  'textureSampleCompareLevel',
  'textureGather',
  'textureGatherCompare',
])
  BUILTIN_LOWERING[name] = sample;

export { BUILTIN_LOWERING };
