// Version 2 descriptors and opcodes for color and depth/stencil render passes.
import { UINT32_MAX, failUnsupported, failValidation } from './resource-lifecycle.js';
import { normalizeGpuColor } from './validation.js';

const RENDER_COMMANDS = Object.freeze({
  beginRenderPass: 32,
  end: 33,
  setPipeline: 34,
  setBindGroup: 35,
  draw: 36,
  setScissorRect: 37,
  setVertexBuffer: 38,
  setIndexBuffer: 39,
  drawIndexed: 40,
  drawIndirect: 41,
  drawIndexedIndirect: 42,
  setViewport: 43,
  setBlendConstant: 44,
  setStencilReference: 45,
  executeBundles: 46,
  beginOcclusionQuery: 47,
  endOcclusionQuery: 48,
});
const MAX_ATTACHMENTS = 8;
const MAX_BUNDLES = 16;
const ATTACHMENT_WORDS = 12;
const LOAD = Object.freeze({ load: 1, clear: 2 });
const STORE = Object.freeze({ store: 1, discard: 2 });
const INDEX_FORMAT = Object.freeze({ uint16: 1, uint32: 2 });
const I32_MIN = -0x8000_0000;
const I32_MAX = 0x7fff_ffff;

function f32Word(value, path) {
  if (!Number.isFinite(value) || !Number.isFinite(Math.fround(value))) {
    failValidation(path, 'expected a finite float32 value');
  }
  const bits = new DataView(new ArrayBuffer(Float32Array.BYTES_PER_ELEMENT));
  bits.setFloat32(0, value, true);
  return bits.getUint32(0, true);
}

function encodeColor(value, path) {
  const { r, g, b, a } = normalizeGpuColor(value, path);
  const bits = new DataView(new ArrayBuffer(Float64Array.BYTES_PER_ELEMENT));
  return [r, g, b, a].flatMap(component => {
    bits.setFloat64(0, component, true);
    return [bits.getUint32(0, true), bits.getUint32(Uint32Array.BYTES_PER_ELEMENT, true)];
  });
}

function modeWord(value, modes, path, requirement = 'required') {
  if (value === undefined && requirement === 'optional') return 0;
  if (typeof value !== 'string' || !Object.hasOwn(modes, value)) {
    failValidation(path, `expected ${Object.keys(modes).join(' or ')}`);
  }
  return modes[value];
}

function attachmentWords(attachment, path, { checkDictionary, resourceWord }) {
  if (attachment === null) return new Array(ATTACHMENT_WORDS).fill(0);
  checkDictionary(attachment, path, ['view', 'resolveTarget', 'loadOp', 'storeOp', 'clearValue']);
  const { view, resolveTarget, loadOp, storeOp, clearValue } = attachment;
  return [resourceWord(view, 'GPUTextureView', path),
    resolveTarget === undefined ? 0 : resourceWord(resolveTarget, 'GPUTextureView', path),
    modeWord(loadOp, LOAD, path), modeWord(storeOp, STORE, path), ...encodeColor(clearValue, path)];
}

function depthStencilWords(attachment, path, { checkDictionary, resourceWord, u32 }) {
  if (attachment === undefined) return [];
  path = `${path}.depthStencilAttachment`;
  checkDictionary(attachment, path, [
    'view', 'depthLoadOp', 'depthStoreOp', 'depthClearValue', 'depthReadOnly',
    'stencilLoadOp', 'stencilStoreOp', 'stencilClearValue', 'stencilReadOnly',
  ]);
  const { view, depthLoadOp, depthStoreOp, depthClearValue, depthReadOnly = false,
    stencilLoadOp, stencilStoreOp, stencilClearValue = 0, stencilReadOnly = false } = attachment;
  if (typeof depthReadOnly !== 'boolean' || typeof stencilReadOnly !== 'boolean') {
    failValidation(path, 'expected boolean depth and stencil read-only flags');
  }
  return [
    resourceWord(view, 'GPUTextureView', path),
    modeWord(depthLoadOp, LOAD, path, 'optional'), modeWord(depthStoreOp, STORE, path, 'optional'),
    depthReadOnly ? 1 : 0, depthClearValue === undefined ? 0 : 1,
    depthClearValue === undefined ? 0 : f32Word(depthClearValue, path),
    modeWord(stencilLoadOp, LOAD, path, 'optional'), modeWord(stencilStoreOp, STORE, path, 'optional'),
    stencilReadOnly ? 1 : 0, u32(stencilClearValue, path),
  ];
}

function renderQueryWords(occlusionQuerySet, timestampWrites, path, helpers) {
  if (occlusionQuerySet === undefined && timestampWrites === undefined) return [];
  const occlusion = occlusionQuerySet === undefined ? 0
    : helpers.resourceWord(occlusionQuerySet, 'GPUQuerySet', `${path}.occlusionQuerySet`);
  const timestamp = timestampWrites === undefined ? [0, UINT32_MAX, UINT32_MAX]
    : helpers.timestampWords(timestampWrites, `${path}.timestampWrites`);
  return [occlusion, ...timestamp];
}

function encodeRenderCommand(method, args, path, helpers) {
  const { argCount, bindGroupWords, checkDictionary, labelWords, resourceWord,
    sizeWords, u32, u64Words } = helpers;
  switch (method) {
    case 'beginRenderPass': {
      argCount(args, path, 1);
      const [descriptor] = args;
      checkDictionary(descriptor, path, [
        'label', 'colorAttachments', 'depthStencilAttachment', 'occlusionQuerySet', 'timestampWrites',
      ]);
      const { label, colorAttachments, depthStencilAttachment,
        occlusionQuerySet, timestampWrites } = descriptor;
      if (!Array.isArray(colorAttachments) || colorAttachments.length > MAX_ATTACHMENTS
        || (colorAttachments.length === 0 && depthStencilAttachment === undefined)) {
        failValidation(path, `expected up to ${MAX_ATTACHMENTS} color slots and an attachment`);
      }
      const attachments = Array.from(colorAttachments, (attachment, index) =>
        attachmentWords(attachment, `${path}.colorAttachments[${index}]`, helpers));
      return [...labelWords({ label }, path), colorAttachments.length, ...attachments.flat(),
        ...depthStencilWords(depthStencilAttachment, path, helpers),
        ...renderQueryWords(occlusionQuerySet, timestampWrites, path, helpers)];
    }
    case 'end':
      argCount(args, path, 0);
      return [];
    case 'setPipeline':
      argCount(args, path, 1);
      return [resourceWord(args[0], 'GPURenderPipeline', path)];
    case 'setBindGroup':
      argCount(args, path, 2, 3);
      return bindGroupWords(args, path);
    case 'draw': {
      argCount(args, path, 1, 4);
      const [vertices, instances = 1, firstVertex = 0, firstInstance = 0] = args;
      return [vertices, instances, firstVertex, firstInstance].map(value => u32(value, path));
    }
    case 'setScissorRect':
      argCount(args, path, 4);
      return Array.from(args, value => u32(value, path));
    case 'setVertexBuffer': {
      argCount(args, path, 2, 4);
      const [slot, buffer, offset = 0, size] = args;
      return [u32(slot, path), buffer === null ? 0 : resourceWord(buffer, 'GPUBuffer', path),
        ...u64Words(offset, path), ...sizeWords(size, path)];
    }
    case 'setIndexBuffer': {
      argCount(args, path, 2, 4);
      const [buffer, format, offset = 0, size] = args;
      return [resourceWord(buffer, 'GPUBuffer', path), modeWord(format, INDEX_FORMAT, path),
        ...u64Words(offset, path), ...sizeWords(size, path)];
    }
    case 'drawIndexed': {
      argCount(args, path, 1, 5);
      const [indices, instances = 1, firstIndex = 0, baseVertex = 0, firstInstance = 0] = args;
      if (!Number.isInteger(baseVertex) || baseVertex < I32_MIN || baseVertex > I32_MAX) {
        failValidation(path, 'expected a signed 32-bit base vertex');
      }
      return [u32(indices, path), u32(instances, path), u32(firstIndex, path), baseVertex >>> 0,
        u32(firstInstance, path)];
    }
    case 'drawIndirect':
    case 'drawIndexedIndirect': {
      argCount(args, path, 2);
      const [buffer, offset] = args;
      return [resourceWord(buffer, 'GPUBuffer', path), ...u64Words(offset, path)];
    }
    case 'setViewport':
      argCount(args, path, 6);
      return Array.from(args, value => f32Word(value, path));
    case 'setBlendConstant':
      argCount(args, path, 1);
      return encodeColor(args[0], path);
    case 'setStencilReference':
    case 'beginOcclusionQuery':
      argCount(args, path, 1);
      return [u32(args[0], path)];
    case 'endOcclusionQuery':
      argCount(args, path, 0);
      return [];
    case 'executeBundles': {
      argCount(args, path, 1);
      const [bundles] = args;
      if (!Array.isArray(bundles) || bundles.length > MAX_BUNDLES) {
        failValidation(path, `expected at most ${MAX_BUNDLES} render bundles`);
      }
      return [bundles.length, ...Array.from(bundles, bundle =>
        resourceWord(bundle, 'GPURenderBundle', path))];
    }
    default:
      failUnsupported(path, 'render command is unavailable in direct render batches');
  }
}

export { RENDER_COMMANDS, encodeRenderCommand };
