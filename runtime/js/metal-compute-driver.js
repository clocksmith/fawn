// JS owns pipeline creation, buffer slots, grid lowering and submission.
import { ptr } from 'bun:ffi';
import { compileWGSL } from './wgsl.js';

const metalComputeSignatures = {
  library: { args: ['ptr', 'ptr', 'u64', 'ptr'], returns: 'ptr' },
  function: { args: ['ptr', 'ptr', 'u64'], returns: 'ptr' },
  compute_pipeline: { args: ['ptr', 'ptr', 'ptr'], returns: 'ptr' },
  error_text: { args: ['ptr'], returns: 'cstring' },
  max_threads: { args: ['ptr'], returns: 'u64' },
  compute_encoder: { args: ['ptr'], returns: 'ptr' },
  set_pipeline: { args: ['ptr', 'ptr'], returns: 'void' },
  set_buffer: { args: ['ptr', 'ptr', 'u64', 'u64'], returns: 'void' },
  set_bytes: { args: ['ptr', 'ptr', 'u64', 'u64'], returns: 'void' },
  dispatch: { args: ['ptr', 'u32', 'u32', 'u32', 'u32', 'u32', 'u32'], returns: 'void' },
  end_compute: { args: ['ptr'], returns: 'void' },
};

const LENGTHS_SLOT = 30;
const utf8 = new TextEncoder();

function makeMetalComputeDriver(metal, device, queue, withPool, waitForCommand) {
  function createComputePipeline(shader) {
    return withPool(() => {
      const reason = new BigUint64Array(1);
      function requireResult(value, operation) {
        if (value) return value;
        const message = reason[0] ? String(metal.error_text(Number(reason[0]))) : 'no driver diagnostic';
        throw new Error(`Metal ${operation}: ${message}`);
      }
      const source = utf8.encode(shader.msl);
      const name = utf8.encode(shader.entryPoint);
      const library = requireResult(metal.library(device, ptr(source), BigInt(source.length), ptr(reason)), 'library');
      let fn;
      try {
        fn = requireResult(metal.function(library, ptr(name), BigInt(name.length)), 'function');
        const handle = requireResult(metal.compute_pipeline(device, fn, ptr(reason)), 'pipeline');
        const threads = shader.workgroupSize;
        if (BigInt(threads[0] * threads[1] * threads[2]) > BigInt(metal.max_threads(handle))) {
          metal.release(handle);
          throw new Error('Metal pipeline: workgroup size exceeds device limit');
        }
        return { handle, threads: threads.slice() };
      } finally {
        if (fn) metal.release(fn);
        metal.release(library);
      }
    });
  }

  function dispatchCompute(pipeline, handles, lengths, counts, offsets = []) {
    return withPool(() => {
      const command = metal.command(queue);
      if (!command) throw new Error('Metal: no command buffer');
      try {
        const encoder = metal.compute_encoder(command);
        if (!encoder) throw new Error('Metal: no compute encoder');
        metal.set_pipeline(encoder, pipeline.handle);
        for (let i = 0; i < handles.length; i++) metal.set_buffer(encoder, handles[i], BigInt(offsets[i] ?? 0), BigInt(i));
        if (lengths.length) {
          const sizes = Uint32Array.from(lengths);
          metal.set_bytes(encoder, ptr(sizes), BigInt(sizes.byteLength), BigInt(LENGTHS_SLOT));
        }
        metal.dispatch(encoder, ...counts, ...pipeline.threads);
        metal.end_compute(encoder);
        metal.commit(command);
      } catch (error) {
        metal.release(command);
        throw error;
      }
      return waitForCommand(command);
    });
  }

  return {
    compileShader: compileWGSL,
    createComputePipeline, dispatchCompute,
    releaseComputePipeline: ({ handle }) => withPool(() => metal.release(handle)),
  };
}

export { makeMetalComputeDriver, metalComputeSignatures };
