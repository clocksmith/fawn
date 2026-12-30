// GPUQueue: submission checks, writes, and completion.
import { DRIVER_ERROR } from './driver-contract.js';
import { bufferSubmitProblem } from './gpu-buffer.js';
import { GPUBufferUsage } from './gpu-constants.js';
import { convertDataLayout, convertTextureSide, prepareTextureWrite } from './gpu-copy.js';
import { describe } from './gpu-core.js';
import { domException, operationError } from './gpu-errors.js';
import { CONSTRUCT, GPUObjectBase, KIND, defineInterface, requireState, stateOf } from './gpu-object.js';
import { requireArguments, toBytes, toDictionary, toExtent3D, toSequence, toU64 } from './webidl.js';

const { COPY_DST } = GPUBufferUsage;
const WRITE_ALIGNMENT = 4;
// Interfaces whose instances copyExternalImageToTexture accepts. Hosts without a DOM have none of them.
const IMAGE_SOURCES = Object.freeze([
  'ImageBitmap', 'ImageData', 'HTMLImageElement', 'HTMLVideoElement', 'VideoFrame', 'HTMLCanvasElement',
  'OffscreenCanvas',
]);

const queueOf = queue => stateOf(queue, KIND.QUEUE);
const toCommandBuffer = (item, path) => requireState(item, KIND.COMMAND_BUFFER, path);

class GPUQueue extends GPUObjectBase {
  submit(commandBuffers) {
    const { device: core } = queueOf(this);
    requireArguments(arguments.length, 1, 'submit');
    const buffers = toSequence(commandBuffers, 'commandBuffers', toCommandBuffer);
    submit(core, buffers);
    for (let i = 0; i < buffers.length; i++) consume(buffers[i]);
  }

  onSubmittedWorkDone() {
    try {
      const { device: core } = queueOf(this);
      return core.isLost ? Promise.resolve() : workDone(core);
    } catch (error) {
      return Promise.reject(error);
    }
  }

  writeBuffer(buffer, bufferOffset, data, dataOffset, size) {
    const { device: core } = queueOf(this);
    requireArguments(arguments.length, 3, 'writeBuffer');
    const target = requireState(buffer, KIND.BUFFER, 'buffer');
    const offset = toU64(bufferOffset, 'bufferOffset');
    const bytes = sourceBytes(data, dataOffset, size);
    if (core.isLost) return;
    const problem = writeProblem(core, target, offset, bytes.byteLength);
    if (problem !== null) {
      core.report('validation', `writeBuffer: ${problem}`);
      return;
    }
    if (bytes.byteLength === 0) return;
    try {
      core.driver.writeBuffer(target.native, offset, bytes);
    } catch (error) {
      core.capture(error);
    }
  }

  writeTexture(destination, data, dataLayout, size) {
    const { device: core } = queueOf(this);
    requireArguments(arguments.length, 4, 'writeTexture');
    const target = convertTextureSide(destination, 'destination');
    const bytes = unshared(toBytes(data, 'data'));
    const layout = convertDataLayout(toDictionary(dataLayout, 'dataLayout'), 'dataLayout');
    const extent = toExtent3D(size, 'size');
    if (core.isLost) return;
    try {
      const write = prepareTextureWrite(core, target, layout, bytes.byteLength, extent);
      if (write !== null) core.driver.writeTexture(write.destination, bytes, write.layout);
    } catch (error) {
      core.capture(error);
    }
  }

  copyExternalImageToTexture(source, destination, copySize) {
    queueOf(this);
    requireArguments(arguments.length, 3, 'copyExternalImageToTexture');
    const image = toDictionary(source, 'source').source;
    toDictionary(destination, 'destination');
    toExtent3D(copySize, 'copySize');
    const isImage = IMAGE_SOURCES.some(
      name => typeof globalThis[name] === 'function' && image instanceof globalThis[name]
    );
    if (!isImage) throw new TypeError('source.source: expected an image, video or canvas object of this host');
    throw domException('copyExternalImageToTexture is not supported on this host', 'NotSupportedError');
  }
}
defineInterface(GPUQueue);

// === Writes ===

/** Driver byte arguments are never views of shared memory, which another thread could change during the copy. */
function unshared(bytes) {
  return bytes.buffer instanceof ArrayBuffer ? bytes : bytes.slice();
}

/** The bytes writeBuffer sends. Offsets and sizes count elements of a typed array, bytes of anything else. */
function sourceBytes(data, dataOffset, size) {
  const unit = ArrayBuffer.isView(data) && !(data instanceof DataView) ? data.BYTES_PER_ELEMENT : 1;
  if (
    dataOffset === undefined &&
    size === undefined &&
    data instanceof Uint8Array &&
    data.byteLength % WRITE_ALIGNMENT === 0
  ) {
    return unshared(data);
  }
  const all = toBytes(data, 'data');
  const start = dataOffset === undefined ? 0 : toU64(dataOffset, 'dataOffset') * unit;
  const length = size === undefined ? all.byteLength - start : toU64(size, 'size') * unit;
  if (length < 0 || start + length > all.byteLength) {
    throw operationError('writeBuffer: the source range is outside the data');
  }
  if (length % WRITE_ALIGNMENT !== 0) throw operationError('writeBuffer: the number of bytes must be a multiple of 4');
  return unshared(start === 0 && length === all.byteLength ? all : all.subarray(start, start + length));
}

/** Also resolves when the device is lost, which `core` does at once and in order: no more work will run. */
function workDone(core) {
  return new Promise((resolve, reject) => {
    const settle = action => value => {
      core.pendingWaits.delete(resolve);
      action(value);
    };
    core.pendingWaits.add(resolve);
    core.driver.onSubmittedWorkDone().then(settle(resolve), settle(error => {
      if (error?.code === DRIVER_ERROR.DEVICE_LOST) core.lose('unknown', error.message);
      if (core.isLost) resolve();
      else reject(error);
    }));
  });
}

function writeProblem(core, buffer, offset, length) {
  if (buffer.device !== core) return 'the buffer belongs to another device';
  if (!buffer.valid) return `${describe(buffer, 'the buffer')} is invalid`;
  if ((buffer.usage & COPY_DST) === 0) return `${describe(buffer, 'the buffer')} needs the COPY_DST usage`;
  const problem = bufferSubmitProblem(buffer);
  if (problem !== null) return `${describe(buffer, 'the buffer')} ${problem}`;
  if (offset % WRITE_ALIGNMENT !== 0) return 'bufferOffset must be a multiple of 4';
  return offset + length > buffer.size ? `${offset}+${length} is outside the buffer (${buffer.size} bytes)` : null;
}

// === Submission ===

/** Why a bind group cannot be used now, or null. A passed check holds until some resource changes state. */
function bindGroupProblem(core, group) {
  if (group.submitEpoch === core.resourceEpoch) return null;
  if (!group.valid) return `${describe(group, 'bind group')} was released`;
  const { buffers, views } = group;
  for (let i = 0; i < buffers.length; i++) {
    const problem = bufferSubmitProblem(buffers[i].buffer);
    if (problem !== null) {
      return `${describe(buffers[i].buffer, 'buffer')} in ${describe(group, 'bind group')} ${problem}`;
    }
  }
  for (let i = 0; i < views.length; i++) {
    const { texture } = views[i].view;
    if (texture.destroyed) return `${describe(texture, 'texture')} in ${describe(group, 'bind group')} is destroyed`;
  }
  group.submitEpoch = core.resourceEpoch;
  return null;
}

function resourceProblem(core, { buffers, textures, querySets, bindGroups }) {
  for (const buffer of buffers) {
    const problem = bufferSubmitProblem(buffer);
    if (problem !== null) return `${describe(buffer, 'buffer')} ${problem}`;
  }
  for (const texture of textures) if (texture.destroyed) return `${describe(texture, 'texture')} is destroyed`;
  for (const querySet of querySets) if (querySet.destroyed) return `${describe(querySet, 'query set')} is destroyed`;
  for (const group of bindGroups) {
    const problem = bindGroupProblem(core, group);
    if (problem !== null) return problem;
  }
  return null;
}

function submitProblem(core, buffers) {
  for (let i = 0; i < buffers.length; i++) {
    const buffer = buffers[i];
    const name = describe(buffer, `commandBuffers[${i}]`);
    if (buffer.device !== core) return `${name} belongs to another device`;
    if (buffer.isConsumed) return `${name} was already submitted`;
    if (!buffer.valid) return `${name} is invalid`;
    if (buffers.indexOf(buffer) !== i) return `${name} appears twice`;
    const problem = resourceProblem(core, buffer.resources);
    if (problem !== null) return `${name}: ${problem}`;
  }
  return null;
}

/**
 * Check and submit. True when the driver took the work. `isPromised` when the caller passes that on: a driver behind a fence
 * may then no longer refuse the work.
 */
function submit(core, buffers, isPromised = false) {
  if (core.isLost) return false;
  const problem = submitProblem(core, buffers);
  if (problem !== null) {
    core.report('validation', `submit: ${problem}`);
    return false;
  }
  try {
    core.driver.submit(buffers, isPromised);
    return true;
  } catch (error) {
    core.capture(error);
    return false;
  }
}

/** A submitted command buffer is spent, also when the submission failed. Drop what it kept alive. */
function consume(buffer) {
  buffer.isConsumed = true;
  buffer.commands = null;
  buffer.resources = null;
  buffer.pages?.release(); // later writes to these pages are ordered after this submission
  buffer.pages = null;
}

const createQueue = (core, label) => new GPUQueue(CONSTRUCT, { kind: KIND.QUEUE, label, device: core });

// === Doe extensions ===

/** Whether a finished command buffer can be submitted, as far as its own state goes. */
function isValidCommandBuffer(commandBuffer) {
  const state = toCommandBuffer(commandBuffer, 'commandBuffer');
  return state.valid && !state.isConsumed;
}

/**
 * Submit command buffers without consuming them, so that a recording can run again. All submit checks apply
 * each time.
 */
function submitRecorded(queue, commandBuffers) {
  const { device: core } = requireState(queue, KIND.QUEUE, 'queue');
  return submit(core, toSequence(commandBuffers, 'commandBuffers', toCommandBuffer), true);
}

/** Whether this device's driver can compile commands once and run them many times. */
const canRecordCommands = queue =>
  typeof requireState(queue, KIND.QUEUE, 'queue').device.driver.recordCommands === 'function';

/** Commands the driver has compiled. All submit checks apply at each run. */
class CommandRecording {
  #core;
  #state; // what the commands use: `{ resources, pages }` of each command buffer
  #native;

  constructor(core, state, native) {
    this.#core = core;
    this.#state = state;
    this.#native = native;
    core.releaseWhenUnused(state, 'releaseRecording', native);
  }

  /** Run the commands again. True when the driver took the work, otherwise the reason went to the error scopes. */
  submit() {
    const core = this.#core;
    if (core.isLost) return false;
    if (this.#state === null) throw operationError('The recording was released');
    for (const { resources } of this.#state.parts) {
      const problem = resourceProblem(core, resources);
      if (problem === null) continue;
      core.report('validation', `submit: ${problem}`);
      return false;
    }
    try {
      core.driver.submitRecording(this.#native);
      return true;
    } catch (error) {
      core.capture(error);
      return false;
    }
  }

  release() {
    if (this.#state === null) return;
    this.#core.releaseNow(this.#state, 'releaseRecording', this.#native);
    for (const { pages } of this.#state.parts) pages?.release();
    this.#state = null;
  }
}

/** Compile command buffers for repeated runs, which spends them. Null when they are refused; see the error scopes. */
function recordCommands(queue, commandBuffers) {
  const { device: core } = requireState(queue, KIND.QUEUE, 'queue');
  if (!canRecordCommands(queue)) {
    throw domException(`The ${core.driver.name} driver cannot record commands`, 'NotSupportedError');
  }
  const buffers = toSequence(commandBuffers, 'commandBuffers', toCommandBuffer);
  if (core.isLost) return null;
  const problem = submitProblem(core, buffers);
  if (problem !== null) {
    core.report('validation', `recordCommands: ${problem}`);
    return null;
  }
  try {
    const native = core.driver.recordCommands(buffers);
    const parts = buffers.map(({ resources, pages }) => ({ resources, pages }));
    for (const buffer of buffers) {
      buffer.pages = null; // they belong to the recording now
      consume(buffer);
    }
    return new CommandRecording(core, { parts }, native);
  } catch (error) {
    core.capture(error);
    return null;
  }
}

export { GPUQueue, canRecordCommands, createQueue, isValidCommandBuffer, recordCommands, submitRecorded };
