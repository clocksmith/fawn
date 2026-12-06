// Device-owned buffer state and ordered submission to one native queue.
import { createComputeCommands } from './compute-command.js';
const MAP_READ = 0x0001;
const MAP_WRITE = 0x0002;
const COPY_SRC = 0x0004;
const COPY_DST = 0x0008;
const STORAGE = 0x0080;
const UNIFORM = 0x0040;
export const bindingUsage = binding => binding.bufferType === 'uniform' ? UNIFORM : STORAGE;
const ALIGNMENT = 4;
// All ten buffer usage flags are legal at allocation. Each command validates its own usage.
const SUPPORTED_USAGE = 0x03ff;
export const MAX_EXPERIMENT_BUFFER_BYTES = 64 * 1024 * 1024;
const CLEAR_CHUNK_BYTES = 64 * 1024;

function invalid(path, message) {
  const error = new Error(`${path}: ${message}`);
  error.code = 'DOE_JS_VALIDATION';
  throw error;
}

function sizeArgument(value, path) {
  if (!Number.isSafeInteger(value) || value < 0 || value % ALIGNMENT) {
    invalid(path, 'expected a nonnegative four-byte-aligned integer');
  }
  return value;
}

function createBufferCore(driver, onFailure) {
  const buffers = new WeakMap();
  const textures = new WeakMap();
  const views = new WeakMap();
  const live = new Set();
  const renderPipelines = new WeakMap();
  const resourceCollection = new FinalizationRegistry(item => {
    if (live.delete(item)) retire(item);
  });
  const recordings = new WeakMap();
  const compute = createComputeCommands(driver);
  const outstanding = new Set();
  let gpuIssued = Promise.resolve();
  let state = 'open';
  let failure;
  let closing;
  let clearSource;
  let emptyRenderLayout;

  function fail(error) {
    if (!failure) { failure = error; onFailure?.(error); }
    if (state === 'open') state = 'failed';
  }

  function retire(item) {
    if (!live.has(item) && !item.uses.size && !item.released) {
      item.released = true;
      native(() => (item.release ?? driver.release)(item.handle));
    }
  }

  // GPU commands follow queue issue order. Shared-memory host operations wait
  // only for users of their own buffers so a pending readback on one slot
  // does not stall submission for another slot.
  function schedule(items, action, hostAccess = false) {
    const dependencies = hostAccess ? [] : [gpuIssued];
    for (const item of items) {
      if (hostAccess) {
        for (const use of item.uses) dependencies.push(use);
      } else if (item.lastHost) {
        dependencies.push(item.lastHost);
      }
    }
    const started = Promise.all(dependencies).then(() => {
      if (failure) throw failure;
      return { result: action() };
    });
    if (!hostAccess) gpuIssued = started.then(() => {}, fail);
    const done = started.then(({ result }) => result).catch(error => {
      fail(error);
      throw error;
    }).finally(() => {
      let releaseError;
      for (const item of items) {
        item.uses.delete(done);
        if (item.lastHost === done) item.lastHost = undefined;
        try { retire(item); } catch (error) { releaseError ??= error; }
      }
      if (releaseError) throw releaseError;
    });
    for (const item of items) {
      item.uses.add(done);
      if (hostAccess) item.lastHost = done;
    }
    outstanding.add(done);
    done.then(() => outstanding.delete(done), () => outstanding.delete(done));
    return done;
  }

  async function drain(snapshot) {
    const results = await Promise.allSettled(snapshot);
    const rejected = results.find(result => result.status === 'rejected');
    if (rejected) throw rejected.reason;
  }

  function onSubmittedWorkDone() {
    assertOpen();
    return drain([...outstanding]);
  }

  function assertOpen() {
    if (state !== 'open') invalid('device', state);
  }

  // Destroyed resources can be recorded. Submission checks liveness before any native call.
  function get(handle, usage, offset, length, path, recording = false) {
    const item = buffers.get(handle);
    if (!item || (!recording && !live.has(item))) invalid(path, 'expected a live buffer on this device');
    if (!(item.usage & usage)) invalid(path, 'missing required usage');
    if (offset > item.size || length > item.size - offset) invalid(path, 'range exceeds buffer size');
    return item;
  }

  function native(action, allocation = false) {
    try {
      return action();
    } catch (error) {
      if (error.code !== 'DOE_JS_VALIDATION' && (!allocation || error.code !== 'DOE_JS_OUT_OF_MEMORY')) fail(error);
      throw error;
    }
  }

  function createBuffer(size, usage, mappedAtCreation = false) {
    assertOpen();
    if (!Number.isSafeInteger(size) || size < 0 || size > MAX_EXPERIMENT_BUFFER_BYTES) {
      invalid('createBuffer.size', 'outside experimental limits');
    }
    if (mappedAtCreation) sizeArgument(size, 'createBuffer.size');
    if (!Number.isSafeInteger(usage) || usage <= 0 || usage > SUPPORTED_USAGE
        || (usage & ~SUPPORTED_USAGE) || ((usage & MAP_READ) && (usage & ~(MAP_READ | COPY_DST)))
        || ((usage & MAP_WRITE) && (usage & ~(MAP_WRITE | COPY_SRC)))) {
      invalid('createBuffer.usage', 'unsupported buffer usage');
    }
    const capacity = Math.max(ALIGNMENT, Math.ceil(size / ALIGNMENT) * ALIGNMENT);
    const item = { handle: native(() => driver.allocate(capacity, usage), true), size, usage, uses: new Set(), mappedAtCreation };
    live.add(item);
    const handle = Object.freeze({ size, usage, destroy() {
      if (live.delete(item)) retire(item);
    } });
    buffers.set(handle, item);
    return handle;
  }

  function createTexture(descriptor) {
    assertOpen();
    const handle = native(() => driver.colorTransferBytes ? driver.createTexture(descriptor) :
      driver.createTexture(descriptor.width, descriptor.height, descriptor.usage), true);
    const item = { handle, uses: new Set(), release: driver.releaseTexture };
    const texture = Object.freeze({ destroy() { if (live.delete(item)) retire(item); } });
    textures.set(texture, item);
    live.add(item);
    return texture;
  }
  function textureItem(handle, recording = false) {
    const item = textures.get(handle);
    if (!item || (!recording && !live.has(item))) invalid('texture', 'expected a live texture on this device');
    return item;
  }
  function createView(handle, descriptor) {
    assertOpen();
    const texture = textureItem(handle);
    const view = Object.freeze({});
    views.set(view, {texture, native: driver.createView(texture.handle, descriptor)});
    return view;
  }
  function renderView(handle) {
    const view = views.get(handle);
    if (!view || !live.has(view.texture)) invalid('renderPass.view', 'expected a live color attachment on this device');
    return view;
  }
  function createSampler(descriptor, owner = {}) {
    assertOpen();
    const item = { handle: native(() => driver.createSampler(descriptor), true), uses: new Set(), release: driver.releaseSampler };
    live.add(item);
    resourceCollection.register(owner, item);
    return owner;
  }
  function textureResources(copy, recording = false) {
    return [textureItem(copy.texture, recording), get(copy.buffer, copy.upload ? COPY_SRC : COPY_DST, copy.offset, copy.span, 'textureCopy.buffer', recording)];
  }

  function writeBuffer(buffer, offset, bytes) {
    assertOpen();
    if (!(bytes instanceof Uint8Array) || bytes.buffer instanceof SharedArrayBuffer) {
      invalid('writeBuffer.data', 'expected a non-shared Uint8Array');
    }
    sizeArgument(offset, 'writeBuffer.offset');
    sizeArgument(bytes.byteLength, 'writeBuffer.data.byteLength');
    const dst = get(buffer, COPY_DST, offset, bytes.byteLength, 'writeBuffer.buffer');
    const snapshot = new Uint8Array(bytes);
    return schedule([dst], () => driver.write(dst.handle, offset, snapshot), true);
  }

  function createRenderPipeline(descriptor) {
    assertOpen();
    emptyRenderLayout ??= native(() => driver.createPipelineLayout([]), true);
    const handle = native(() => driver.createRenderPipeline({ ...descriptor, layout: emptyRenderLayout }), true);
    const token = Object.freeze({ slots: handle.slots, stripIndexFormat: handle.stripIndexFormat,
      colorFormat: descriptor.fragment.targets[0].format });
    const item = { handle, uses: new Set(), release: driver.releaseRenderPipeline };
    renderPipelines.set(token, item);
    live.add(item);
    resourceCollection.register(token, item);
    return token;
  }

  function createCommandEncoder() {
    assertOpen();
    const ops = [];
    let finished = false;
    function assertRecording() {
      assertOpen();
      if (finished) invalid('encoder', 'already finished');
    }
    return Object.freeze({
      clearBuffer(dst, dstOffset = 0, length = dst.size - dstOffset) {
        assertRecording();
        sizeArgument(dstOffset, 'clearBuffer.offset');
        sizeArgument(length, 'clearBuffer.size');
        get(dst, COPY_DST, dstOffset, length, 'clearBuffer.buffer', true);
        ops.push({ clear: true, dst, dstOffset, length });
      },
      copyBufferToBuffer(src, srcOffset, dst, dstOffset, length) {
        assertRecording();
        sizeArgument(srcOffset, 'copy.sourceOffset');
        sizeArgument(dstOffset, 'copy.destinationOffset');
        sizeArgument(length, 'copy.size');
        if (src === dst) invalid('copy', 'source and destination must be distinct');
        get(src, COPY_SRC, srcOffset, length, 'copy.source', true);
        get(dst, COPY_DST, dstOffset, length, 'copy.destination', true);
        ops.push({ src, srcOffset, dst, dstOffset, length });
      },
      renderPass(attachment) {
        assertRecording();
        if (!driver.supportsRenderPass) invalid('renderPass', 'unsupported by selected backend');
        renderView(attachment.view);
        ops.push({ renderPass: attachment });
      },
      copyTextureToTexture(source, destination, pitch) {
        assertRecording();
        textureItem(source.texture, true);
        textureItem(destination.texture, true);
        ops.push({ blit: { source, destination, pitch } });
      },
      textureCopy(copy) {
        assertRecording();
        textureResources(copy, true);
        ops.push({ textureCopy: copy });
      },
      dispatchCompute(program, bindings, workgroups) {
        assertRecording();
        const dispatch = compute.prepareDispatch(program, bindings, workgroups);
        dispatch.buffers.forEach((buffer, i) => get(buffer, bindingUsage(dispatch.bindings[i]), dispatch.offsets[i], dispatch.lengths[i], 'compute.buffer', true));
        ops.push({ dispatch });
      },
      finish(label = '') {
        assertRecording();
        finished = true;
        const recording = { label };
        recordings.set(recording, ops);
        return recording;
      },
    });
  }

  async function runGroups(groups, scratch) {
    const commands = [];
    for (const group of groups) {
      if (group.clear) {
        clearSource ??= driver.allocate(CLEAR_CHUNK_BYTES, COPY_SRC);
        const copies = [];
        for (let i = 0; i < group.length; i += CLEAR_CHUNK_BYTES) {
          copies.push({ src: clearSource, srcOffset: 0, dst: group.dst, dstOffset: group.offset + i,
            length: Math.min(CLEAR_CHUNK_BYTES, group.length - i) });
        }
        commands.push({ copies });
      } else if (group.blit) {
        const { source, destination, pitch } = group.blit;
        const layout = { buffer: scratch, offset: 0, pitch, rowsPerImage: source.height };
        commands.push({ textureCopy: { ...source, ...layout } }, { textureCopy: { ...destination, ...layout } });
      } else if (group.copies || group.textureCopy || group.renderPass) {
        commands.push(group);
      } else {
        const dispatch = group.dispatch.command(group.handles);
        if (dispatch) commands.push({ dispatch });
      }
    }
    if (!commands.length) return;
    if (driver.submitCommands) return driver.submitCommands(commands);
    const running = [];
    try {
      for (const command of commands) {
        if (command.textureCopy) running.push(driver.textureCopy(command.textureCopy));
        else if (command.copies) running.push(driver.copy(command.copies));
        else {
          const { pipeline, buffers, lengths, offsets, counts } = command.dispatch;
          running.push(driver.dispatchCompute(pipeline, buffers, lengths, counts, offsets));
        }
      }
    } catch (error) {
      // A later group can fail to issue after earlier ones have reached the GPU.
      fail(error);
      await Promise.allSettled(running);
      throw error;
    }
    await drain(running);
  }

  function submitMany(commands) {
    assertOpen();
    if (!Array.isArray(commands)) invalid('submit', 'expected a list of recordings');
    const seen = new Set();
    const items = new Set();
    const groups = [];
    let scratchBytes = 0;
    for (const recording of commands) {
      const ops = recordings.get(recording);
      if (!ops || seen.has(recording)) invalid('submit', 'expected unique unsubmitted recordings on this device');
      seen.add(recording);
      for (const op of ops) {
        if (op.renderPass) {
          const view = renderView(op.renderPass.view);
          items.add(view.texture);
          const commands = (op.renderPass.commands ?? []).map(([name, ...args]) => {
            if (name === 'setPipeline') {
              const item = renderPipelines.get(args[0]);
              if (!item || !live.has(item)) invalid('submit.renderPass.pipeline', 'unknown pipeline');
              items.add(item);
              args[0] = item.handle;
            } else if (name === 'checkedDrawIndirect') {
              const item = get(args[0], 256, args[1], args[4] ? 20 : 16, 'submit.renderPass.indirectBuffer');
              items.add(item);
              args[0] = item.handle;
            } else if ((name === 'setVertexBuffer' && args[1] !== null) || name === 'setIndexBuffer') {
              const i = name === 'setVertexBuffer' ? 1 : 0;
              const item = get(args[i], i === 1 ? 32 : 16, 0, 0, 'submit.renderPass.buffer');
              items.add(item);
              args[i] = item.handle;
            }
            return [name, ...args];
          });
          groups.push({ renderPass: { ...op.renderPass, commands, texture: view.texture.handle, view: view.native } });
        } else if (op.blit) {
          const { source, destination, pitch } = op.blit;
          const src = textureItem(source.texture);
          const dst = textureItem(destination.texture);
          const bytes = pitch * source.height * source.depth;
          if (bytes) {
            items.add(src);
            items.add(dst);
            scratchBytes = Math.max(scratchBytes, bytes);
            groups.push({ blit: { source: { ...source, texture: src.handle },
              destination: { ...destination, texture: dst.handle }, pitch } });
          }
        } else if (op.textureCopy) {
          const copy = op.textureCopy;
          const [texture, buffer] = textureResources(copy);
          items.add(texture);
          items.add(buffer);
          if (copy.width && copy.height && copy.depth !== 0) groups.push({ textureCopy: { ...copy, texture: texture.handle, buffer: buffer.handle } });
        } else if (op.clear) {
          const dest = get(op.dst, COPY_DST, op.dstOffset, op.length, 'submit.clearBuffer');
          if (op.length) {
            items.add(dest);
            groups.push({ clear: true, dst: dest.handle, offset: op.dstOffset, length: op.length });
          }
        } else if (op.dispatch) {
          const handles = op.dispatch.buffers.map((buffer, i) => {
            const item = get(buffer, bindingUsage(op.dispatch.bindings[i]), op.dispatch.offsets[i], op.dispatch.lengths[i], 'submit.compute.buffer');
            items.add(item);
            return item.handle;
          });
          groups.push({ dispatch: op.dispatch, handles });
        } else {
          const { src, srcOffset, dst, dstOffset, length } = op;
          const input = get(src, COPY_SRC, srcOffset, length, 'submit.source');
          const output = get(dst, COPY_DST, dstOffset, length, 'submit.destination');
          if (length) {
            items.add(input);
            items.add(output);
            if (!groups.at(-1)?.copies) groups.push({ copies: [] });
            groups.at(-1).copies.push({ src: input.handle, dst: output.handle, srcOffset, dstOffset, length });
          }
        }
      }
    }
    for (const recording of seen) recordings.delete(recording);
    if (!groups.length) return Promise.resolve();
    if (!scratchBytes) return schedule([...items], () => runGroups(groups));

    // All copies within one submission reuse a transfer buffer in queue order.
    // The buffer is inaccessible to callers and survives until the native fence.
    const scratch = createBuffer(scratchBytes, COPY_SRC | COPY_DST);
    try {
      const item = buffers.get(scratch);
      items.add(item);
      return schedule([...items], () => runGroups(groups, item.handle));
    } finally {
      scratch.destroy();
    }
  }

  function submit(recording) { return submitMany([recording]); }

  function readBuffer(buffer, offset, length, mode = MAP_READ) {
    assertOpen();
    sizeArgument(offset, 'readBuffer.offset');
    sizeArgument(length, 'readBuffer.size');
    if (mode !== MAP_READ && mode !== MAP_WRITE) invalid('map.mode', 'expected read or write');
    const src = get(buffer, mode, offset, length, 'readBuffer.buffer');
    return schedule([src], () => driver.read(src.handle, offset, length), true);
  }

  function commitMapping(buffer, offset, bytes) {
    assertOpen();
    const item = buffers.get(buffer);
    const dst = get(buffer, item?.mappedAtCreation ? SUPPORTED_USAGE : MAP_WRITE, offset, bytes.byteLength, 'unmap.buffer');
    sizeArgument(offset, 'unmap.offset');
    sizeArgument(bytes.byteLength, 'unmap.size');
    dst.mappedAtCreation = false;
    const snapshot = bytes.slice();
    return schedule([dst], () => driver.write(dst.handle, offset, snapshot), true);
  }

  function close() {
    if (closing) return closing;
    state = 'closing';
    closing = (async () => {
      await Promise.allSettled([...outstanding]);
      for (const item of live) {
        live.delete(item);
        try { retire(item); } catch (error) { fail(error); }
      }
      if (emptyRenderLayout) {
        try { driver.releasePipelineLayout(emptyRenderLayout); } catch (error) { fail(error); }
      }
      if (clearSource != null) {
        try { driver.release(clearSource); } catch (error) { fail(error); }
      }
      try { compute.closeCompute(); } catch (error) { fail(error); }
      try { await driver.close(); } catch (error) { fail(error); }
      state = 'closed';
      if (failure) throw failure;
    })();
    return closing;
  }

  return Object.freeze({
    bindingRange: compute.bindingRange,
    createBuffer, writeBuffer, createCommandEncoder, submit, submitMany, readBuffer, commitMapping, onSubmittedWorkDone,
    ...(driver.createTexture && { createTexture, createView, createSampler, assertTextureLive: handle => { textureItem(handle); }, colorTransferBytes: driver.colorTransferBytes, supportsRenderPass: Boolean(driver.supportsRenderPass) }),
    ...(driver.createRenderPipeline && { createRenderPipeline, supportsIndexedIndirect: driver.supportsIndexedIndirect }),
    createComputeProgram(...args) { assertOpen(); return compute.createComputeProgram(...args); },
    close,
  });
}

export { createBufferCore, MAP_READ, MAP_WRITE, COPY_SRC, COPY_DST, STORAGE };
