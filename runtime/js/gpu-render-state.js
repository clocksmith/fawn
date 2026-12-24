// The fixed-function half of a render pipeline: conversion and validation of vertex, primitive, depth-stencil,
// multisample and color target state.
import { GPUColorWrite } from './gpu-constants.js';
import { requireFormatFeature } from './gpu-core.js';
import { failValidation } from './gpu-errors.js';
import { COMPARE_FUNCTIONS } from './gpu-sampler.js';
import { convertStage } from './gpu-shader.js';
import { TEXTURE_FORMATS, TEXTURE_FORMAT_NAMES, VERTEX_FORMATS } from './texture-formats.js';
import { required, toDictionary, toEnum, toFloat, toI32, toSequence, toU32, toU64 } from './webidl.js';

const enumOf = (...values) => Object.freeze(new Set(values));
const TOPOLOGIES = enumOf('point-list', 'line-list', 'line-strip', 'triangle-list', 'triangle-strip');
const INDEX_FORMATS = enumOf('uint16', 'uint32');
const FRONT_FACES = enumOf('ccw', 'cw');
const CULL_MODES = enumOf('none', 'front', 'back');
const STEP_MODES = enumOf('vertex', 'instance');
const STENCIL_OPERATIONS = enumOf(
  'keep', 'zero', 'replace', 'invert', 'increment-clamp', 'decrement-clamp', 'increment-wrap',
  'decrement-wrap',
);
const BLEND_OPERATIONS = enumOf('add', 'subtract', 'reverse-subtract', 'min', 'max');
const DUAL_SOURCE_FACTORS = enumOf('src1', 'one-minus-src1', 'src1-alpha', 'one-minus-src1-alpha');
const BLEND_FACTORS = enumOf(
  'zero', 'one', 'src', 'one-minus-src', 'src-alpha', 'one-minus-src-alpha', 'dst', 'one-minus-dst',
  'dst-alpha', 'one-minus-dst-alpha', 'src-alpha-saturated', 'constant', 'one-minus-constant',
  ...DUAL_SOURCE_FACTORS,
);
const VERTEX_FORMAT_NAMES = Object.freeze(new Set(Object.keys(VERTEX_FORMATS)));

const DEFAULT_MASK = 0xffffffff;
const STRIDE_ALIGNMENT = 4;
const MULTISAMPLE_COUNT = 4;
const FULL_COMPONENTS = 4;
const SCALAR_KIND = Object.freeze({ f: 'float', h: 'float', i: 'sint', u: 'uint' });

/** Component count and scalar kind of a WGSL type spelled like f32, vec2f or vec3u. */
function shaderType(type) {
  const vector = /^vec([234])([fhiu])$/.exec(type);
  return vector
    ? { components: Number(vector[1]), kind: SCALAR_KIND[vector[2]] }
    : { components: 1, kind: SCALAR_KIND[type[0]] };
}

const pick = (raw, name, values, fallback, path) =>
  raw[name] === undefined ? fallback : toEnum(raw[name], values, `${path}.${name}`);
const pickNumber = (raw, name, convert, fallback, path) =>
  raw[name] === undefined ? fallback : convert(raw[name], `${path}.${name}`);

// === Conversion ===

function convertVertexBuffer(value, path) {
  if (value === null || value === undefined) return null;
  const raw = toDictionary(value, path);
  return {
    arrayStride: toU64(required(raw.arrayStride, `${path}.arrayStride`), `${path}.arrayStride`),
    attributes: toSequence(required(raw.attributes, `${path}.attributes`), `${path}.attributes`, (item, at) => {
      const attribute = toDictionary(item, at);
      return {
        format: toEnum(required(attribute.format, `${at}.format`), VERTEX_FORMAT_NAMES, `${at}.format`),
        offset: toU64(required(attribute.offset, `${at}.offset`), `${at}.offset`),
        shaderLocation: toU32(required(attribute.shaderLocation, `${at}.shaderLocation`), `${at}.shaderLocation`),
      };
    }),
    stepMode: pick(raw, 'stepMode', STEP_MODES, 'vertex', path),
  };
}

function convertStencilFace(value, path) {
  const raw = toDictionary(value, path);
  return {
    compare: pick(raw, 'compare', COMPARE_FUNCTIONS, 'always', path),
    depthFailOp: pick(raw, 'depthFailOp', STENCIL_OPERATIONS, 'keep', path),
    failOp: pick(raw, 'failOp', STENCIL_OPERATIONS, 'keep', path),
    passOp: pick(raw, 'passOp', STENCIL_OPERATIONS, 'keep', path),
  };
}

function convertDepthStencil(core, value, path) {
  const raw = toDictionary(value, path);
  return {
    depthBias: pickNumber(raw, 'depthBias', toI32, 0, path),
    depthBiasClamp: pickNumber(raw, 'depthBiasClamp', toFloat, 0, path),
    depthBiasSlopeScale: pickNumber(raw, 'depthBiasSlopeScale', toFloat, 0, path),
    depthCompare: pick(raw, 'depthCompare', COMPARE_FUNCTIONS, undefined, path),
    depthWriteEnabled: raw.depthWriteEnabled === undefined ? undefined : Boolean(raw.depthWriteEnabled),
    format: requireFormatFeature(
      core,
      toEnum(required(raw.format, `${path}.format`), TEXTURE_FORMAT_NAMES, `${path}.format`),
      `${path}.format`
    ),
    stencilBack: convertStencilFace(raw.stencilBack, `${path}.stencilBack`),
    stencilFront: convertStencilFace(raw.stencilFront, `${path}.stencilFront`),
    stencilReadMask: pickNumber(raw, 'stencilReadMask', toU32, DEFAULT_MASK, path),
    stencilWriteMask: pickNumber(raw, 'stencilWriteMask', toU32, DEFAULT_MASK, path),
  };
}

function convertBlendComponent(core, value, path) {
  const raw = toDictionary(value, path);
  const component = {
    dstFactor: pick(raw, 'dstFactor', BLEND_FACTORS, 'zero', path),
    operation: pick(raw, 'operation', BLEND_OPERATIONS, 'add', path),
    srcFactor: pick(raw, 'srcFactor', BLEND_FACTORS, 'one', path),
  };
  for (const factor of [component.srcFactor, component.dstFactor]) {
    if (DUAL_SOURCE_FACTORS.has(factor) && !core.features.has('dual-source-blending')) {
      throw new TypeError(`${path}: "${factor}" needs the feature "dual-source-blending"`);
    }
  }
  return component;
}

function convertTarget(core, value, path) {
  if (value === null || value === undefined) return null;
  const raw = toDictionary(value, path);
  let blend = null;
  if (raw.blend !== undefined) {
    const rawBlend = toDictionary(raw.blend, `${path}.blend`);
    blend = {
      alpha: convertBlendComponent(core, required(rawBlend.alpha, `${path}.blend.alpha`), `${path}.blend.alpha`),
      color: convertBlendComponent(core, required(rawBlend.color, `${path}.blend.color`), `${path}.blend.color`),
    };
  }
  return {
    blend,
    format: requireFormatFeature(
      core,
      toEnum(required(raw.format, `${path}.format`), TEXTURE_FORMAT_NAMES, `${path}.format`),
      `${path}.format`
    ),
    writeMask: pickNumber(raw, 'writeMask', toU32, GPUColorWrite.ALL, path),
  };
}

function convertRenderState(core, raw) {
  const primitive = toDictionary(raw.primitive, 'descriptor.primitive');
  const multisample = toDictionary(raw.multisample, 'descriptor.multisample');
  const rawVertex = toDictionary(required(raw.vertex, 'descriptor.vertex'), 'descriptor.vertex');
  const rawFragment = raw.fragment === undefined ? null : toDictionary(raw.fragment, 'descriptor.fragment');
  return {
    depthStencil:
      raw.depthStencil === undefined
        ? null
        : convertDepthStencil(core, raw.depthStencil, 'descriptor.depthStencil'),
    fragment: rawFragment && {
      ...convertStage(rawFragment, 'descriptor.fragment'),
      targets: toSequence(
        required(rawFragment.targets, 'descriptor.fragment.targets'),
        'descriptor.fragment.targets',
        (item, path) => convertTarget(core, item, path)
      ),
    },
    multisample: {
      alphaToCoverageEnabled: Boolean(multisample.alphaToCoverageEnabled),
      count: pickNumber(multisample, 'count', toU32, 1, 'descriptor.multisample'),
      mask: pickNumber(multisample, 'mask', toU32, DEFAULT_MASK, 'descriptor.multisample'),
    },
    primitive: {
      cullMode: pick(primitive, 'cullMode', CULL_MODES, 'none', 'descriptor.primitive'),
      frontFace: pick(primitive, 'frontFace', FRONT_FACES, 'ccw', 'descriptor.primitive'),
      stripIndexFormat: pick(primitive, 'stripIndexFormat', INDEX_FORMATS, null, 'descriptor.primitive'),
      topology: pick(primitive, 'topology', TOPOLOGIES, 'triangle-list', 'descriptor.primitive'),
      unclippedDepth: Boolean(primitive.unclippedDepth),
    },
    vertex: {
      ...convertStage(rawVertex, 'descriptor.vertex'),
      buffers:
        rawVertex.buffers === undefined
          ? []
          : toSequence(rawVertex.buffers, 'descriptor.vertex.buffers', convertVertexBuffer),
    },
  };
}

// === Validation ===

function validateVertexBuffers(core, buffers, inputs) {
  const { limits } = core;
  if (buffers.length > limits.maxVertexBuffers) {
    failValidation(
      'descriptor.vertex.buffers',
      `${buffers.length} exceed maxVertexBuffers (${limits.maxVertexBuffers})`
    );
  }
  const locations = new Map();
  buffers.forEach((buffer, i) => {
    if (buffer === null) return;
    const path = `descriptor.vertex.buffers[${i}]`;
    const { arrayStride, attributes } = buffer;
    if (arrayStride > limits.maxVertexBufferArrayStride) {
      failValidation(`${path}.arrayStride`, `${arrayStride} exceeds maxVertexBufferArrayStride`);
    }
    if (arrayStride % STRIDE_ALIGNMENT !== 0) failValidation(`${path}.arrayStride`, 'must be a multiple of 4');
    attributes.forEach(({ format, offset, shaderLocation }, k) => {
      const at = `${path}.attributes[${k}]`;
      const { bytes, alignment } = VERTEX_FORMATS[format];
      if (offset + bytes > (arrayStride === 0 ? limits.maxVertexBufferArrayStride : arrayStride)) {
        failValidation(`${at}.offset`, 'the attribute reaches past the stride');
      }
      if (offset % alignment !== 0) failValidation(`${at}.offset`, `must be a multiple of ${alignment}`);
      if (shaderLocation >= limits.maxVertexAttributes) {
        failValidation(
          `${at}.shaderLocation`,
          `must be below maxVertexAttributes (${limits.maxVertexAttributes})`
        );
      }
      if (locations.has(shaderLocation)) failValidation(`${at}.shaderLocation`, `${shaderLocation} is used twice`);
      locations.set(shaderLocation, format);
    });
  });
  if (locations.size > limits.maxVertexAttributes) {
    failValidation('descriptor.vertex.buffers', 'there are more attributes than maxVertexAttributes');
  }
  for (const { location, type } of inputs) {
    if (location === undefined) continue;
    if (location >= limits.maxVertexAttributes) {
      failValidation('descriptor.vertex', `@location(${location}) must be below maxVertexAttributes`);
    }
    const format = locations.get(location);
    if (format === undefined) failValidation('descriptor.vertex', `no buffer supplies @location(${location})`);
    if (VERTEX_FORMATS[format].kind !== shaderType(type).kind) {
      failValidation('descriptor.vertex', `@location(${location}) is ${type}, the buffer supplies ${format}`);
    }
  }
}

function validatePrimitive(core, { topology, stripIndexFormat, unclippedDepth }) {
  if (stripIndexFormat !== null && !topology.endsWith('strip')) {
    failValidation('descriptor.primitive.stripIndexFormat', `is not allowed for ${topology}`);
  }
  if (unclippedDepth && !core.features.has('depth-clip-control')) {
    failValidation('descriptor.primitive.unclippedDepth', 'needs the feature "depth-clip-control"');
  }
}

/** `fragment` is the reflection of the fragment stage, or null. */
function validateMultisample(core, { count, alphaToCoverageEnabled }, fragment, targets) {
  if (count !== 1 && count !== MULTISAMPLE_COUNT) failValidation('descriptor.multisample.count', 'must be 1 or 4');
  if (!alphaToCoverageEnabled) return;
  const path = 'descriptor.multisample.alphaToCoverageEnabled';
  if (count === 1) failValidation(path, 'needs a multisampled pipeline');
  if (fragment === null) failValidation(path, 'needs a fragment stage');
  if (fragment.outputs.some(({ builtin }) => builtin === 'sample_mask')) {
    failValidation(path, 'cannot be used when the shader writes sample_mask');
  }
  const caps = targets[0] ? core.format(targets[0].format) : null;
  if (caps === null || !caps.blendable || caps.info.channels < FULL_COMPONENTS) {
    failValidation(path, 'needs a first color target that can be blended and has an alpha channel');
  }
}

const isDefaultStencil = ({ compare, failOp, depthFailOp, passOp }) =>
  compare === 'always' && failOp === 'keep' && depthFailOp === 'keep' && passOp === 'keep';

/** Validate depth-stencil state and fill in what stencil-only formats may leave out. */
function resolveDepthStencil(core, state, topology) {
  const path = 'descriptor.depthStencil';
  const { format, depthCompare, depthWriteEnabled, stencilFront, stencilBack } = state;
  const info = TEXTURE_FORMATS[format];
  if (info.hasColor) failValidation(`${path}.format`, `${format} is not a depth or stencil format`);
  if (!info.hasDepth && (depthWriteEnabled === true || (depthCompare ?? 'always') !== 'always')) {
    failValidation(path, `${format} has no depth to test or write`);
  }
  if (!info.hasStencil && !(isDefaultStencil(stencilFront) && isDefaultStencil(stencilBack))) {
    failValidation(path, `${format} has no stencil`);
  }
  if (info.hasDepth) {
    if (depthWriteEnabled === undefined) {
      failValidation(`${path}.depthWriteEnabled`, 'is required for formats with depth');
    }
    const usesCompare = depthWriteEnabled || stencilFront.depthFailOp !== 'keep' || stencilBack.depthFailOp !== 'keep';
    if (usesCompare && depthCompare === undefined) failValidation(`${path}.depthCompare`, 'is required for this state');
  }
  const hasBias = state.depthBias !== 0 || state.depthBiasSlopeScale !== 0 || state.depthBiasClamp !== 0;
  if (hasBias && !topology.startsWith('triangle')) {
    failValidation(`${path}.depthBias`, `is not allowed for ${topology}`);
  }
  return { ...state, depthCompare: depthCompare ?? 'always', depthWriteEnabled: depthWriteEnabled ?? false };
}

/** Bytes per sample of a list of color formats, each aligned to its own component size. */
function colorBytesPerSample(formats) {
  let bytes = 0;
  for (const format of formats) {
    if (format === null) continue;
    const { renderAlignment, renderCost } = TEXTURE_FORMATS[format];
    bytes = Math.ceil(bytes / renderAlignment) * renderAlignment + renderCost;
  }
  return bytes;
}

/** Shared by pipelines, render passes and bundle encoders. */
function validateColorFormats(core, formats, path) {
  const { maxColorAttachments, maxColorAttachmentBytesPerSample } = core.limits;
  if (formats.length > maxColorAttachments) {
    failValidation(path, `${formats.length} exceed maxColorAttachments (${maxColorAttachments})`);
  }
  formats.forEach((format, i) => {
    if (format === null) return;
    const { renderable, info } = core.format(format);
    if (!info.hasColor || !renderable) failValidation(`${path}[${i}]`, `${format} is not a renderable color format`);
  });
  const bytes = colorBytesPerSample(formats);
  if (bytes > maxColorAttachmentBytesPerSample) {
    failValidation(
      path,
      `${bytes} bytes per sample exceed maxColorAttachmentBytesPerSample (${maxColorAttachmentBytesPerSample})`
    );
  }
}

const readsSourceAlpha = ({ srcFactor, dstFactor }) => /src1?-alpha/.test(srcFactor) || /src1?-alpha/.test(dstFactor);
const isMinMaxWithFactors = ({ operation, srcFactor, dstFactor }) =>
  (operation === 'min' || operation === 'max') && (srcFactor !== 'one' || dstFactor !== 'one');

function validateBlend(caps, blend, path) {
  if (!caps.blendable) failValidation(`${path}.blend`, `${caps.info.name} cannot be blended`);
  for (const name of ['color', 'alpha']) {
    if (isMinMaxWithFactors(blend[name])) {
      failValidation(`${path}.blend.${name}`, 'min and max need both factors to be "one"');
    }
  }
}

function usesDualSource({ blend }) {
  return (
    blend !== null &&
    [blend.color, blend.alpha].some(
      ({ srcFactor, dstFactor }) => DUAL_SOURCE_FACTORS.has(srcFactor) || DUAL_SOURCE_FACTORS.has(dstFactor)
    )
  );
}

/** Check one shader output against the target it is written to. */
function validateOutput({ info }, blend, { type }, path) {
  const { kind, components } = shaderType(type);
  const wanted = info.sampleType === 'unfilterable-float' ? 'float' : info.sampleType;
  if (kind !== wanted || components < info.channels) failValidation(path, `${type} cannot be written to ${info.name}`);
  if (blend !== null && readsSourceAlpha(blend.color) && components < FULL_COMPONENTS) {
    failValidation(path, 'blending reads source alpha, so the shader must output four components');
  }
}

function validateTargets(core, targets, outputs) {
  const path = 'descriptor.fragment.targets';
  validateColorFormats(core, targets.map(target => target && target.format), path);
  const { maxColorAttachments } = core.limits;
  for (const { location } of outputs) {
    if (location >= maxColorAttachments) {
      failValidation(
        'descriptor.fragment',
        `@location(${location}) must be below maxColorAttachments (${maxColorAttachments})`
      );
    }
  }
  const hasSecondSource = outputs.some(({ blendSrc }) => blendSrc === 1);
  targets.forEach((target, i) => {
    if (target === null) return;
    const at = `${path}[${i}]`;
    const { writeMask, blend, format } = target;
    if (writeMask > GPUColorWrite.ALL) {
      failValidation(`${at}.writeMask`, `0x${writeMask.toString(16)} is not a color write mask`);
    }
    const caps = core.format(format);
    if (blend !== null) validateBlend(caps, blend, at);
    if (usesDualSource(target) && (targets.length !== 1 || !hasSecondSource)) {
      failValidation(
        `${at}.blend`,
        'second source factors need a single target and a shader output with @blend_src(1)'
      );
    }
    // The types must match even when nothing is written.
    const written = outputs.filter(({ location }) => location === i);
    for (const output of written) validateOutput(caps, blend, output, at);
    if (written.length === 0 && writeMask !== 0) {
      failValidation(at, `the shader has no output @location(${i}); set writeMask to 0`);
    }
  });
}

// Built-in fragment inputs that each take the place of one user-defined variable.
const INTER_STAGE_BUILTINS = Object.freeze(new Set([
  'front_facing', 'sample_index', 'sample_mask', 'primitive_index', 'subgroup_invocation_id', 'subgroup_size',
]));
const CLIP_DISTANCES_PER_SLOT = 4;

function clipDistanceSlots(outputs) {
  const clip = outputs.find(({ builtin }) => builtin === 'clip_distances');
  return clip === undefined ? 0 : Math.ceil(Number(/(\d+)\D*$/.exec(clip.type)?.[1] ?? 1) / CLIP_DISTANCES_PER_SLOT);
}

function validateInterStage(core, outputs, inputs, topology) {
  const max = core.limits.maxInterStageShaderVariables;
  const clipSlots = clipDistanceSlots(outputs);
  const outputLimit = max - clipSlots - (topology === 'point-list' ? 1 : 0);
  const supplied = new Map(
    outputs.filter(({ location }) => location !== undefined).map(output => [output.location, output])
  );
  if (supplied.size > outputLimit) {
    failValidation(
      'descriptor.vertex',
      `${supplied.size} outputs exceed the ${outputLimit} inter-stage variables available`
    );
  }
  for (const location of supplied.keys()) {
    if (location >= max - clipSlots) {
      failValidation('descriptor.vertex', `@location(${location}) must be below ${max - clipSlots}`);
    }
  }
  if (inputs === null) return;
  const inputLimit = max - inputs.filter(({ builtin }) => INTER_STAGE_BUILTINS.has(builtin)).length;
  const wanted = inputs.filter(({ location }) => location !== undefined);
  if (wanted.length > inputLimit) {
    failValidation(
      'descriptor.fragment',
      `${wanted.length} inputs exceed the ${inputLimit} inter-stage variables available`
    );
  }
  for (const { location, type, interpolation, sampling } of wanted) {
    const at = `descriptor.fragment: @location(${location})`;
    const output = supplied.get(location);
    if (output === undefined) failValidation(at, 'is not written by the vertex stage');
    if (output.type !== type) failValidation(at, `is ${type}, the vertex stage writes ${output.type}`);
    if (output.interpolation !== interpolation || output.sampling !== sampling) {
      failValidation(at, 'interpolation differs from the vertex stage');
    }
  }
}

export {
  INDEX_FORMATS, convertRenderState, resolveDepthStencil, validateColorFormats, validateInterStage, validateMultisample,
  validatePrimitive, validateTargets, validateVertexBuffers,
};
