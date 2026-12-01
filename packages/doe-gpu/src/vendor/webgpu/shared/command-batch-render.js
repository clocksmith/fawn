// Version 2 descriptors and opcodes for color render passes.
import { failUnsupported, failValidation } from './resource-lifecycle.js';
import { normalizeGpuColor } from './validation.js';

const RENDER_COMMANDS = Object.freeze({
  beginRenderPass: 32,
  end: 33,
  setPipeline: 34,
  setBindGroup: 35,
  draw: 36,
  setScissorRect: 37,
});
const MAX_ATTACHMENTS = 8;
const ATTACHMENT_WORDS = 12;
const LOAD = Object.freeze({ load: 1, clear: 2 });
const STORE = Object.freeze({ store: 1, discard: 2 });

function encodeColor(value, path) {
  const { r, g, b, a } = normalizeGpuColor(value, path);
  const bits = new DataView(new ArrayBuffer(Float64Array.BYTES_PER_ELEMENT));
  return [r, g, b, a].flatMap(component => {
    bits.setFloat64(0, component, true);
    return [bits.getUint32(0, true), bits.getUint32(Uint32Array.BYTES_PER_ELEMENT, true)];
  });
}

function attachmentWords(attachment, path, {checkDictionary, resourceWord}) {
  if (attachment === null) return new Array(ATTACHMENT_WORDS).fill(0);
  checkDictionary(attachment, path, ['view', 'resolveTarget', 'loadOp', 'storeOp', 'clearValue']);
  const { view, resolveTarget, loadOp, storeOp, clearValue } = attachment;
  if (typeof loadOp !== 'string' || !Object.hasOwn(LOAD, loadOp)
    || typeof storeOp !== 'string' || !Object.hasOwn(STORE, storeOp)) {
    failValidation(path, 'expected a load/clear operation and a store/discard operation');
  }
  return [resourceWord(view, 'GPUTextureView', path),
    resolveTarget === undefined ? 0 : resourceWord(resolveTarget, 'GPUTextureView', path),
    LOAD[loadOp], STORE[storeOp], ...encodeColor(clearValue, path)];
}

function encodeRenderCommand(method, args, path, helpers) {
  const { argCount, bindGroupWords, checkDictionary, labelWords, resourceWord, u32 } = helpers;
  switch (method) {
    case 'beginRenderPass': {
      argCount(args, path, 1);
      const [descriptor] = args;
      checkDictionary(descriptor, path, ['label', 'colorAttachments']);
      const { label, colorAttachments } = descriptor;
      if (!Array.isArray(colorAttachments) || colorAttachments.length === 0
        || colorAttachments.length > MAX_ATTACHMENTS) {
        failValidation(path, `expected 1 to ${MAX_ATTACHMENTS} color attachment slots`);
      }
      const attachments = Array.from(colorAttachments, (attachment, index) =>
        attachmentWords(attachment, `${path}.colorAttachments[${index}]`, helpers));
      return [...labelWords({ label }, path), colorAttachments.length, ...attachments.flat()];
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
      return args.map(value => u32(value, path));
    default:
      failUnsupported(path, 'render command is unavailable in direct render batches');
  }
}

export { RENDER_COMMANDS, encodeRenderCommand };
