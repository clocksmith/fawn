// Signatures of the texture built-in functions. Parameters after the texture depend only on its type.
import {
  F32,
  I32,
  SAMPLER,
  SAMPLER_COMPARISON,
  TEXEL_FORMATS,
  U32,
  conversionRank,
  vectorOf,
} from './wgsl-type-system.js';

const INDEX = [I32, U32];
const SAMPLED = new Set(['sampled', 'depth']);

function coordinateWidth({ dimension }) {
  if (dimension === '1d') return 1;
  return dimension === '3d' || dimension.startsWith('cube') ? 3 : 2;
}
function shaped(element, width) { return width === 1 ? element : vectorOf(element, width); }
const floats = texture => [shaped(F32, coordinateWidth(texture))];
const integers = texture => INDEX.map(element => shaped(element, coordinateWidth(texture)));
const offsets = texture => [vectorOf(I32, coordinateWidth(texture))];
const isCube = texture => texture.dimension.startsWith('cube');
const isFloat = texture => texture.depthTexture || texture.sampled === F32;
const texel = texture => (texture.depthTexture ? F32 : vectorOf(texture.sampled ?? F32, 4));

// `roles` name each parameter for the code generators. A role maps to the types it accepts.
function layout(texture, roles) {
  const params = [];
  for (const [role, types] of roles) if (types) params.push({ role, types });
  return params;
}
// Match arguments against parameters; a trailing offset is optional.
function matches(types, params, optionalOffset) {
  const count = params.length;
  if (types.length !== count && !(optionalOffset && types.length === count - 1)) return null;
  const chosen = [], roles = [];
  for (let i = 0; i < types.length; i++) {
    const type = params[i].types.find(item => conversionRank(types[i], item) !== Infinity);
    if (!type) return null;
    chosen.push(type);
    roles.push(params[i].role);
  }
  return { params: chosen, roles };
}

/** Sampling functions share (texture, sampler, coords, [array_index], extra..., [offset]). */
function sampling({ accepts, sampler, extra = () => [], result, component = false }) {
  return types => {
    const at = component && types[0]?.kind !== 'texture' ? 1 : 0;
    const texture = types[at];
    if (
      texture?.kind !== 'texture' ||
      !accepts(texture) ||
      (component && at !== (texture.depthTexture ? 0 : 1))
    )
      return null;
    const hasOffset = !isCube(texture) && texture.dimension !== '1d';
    const params = layout(texture, [
      ['component', at ? INDEX : null], ['texture', [texture]], ['sampler', [sampler]], ['coords', floats(texture)],
      ['array', texture.arrayed ? INDEX : null], ...extra(texture), ['offset', hasOffset ? offsets(texture) : null],
    ]);
    const match = matches(types, params, hasOffset);
    return match && { ...match, result: result(texture) };
  };
}

const sampledFloat = texture => SAMPLED.has(texture.shape) && isFloat(texture);
const colorFloat = texture => texture.shape === 'sampled' && texture.sampled === F32;
const depthOnly = texture => texture.shape === 'depth';

function dimensions(types) {
  const [texture, level] = types;
  if (texture?.kind !== 'texture' || types.length > 2 || (level && !SAMPLED.has(texture.shape))) return null;
  const params = layout(texture, [['texture', [texture]], ['level', level ? INDEX : null]]);
  const match = matches(types, params, false);
  return (
    match && {
      ...match,
      result: shaped(U32, texture.dimension === '1d' ? 1 : texture.dimension === '3d' ? 3 : 2),
    }
  );
}
function query(accepts) {
  return ([texture, ...rest]) => (texture?.kind === 'texture' && !rest.length && accepts(texture) ?
    { params: [texture], roles: ['texture'], result: U32 } : null);
}

function load(types) {
  const [texture] = types;
  if (texture?.kind !== 'texture' || isCube(texture)) return null;
  const storage = texture.shape === 'storage';
  if (storage && texture.access === 'write') return null;
  const params = layout(texture, [
    ['texture', [texture]], ['coords', integers(texture)], ['array', texture.arrayed ? INDEX : null],
    ['level', SAMPLED.has(texture.shape) ? INDEX : null], ['sample', texture.multisampled ? INDEX : null],
  ]);
  const match = matches(types, params, false);
  return (
    match && {
      ...match,
      result: storage ? vectorOf(TEXEL_FORMATS.get(texture.format).channel, 4) : texel(texture),
    }
  );
}

function store(types) {
  const [texture] = types;
  if (texture?.kind !== 'texture' || texture.shape !== 'storage' || texture.access === 'read') return null;
  const params = layout(texture, [
    ['texture', [texture]], ['coords', integers(texture)], ['array', texture.arrayed ? INDEX : null],
    ['value', [vectorOf(TEXEL_FORMATS.get(texture.format).channel, 4)]],
  ]);
  const match = matches(types, params, false);
  return match && { ...match, result: null };
}

function clampToEdge(types) {
  const [texture] = types;
  if (
    texture?.kind !== 'texture' ||
    !(texture.shape === 'external' || (colorFloat(texture) && texture.dimension === '2d'))
  )
    return null;
  const params = layout(texture, [['texture', [texture]], ['sampler', [SAMPLER]], ['coords', [vectorOf(F32, 2)]]]);
  const match = matches(types, params, false);
  return match && { ...match, result: vectorOf(F32, 4) };
}

const FRAGMENT = ['fragment'];
const texture = (resolve, extra) => ({ resolve, mustUse: true, texture: true, ...extra });
const TEXTURE_BUILTINS = {
  textureDimensions: texture(dimensions),
  textureNumLayers: texture(query(type => type.arrayed)),
  textureNumLevels: texture(query(type => SAMPLED.has(type.shape))),
  textureNumSamples: texture(query(type => type.multisampled)),
  textureLoad: texture(load, { reads: true }),
  textureStore: texture(store, { mustUse: false, effect: true, writes: true }),
  textureSample: texture(sampling({ accepts: sampledFloat, sampler: SAMPLER, result: texel }), {
    stages: FRAGMENT,
    derivative: true,
  }),
  textureSampleBias: texture(
    sampling({
      accepts: type => colorFloat(type) && type.dimension !== '1d',
      sampler: SAMPLER,
      extra: () => [['bias', [F32]]],
      result: texel,
    }),
    { stages: FRAGMENT, derivative: true }
  ),
  textureSampleLevel: texture(
    sampling({
      accepts: sampledFloat,
      sampler: SAMPLER,
      extra: type => [['level', type.depthTexture ? INDEX : [F32]]],
      result: texel,
    })
  ),
  textureSampleGrad: texture(
    sampling({
      accepts: type => colorFloat(type) && type.dimension !== '1d',
      sampler: SAMPLER,
      extra: type => [
        ['ddx', floats(type)],
        ['ddy', floats(type)],
      ],
      result: texel,
    })
  ),
  textureSampleCompare: texture(
    sampling({
      accepts: depthOnly,
      sampler: SAMPLER_COMPARISON,
      extra: () => [['reference', [F32]]],
      result: () => F32,
    }),
    { stages: FRAGMENT, derivative: true }
  ),
  textureSampleCompareLevel: texture(
    sampling({
      accepts: depthOnly,
      sampler: SAMPLER_COMPARISON,
      extra: () => [['reference', [F32]]],
      result: () => F32,
    })
  ),
  textureSampleBaseClampToEdge: texture(clampToEdge),
  textureGather: texture(
    sampling({
      accepts: type => SAMPLED.has(type.shape) && coordinateWidth(type) > 1 && type.dimension !== '3d',
      sampler: SAMPLER,
      component: true,
      result: type => vectorOf(type.sampled ?? F32, 4),
    })
  ),
  textureGatherCompare: texture(
    sampling({
      accepts: depthOnly,
      sampler: SAMPLER_COMPARISON,
      extra: () => [['reference', [F32]]],
      result: () => vectorOf(F32, 4),
    })
  ),
};

export { TEXTURE_BUILTINS };
