// The thread of one WGSL compiler that compiler-worker.js started. Not to be imported anywhere else.
//
// It runs exactly the source texts it was given, whose digests the host checked, and never reads a compiler file from disk.
import { registerHooks } from 'node:module';
import { workerData } from 'node:worker_threads';

const { sources, port, signals, slots } = workerData;
const HOME = 'doe-compiler:///';

/** Wakes the host, which may be waiting for an answer and cannot take events meanwhile. */
function wake() {
  Atomics.add(signals, slots.ANSWERS, 1);
  Atomics.notify(signals, slots.ANSWERS);
}

process.on('exit', () => {
  Atomics.store(signals, slots.ENDED, 1);
  wake();
});

registerHooks({
  resolve(specifier, context, next) {
    if (!specifier.startsWith(HOME) && !context.parentURL?.startsWith(HOME)) return next(specifier, context);
    const { href } = new URL(specifier, context.parentURL);
    if (!href.startsWith(HOME) || !sources.has(href.slice(HOME.length))) throw new Error(`the compiler has no file ${specifier}`);
    return { url: href, format: 'module', shortCircuit: true };
  },
  load(url, context, next) {
    if (!url.startsWith(HOME)) return next(url, context);
    return { format: 'module', source: sources.get(url.slice(HOME.length)), shortCircuit: true };
  },
});

const { WGSLError, createWGSLModule, generateHLSL, reflectWGSL } = await import(`${HOME}wgsl.js`);
for (const needed of [WGSLError, createWGSLModule, generateHLSL, reflectWGSL]) {
  if (typeof needed !== 'function') throw new TypeError('wgsl.js lacks one of the functions that Doe calls');
}

const modules = new Map(); // by the number that the host uses

const OPERATIONS = Object.freeze({
  create(number, code, features) {
    const module = createWGSLModule(code, { features });
    modules.set(number, module);
    const { valid, messages, entryPoints, overrides } = module;
    return { valid, messages, entryPoints, overrides };
  },
  reflect: (number, stage) => reflectWGSL(modules.get(number), stage),
  generateHLSL: (number, stage, options) => generateHLSL(modules.get(number), stage, options),
});

function answer({ operation, args }) {
  try {
    return { value: OPERATIONS[operation](...args) };
  } catch (error) {
    if (!(error instanceof WGSLError)) return { error: { isShader: false, message: String(error?.stack ?? error) } };
    const { message, code, line, column, offset } = error;
    return { error: { isShader: true, message, code, line, column, offset } };
  }
}

port.on('message', request => {
  if (request === null) return; // the host only looks whether this thread still lives
  if (request.released !== undefined) {
    modules.delete(request.released);
    return;
  }
  port.postMessage({ call: request.call, ...answer(request) });
  wake();
});
port.postMessage('ready');
