// doe-gpu — which WebGPU runtime this process uses: the native C library or the JavaScript engine.
//
// The choice is made once, by the first create(): its `runtime` option, then
// DOE_WEBGPU_RUNTIME, then C. It is never revised by a failure to start.

const RUNTIME_VARIABLE = 'DOE_WEBGPU_RUNTIME';
const DEFAULT_RUNTIME = 'c';
const WEBGPU_RUNTIMES = Object.freeze(['c', 'js']);
const JS_ONLY_OPTIONS = Object.freeze(['backend', 'adapterType', 'abiPath']);

const GLOBAL_MODES = Object.freeze(['install-missing', 'replace']);

let selected = null;

function runtimeError(code, message) {
  return Object.assign(new Error(`doe-gpu: ${message}`), { code });
}

function assertKnownRuntime(value, origin) {
  if (WEBGPU_RUNTIMES.includes(value)) return value;
  throw runtimeError('DOE_RUNTIME_UNKNOWN',
    `${origin} must be ${WEBGPU_RUNTIMES.map(name => `"${name}"`).join(' or ')}; got ${JSON.stringify(value)}.`);
}

// create() also accepts the string flags of other Node WebGPU packages.
function createOptions(createArgs) {
  return createArgs !== null && typeof createArgs === 'object' && !Array.isArray(createArgs) ? createArgs : {};
}

function requestedRuntime(createArgs) {
  const options = createOptions(createArgs);
  if (options.runtime !== undefined) {
    return { runtime: assertKnownRuntime(options.runtime, 'the runtime option'), reason: 'explicit-option' };
  }
  const configured = process.env[RUNTIME_VARIABLE];
  if (configured !== undefined && configured !== '') {
    return { runtime: assertKnownRuntime(configured, RUNTIME_VARIABLE), reason: 'environment' };
  }
  return { runtime: DEFAULT_RUNTIME, reason: 'default' };
}

/** The running runtime, or the one the next create() without an option would start. */
function webgpuRuntime() {
  return selected ?? requestedRuntime(null);
}

/**
 * Start the runtime `createArgs` selects. `start` receives its name and creates
 * a GPU; the choice becomes final for the process when that succeeds.
 */
function startWebgpuRuntime(createArgs, start) {
  const options = createOptions(createArgs);
  const request = selected && options.runtime === undefined ? selected : requestedRuntime(createArgs);
  if (selected && selected.runtime !== request.runtime) {
    throw runtimeError('DOE_RUNTIME_ALREADY_SELECTED',
      `this process already runs WebGPU on "${selected.runtime}"; choose the runtime once, before the first device.`);
  }
  const misplaced = JS_ONLY_OPTIONS.filter(name => request.runtime !== 'js' && options[name] !== undefined);
  if (misplaced.length > 0) {
    throw runtimeError('DOE_RUNTIME_OPTION', `${misplaced.join(', ')} can only be set with runtime "js".`);
  }
  const gpu = start(request.runtime);
  selected ??= request;
  return gpu;
}

/**
 * Whether setupGlobals() takes the place of another WebGPU: as its `globals`
 * option says, else only when the app chose a runtime. An app that chose
 * nothing keeps the WebGPU its host has.
 */
function replacesGlobals(createArgs) {
  const { globals, runtime } = createOptions(createArgs);
  if (globals === undefined) return runtime !== undefined || webgpuRuntime().reason !== 'default';
  if (GLOBAL_MODES.includes(globals)) return globals === 'replace';
  throw runtimeError('DOE_RUNTIME_OPTION',
    `the globals option must be ${GLOBAL_MODES.map(name => `"${name}"`).join(' or ')}; got ${JSON.stringify(globals)}.`);
}

export { RUNTIME_VARIABLE, WEBGPU_RUNTIMES, createOptions, replacesGlobals, runtimeError, startWebgpuRuntime, webgpuRuntime };
