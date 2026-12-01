// Versioned Fawn transport for a sealed compute-and-buffer-copy recording.
import {
  UINT32_MAX, assertIntegerInRange, failUnsupported, failValidation,
} from './resource-lifecycle.js';

const COMMAND_BATCH_VERSION = 1;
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
});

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

function labelWords(descriptor, path) {
  if (descriptor === undefined) return [0];
  if (descriptor === null || typeof descriptor !== 'object') {
    failValidation(path, 'expected a plain descriptor');
  }
  const prototype = Object.getPrototypeOf(descriptor);
  if (prototype !== Object.prototype && prototype !== null) {
    failValidation(path, 'expected a plain descriptor');
  }
  if (Object.keys(descriptor).some(key => key !== 'label')) {
    failUnsupported(path, 'only label is supported by command batch v1');
  }
  const { label = '' } = descriptor;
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

/** Encode a complete recording without submitting it or mutating its arguments. */
function encodeCommandBatch(recording, resourceId) {
  const path = 'FawnCommandBatch';
  if (recording?.kind !== 'command') {
    failUnsupported(path, 'only command encoder recordings are supported by command batch v1');
  }
  const { commands, encoderDescriptor, finishDescriptor } = recording;
  if (!Array.isArray(commands) || commands.length > MAX_COMMANDS) {
    failValidation(path, `expected at most ${MAX_COMMANDS} command records`);
  }
  if (typeof resourceId !== 'function') failValidation(path, 'expected device resource lookup');
  const words = [COMMAND_BATCH_MAGIC, COMMAND_BATCH_VERSION, 0, commands.length,
    ...labelWords(encoderDescriptor, `${path}.encoderDescriptor`),
    ...labelWords(finishDescriptor, `${path}.finishDescriptor`)];
  const passes = new Set();
  let activePass = ROOT_ENCODER;
  for (const [index, command] of commands.entries()) {
    const where = `${path}.commands[${index}]`;
    const { method, target, args, result } = command ?? {};
    if (typeof method !== 'string' || !Object.hasOwn(COMMANDS, method)) {
      failUnsupported(where, 'command family is unavailable in command batch v1');
    }
    const rootCommand = method === 'beginComputePass' || method === 'copyBufferToBuffer'
      || method === 'clearBuffer';
    if (target !== activePass || (target === ROOT_ENCODER) !== rootCommand) {
      failValidation(where, 'command target must match the open encoder or pass');
    }
    if (method !== 'beginComputePass' && result !== undefined) {
      failValidation(where, 'only beginComputePass may return a pass ID');
    }
    let payload;
    switch (method) {
      case 'beginComputePass':
        argCount(args, where, 0, 1);
        assertIntegerInRange(result, where, 'pass ID', { min: 1, max: MAX_COMMANDS });
        if (passes.has(result)) failValidation(where, 'pass ID was already used');
        passes.add(result);
        activePass = result;
        payload = labelWords(args[0], where);
        break;
      case 'end':
        argCount(args, where, 0);
        activePass = ROOT_ENCODER;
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
    }
    if ((words.length + 2 + payload.length) * WORD_BYTES > MAX_BATCH_BYTES) {
      failUnsupported(path, `command batch exceeds ${MAX_BATCH_BYTES} bytes`);
    }
    words.push(COMMANDS[method], payload.length, ...payload);
  }
  if (activePass !== ROOT_ENCODER) failValidation(path, 'recording ended with an open pass');
  words[2] = words.length * WORD_BYTES;
  const result = new Uint8Array(words[2]);
  const view = new DataView(result.buffer);
  words.forEach((word, index) => view.setUint32(index * WORD_BYTES, word, true));
  return result;
}

export { COMMAND_BATCH_VERSION, encodeCommandBatch };
