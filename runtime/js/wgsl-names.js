// Predeclared names and the enable and requires extensions.
import {
  BOOL, F16, F32, I32, SAMPLER, SAMPLER_COMPARISON, TEXEL_FORMATS, U32, matrixOf, vectorOf,
} from './wgsl-type-system.js';

// Enable-extension -> WebGPU feature that must be on.
const ENABLES = Object.freeze({
  f16: 'shader-f16', clip_distances: 'clip-distances', dual_source_blending: 'dual-source-blending',
  subgroups: 'subgroups', primitive_index: 'primitive-index', subgroup_size_control: 'subgroup-size-control',
});

// Language extensions this compiler implements. They are always on; `requires` only documents their use.
const LANGUAGE_FEATURES = Object.freeze([
  'readonly_and_readwrite_storage_textures', 'packed_4x8_integer_dot_product', 'unrestricted_pointer_parameters',
  'pointer_composite_access', 'uniform_buffer_standard_layout', 'texture_and_sampler_let', 'subgroup_id',
  'subgroup_uniformity', 'swizzle_assignment', 'linear_indexing', 'texture_formats_tier1',
  'immediate_address_space',
]);

const ADDRESS_SPACES = new Set(['function', 'private', 'workgroup', 'uniform', 'storage', 'immediate']);
const ACCESS_MODES = new Set(['read', 'write', 'read_write']);

const TYPES = new Map([['bool', BOOL], ['i32', I32], ['u32', U32], ['f32', F32], ['f16', F16],
  ['sampler', SAMPLER], ['sampler_comparison', SAMPLER_COMPARISON]]);
for (const element of [I32, U32, F32, F16]) {
  for (let width = 2; width <= 4; width++) TYPES.set(`vec${width}${element.short}`, vectorOf(element, width));
}
for (const element of [F32, F16]) {
  for (let columns = 2; columns <= 4; columns++) {
    for (let rows = 2; rows <= 4; rows++)
      TYPES.set(`mat${columns}x${rows}${element.short}`, matrixOf(element, columns, rows));
  }
}

const GENERATORS = new Map([['array', { kind: 'array' }], ['atomic', { kind: 'atomic' }], ['ptr', { kind: 'ptr' }]]);
for (let width = 2; width <= 4; width++) GENERATORS.set(`vec${width}`, { kind: 'vector', width });
for (let columns = 2; columns <= 4; columns++) {
  for (let rows = 2; rows <= 4; rows++) GENERATORS.set(`mat${columns}x${rows}`, { kind: 'matrix', columns, rows });
}
for (const dimension of ['1d', '2d', '2d-array', '3d', 'cube', 'cube-array']) {
  GENERATORS.set(`texture_${dimension.replace('-', '_')}`, { kind: 'texture', shape: 'sampled', dimension });
}
GENERATORS.set('texture_multisampled_2d', { kind: 'texture', shape: 'multisampled', dimension: '2d' });
for (const dimension of ['1d', '2d', '2d-array', '3d']) {
  GENERATORS.set(`texture_storage_${dimension.replace('-', '_')}`, { kind: 'texture', shape: 'storage', dimension });
}
// Textures without a template list.
const PLAIN_TEXTURES = new Map([
  ...['2d', '2d-array', 'cube', 'cube-array'].map(dimension =>
    [`texture_depth_${dimension.replace('-', '_')}`, { shape: 'depth', dimension }]),
  ['texture_depth_multisampled_2d', { shape: 'depth-multisampled', dimension: '2d' }],
  ['texture_external', { shape: 'external', dimension: '2d' }],
]);

const DIAGNOSTIC_RULES = new Set(['derivative_uniformity', 'subgroup_uniformity']);
const SEVERITIES = new Set(['error', 'warning', 'info', 'off']);
// Which invocations must agree: those of one subgroup, or of the whole workgroup or draw.
const UNIFORMITY_SCOPE = Object.freeze({ WHOLE: 'whole', SUBGROUP: 'subgroup' });

export {
  ACCESS_MODES,
  ADDRESS_SPACES,
  DIAGNOSTIC_RULES,
  ENABLES,
  GENERATORS,
  LANGUAGE_FEATURES,
  PLAIN_TEXTURES,
  SEVERITIES,
  UNIFORMITY_SCOPE,
  TEXEL_FORMATS,
  TYPES,
};
