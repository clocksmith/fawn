// Render pipelines: vertex layout, blending, depth-stencil state and the sample mask.
import { DRIVER_ERROR, DriverError } from './driver-contract.js';
import { BLEND_FACTOR, BLEND_OPERATION, COMPARE, CULL_MODE, FRONT_FACE, PIXEL_FORMAT, PRIMITIVE, STENCIL_OPERATION, STEP_FUNCTION,
  TEXTURE_FORMATS, TOPOLOGY_CLASS, VERTEX_FORMAT } from './metal-formats.js';
import { VERTEX_FORMATS } from './texture-formats.js';

const FIRST_VERTEX_SLOT = 28; // vertex buffer i is at 28 - i
const VERTEX_ALIGNMENT = 4;
const REPLACE_BLEND = Object.freeze({ operation: 'add', srcFactor: 'one', dstFactor: 'zero' });
// WebGPU counts write-mask bits from red. Metal counts them from alpha.
const METAL_WRITE_MASK = Object.freeze(Array.from({ length: 16 }, (_, mask) =>
  (mask & 1 ? 8 : 0) | (mask & 2 ? 4 : 0) | (mask & 4 ? 2 : 0) | (mask & 8 ? 1 : 0)));
const NO_STENCIL_FACE = Object.freeze({ compare: 'always', failOp: 'keep', depthFailOp: 'keep', passOp: 'keep' });

function vertexLayout(buffers) {
  const layouts = [], attributes = [], fetches = [];
  buffers.forEach((buffer, i) => {
    if (!buffer?.attributes.length) return;
    const { arrayStride, stepMode } = buffer, slot = FIRST_VERTEX_SLOT - i;
    const end = Math.max(...buffer.attributes.map(({ format, offset }) => offset + VERTEX_FORMATS[format].bytes));
    // Without a stride every vertex reads the first element. Metal still wants a stride that covers it.
    const step = arrayStride ? STEP_FUNCTION[stepMode] : STEP_FUNCTION.constant;
    layouts.push(slot, arrayStride || Math.ceil(end / VERTEX_ALIGNMENT) * VERTEX_ALIGNMENT, step, step === STEP_FUNCTION.constant ? 0 : 1);
    for (const { format, offset, shaderLocation } of buffer.attributes) attributes.push(shaderLocation, VERTEX_FORMAT[format], offset, slot);
    fetches.push({ buffer: i, stride: arrayStride, end, isPerInstance: stepMode === 'instance' });
  });
  return { layouts, attributes, fetches };
}

function colorWords(target) {
  if (!target) return [0, 0, 0, 0, 0, 0, 0, 0, 0];
  const { color, alpha } = target.blend ?? { color: REPLACE_BLEND, alpha: REPLACE_BLEND };
  return [PIXEL_FORMAT[target.format], METAL_WRITE_MASK[target.writeMask], target.blend ? 1 : 0,
    ...[color, alpha].flatMap(({ operation, srcFactor, dstFactor }) =>
      [BLEND_OPERATION[operation], BLEND_FACTOR[srcFactor], BLEND_FACTOR[dstFactor]])];
}

const stencilWords = ({ compare, failOp, depthFailOp, passOp }) =>
  [COMPARE[compare], STENCIL_OPERATION[failOp], STENCIL_OPERATION[depthFailOp], STENCIL_OPERATION[passOp]];

function depthStateWords({ depthWriteEnabled, depthCompare, stencilFront, stencilBack, stencilReadMask, stencilWriteMask }, { hasStencil }) {
  return Uint32Array.of(COMPARE[depthCompare], depthWriteEnabled ? 1 : 0, hasStencil ? 1 : 0, stencilReadMask, stencilWriteMask,
    ...stencilWords(hasStencil ? stencilFront : NO_STENCIL_FACE), ...stencilWords(hasStencil ? stencilBack : NO_STENCIL_FACE));
}

/** A pipeline without a fragment stage has no generated shader that could carry a partial sample mask. */
function maskOnlySource(mask) {
  return `struct Mask { uint value [[sample_mask]]; };\nfragment Mask doe_mask() { return Mask{${mask}u}; }\n`;
}

/** Build a pipeline from compiled functions: `{ handle, usesBufferSizes }` for the vertex and maybe the fragment stage. */
function buildRenderPipeline(driver, { layout, vertex, primitive, depthStencil, multisample, fragment }, functions) {
  const { native, device } = driver;
  const made = (handle) => {
    if (!handle) throw new DriverError(DRIVER_ERROR.INTERNAL, native.error());
    return handle;
  };
  const { layouts, attributes, fetches } = vertexLayout(vertex.buffers);
  const targets = fragment?.targets ?? [];
  const depthInfo = depthStencil && TEXTURE_FORMATS[depthStencil.format];
  const depthFormat = depthInfo ? PIXEL_FORMAT[depthStencil.format] : 0;
  const words = Uint32Array.of(functions.vertex.handle, functions.fragment?.handle ?? 0, multisample.count,
    multisample.alphaToCoverageEnabled ? 1 : 0, TOPOLOGY_CLASS[primitive.topology], depthInfo?.hasDepth ? depthFormat : 0,
    depthInfo?.hasStencil ? depthFormat : 0, targets.length, layouts.length / 4, attributes.length / 4,
    ...targets.flatMap(colorWords), ...layouts, ...attributes);
  const handle = made(native.render_pipeline(device, words, words.length));
  let depthState = 0;
  if (depthInfo) {
    depthState = native.depth_state(device, depthStateWords(depthStencil, depthInfo));
    if (!depthState) {
      native.release(handle);
      made(0);
    }
  }
  return {
    handle, layout, depthState, fetches,
    usesVertexSizes: functions.vertex.usesBufferSizes, usesFragmentSizes: functions.fragment?.usesBufferSizes ?? false,
    usesDepthRange: functions.fragment?.usesDepthRange ?? false,
    primitive: PRIMITIVE[primitive.topology], isStrip: primitive.topology.endsWith('strip'),
    cullMode: CULL_MODE[primitive.cullMode], frontFace: FRONT_FACE[primitive.frontFace], clipMode: primitive.unclippedDepth ? 1 : 0,
    depthBias: depthStencil?.depthBias ?? 0, depthBiasSlopeScale: depthStencil?.depthBiasSlopeScale ?? 0,
    depthBiasClamp: depthStencil?.depthBiasClamp ?? 0,
  };
}

function createRenderPipeline(driver, descriptor) {
  const { layout, vertex, fragment, multisample: { count, mask } } = descriptor, { functions } = driver;
  // Metal pipelines have no sample mask, so a partial one goes into the fragment function.
  const everySample = 2 ** count - 1, covered = mask & everySample, partialMask = covered === everySample ? undefined : covered;
  let fragmentFunction = null;
  if (fragment) fragmentFunction = functions.get(fragment.stage, layout, partialMask);
  else if (partialMask !== undefined) fragmentFunction = { handle: functions.source(maskOnlySource(partialMask), 'doe_mask'), usesBufferSizes: false };
  return buildRenderPipeline(driver, descriptor, { vertex: functions.get(vertex.stage, layout), fragment: fragmentFunction });
}

export { FIRST_VERTEX_SLOT, buildRenderPipeline, createRenderPipeline };
