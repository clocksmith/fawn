// Versioned Fawn transport for sealed command recordings.
import {
  UINT32_MAX, assertIntegerInRange, failUnsupported, failValidation,
  normalizeExtent3D, normalizeOrigin3D,
} from './resource-lifecycle.js';
import { RENDER_COMMANDS, encodeRenderCommand } from './command-batch-render.js';

const COMMAND_BATCH_VERSION = 1;
const COMMAND_BATCH_VERSION_EXTENDED = 2;
const COMMAND_BATCH_MAGIC = 0x4243_5746; // FWCB
const MAX_COMMANDS = 4096;
const MAX_BATCH_BYTES = 1 << 20;
const MAX_DYNAMIC_OFFSETS = 64;
const MAX_LABEL_BYTES = 1024;
const WORD_BYTES = Uint32Array.BYTES_PER_ELEMENT;
const ROOT_ENCODER = 0;
const TEXT_ENCODER = new TextEncoder();

// Header words: magic, version, packet byte length, command count, encoder
// label, finish label. Labels are a byte count and padded UTF-8 words.
// Each command is an opcode, payload word count, then its payload. Pass IDs
// are validated in JS; the wire refers to the active pass by sequence.
const COMMANDS = Object.freeze({
  beginComputePass: 1,
  end: 2,
  setPipeline: 3,
  setBindGroup: 4,
  dispatchWorkgroups: 5,
  dispatchWorkgroupsIndirect: 6,
  copyBufferToBuffer: 7,
  clearBuffer: 8,
  copyBufferToTexture: 9,
  copyTextureToBuffer: 10,
  copyTextureToTexture: 11,
  resolveQuerySet: 12,
  writeTimestamp: 13,
});
const DEBUG_COMMANDS = Object.freeze({
  insertDebugMarker: 14,
  pushDebugGroup: 15,
  popDebugGroup: 16,
});
const TEXTURE_ASPECTS = Object.freeze({ all: 1, 'stencil-only': 2, 'depth-only': 3 });
const ROOT_COMMANDS = new Set([
  'beginComputePass', 'beginRenderPass', 'copyBufferToBuffer', 'clearBuffer', 'copyBufferToTexture',
  'copyTextureToBuffer', 'copyTextureToTexture', 'resolveQuerySet', 'writeTimestamp',
]);

function supportsCommandBatchVersion(version) {
  return version === COMMAND_BATCH_VERSION || version === COMMAND_BATCH_VERSION_EXTENDED;
}

function u32(value, path, min = 0) {
  return assertIntegerInRange(value, path, 'value', { min, max: UINT32_MAX });
}

function u64Words(value, path) {
  const size = assertIntegerInRange(value, path, 'value');
  return [size >>> 0, Math.floor(size / (UINT32_MAX + 1))];
}

// The presence word distinguishes an omitted size from an explicit zero.
function sizeWords(size, path) {
  return size === undefined ? [0, 0, 0] : [1, ...u64Words(size, path)];
}

function checkDictionary(descriptor, path, fields) {
  if (descriptor === null || typeof descriptor !== 'object') {
    failValidation(path, 'expected a plain descriptor');
  }
  const prototype = Object.getPrototypeOf(descriptor);
  if (prototype !== Object.prototype && prototype !== null) {
    failValidation(path, 'expected a plain descriptor');
  }
  if (Object.keys(descriptor).some(key => !fields.includes(key))) {
    failUnsupported(path, `only ${fields.join(', ')} supported in this descriptor`);
  }
  return descriptor;
}

function labelWords(descriptor, path, fields = ['label']) {
  if (descriptor === undefined) return [0];
  const { label = '' } = checkDictionary(descriptor, path, fields);
  if (typeof label !== 'string' || label.length > MAX_LABEL_BYTES) {
    failValidation(path, `expected a UTF-8 label of at most ${MAX_LABEL_BYTES} bytes`);
  }
  const bytes = TEXT_ENCODER.encode(label);
  if (bytes.length > MAX_LABEL_BYTES) {
    failValidation(path, `expected a UTF-8 label of at most ${MAX_LABEL_BYTES} bytes`);
  }
  const words = [bytes.length];
  for (let index = 0; index < bytes.length; index += WORD_BYTES) {
    words.push(bytes[index] | (bytes[index + 1] << 8) | (bytes[index + 2] << 16)
      | (bytes[index + 3] << 24));
  }
  return words;
}

function argCount(args, path, min, max = min) {
  if (!Array.isArray(args) || args.length < min || args.length > max) {
    failValidation(path, `expected ${min === max ? min : `${min} to ${max}`} arguments`);
  }
}

function resourceWord(idForResource, resource, kind, path) {
  if (resource === null || typeof resource !== 'object') {
    failValidation(path, `expected a device-owned ${kind}`);
  }
  // The compiled bridge must verify device, type, and liveness again when it
  // resolves the ID. IDs are never recycled during the device's lifetime.
  return u32(idForResource(resource, kind), path, 1);
}

function bindGroupWords(args, resourceId, path) {
  const [slot, group, offsets = []] = args;
  if (!Array.isArray(offsets) || offsets.length > MAX_DYNAMIC_OFFSETS) {
    failValidation(path, `expected at most ${MAX_DYNAMIC_OFFSETS} dynamic offsets`);
  }
  const id = group == null ? 0 : resourceWord(resourceId, group, 'GPUBindGroup', path);
  return [u32(slot, path), id, offsets.length, ...Array.from(offsets, value => u32(value, path))];
}

function optionalU32(value, path) {
  return value === undefined ? UINT32_MAX
    : assertIntegerInRange(value, path, 'value', { min: 0, max: UINT32_MAX - 1 });
}

function timestampWords(writes, resourceId, where) {
  const { querySet, beginningOfPassWriteIndex, endOfPassWriteIndex } = checkDictionary(
    writes, where, ['querySet', 'beginningOfPassWriteIndex', 'endOfPassWriteIndex'],
  );
  const begin = optionalU32(beginningOfPassWriteIndex, `${where}.beginningOfPassWriteIndex`);
  const end = optionalU32(endOfPassWriteIndex, `${where}.endOfPassWriteIndex`);
  if (begin === UINT32_MAX && end === UINT32_MAX) {
    failValidation(where, 'expected at least one timestamp index');
  }
  return [resourceWord(resourceId, querySet, 'GPUQuerySet', where), begin, end];
}

function computePassWords(descriptor, version, resourceId, path) {
  if (version === COMMAND_BATCH_VERSION) return labelWords(descriptor, path);
  const words = labelWords(descriptor, path, ['label', 'timestampWrites']);
  const writes = descriptor?.timestampWrites;
  if (writes === undefined) return words;
  return [...words, ...timestampWords(writes, resourceId, `${path}.timestampWrites`)];
}

function imageBufferWords(copy, resourceId, path) {
  const { buffer, offset = 0, bytesPerRow, rowsPerImage } = checkDictionary(copy, path,
    ['buffer', 'offset', 'bytesPerRow', 'rowsPerImage']);
  return [resourceWord(resourceId, buffer, 'GPUBuffer', path), ...u64Words(offset, `${path}.offset`),
    optionalU32(bytesPerRow, `${path}.bytesPerRow`), optionalU32(rowsPerImage, `${path}.rowsPerImage`)];
}

function imageTextureWords(copy, resourceId, path) {
  const { texture, mipLevel = 0, origin, aspect = 'all' } = checkDictionary(copy, path,
    ['texture', 'mipLevel', 'origin', 'aspect']);
  const xyz = normalizeOrigin3D(origin, path, 'origin');
  if (!Object.hasOwn(TEXTURE_ASPECTS, aspect)) failValidation(path, 'expected a texture aspect');
  return [resourceWord(resourceId, texture, 'GPUTexture', path), u32(mipLevel, `${path}.mipLevel`),
    u32(xyz.x, `${path}.origin.x`), u32(xyz.y, `${path}.origin.y`),
    u32(xyz.z, `${path}.origin.z`), TEXTURE_ASPECTS[aspect]];
}

function imageCopyWords(method, args, resourceId, path) {
  argCount(args, path, 3);
  const source = method === 'copyBufferToTexture' ? imageBufferWords : imageTextureWords;
  const destination = method === 'copyTextureToBuffer' ? imageBufferWords : imageTextureWords;
  const extent = normalizeExtent3D(args[2], path, 'copySize');
  return [
    ...source(args[0], resourceId, `${path}.source`),
    ...destination(args[1], resourceId, `${path}.destination`),
    u32(extent.width, `${path}.copySize.width`), u32(extent.height, `${path}.copySize.height`),
    u32(extent.depthOrArrayLayers, `${path}.copySize.depthOrArrayLayers`),
  ];
}

/** Encode a complete recording without submitting it or mutating its arguments. */
function encodeCommandBatch(recording, resourceId, { version = COMMAND_BATCH_VERSION } = {}) {
  const path = 'FawnCommandBatch';
  if (!supportsCommandBatchVersion(version)) failUnsupported(path, 'unsupported command batch version');
  if (recording?.kind !== 'command') {
    failUnsupported(path, 'only command encoder recordings are supported');
  }
  const { commands, encoderDescriptor, finishDescriptor } = recording;
  if (!Array.isArray(commands) || commands.length > MAX_COMMANDS) {
    failValidation(path, `expected at most ${MAX_COMMANDS} command records`);
  }
  if (typeof resourceId !== 'function') failValidation(path, 'expected device resource lookup');
  const words = [COMMAND_BATCH_MAGIC, version, 0, commands.length,
    ...labelWords(encoderDescriptor, `${path}.encoderDescriptor`),
    ...labelWords(finishDescriptor, `${path}.finishDescriptor`)];
  const passes = new Set();
  let activePass = ROOT_ENCODER;
  let renderPass = false;
  let rootDebugDepth = 0;
  let passDebugDepth = 0;
  const renderHelpers = {
    argCount, checkDictionary, labelWords, sizeWords, u32, u64Words,
    resourceWord: (resource, kind, path) => resourceWord(resourceId, resource, kind, path),
    bindGroupWords: (args, path) => bindGroupWords(args, resourceId, path),
    timestampWords: (writes, path) => timestampWords(writes, resourceId, path),
  };
  for (const [index, command] of commands.entries()) {
    const where = `${path}.commands[${index}]`;
    const { method, target, args, result } = command ?? {};
    const isRender = method === 'beginRenderPass' || renderPass;
    const isDebug = typeof method === 'string' && Object.hasOwn(DEBUG_COMMANDS, method);
    const family = isDebug ? DEBUG_COMMANDS : isRender ? RENDER_COMMANDS : COMMANDS;
    if (typeof method !== 'string' || !Object.hasOwn(family, method)
      || (version === COMMAND_BATCH_VERSION && (isRender || family[method] > COMMANDS.clearBuffer))) {
      failUnsupported(where, `command family is unavailable in command batch v${version}`);
    }
    const begin = method === 'beginComputePass' || method === 'beginRenderPass';
    if (target !== activePass || (!isDebug && (target === ROOT_ENCODER) !== ROOT_COMMANDS.has(method))) {
      failValidation(where, 'command target must match the open encoder or pass');
    }
    if (!begin && result !== undefined) {
      failValidation(where, 'only begin pass commands may return a pass ID');
    }
    if (begin) {
      assertIntegerInRange(result, where, 'pass ID', { min: 1, max: MAX_COMMANDS });
      if (passes.has(result)) failValidation(where, 'pass ID was already used');
      passes.add(result);
      activePass = result;
      renderPass = isRender;
    }
    let payload;
    if (isDebug) {
      const root = target === ROOT_ENCODER;
      let depth = root ? rootDebugDepth : passDebugDepth;
      if (method === 'popDebugGroup') {
        argCount(args, where, 0);
        if (depth === 0) failValidation(where, 'debug group is not open in this scope');
        depth -= 1;
        payload = [];
      } else {
        argCount(args, where, 1);
        if (typeof args[0] !== 'string') failValidation(where, 'expected a debug label string');
        payload = labelWords({ label: args[0] }, where);
        if (method === 'pushDebugGroup') depth += 1;
      }
      if (root) rootDebugDepth = depth;
      else passDebugDepth = depth;
    } else if (isRender) {
      payload = encodeRenderCommand(method, args, where, renderHelpers);
    } else switch (method) {
      case 'beginComputePass':
        argCount(args, where, 0, 1);
        payload = computePassWords(args[0], version, resourceId, where);
        break;
      case 'end':
        argCount(args, where, 0);
        payload = [];
        break;
      case 'setPipeline':
        argCount(args, where, 1);
        payload = [resourceWord(resourceId, args[0], 'GPUComputePipeline', where)];
        break;
      case 'setBindGroup':
        argCount(args, where, 2, 3);
        payload = bindGroupWords(args, resourceId, where);
        break;
      case 'dispatchWorkgroups': {
        argCount(args, where, 1, 3);
        const [x, y = 1, z = 1] = args;
        payload = [u32(x, where), u32(y, where), u32(z, where)];
        break;
      }
      case 'dispatchWorkgroupsIndirect': {
        argCount(args, where, 1, 2);
        const [buffer, offset = 0] = args;
        payload = [resourceWord(resourceId, buffer, 'GPUBuffer', where), ...u64Words(offset, where)];
        break;
      }
      case 'copyBufferToBuffer': {
        argCount(args, where, 2, 5);
        const [source, sourceOffset, destination, destinationOffset, size] =
          args.length <= 3 ? [args[0], 0, args[1], 0, args[2]] : args;
        payload = [resourceWord(resourceId, source, 'GPUBuffer', where),
          ...u64Words(sourceOffset, where), resourceWord(resourceId, destination, 'GPUBuffer', where),
          ...u64Words(destinationOffset, where), ...sizeWords(size, where)];
        break;
      }
      case 'clearBuffer': {
        argCount(args, where, 1, 3);
        const [buffer, offset = 0, size] = args;
        payload = [resourceWord(resourceId, buffer, 'GPUBuffer', where),
          ...u64Words(offset, where), ...sizeWords(size, where)];
        break;
      }
      case 'copyBufferToTexture':
      case 'copyTextureToBuffer':
      case 'copyTextureToTexture':
        payload = imageCopyWords(method, args, resourceId, where);
        break;
      case 'writeTimestamp': {
        argCount(args, where, 2);
        const [set, queryIndex] = args;
        payload = [resourceWord(resourceId, set, 'GPUQuerySet', where),
          u32(queryIndex, `${where}.queryIndex`)];
        break;
      }
      case 'resolveQuerySet': {
        argCount(args, where, 5);
        const [set, first, count, destination, offset] = args;
        payload = [resourceWord(resourceId, set, 'GPUQuerySet', where),
          u32(first, `${where}.firstQuery`), u32(count, `${where}.queryCount`),
          resourceWord(resourceId, destination, 'GPUBuffer', where),
          ...u64Words(offset, `${where}.destinationOffset`)];
        break;
      }
    }
    if ((words.length + 2 + payload.length) * WORD_BYTES > MAX_BATCH_BYTES) {
      failUnsupported(path, `command batch exceeds ${MAX_BATCH_BYTES} bytes`);
    }
    words.push(family[method], payload.length, ...payload);
    if (method === 'end') {
      if (passDebugDepth !== 0) failValidation(where, 'pass ended with an open debug group');
      activePass = ROOT_ENCODER;
      renderPass = false;
    }
  }
  if (activePass !== ROOT_ENCODER) failValidation(path, 'recording ended with an open pass');
  if (rootDebugDepth !== 0) failValidation(path, 'encoder finished with an open debug group');
  words[2] = words.length * WORD_BYTES;
  const result = new Uint8Array(words[2]);
  const view = new DataView(result.buffer);
  words.forEach((word, index) => view.setUint32(index * WORD_BYTES, word, true));
  return result;
}

export {
  COMMAND_BATCH_VERSION, COMMAND_BATCH_VERSION_EXTENDED,
  encodeCommandBatch, supportsCommandBatchVersion,
};
