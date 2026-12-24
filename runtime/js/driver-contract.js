// Shared constants and checks of the driver contract described in DRIVER.md.
// The frontend and every backend driver import this file, so both sides agree on
// opcodes, operand order, error codes and required methods.

// === Errors ===

/** `code` values a driver may throw. The frontend picks the WebGPU error type from them. */
const DRIVER_ERROR = Object.freeze({
  OUT_OF_MEMORY: 'DOE_JS_OUT_OF_MEMORY', // becomes GPUOutOfMemoryError
  VALIDATION: 'DOE_JS_VALIDATION', // becomes GPUValidationError
  INTERNAL: 'DOE_JS_INTERNAL', // becomes GPUInternalError
  UNSUPPORTED: 'DOE_JS_UNSUPPORTED', // becomes GPUInternalError with the driver's message
  DEVICE_LOST: 'DOE_JS_DEVICE_LOST', // loses the device
});

class DriverError extends Error {
  constructor(code, message, options) {
    super(message, options);
    this.name = 'DriverError';
    this.code = code;
  }
}

// === Command stream ===

// Name and operand names of each command, in opcode order starting at one.
// SET_BIND_GROUP is the only variable-length command: `offsetCount` numbers follow it.
const COMMAND_TABLE = Object.freeze([
  ['CLEAR_BUFFER', ['buffer', 'offset', 'size']],
  ['COPY_BUFFER_TO_BUFFER', ['source', 'sourceOffset', 'destination', 'destinationOffset', 'size']],
  ['COPY_BUFFER_TO_TEXTURE', ['copy']],
  ['COPY_TEXTURE_TO_BUFFER', ['copy']],
  ['COPY_TEXTURE_TO_TEXTURE', ['copy']],
  ['RESOLVE_QUERY_SET', ['querySet', 'firstQuery', 'queryCount', 'destination', 'destinationOffset']],
  ['BEGIN_COMPUTE_PASS', ['pass']],
  ['END_COMPUTE_PASS', []],
  ['BEGIN_RENDER_PASS', ['pass']],
  ['END_RENDER_PASS', []],
  ['SET_COMPUTE_PIPELINE', ['pipeline']],
  ['SET_RENDER_PIPELINE', ['pipeline']],
  ['SET_BIND_GROUP', ['index', 'bindGroup', 'offsetCount']],
  ['SET_IMMEDIATES', ['offset', 'words']],
  ['DISPATCH', ['x', 'y', 'z']],
  ['DISPATCH_INDIRECT', ['buffer', 'offset']],
  ['SET_VERTEX_BUFFER', ['slot', 'buffer', 'offset', 'size']],
  ['SET_INDEX_BUFFER', ['buffer', 'format', 'offset', 'size']],
  ['DRAW', ['vertexCount', 'instanceCount', 'firstVertex', 'firstInstance']],
  ['DRAW_INDEXED', ['indexCount', 'instanceCount', 'firstIndex', 'baseVertex', 'firstInstance']],
  ['DRAW_INDIRECT', ['buffer', 'offset']],
  ['DRAW_INDEXED_INDIRECT', ['buffer', 'offset']],
  ['SET_VIEWPORT', ['x', 'y', 'width', 'height', 'minDepth', 'maxDepth']],
  ['SET_SCISSOR_RECT', ['x', 'y', 'width', 'height']],
  ['SET_BLEND_CONSTANT', ['r', 'g', 'b', 'a']],
  ['SET_STENCIL_REFERENCE', ['reference']],
  ['BEGIN_OCCLUSION_QUERY', ['queryIndex']],
  ['END_OCCLUSION_QUERY', []],
  ['EXECUTE_BUNDLE', ['bundle']],
  ['PUSH_DEBUG_GROUP', ['label']],
  ['POP_DEBUG_GROUP', []],
  ['INSERT_DEBUG_MARKER', ['label']],
]);

/** Opcode numbers by command name. */
const COMMAND = Object.freeze(Object.fromEntries(COMMAND_TABLE.map(([name], i) => [name, i + 1])));

const FIXED_LENGTH = [0, ...COMMAND_TABLE.map(([, operands]) => operands.length + 1)];
const OFFSET_COUNT_OPERAND = 3;

/** Number of array elements the command at `index` takes, opcode included. */
function commandLength(commands, index) {
  const opcode = commands[index];
  const length = FIXED_LENGTH[opcode];
  if (!length) throw new DriverError(DRIVER_ERROR.INTERNAL, `unknown command opcode ${String(opcode)}`);
  return opcode === COMMAND.SET_BIND_GROUP ? length + commands[index + OFFSET_COUNT_OPERAND] : length;
}

/** Decode a flat stream to `{ name, ...operands }` records. For tests and debugging only. */
function describeCommands(commands) {
  const records = [];
  for (let i = 0; i < commands.length; i += commandLength(commands, i)) {
    const [name, operands] = COMMAND_TABLE[commands[i] - 1];
    const record = { name };
    operands.forEach((operand, k) => { record[operand] = commands[i + 1 + k]; });
    if (name === 'SET_BIND_GROUP') {
      const first = i + 1 + operands.length;
      record.offsets = commands.slice(first, first + record.offsetCount);
    }
    records.push(record);
  }
  return records;
}

// === Required methods ===

const DRIVER_METHODS = Object.freeze([
  'createBuffer', 'destroyBuffer', 'mapBuffer', 'readMapped', 'writeMapped', 'unmapBuffer',
  'createTexture', 'destroyTexture', 'createTextureView', 'releaseTextureView',
  'createSampler', 'releaseSampler',
  'createBindGroupLayout', 'createPipelineLayout', 'createBindGroup',
  'createComputePipeline', 'releaseComputePipeline',
  'createRenderPipeline', 'releaseRenderPipeline',
  'createQuerySet', 'destroyQuerySet',
  'writeBuffer', 'writeTexture', 'submit', 'onSubmittedWorkDone', 'close',
]);
const OPTIONAL_DRIVER_METHODS = Object.freeze([
  'releaseBindGroupLayout', 'releasePipelineLayout', 'releaseBindGroup', // left out when there is nothing to release
  'createComputePipelineAsync', 'createRenderPipelineAsync', 'releaseRenderBundle', 'diagnostics',
  'recordCommands', 'submitRecording', 'releaseRecording', // all three or none
]);
const DRIVER_TRAITS = Object.freeze({
  timestampPeriod: 'number', // nanoseconds per timestamp tick
  checksIndirectDispatch: 'boolean', // oversized indirect dispatches already do nothing
  checksIndirectDraw: 'boolean', // indirect index ranges are already bounds-safe
});

function requireContract(condition, message) {
  if (!condition) throw new TypeError(`driver contract: ${message}`);
}

/**
 * Check a driver returned by `adapter.openDevice` once, before the frontend uses it. The compiler checks
 * `wgslTarget`.
 */
function checkDriver(driver) {
  requireContract(driver !== null && typeof driver === 'object', 'openDevice must return a driver');
  requireContract(typeof driver.name === 'string', 'driver.name must be a string');
  for (const method of DRIVER_METHODS) {
    requireContract(typeof driver[method] === 'function', `driver.${method} is missing`);
  }
  for (const method of OPTIONAL_DRIVER_METHODS) {
    requireContract(driver[method] === undefined || typeof driver[method] === 'function',
      `driver.${method} must be a function when present`);
  }
  requireContract(
    (driver.recordCommands === undefined) === (driver.submitRecording === undefined) &&
      (driver.recordCommands === undefined) === (driver.releaseRecording === undefined),
    'recording needs all three of its methods'
  );
  for (const [trait, type] of Object.entries(DRIVER_TRAITS)) {
    requireContract(typeof driver.traits?.[trait] === type, `driver.traits.${trait} must be a ${type}`);
  }
  return driver;
}

/** Check an adapter returned by a host module's `openAdapter`. */
function checkAdapter(adapter) {
  requireContract(adapter !== null && typeof adapter === 'object', 'openAdapter must return an adapter or null');
  requireContract(adapter.info !== null && typeof adapter.info === 'object', 'adapter.info is missing');
  requireContract(Array.isArray(adapter.features), 'adapter.features must be an array of feature names');
  requireContract(adapter.limits !== null && typeof adapter.limits === 'object', 'adapter.limits is missing');
  for (const method of ['openDevice', 'close']) {
    requireContract(typeof adapter[method] === 'function', `adapter.${method} is missing`);
  }
  return adapter;
}

export {
  COMMAND, COMMAND_TABLE, DRIVER_ERROR, DRIVER_METHODS, DRIVER_TRAITS, DriverError, OPTIONAL_DRIVER_METHODS,
  checkAdapter, checkDriver, commandLength, describeCommands,
};
