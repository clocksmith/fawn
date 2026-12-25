// Render pipelines: vertex layout, blending, depth-stencil state and the sample mask.
import { DRIVER_ERROR, DriverError } from './driver-contract.js';
import { JOB_WORDS } from './metal-compute.js';
import { BLEND_FACTOR, BLEND_OPERATION, COMPARE, CULL_MODE, FRONT_FACE, PIXEL_FORMAT, PRIMITIVE, STENCIL_OPERATION, STEP_FUNCTION,
  TEXTURE_FORMATS, TOPOLOGY_CLASS, VERTEX_FORMAT } from './metal-formats.js';
import { VERTEX_FORMATS } from './texture-formats.js';

const FIRST_VERTEX_SLOT = 29; // vertex buffer i is at 29 - i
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

/** The native words for compiled functions: `{ handle, usesBufferSizes }` for the vertex and maybe the fragment stage. */
function renderWords({ vertex, primitive, depthStencil, multisample, fragment }, functions) {
  const { layouts, attributes } = vertexLayout(vertex.buffers);
  const targets = fragment?.targets ?? [];
  const depthInfo = depthStencil && TEXTURE_FORMATS[depthStencil.format];
  const depthFormat = depthInfo ? PIXEL_FORMAT[depthStencil.format] : 0;
  return Uint32Array.of(functions.vertex.handle, functions.fragment?.handle ?? 0, multisample.count,
    multisample.alphaToCoverageEnabled ? 1 : 0, TOPOLOGY_CLASS[primitive.topology], depthInfo?.hasDepth ? depthFormat : 0,
    depthInfo?.hasStencil ? depthFormat : 0, targets.length, layouts.length / 4, attributes.length / 4,
    ...targets.flatMap(colorWords), ...layouts, ...attributes);
}

/** What the encoder needs besides the native pipeline, which is released when this fails. */
function finishRenderPipeline({ native, device }, { layout, vertex, primitive, depthStencil }, functions, handle) {
  let depthState = 0;
  if (depthStencil) {
    depthState = native.depth_state(device, depthStateWords(depthStencil, TEXTURE_FORMATS[depthStencil.format]));
    if (!depthState) {
      native.release(handle);
      throw new DriverError(DRIVER_ERROR.INTERNAL, native.error());
    }
  }
  return {
    handle, layout, depthState, fetches: vertexLayout(vertex.buffers).fetches,
    usesVertexSizes: functions.vertex.usesBufferSizes, usesFragmentSizes: functions.fragment?.usesBufferSizes ?? false,
    usesDepthRange: functions.fragment?.usesDepthRange ?? false,
    primitive: PRIMITIVE[primitive.topology], isStrip: primitive.topology.endsWith('strip'),
    cullMode: CULL_MODE[primitive.cullMode], frontFace: FRONT_FACE[primitive.frontFace], clipMode: primitive.unclippedDepth ? 1 : 0,
    depthBias: depthStencil?.depthBias ?? 0, depthBiasSlopeScale: depthStencil?.depthBiasSlopeScale ?? 0,
    depthBiasClamp: depthStencil?.depthBiasClamp ?? 0,
  };
}

/** The Metal source of the vertex stage, and of the fragment stage or of what stands in for it. */
function renderTexts(functions, { layout, vertex, fragment, multisample: { count, mask } }) {
  // Metal pipelines have no sample mask, so a partial one goes into the fragment function.
  const everySample = 2 ** count - 1, covered = mask & everySample, partialMask = covered === everySample ? undefined : covered;
  const texts = { vertex: functions.translate(vertex.stage, layout), fragment: null };
  if (fragment) texts.fragment = functions.translate(fragment.stage, layout, partialMask);
  else if (partialMask !== undefined) texts.fragment = { msl: maskOnlySource(partialMask), entryPoint: 'doe_mask', usesBufferSizes: false };
  return texts;
}

const finishTexts = (functions, { vertex, fragment }) =>
  ({ vertex: functions.finish(vertex), fragment: fragment && functions.finish(fragment) });

function buildRenderPipeline(driver, descriptor, compiled) {
  const words = renderWords(descriptor, compiled), handle = driver.native.render_pipeline(driver.device, words, words.length);
  if (!handle) throw driver.functions.failure();
  return finishRenderPipeline(driver, descriptor, compiled, handle);
}

function createRenderPipeline(driver, descriptor) {
  const { functions } = driver;
  return buildRenderPipeline(driver, descriptor, finishTexts(functions, renderTexts(functions, descriptor)));
}

async function createRenderPipelineLater(driver, descriptor) {
  const { native, device, functions, functions: { jobs } } = driver;
  const texts = renderTexts(functions, descriptor);
  await Promise.all([texts.vertex, texts.fragment].map((text) => text && functions.begin(text, false)));
  const compiled = finishTexts(functions, texts), words = renderWords(descriptor, compiled);
  // The job holds the functions itself. The cache may drop them meanwhile.
  await jobs.wait(words, () => native.render_later(device, words, words.length));
  const job = jobs.take(words), made = new Uint32Array(JOB_WORDS);
  if (!job || native.job_result(job, made)) throw functions.failure();
  return finishRenderPipeline(driver, descriptor, compiled, made[1]);
}

export { FIRST_VERTEX_SLOT, buildRenderPipeline, createRenderPipeline, createRenderPipelineLater };
