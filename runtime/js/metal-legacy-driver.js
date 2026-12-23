// Lets the first JavaScript frontend (buffer-core.js, compute-command.js) run on the Metal driver.
// Delete this file with that frontend. It covers buffers, copies and compute.
import { DRIVER_ERROR, DriverError } from './driver-contract.js';
import { NO_STAGE, OP } from './metal-stream.js';
import { compileWGSL } from './wgsl.js';

const BUFFER_WORDS = 3;
const SIZES_SLOT = 30;
const TWO_32 = 2 ** 32;
const APPLE_VENDOR_ID = 0x106b;
const encoder = new TextEncoder();

/** Exactly the fields the first frontend expects. It rejects the contract's own names. */
function legacyInfo({ info: { backend, adapterType, device, registryId } }) {
  return Object.freeze({ backend, adapterType, adapterName: device, vendorId: APPLE_VENDOR_ID,
    deviceId: Number(BigInt(`0x${registryId}`) & 0xffffffffn), registryId });
}

function createLegacyDriver(adapter, driver) {
  const { queue, native, device } = driver;

  function createComputePipeline({ msl, entryPoint, workgroupSize }) {
    const source = encoder.encode(msl), name = encoder.encode(entryPoint), limits = new Uint32Array(3);
    const made = (handle) => {
      if (!handle) throw new DriverError(DRIVER_ERROR.INTERNAL, native.error());
      return handle;
    };
    const library = made(native.library(device, source, source.length, 0));
    let code = 0;
    try {
      code = made(native.function(library, name, name.length));
      const handle = made(native.compute_pipeline(device, code, limits));
      if (workgroupSize[0] * workgroupSize[1] * workgroupSize[2] > limits[0]) {
        native.release(handle);
        throw new DriverError(DRIVER_ERROR.INTERNAL, 'Metal pipeline: workgroup size exceeds device limit');
      }
      return { handle, workgroupSize: workgroupSize.slice() };
    } finally {
      if (code) native.release(code);
      native.release(library);
    }
  }

  function dispatch({ pipeline, buffers, lengths, offsets, counts }) {
    const { stream } = queue;
    const words = new Uint32Array(buffers.length * BUFFER_WORDS);
    buffers.forEach((buffer, i) => {
      buffer.use = queue.serial;
      words.set([buffer.handle, offsets[i] % TWO_32, offsets[i] / TWO_32], i * BUFFER_WORDS);
    });
    stream.open(OP.COMPUTE);
    stream.one(OP.COMPUTE_PIPELINE, pipeline.handle);
    if (buffers.length) {
      stream.range(OP.COMPUTE_BUFFERS, NO_STAGE, 0, buffers.length, words);
      stream.bytes(OP.COMPUTE_BYTES, NO_STAGE, SIZES_SLOT, lengths, lengths.length);
    }
    stream.dispatch(...counts, pipeline.workgroupSize);
  }

  function copy({ src, srcOffset, dst, dstOffset, length }) {
    src.use = dst.use = queue.serial;
    queue.stream.copyBuffer(src.handle, srcOffset, dst.handle, dstOffset, length);
  }

  function submitCommands(commands) {
    const { stream } = queue;
    const { length, encoder: open } = stream;
    try {
      for (const command of commands) {
        if (command.copies) command.copies.forEach(copy);
        else if (command.dispatch) dispatch(command.dispatch);
        else throw new DriverError(DRIVER_ERROR.UNSUPPORTED, 'The Metal driver does not support textures or rendering yet');
      }
    } catch (error) {
      stream.length = length;
      stream.encoder = open;
      throw error;
    }
    return queue.wait(queue.serial);
  }

  return Object.freeze({
    name: 'metal', adapterInfo: legacyInfo(adapter), submitCommands,
    allocate: (size, usage) => driver.createBuffer({ size, usage }),
    release: (buffer) => driver.destroyBuffer(buffer),
    write: (buffer, offset, bytes) => driver.writeBuffer(buffer, offset, bytes),
    async read(buffer, offset, length) {
      await driver.mapBuffer(buffer);
      const bytes = new Uint8Array(length);
      driver.readMapped(buffer, offset, bytes);
      return bytes;
    },
    compileShader: compileWGSL,
    createComputePipeline,
    releaseComputePipeline: (pipeline) => driver.releaseComputePipeline(pipeline),
    diagnostics: () => driver.diagnostics(),
    close: () => driver.close(),
  });
}

export { createLegacyDriver, legacyInfo };
