// Render pipelines as the words of doe_js_vk_render_pipeline in vulkan-pipelines-abi.c.
import { createShader, entryPointNames } from './vulkan-compute.js';
import { RESULT } from './vulkan-constants.js';
import {
  BLEND_FACTOR, BLEND_OPERATION, COMPARE, CULL_MODE, FORMATS, FRONT_FACE, STENCIL_OPERATION, STEP_MODE,
  TOPOLOGY, VERTEX_FORMAT,
} from './vulkan-names.js';

const NO_STENCIL_FACE = Object.freeze({ compare: 'always', failOp: 'keep', depthFailOp: 'keep', passOp: 'keep' });
const REPLACE = Object.freeze({ operation: 'add', srcFactor: 'one', dstFactor: 'zero' });
const NO_TARGET = Object.freeze([0, 0, 0, 0, 0, 0, 0, 0, 0]);
const floatValue = new Float32Array(1), floatBits = new Uint32Array(floatValue.buffer);

function bitsOf(value) {
  floatValue[0] = value;
  return floatBits[0];
}

const flag = value => (value ? 1 : 0);
const stencilWords = ({ compare, failOp, depthFailOp, passOp }) =>
  [STENCIL_OPERATION[failOp], STENCIL_OPERATION[passOp], STENCIL_OPERATION[depthFailOp], COMPARE[compare]];

function depthStencilWords(state, formats) {
  if (!state) {
    return [
      0,
      0,
      0,
      0,
      0,
      0,
      ...stencilWords(NO_STENCIL_FACE),
      ...stencilWords(NO_STENCIL_FACE),
      0,
      0,
      0,
      0,
      0,
      0,
    ];
  }
  const { hasDepth, hasStencil } = FORMATS[state.format], format = formats[state.format];
  const { depthCompare, depthWriteEnabled, depthBias, depthBiasClamp, depthBiasSlopeScale } = state;
  return [
    hasDepth ? format : 0,
    hasStencil ? format : 0,
    flag(depthWriteEnabled || depthCompare !== 'always'),
    flag(depthWriteEnabled),
    COMPARE[depthCompare],
    flag(hasStencil),
    ...stencilWords(hasStencil ? state.stencilFront : NO_STENCIL_FACE),
    ...stencilWords(hasStencil ? state.stencilBack : NO_STENCIL_FACE),
    state.stencilReadMask,
    state.stencilWriteMask,
    flag(depthBias || depthBiasSlopeScale),
    bitsOf(depthBias),
    bitsOf(depthBiasClamp),
    bitsOf(depthBiasSlopeScale),
  ];
}

function targetWords(target, formats) {
  if (!target) return NO_TARGET;
  const { color, alpha } = target.blend ?? { color: REPLACE, alpha: REPLACE };
  return [
    formats[target.format],
    target.writeMask,
    flag(target.blend),
    ...[color, alpha].flatMap(({ operation, srcFactor, dstFactor }) => [
      BLEND_FACTOR[srcFactor],
      BLEND_FACTOR[dstFactor],
      BLEND_OPERATION[operation],
    ]),
  ];
}

/** `clampsDepth`: the device can clamp depth and clip it, or not, independently. */
function createRenderPipeline(
  { objects },
  formats,
  clampsDepth,
  { layout, vertex, primitive, depthStencil, multisample, fragment }
) {
  const buffers = [];
  const attributes = [];
  vertex.buffers.forEach((buffer, i) => {
    if (!buffer?.attributes.length) return;
    buffers.push(i, buffer.arrayStride, STEP_MODE[buffer.stepMode]);
    for (const { format, offset, shaderLocation } of buffer.attributes) {
      attributes.push(shaderLocation, i, VERTEX_FORMAT[format], offset);
    }
  });
  const targets = fragment?.targets ?? [];
  const shaders = [];
  try {
    shaders.push(createShader(objects, vertex.stage));
    if (fragment) shaders.push(createShader(objects, fragment.stage));
    // WebGPU clamps the depth a fragment shader writes to the viewport's range, whether or not primitives are clipped.
    const isStrip = primitive.topology.endsWith('strip');
    const words = Uint32Array.of(
      layout.slot,
      shaders[0].slot,
      shaders[1]?.slot ?? 0,
      TOPOLOGY[primitive.topology],
      flag(isStrip),
      CULL_MODE[primitive.cullMode],
      FRONT_FACE[primitive.frontFace],
      flag(clampsDepth),
      flag(!primitive.unclippedDepth),
      multisample.count,
      multisample.mask,
      flag(multisample.alphaToCoverageEnabled),
      ...depthStencilWords(depthStencil, formats),
      buffers.length / 3,
      attributes.length / 4,
      targets.length,
      ...buffers,
      ...attributes,
      ...targets.flatMap(target => targetWords(target, formats))
    );
    const names = entryPointNames(shaders);
    const slot = objects.take();
    const result = objects.native.render_pipeline(slot, words, words.length, names, names.length);
    if (result === RESULT.SUCCESS) return { slot, layout };
    objects.giveBack(slot);
    throw objects.failure(result);
  } finally {
    for (const shader of shaders) objects.destroy(shader.slot);
  }
}

export { createRenderPipeline };
