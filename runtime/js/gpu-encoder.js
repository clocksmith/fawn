// GPUCommandEncoder and GPUCommandBuffer.
import { COMMAND } from './driver-contract.js';
import { requireBuffer } from './gpu-buffer.js';
import { beginComputePass, convertComputePassDescriptor, wrapComputePass } from './gpu-compute-pass.js';
import { GPUBufferUsage } from './gpu-constants.js';
import { convertBufferSide, convertTextureSide, prepareBufferTextureCopy, prepareTextureCopy } from './gpu-copy.js';
import { requireUsable } from './gpu-core.js';
import { failValidation } from './gpu-errors.js';
import { CONSTRUCT, GPUObjectBase, KIND, defineInterface, requireState, stateOf } from './gpu-object.js';
import { PassState } from './gpu-pass.js';
import { Recorder, STATUS, canRecord, insertDebugMarker, popDebugGroup, pushDebugGroup } from './gpu-recorder.js';
import { RenderPassState, beginRenderPass, convertRenderPassDescriptor, wrapRenderPass } from './gpu-render-pass.js';
import { requireArguments, toDictionary, toExtent3D, toLabel, toU32, toU64 } from './webidl.js';

const { COPY_SRC, COPY_DST, QUERY_RESOLVE } = GPUBufferUsage;
const COPY_ALIGNMENT = 4;
const RESOLVE_ALIGNMENT = 256;
const QUERY_BYTES = 8;
const SHORT_COPY_ARGUMENTS = 3;

const encoderOf = encoder => stateOf(encoder, KIND.COMMAND_ENCODER);

class GPUCommandBuffer extends GPUObjectBase {}
defineInterface(GPUCommandBuffer);

class GPUCommandEncoder extends GPUObjectBase {
  beginComputePass(descriptor) {
    const state = encoderOf(this);
    const converted = convertComputePassDescriptor(descriptor);
    const pass = new PassState(KIND.COMPUTE_PASS, state.device, state, converted.label);
    beginPass(state, pass, 'beginComputePass', beginComputePass, converted);
    return wrapComputePass(pass);
  }

  beginRenderPass(descriptor) {
    const state = encoderOf(this);
    requireArguments(arguments.length, 1, 'beginRenderPass');
    const converted = convertRenderPassDescriptor(descriptor);
    const pass = new RenderPassState(state.device, state, converted.label);
    beginPass(state, pass, 'beginRenderPass', beginRenderPass, converted);
    return wrapRenderPass(pass);
  }

  copyBufferToBuffer(source, second, third, fourth, fifth) {
    const state = encoderOf(this);
    requireArguments(arguments.length, 2, 'copyBufferToBuffer');
    // Two or three arguments select the overload without offsets.
    const isShort = arguments.length <= SHORT_COPY_ARGUMENTS;
    const [sourceOffset, destination, destinationOffset, size] = isShort
      ? [0, second, 0, third]
      : [second, third, fourth, fifth];
    const from = requireState(source, KIND.BUFFER, 'source');
    const fromOffset = toU64(sourceOffset, 'sourceOffset');
    const to = requireState(destination, KIND.BUFFER, 'destination');
    const toOffset = toU64(destinationOffset, 'destinationOffset');
    encode(
      state,
      'copyBufferToBuffer',
      copyBufferToBuffer,
      from,
      fromOffset,
      to,
      toOffset,
      size === undefined ? undefined : toU64(size, 'size')
    );
  }

  copyBufferToTexture(source, destination, copySize) {
    const state = encoderOf(this);
    requireArguments(arguments.length, 3, 'copyBufferToTexture');
    encode(
      state,
      'copyBufferToTexture',
      copyBufferTexture,
      convertBufferSide(source, 'source'),
      convertTextureSide(destination, 'destination'),
      toExtent3D(copySize, 'copySize'),
      true
    );
  }

  copyTextureToBuffer(source, destination, copySize) {
    const state = encoderOf(this);
    requireArguments(arguments.length, 3, 'copyTextureToBuffer');
    const from = convertTextureSide(source, 'source');
    encode(
      state,
      'copyTextureToBuffer',
      copyBufferTexture,
      convertBufferSide(destination, 'destination'),
      from,
      toExtent3D(copySize, 'copySize'),
      false
    );
  }

  copyTextureToTexture(source, destination, copySize) {
    const state = encoderOf(this);
    requireArguments(arguments.length, 3, 'copyTextureToTexture');
    encode(
      state,
      'copyTextureToTexture',
      copyTextureToTexture,
      convertTextureSide(source, 'source'),
      convertTextureSide(destination, 'destination'),
      toExtent3D(copySize, 'copySize')
    );
  }

  clearBuffer(buffer, offset, size) {
    const state = encoderOf(this);
    requireArguments(arguments.length, 1, 'clearBuffer');
    encode(
      state,
      'clearBuffer',
      clearBuffer,
      requireState(buffer, KIND.BUFFER, 'buffer'),
      offset === undefined ? 0 : toU64(offset, 'offset'),
      size === undefined ? undefined : toU64(size, 'size')
    );
  }

  resolveQuerySet(querySet, firstQuery, queryCount, destination, destinationOffset) {
    const state = encoderOf(this);
    requireArguments(arguments.length, 5, 'resolveQuerySet');
    encode(
      state,
      'resolveQuerySet',
      resolveQuerySet,
      requireState(querySet, KIND.QUERY_SET, 'querySet'),
      toU32(firstQuery, 'firstQuery'),
      toU32(queryCount, 'queryCount'),
      requireState(destination, KIND.BUFFER, 'destination'),
      toU64(destinationOffset, 'destinationOffset')
    );
  }

  pushDebugGroup() { const state = encoderOf(this); pushDebugGroup(state, state, arguments); }
  popDebugGroup() { const state = encoderOf(this); popDebugGroup(state, state); }
  insertDebugMarker() { const state = encoderOf(this); insertDebugMarker(state, state, arguments); }

  finish(descriptor) {
    return new GPUCommandBuffer(CONSTRUCT, finish(encoderOf(this), toLabel(toDictionary(descriptor, 'descriptor'))));
  }
}
defineInterface(GPUCommandEncoder);

/** Run one encoder command. Its validation failures wait for finish(). */
function encode(state, name, action, ...args) {
  if (!canRecord(state, state, name)) return;
  try {
    action(state, ...args);
  } catch (error) {
    state.capture(error);
  }
}

/** Open a pass. One that cannot begin still exists, but records nothing and reports at end(). */
function beginPass(state, pass, name, begin, descriptor) {
  if (state.status !== STATUS.OPEN) {
    canRecord(state, state, name);
    pass.status = STATUS.ORPHAN;
    return;
  }
  state.status = STATUS.LOCKED;
  if (state.problem !== null) return;
  try {
    begin(pass, descriptor);
  } catch (error) {
    state.capture(error);
  }
}

// === Copies and queries ===

function copyBufferToBuffer(state, source, sourceOffset, destination, destinationOffset, requestedSize) {
  const { device: core, resources, commands } = state;
  requireBuffer(source, core, COPY_SRC, 'COPY_SRC', 'source');
  requireBuffer(destination, core, COPY_DST, 'COPY_DST', 'destination');
  const size = requestedSize ?? Math.max(0, source.size - sourceOffset);
  if (source === destination) failValidation('copyBufferToBuffer', 'the source and destination are the same buffer');
  if (size % COPY_ALIGNMENT !== 0) failValidation('size', 'must be a multiple of 4');
  if (sourceOffset % COPY_ALIGNMENT !== 0) failValidation('sourceOffset', 'must be a multiple of 4');
  if (destinationOffset % COPY_ALIGNMENT !== 0) failValidation('destinationOffset', 'must be a multiple of 4');
  if (sourceOffset + size > source.size) {
    failValidation('source', `${sourceOffset}+${size} is outside the buffer (${source.size} bytes)`);
  }
  if (destinationOffset + size > destination.size) {
    failValidation(
      'destination',
      `${destinationOffset}+${size} is outside the buffer (${destination.size} bytes)`
    );
  }
  resources.buffers.add(source).add(destination);
  if (size > 0) {
    commands.push(
      COMMAND.COPY_BUFFER_TO_BUFFER,
      source.native,
      sourceOffset,
      destination.native,
      destinationOffset,
      size
    );
  }
}

function copyBufferTexture(state, bufferSide, textureSide, size, isUpload) {
  const copy = prepareBufferTextureCopy(state.device, bufferSide, textureSide, size, isUpload);
  state.resources.buffers.add(bufferSide.buffer);
  state.resources.textures.add(textureSide.texture);
  if (copy !== null) {
    state.commands.push(isUpload ? COMMAND.COPY_BUFFER_TO_TEXTURE : COMMAND.COPY_TEXTURE_TO_BUFFER, copy);
  }
}

function copyTextureToTexture(state, source, destination, size) {
  const copy = prepareTextureCopy(state.device, source, destination, size);
  state.resources.textures.add(source.texture).add(destination.texture);
  if (copy !== null) state.commands.push(COMMAND.COPY_TEXTURE_TO_TEXTURE, copy);
}

function clearBuffer(state, buffer, offset, requestedSize) {
  requireBuffer(buffer, state.device, COPY_DST, 'COPY_DST', 'buffer');
  const size = requestedSize ?? Math.max(0, buffer.size - offset);
  if (offset % COPY_ALIGNMENT !== 0) failValidation('offset', 'must be a multiple of 4');
  if (size % COPY_ALIGNMENT !== 0) failValidation('size', 'must be a multiple of 4');
  if (offset + size > buffer.size) {
    failValidation('buffer', `${offset}+${size} is outside the buffer (${buffer.size} bytes)`);
  }
  state.resources.buffers.add(buffer);
  if (size > 0) state.commands.push(COMMAND.CLEAR_BUFFER, buffer.native, offset, size);
}

function resolveQuerySet(state, querySet, firstQuery, queryCount, destination, destinationOffset) {
  const { device: core, resources, commands } = state;
  requireUsable(querySet, core, 'querySet');
  requireBuffer(destination, core, QUERY_RESOLVE, 'QUERY_RESOLVE', 'destination');
  if (firstQuery >= querySet.count || firstQuery + queryCount > querySet.count) {
    failValidation('querySet', `queries ${firstQuery}+${queryCount} are outside the set (${querySet.count})`);
  }
  if (destinationOffset % RESOLVE_ALIGNMENT !== 0) {
    failValidation('destinationOffset', `must be a multiple of ${RESOLVE_ALIGNMENT}`);
  }
  if (destinationOffset + queryCount * QUERY_BYTES > destination.size) {
    failValidation('destination', 'is too small for the results');
  }
  resources.querySets.add(querySet);
  resources.buffers.add(destination);
  if (queryCount === 0) return;
  commands.push(
    COMMAND.RESOLVE_QUERY_SET,
    querySet.native,
    firstQuery,
    queryCount,
    destination.native,
    destinationOffset
  );
  const needsConversion = querySet.type === 'timestamp' && core.driver.traits.timestampPeriod !== 1;
  // A destroyed destination cannot be submitted, and cannot be bound either.
  if (needsConversion && !destination.destroyed) { core.internal.convertTimestamps(
    state, commands, destination, destinationOffset, queryCount,
  ); }
}

// === Creation and finish ===

function createCommandEncoder(core, rawDescriptor) {
  const label = toLabel(toDictionary(rawDescriptor, 'descriptor'));
  return new GPUCommandEncoder(CONSTRUCT, new Recorder(KIND.COMMAND_ENCODER, core, label));
}

function finish(state, label) {
  const { device: core } = state;
  const buffer = {
    kind: KIND.COMMAND_BUFFER,
    label,
    device: core,
    valid: false,
    isConsumed: false,
    commands: null,
    items: state.items,
    resources: null,
    pages: null,
  };
  if (state.status === STATUS.ENDED) {
    core.report('validation', 'finish: the encoder has already finished');
    return buffer;
  }
  if (state.status === STATUS.LOCKED) state.fail('finish: a pass is still open');
  if (state.debugDepth !== 0) state.fail(`finish: ${state.debugDepth} debug groups are still open`);
  state.status = STATUS.ENDED;
  if (state.problem !== null) {
    core.report('validation', state.problem);
    state.pages?.release();
  } else if (uploadPages(core, state.pages)) {
    Object.assign(buffer, { valid: true, commands: state.commands, resources: state.resources, pages: state.pages });
  }
  // The command buffer owns the recording now. An app may keep the encoder object around.
  state.commands = null;
  state.resources = null;
  state.pages = null;
  return buffer;
}

function uploadPages(core, pages) {
  if (pages === null || core.isLost) return true;
  try {
    pages.upload();
    return true;
  } catch (error) {
    core.capture(error);
    return false;
  }
}

export { GPUCommandBuffer, GPUCommandEncoder, createCommandEncoder };
