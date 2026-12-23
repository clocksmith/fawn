// Serves runtime/js/native-abi.c: runs the WebGPU calls of a C program on the JavaScript runtime, in the order they were made.
//
// Each request is one line of text: an operation, five numbers and a payload in hexadecimal. Each reply is a number and
// bytes. Objects live here under a number, which the C side wraps as its handle.
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import {
  ERROR_FILTERS, ERROR_TYPE, FEATURE_LEVELS, FEATURE_NAMES, PIPELINE_STATUS, STATUS, errorTypeOf,
  packCompilationMessages, packError, packFuture, packLimits, readConstants, readDeviceDescriptor, readGroupEntries,
  readLayoutEntries, readSamplerDescriptor, readWords,
} from './native-abi-wire.js';
import { admitNativeRange, nativeMapping, readNativeMapping, unmapNativeBuffer, uploadNativeMapping } from './native-mapping.js';

const NANOSECONDS_PER_MILLISECOND = 1e6;
const LONGEST_TIMER_MS = 2 ** 31 - 1;
const RANGE_FLAG = Object.freeze({ WRITABLE: 1, PERSISTENT: 2 });
const MAP_MODE_WRITE = 2;

const text = payload => payload.toString('utf8');
const nextTask = () => new Promise(resolve => { setImmediate(resolve); });

/** The objects and pending futures of one C program. */
class Session {
  #objects = new Map();
  #futures = new Map();
  #lastId = 0;
  errors = []; // uncaptured, until the C side takes them
  stats = { submitted: 0, mappedRanges: 0, ops: 0 };

  constructor(createGpu, providerIdentity) {
    this.createGpu = createGpu;
    this.providerIdentity = providerIdentity;
  }

  save(kind, value) {
    this.#objects.set(++this.#lastId, { kind, value });
    return this.#lastId;
  }

  get(id, ...kinds) {
    const object = this.#objects.get(id);
    assert.ok(object && kinds.includes(object.kind), `expected a live ${kinds.join(' or ')} handle, got ${id}`);
    return object.value;
  }

  /** Save what `create` returns. WebIDL refuses a malformed descriptor with a TypeError, which C sees as a null handle. */
  saveUnlessMalformed(kind, create) {
    try {
      return this.save(kind, create());
    } catch (error) {
      if (error instanceof TypeError) return 0;
      throw error;
    }
  }

  async release(id) {
    const object = this.#objects.get(id);
    if (object?.kind === 'device') {
      await object.value.queue.onSubmittedWorkDone();
      object.value.destroy();
    }
    this.#objects.delete(id);
    return 0;
  }

  /** Follow a promise. `succeed` and `fail` turn its outcome into the fields of the reply. */
  track(promise, succeed = () => ({}), fail = error => ({ status: STATUS.ERROR, message: error.message })) {
    const future = { token: ++this.#lastId, isDone: false, status: STATUS.SUCCESS, errorType: 0, resultId: 0, message: '' };
    const settle = convert => outcome => Object.assign(future, convert(outcome), { isDone: true });
    future.settled = Promise.resolve(promise).then(settle(succeed), settle(fail));
    this.#futures.set(future.token, future);
    return future.token;
  }

  /** Wait until one of the futures is done or the time is up. Takes and returns all that are done. */
  async takeDone(tokens, timeoutMs) {
    const futures = tokens.map(token => this.#futures.get(token)).filter(Boolean);
    if (timeoutMs === 0 || futures.length === 0 || futures.some(future => future.isDone)) {
      await nextTask();
    } else {
      let timer;
      const timeUp = new Promise(resolve => { timer = setTimeout(resolve, timeoutMs); });
      await Promise.race([timeUp, ...futures.map(future => future.settled)]);
      clearTimeout(timer);
    }
    const done = futures.filter(future => future.isDone);
    for (const { token } of done) this.#futures.delete(token);
    return done;
  }

  get summary() {
    return { objectsRemaining: this.#objects.size, futuresRemaining: this.#futures.size, stats: this.stats };
  }
}

// What the letters mean is up to each operation: `a` is the object it acts on, `b` to `z` are its other handles and
// numbers. A result is the reply's number, or a number and bytes.

const INSTANCE_OPERATIONS = {
  identity: session => [1, Buffer.from(session.providerIdentity)],
  instance: async session => session.save('instance', await session.createGpu()),
  async adapter(session, { a, x: isFallback, y: featureLevel }) {
    const adapter = await session.get(a, 'instance').requestAdapter({
      forceFallbackAdapter: Boolean(isFallback), featureLevel: FEATURE_LEVELS[featureLevel],
    });
    return adapter ? session.save('adapter', adapter) : 0;
  },
  info(session, { a }) {
    const { vendor, device, description, isFallbackAdapter } = session.get(a, 'adapter').info;
    const ids = Uint32Array.of(...[vendor, device].map(id => parseInt(id, 16) || 0)); // zero when it is not a PCI number
    return [Number(isFallbackAdapter), Buffer.concat([Buffer.from(ids.buffer), Buffer.from(description)])];
  },
  adapter_limits: (session, { a }) => [1, packLimits(session.get(a, 'adapter').limits)],
  adapter_has_feature: (session, { a, b }) => Number(session.get(a, 'adapter').features.has(FEATURE_NAMES[b])),
  async device(session, { a, b, x, y, z, payload }) {
    let device;
    try {
      device = await session.get(a, 'adapter').requestDevice(readDeviceDescriptor(payload, b, x, y, z));
    } catch (error) {
      return [0, Buffer.from(error.message)];
    }
    const deviceId = session.save('device', device);
    device.addEventListener('uncapturederror', event => {
      event.preventDefault(); // the C program's callback reports it
      session.errors.push({ deviceId, type: errorTypeOf(event.error), message: event.error.message });
    });
    return deviceId;
  },
  release: (session, { a }) => session.release(a),
  async wait_many(session, { x: nanoseconds, payload }) {
    const timeoutMs = Math.min(LONGEST_TIMER_MS, Math.ceil(nanoseconds / NANOSECONDS_PER_MILLISECOND));
    const done = await session.takeDone(readWords(payload), timeoutMs);
    return [done.length, Buffer.concat(done.map(packFuture))];
  },
  take_errors(session) {
    const errors = session.errors.splice(0);
    return [errors.length, Buffer.concat(errors.map(packError))];
  },
};

const DEVICE_OPERATIONS = {
  device_limits: (session, { a }) => [1, packLimits(session.get(a, 'device').limits)],
  device_has_feature: (session, { a, b }) => Number(session.get(a, 'device').features.has(FEATURE_NAMES[b])),
  device_destroy(session, { a }) { session.get(a, 'device').destroy(); },
  queue: (session, { a }) => session.save('queue', session.get(a, 'device').queue),
  push_scope(session, { a, x }) { session.get(a, 'device').pushErrorScope(ERROR_FILTERS[x]); },
  pop_scope: (session, { a }) => session.track(session.get(a, 'device').popErrorScope(),
    error => ({ errorType: errorTypeOf(error), message: error?.message ?? '' }),
    error => ({ status: STATUS.ERROR, errorType: ERROR_TYPE.UNKNOWN, message: error.message })),
  set_label(session, { a, payload }) {
    const object = session.get(a, 'device', 'queue', 'buffer', 'sampler', 'encoder', 'commandBuffer');
    (object.buffer ?? object).label = text(payload);
  },
  sampler: (session, { a, payload }) => session.saveUnlessMalformed('sampler',
    () => session.get(a, 'device').createSampler(readSamplerDescriptor(payload))),
  shader(session, { a, payload }) {
    const source = text(payload);
    return session.save('shaderModule', { source, module: session.get(a, 'device').createShaderModule({ code: source }) });
  },
  shader_info(session, { a }) {
    const { source, module } = session.get(a, 'shaderModule');
    return session.track(module.getCompilationInfo(),
      ({ messages }) => (messages.length === 0 ? {}
        : { resultId: session.save('diagnostics', packCompilationMessages(source, messages)) }),
      () => ({ status: STATUS.CANCELLED }));
  },
  diagnostics(session, { a, x, y }) {
    const bytes = session.get(a, 'diagnostics');
    return [bytes.length, bytes.subarray(x, x + y)];
  },
  bgl: (session, { a, b, payload }) => session.save('bindGroupLayout',
    session.get(a, 'device').createBindGroupLayout({ entries: readLayoutEntries(payload, b) })),
  bindgroup: (session, { a, b, x, payload }) => session.save('bindGroup', session.get(a, 'device').createBindGroup({
    layout: session.get(b, 'bindGroupLayout'),
    entries: readGroupEntries(payload, x, id => session.get(id, 'buffer').buffer),
  })),
  pl: (session, { a, payload }) => session.save('pipelineLayout', session.get(a, 'device').createPipelineLayout({
    bindGroupLayouts: readWords(payload).map(id => (id ? session.get(id, 'bindGroupLayout') : null)),
  })),
  cpipeline(session, call) {
    const device = session.get(call.a, 'device');
    return session.saveUnlessMalformed('computePipeline', () => device.createComputePipeline(pipelineDescriptor(session, call)));
  },
  cpipeline_async(session, call) {
    const device = session.get(call.a, 'device');
    const descriptor = pipelineDescriptor(session, call);
    return session.track(Promise.resolve().then(() => device.createComputePipelineAsync(descriptor)),
      pipeline => ({ resultId: session.save('computePipeline', pipeline) }),
      ({ reason, message }) => ({ status: PIPELINE_STATUS[reason === 'validation' ? 'VALIDATION' : 'INTERNAL'], message }));
  },
  cpipeline_bgl: (session, { a, b }) => session.save('bindGroupLayout', session.get(a, 'computePipeline').getBindGroupLayout(b)),
};

function pipelineDescriptor(session, { b: moduleId, x: layoutId, y: entryPointBytes, z: hasEntryPoint, payload }) {
  return {
    layout: layoutId ? session.get(layoutId, 'pipelineLayout') : 'auto',
    compute: {
      module: session.get(moduleId, 'shaderModule').module,
      constants: readConstants(payload, entryPointBytes),
      entryPoint: hasEntryPoint ? text(payload.subarray(0, entryPointBytes)) : undefined,
    },
  };
}

// A saved buffer has its mapping beside it, because C may see a mapped range in ways that JavaScript cannot.
const BUFFER_OPERATIONS = {
  buffer(session, { a, x: size, y: usage, z: mappedAtCreation }) {
    const buffer = session.get(a, 'device').createBuffer({ size, usage, mappedAtCreation: Boolean(mappedAtCreation) });
    return session.save('buffer', { buffer, mapping: mappedAtCreation ? nativeMapping(0, size, true) : null });
  },
  buffer_destroy(session, { a }) {
    const saved = session.get(a, 'buffer');
    saved.mapping = null;
    saved.buffer.destroy();
  },
  map(session, { a, b: mode, x: offset, y, z: isWholeSize }) {
    const saved = session.get(a, 'buffer');
    const { buffer } = saved;
    const size = isWholeSize ? undefined : y;
    const mapping = buffer.mapState === 'unmapped'
      ? nativeMapping(offset, size ?? Math.max(0, buffer.size - offset), mode === MAP_MODE_WRITE) : null;
    if (mapping) saved.mapping = mapping;
    return session.track(buffer.mapAsync(mode, offset, size), undefined, error => {
      if (mapping && saved.mapping === mapping) saved.mapping = null;
      return { status: error.name === 'AbortError' ? STATUS.ABORTED : STATUS.ERROR, message: error.message };
    });
  },
  range_admit(session, { a, b: flags, x: offset, y: size }) {
    const isAdmitted = admitNativeRange(session.get(a, 'buffer'), offset, size,
      Boolean(flags & RANGE_FLAG.WRITABLE), Boolean(flags & RANGE_FLAG.PERSISTENT));
    session.stats.mappedRanges += Number(isAdmitted);
    return Number(isAdmitted);
  },
  range_read: (session, { a, x: offset, y: size }) => readNativeMapping(session.get(a, 'buffer'), offset, size),
  range_upload: (session, { a, x: offset, payload }) => uploadNativeMapping(session.get(a, 'buffer'), offset, payload),
  unmap(session, { a, b: hasUpload }) { unmapNativeBuffer(session.get(a, 'buffer'), Boolean(hasUpload)); },
};

const QUEUE_OPERATIONS = {
  write(session, { a, b, x: offset, payload }) {
    session.get(a, 'queue').writeBuffer(session.get(b, 'buffer').buffer, offset, payload);
  },
  submit(session, { a, payload }) {
    session.get(a, 'queue').submit(readWords(payload).map(id => session.get(id, 'commandBuffer')));
    session.stats.submitted += 1;
  },
  workdone: (session, { a }) => session.track(session.get(a, 'queue').onSubmittedWorkDone()),
};

const ENCODER_OPERATIONS = {
  encoder: (session, { a, payload }) =>
    session.save('encoder', session.get(a, 'device').createCommandEncoder({ label: text(payload) })),
  copy(session, { a, b: source, x: target, y: sourceOffset, z: targetOffset, payload }) {
    session.get(a, 'encoder').copyBufferToBuffer(session.get(source, 'buffer').buffer, sourceOffset,
      session.get(target, 'buffer').buffer, targetOffset, Number(payload.readBigUInt64LE()));
  },
  clear(session, { a, b, x: offset, y: size }) {
    session.get(a, 'encoder').clearBuffer(session.get(b, 'buffer').buffer, offset, size);
  },
  enc_dbg_push(session, { a, payload }) { session.get(a, 'encoder').pushDebugGroup(text(payload)); },
  enc_dbg_pop(session, { a }) { session.get(a, 'encoder').popDebugGroup(); },
  enc_dbg_mark(session, { a, payload }) { session.get(a, 'encoder').insertDebugMarker(text(payload)); },
  finish: (session, { a, payload }) => session.save('commandBuffer', session.get(a, 'encoder').finish({ label: text(payload) })),
  comp_begin: (session, { a, payload }) =>
    session.save('computePass', session.get(a, 'encoder').beginComputePass({ label: text(payload) })),
  comp_pipeline(session, { a, b }) { session.get(a, 'computePass').setPipeline(session.get(b, 'computePipeline')); },
  comp_bind(session, { a, b, x: index, payload }) {
    session.get(a, 'computePass').setBindGroup(index, b ? session.get(b, 'bindGroup') : null, readWords(payload));
  },
  comp_dispatch(session, { a, x, y, z }) { session.get(a, 'computePass').dispatchWorkgroups(x, y, z); },
  comp_dbg_push(session, { a, payload }) { session.get(a, 'computePass').pushDebugGroup(text(payload)); },
  comp_dbg_pop(session, { a }) { session.get(a, 'computePass').popDebugGroup(); },
  comp_dbg_mark(session, { a, payload }) { session.get(a, 'computePass').insertDebugMarker(text(payload)); },
  comp_end(session, { a }) { session.get(a, 'computePass').end(); },
};

const OPERATIONS = Object.freeze({
  __proto__: null, ...INSTANCE_OPERATIONS, ...DEVICE_OPERATIONS, ...BUFFER_OPERATIONS, ...QUEUE_OPERATIONS, ...ENCODER_OPERATIONS,
});

async function handleRequest(session, line) {
  const [operation, ...fields] = line.split(' ');
  if (!OPERATIONS[operation]) throw new Error(`Unsupported native ABI operation ${operation}`);
  const [a, b, x, y, z] = fields.map(Number);
  const payload = Buffer.from(fields[5] ?? '', 'hex');
  session.stats.ops += 1;
  const result = await OPERATIONS[operation](session, { a, b, x, y, z, payload });
  const [value = 0, bytes = []] = Array.isArray(result) ? result : [result];
  return `=${value >>> 0} ${Buffer.from(bytes).toString('hex')}\n`;
}

/**
 * Serve one C program on a connected socket until it closes. `createGpu` returns its GPU, and `providerIdentity` is the
 * name the C side checks before it uses the host. Returns counts of what was used and what was left open.
 */
async function serveNativeAbiSocket(socket, { createGpu, providerIdentity = 'doe-js' }) {
  const session = new Session(createGpu, providerIdentity);
  const lines = createInterface({ input: socket });
  try {
    for await (const line of lines) {
      if (line) socket.write(await handleRequest(session, line));
    }
  } finally {
    lines.close();
  }
  return session.summary;
}

export { serveNativeAbiSocket };
