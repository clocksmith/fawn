// A WGSL compiler in a thread of its own, from a folder that can hold another version than this process runs.
//
// The frontend needs its answers inside synchronous WebGPU calls, so the host sleeps until the thread has answered. Only
// plain data crosses: source text, stages, reflections and HLSL. The thread never sees a device or a native handle.
//
// This is not a sandbox. The files run with the rights of the process, so they must be trusted. The digests only make sure
// that they are the ones that were meant.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { MessageChannel, Worker, receiveMessageOnPort } from 'node:worker_threads';
import { DRIVER_ERROR, DriverError } from './driver-contract.js';

const FILE_NAME = /^[a-z0-9-]+\.js$/;
const START_LIMIT_MS = 10_000;
const LOOK_MS = 1000; // between two looks whether a silent thread still lives
const SLOTS = Object.freeze({ ANSWERS: 0, ENDED: 1 });
const THREAD = new URL('./compiler-thread.js', import.meta.url);

const failure = (reason, options) => new DriverError(DRIVER_ERROR.INTERNAL, `the WGSL compiler ${reason}`, options);

/** An error in a shader, as the thread found it. It has the fields of its WGSLError. */
class ShaderError extends Error {
  constructor({ message, code, line, column, offset }) {
    super(message);
    Object.assign(this, { name: 'WGSLError', code, line, column, offset });
  }
}

/** The text of every file, after a check of its SHA-256. `files` maps each name to the digest in hexadecimal. */
function readSources(folder, files) {
  const sources = new Map();
  for (const [name, expected] of Object.entries(files)) {
    if (!FILE_NAME.test(name)) throw new TypeError(`${JSON.stringify(name)} is not the name of a compiler file`);
    const bytes = readFileSync(join(folder, name));
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (digest !== expected) throw new Error(`${name} has the SHA-256 ${digest}, not ${expected}`);
    sources.set(name, bytes.toString('utf8'));
  }
  return sources;
}

/** What the compiler needs of a stage. The rest of it belongs to the frontend. */
const compilerStage = ({ stage, entryPoint, constants }) => ({ stage, entryPoint, constants });

class CompilerWorker {
  #port;
  #signals;
  #worker;
  #calls = 0;
  #ended = null; // why there are no more answers
  #numbers = new WeakMap(); // module -> its number in the thread
  #unused = new FinalizationRegistry(released => this.#port.postMessage({ released }));

  constructor(worker, port, signals) {
    this.#worker = worker;
    this.#port = port;
    this.#signals = signals;
  }

  createModule(code, { features = [] } = {}) {
    const number = this.#calls + 1; // of the call that makes it
    const module = Object.freeze({ code, ...this.#call('create', number, code, [...features]) });
    this.#numbers.set(module, number);
    this.#unused.register(module, number);
    return module;
  }

  reflect(module, stage) { return this.#call('reflect', this.#numberOf(module), compilerStage(stage)); }

  generateHLSL(module, stage, options) {
    return this.#call('generateHLSL', this.#numberOf(module), compilerStage(stage), options);
  }

  isShaderError(error) { return error instanceof ShaderError; }

  /** End the thread, also in the middle of its work. Its modules are of no use afterwards. */
  async close() {
    this.#ended ??= 'was closed';
    await this.#worker.terminate();
  }

  #numberOf(module) {
    const number = this.#numbers.get(module);
    if (number === undefined) throw new TypeError('expected a module of this compiler');
    return number;
  }

  #call(operation, ...args) {
    if (this.#ended !== null) throw failure(this.#ended);
    const call = ++this.#calls;
    this.#port.postMessage({ call, operation, args });
    const { value, error } = this.#wait(call);
    if (error === undefined) return value;
    throw error.isShader ? new ShaderError(error) : failure(`failed: ${error.message}`);
  }

  #wait(call) {
    for (;;) {
      // Looked up before the answers: what the thread sent before it ended still counts.
      const isGone = this.#isGone();
      for (;;) {
        const seen = Atomics.load(this.#signals, SLOTS.ANSWERS);
        const received = receiveMessageOnPort(this.#port);
        if (received?.message.call === call) return received.message;
        if (received) continue;
        if (isGone) {
          this.#ended = 'ended without an answer';
          throw failure(this.#ended);
        }
        if (Atomics.wait(this.#signals, SLOTS.ANSWERS, seen, LOOK_MS) === 'timed-out') break;
        if (Atomics.load(this.#signals, SLOTS.ENDED) === 1) break;
      }
    }
  }

  /**
   * A thread that runs out of memory ends without a word, and its `exit` event cannot arrive while this one sleeps. But
   * Node's postMessage() returns true only while the other side exists. openCompilerWorker() checks that it does.
   */
  #isGone() { return Atomics.load(this.#signals, SLOTS.ENDED) === 1 || this.#port.postMessage(null) !== true; }
}

/** Resolves when the thread has loaded the compiler. */
function started(worker, port) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(failure(`did not start in ${START_LIMIT_MS} ms`)), START_LIMIT_MS);
    const settle = (finish, value) => {
      clearTimeout(timer);
      port.removeAllListeners('message');
      port.unref();
      finish(value);
    };
    port.once('message', () => settle(resolve));
    worker.once('error', cause => settle(reject, failure(`did not start: ${cause.message}`, { cause })));
    worker.once('exit', () => settle(reject, failure('ended while it started')));
  });
}

/**
 * Start a compiler. `folder` has its files and `files` maps their names to their SHA-256. `wgsl.js` is the first that
 * runs, and a file that is not listed cannot be imported. A thread whose heap outgrows `heapLimitMB` ends. Needs Node with
 * `module.registerHooks`, 22.15 or later.
 */
async function openCompilerWorker({ folder, files, heapLimitMB }) {
  const sources = readSources(folder, files);
  const { port1: port, port2 } = new MessageChannel();
  const signals = new Int32Array(new SharedArrayBuffer(Object.keys(SLOTS).length * Int32Array.BYTES_PER_ELEMENT));
  const worker = new Worker(THREAD, {
    workerData: { sources, port: port2, signals, slots: SLOTS },
    transferList: [port2],
    resourceLimits: { maxOldGenerationSizeMb: heapLimitMB },
  });
  try {
    await started(worker, port);
    if (port.postMessage(null) !== true) throw failure('cannot be watched on this host');
  } catch (error) {
    await worker.terminate();
    throw error;
  }
  worker.on('error', () => {}); // the next call says that the thread has ended
  worker.unref();
  return new CompilerWorker(worker, port, signals);
}

export { openCompilerWorker };
