// Experimental independent Doe core: buffer state, validation, and copy batches.
const MAP_READ = 0x0001;
const COPY_SRC = 0x0004;
const COPY_DST = 0x0008;
const ALIGNMENT = 4;
const COPY_SCOPE = MAP_READ | COPY_SRC | COPY_DST;
const MAX_EXPERIMENT_BUFFER_BYTES = 64 * 1024 * 1024;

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

function createBufferCore(driver) {
  const buffers = new WeakMap();
  const live = new Set();
  const recordings = new WeakMap();
  let state = 'open';

  function assertOpen() {
    if (state !== 'open') invalid('device', state);
  }

  function get(handle, usage, offset, length, path) {
    const item = buffers.get(handle);
    if (!item || !live.has(item)) invalid(path, 'expected a live buffer on this device');
    if (!(item.usage & usage)) invalid(path, 'missing required usage');
    if (offset > item.size || length > item.size - offset) invalid(path, 'range exceeds buffer size');
    return item;
  }

  function native(action) {
    try {
      return action();
    } catch (error) {
      state = 'failed';
      throw error;
    }
  }

  function createBuffer(size, usage) {
    assertOpen();
    sizeArgument(size, 'createBuffer.size');
    if (!size || size > MAX_EXPERIMENT_BUFFER_BYTES) invalid('createBuffer.size', 'outside experimental limits');
    if (!Number.isSafeInteger(usage) || usage <= 0 || usage > COPY_SCOPE
        || (usage & ~COPY_SCOPE) || ((usage & MAP_READ) && (usage & COPY_SRC))) {
      invalid('createBuffer.usage', 'unsupported buffer usage');
    }
    const item = { handle: native(() => driver.allocate(size)), size, usage };
    live.add(item);
    const handle = Object.freeze({ size, usage, destroy() {
      if (live.delete(item)) driver.release(item.handle);
    } });
    buffers.set(handle, item);
    return handle;
  }

  function writeBuffer(buffer, offset, bytes) {
    assertOpen();
    if (!(bytes instanceof Uint8Array) || bytes.buffer instanceof SharedArrayBuffer) {
      invalid('writeBuffer.data', 'expected a non-shared Uint8Array');
    }
    sizeArgument(offset, 'writeBuffer.offset');
    sizeArgument(bytes.byteLength, 'writeBuffer.data.byteLength');
    const dst = get(buffer, COPY_DST, offset, bytes.byteLength, 'writeBuffer.buffer');
    native(() => driver.write(dst.handle, offset, bytes));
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
      copyBufferToBuffer(src, srcOffset, dst, dstOffset, length) {
        assertRecording();
        sizeArgument(srcOffset, 'copy.sourceOffset');
        sizeArgument(dstOffset, 'copy.destinationOffset');
        sizeArgument(length, 'copy.size');
        if (src === dst) invalid('copy', 'source and destination must be distinct');
        get(src, COPY_SRC, srcOffset, length, 'copy.source');
        get(dst, COPY_DST, dstOffset, length, 'copy.destination');
        ops.push({ src, srcOffset, dst, dstOffset, length });
      },
      finish() {
        assertRecording();
        finished = true;
        const recording = Object.freeze({});
        recordings.set(recording, ops);
        return recording;
      },
    });
  }

  function submit(recording) {
    assertOpen();
    const ops = recordings.get(recording);
    if (!ops) invalid('submit', 'expected an unsubmitted recording on this device');
    // Check every resource again before any command reaches the driver.
    const batch = ops.map(({ src, srcOffset, dst, dstOffset, length }) => ({
      src: get(src, COPY_SRC, srcOffset, length, 'submit.source').handle,
      dst: get(dst, COPY_DST, dstOffset, length, 'submit.destination').handle,
      srcOffset, dstOffset, length,
    }));
    recordings.delete(recording);
    const transfers = batch.filter(({ length }) => length > 0);
    if (transfers.length) native(() => driver.copyAndWait(transfers));
  }

  function readBuffer(buffer, offset, length) {
    assertOpen();
    sizeArgument(offset, 'readBuffer.offset');
    sizeArgument(length, 'readBuffer.size');
    const src = get(buffer, MAP_READ, offset, length, 'readBuffer.buffer');
    return native(() => driver.read(src.handle, offset, length));
  }

  function close() {
    if (state === 'closed') return;
    state = 'closed';
    let failure;
    for (const item of live) {
      try { driver.release(item.handle); }
      catch (error) { failure ??= error; }
    }
    live.clear();
    try { driver.close(); }
    catch (error) { failure ??= error; }
    if (failure) throw failure;
  }

  return Object.freeze({ createBuffer, writeBuffer, createCommandEncoder, submit, readBuffer, close });
}

export { createBufferCore, MAP_READ, COPY_SRC, COPY_DST };
