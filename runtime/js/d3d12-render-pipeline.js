// Render pipelines: shaders, vertex layout, blending, depth-stencil state and rasterization.
import { DRIVER_ERROR, DriverError } from './driver-contract.js';
import { ALPHA_BLEND_FACTOR, BLEND_FACTOR, BLEND_OPERATION, COLOR_FORMAT, COMPARE, CULL_MODE, DEPTH_FORMAT, FORMAT, STENCIL_OPERATION,
  SHADER_DECODED, STRIP_CUT, TOPOLOGY, TOPOLOGY_TYPE, VERTEX_FORMAT } from './d3d12-formats.js';
import { TEXTURE_FORMATS, VERTEX_FORMATS } from './texture-formats.js';

const REPLACE_BLEND = Object.freeze({ operation: 'add', srcFactor: 'one', dstFactor: 'zero' });
const NO_STENCIL_FACE = Object.freeze({ compare: 'always', failOp: 'keep', depthFailOp: 'keep', passOp: 'keep' });
const NO_DEPTH = Object.freeze({ depthWriteEnabled: false, depthCompare: 'always', stencilReadMask: 0, stencilWriteMask: 0,
  depthBias: 0, depthBiasSlopeScale: 0, depthBiasClamp: 0 });
const FIRST_WORDS = 2;
const DRAW_WORDS = 4, DRAW_INDEXED_WORDS = 5;
const floatValue = new Float32Array(1), floatBits = new Uint32Array(floatValue.buffer);

function bitsOf(value) {
  floatValue[0] = value;
  return floatBits[0];
}

const stencilWords = ({ compare, failOp, depthFailOp, passOp }) =>
  [STENCIL_OPERATION[failOp], STENCIL_OPERATION[depthFailOp], STENCIL_OPERATION[passOp], COMPARE[compare]];

function depthWords(depthStencil) {
  const info = depthStencil && TEXTURE_FORMATS[depthStencil.format];
  const { depthWriteEnabled, depthCompare, stencilReadMask, stencilWriteMask, stencilFront, stencilBack } = depthStencil ?? NO_DEPTH;
  const tests = info?.hasDepth && (depthWriteEnabled || depthCompare !== 'always'), hasStencil = info?.hasStencil ?? false;
  return [info ? DEPTH_FORMAT[depthStencil.format].target : FORMAT.UNKNOWN, tests ? 1 : 0, depthWriteEnabled ? 1 : 0, COMPARE[depthCompare],
    hasStencil ? 1 : 0, stencilReadMask & 0xff, stencilWriteMask & 0xff,
    ...stencilWords(hasStencil ? stencilFront : NO_STENCIL_FACE), ...stencilWords(hasStencil ? stencilBack : NO_STENCIL_FACE)];
}

function colorWords(target) {
  if (!target) return [FORMAT.UNKNOWN, 0, 0, ...blendWords(REPLACE_BLEND, BLEND_FACTOR), ...blendWords(REPLACE_BLEND, BLEND_FACTOR)];
  const { color, alpha } = target.blend ?? { color: REPLACE_BLEND, alpha: REPLACE_BLEND };
  return [COLOR_FORMAT[target.format][1], target.writeMask, target.blend ? 1 : 0, ...blendWords(color, BLEND_FACTOR), ...blendWords(alpha, ALPHA_BLEND_FACTOR)];
}

const blendWords = ({ operation, srcFactor, dstFactor }, factors) => [factors[srcFactor], factors[dstFactor], BLEND_OPERATION[operation]];

const attributeWords = (buffers) => buffers.flatMap((buffer, slot) => (buffer?.attributes ?? []).flatMap(({ format, offset, shaderLocation }) =>
  [shaderLocation, VERTEX_FORMAT[format], slot, offset, buffer.stepMode === 'instance' ? 1 : 0]));

const endOf = (attributes) => Math.max(...attributes.map(({ offset, format }) => offset + VERTEX_FORMATS[format].bytes));

const maskOf = (locations) => locations.reduce((mask, location) => mask | 1 << location, 0) >>> 0;

/** The locations that the shader must decode, because DXGI has no format for them. */
const snorm10Options = (buffers) => ({ snorm10Mask: maskOf(buffers.flatMap((buffer) => (buffer?.attributes ?? [])
  .filter(({ format }) => format === SHADER_DECODED).map(({ shaderLocation }) => shaderLocation))) });

/** D3D12 pairs the stages by register. Outputs the fragment stage skips would shift the ones it reads. */
function interstageOptions(vertex, fragment) {
  const written = vertex.reflection.outputs.filter(({ location }) => location !== undefined).map(({ location }) => location);
  const read = new Set((fragment?.reflection.inputs ?? []).filter(({ location }) => location !== undefined).map(({ location }) => location));
  if (!fragment || written.every((location) => read.has(location))) return {};
  return { interstageMask: maskOf([...read]) };
}

const renderStages = ({ vertex, fragment }) => [
  { stage: vertex.stage, options: { ...interstageOptions(vertex.stage, fragment?.stage), ...snorm10Options(vertex.buffers) } },
  ...(fragment ? [{ stage: fragment.stage }] : []),
];

/** The codes are what the driver's shaders give for renderStages(). */
function createRenderPipeline({ native, device, shaders }, { layout, vertex, primitive, depthStencil, multisample, fragment },
  [vertexCode, fragmentCode]) {
  const { depthBias, depthBiasClamp, depthBiasSlopeScale } = depthStencil ?? NO_DEPTH;
  const targets = fragment?.targets ?? [], attributes = attributeWords(vertex.buffers);
  const words = Uint32Array.of(layout.root, vertexCode.handle, fragmentCode?.handle ?? 0,
    TOPOLOGY_TYPE[primitive.topology], multisample.count, multisample.mask, multisample.alphaToCoverageEnabled ? 1 : 0,
    CULL_MODE[primitive.cullMode], primitive.frontFace === 'ccw' ? 1 : 0, depthBias, bitsOf(depthBiasClamp), bitsOf(depthBiasSlopeScale),
    primitive.unclippedDepth ? 0 : 1, ...depthWords(depthStencil), primitive.stripIndexFormat ? STRIP_CUT[primitive.stripIndexFormat] : 0,
    targets.length, ...targets.flatMap(colorWords), attributes.length / 5, ...attributes);
  // SV_VertexID and SV_InstanceID start at zero in every draw, so shaders add hidden constants.
  const { readsFirst } = vertexCode, hidden = readsFirst ? [layout, layout.constants.first, FIRST_WORDS] : [];
  // The cached objects come first: a failure after the pipeline exists would leak it.
  const commands = { draw: shaders.command('draw', ...hidden), drawIndexed: shaders.command('draw-indexed', ...hidden) };
  const handle = native.render_pipeline(device, words, words.length);
  if (!handle) throw new DriverError(DRIVER_ERROR.INTERNAL, native.error());
  return { handle, layout, readsFirst, commands, topology: TOPOLOGY[primitive.topology],
    strides: vertex.buffers.flatMap((buffer, slot) => (buffer?.attributes.length ? [{ slot, stride: buffer.arrayStride, end: endOf(buffer.attributes) }] : [])) };
}

export { DRAW_INDEXED_WORDS, DRAW_WORDS, FIRST_WORDS, createRenderPipeline, renderStages };
