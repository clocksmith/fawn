// Base of every WebGPU interface object. The public object holds one private state record. The rest of
// the frontend works on state records, so an app cannot reach or forge them.

/** Interface kinds. A state record's `kind` replaces an instanceof check. */
const KIND = Object.freeze({
  BUFFER: 1, TEXTURE: 2, TEXTURE_VIEW: 3, SAMPLER: 4, BIND_GROUP_LAYOUT: 5, PIPELINE_LAYOUT: 6, BIND_GROUP: 7,
  SHADER_MODULE: 8, COMPUTE_PIPELINE: 9, RENDER_PIPELINE: 10, QUERY_SET: 11, COMMAND_ENCODER: 12, COMMAND_BUFFER: 13,
  COMPUTE_PASS: 14, RENDER_PASS: 15, BUNDLE_ENCODER: 16, RENDER_BUNDLE: 17, QUEUE: 18, EXTERNAL_TEXTURE: 19,
});
const INTERFACE_NAMES = Object.freeze([
  '', 'GPUBuffer', 'GPUTexture', 'GPUTextureView', 'GPUSampler', 'GPUBindGroupLayout', 'GPUPipelineLayout',
  'GPUBindGroup', 'GPUShaderModule', 'GPUComputePipeline', 'GPURenderPipeline', 'GPUQuerySet',
  'GPUCommandEncoder', 'GPUCommandBuffer', 'GPUComputePassEncoder', 'GPURenderPassEncoder',
  'GPURenderBundleEncoder', 'GPURenderBundle', 'GPUQueue', 'GPUExternalTexture',
]);

const CONSTRUCT = Symbol('construct');
let readState;

class GPUObjectBase {
  #state;

  constructor(key, state) {
    if (key !== CONSTRUCT) throw new TypeError('Illegal constructor');
    this.#state = state;
  }

  get label() { return this.#state.label; }
  set label(value) { this.#state.label = `${value}`.toWellFormed(); }

  static {
    readState = object =>
      typeof object === 'object' && object !== null && #state in object ? object.#state : undefined;
  }
}

/** The state of `object` when it is a `kind`, else undefined. */
function stateOf(object, kind) {
  const state = readState(object);
  return state !== undefined && state.kind === kind ? state : undefined;
}

/** The state of an argument that WebIDL types as this interface. Anything else is a TypeError. */
function requireState(object, kind, path) {
  const state = readState(object);
  if (state === undefined || state.kind !== kind) throw new TypeError(`${path}: expected a ${INTERFACE_NAMES[kind]}`);
  return state;
}

const LABEL = Object.getOwnPropertyDescriptor(GPUObjectBase.prototype, 'label');

/**
 * Give a class the property shape of a WebIDL interface: enumerable members and a string tag. GPUObjectBase is a mixin
 * in WebIDL, so each interface has its own `label`.
 */
function defineInterface(Class, name = Class.name) {
  if (Object.getPrototypeOf(Class) === GPUObjectBase) Object.defineProperty(Class.prototype, 'label', LABEL);
  for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(Class.prototype))) {
    if (key !== 'constructor') Object.defineProperty(Class.prototype, key, { ...descriptor, enumerable: true });
  }
  Object.defineProperty(Class.prototype, Symbol.toStringTag, { value: name, configurable: true });
  return Class;
}

export { CONSTRUCT, GPUObjectBase, KIND, defineInterface, readState, requireState, stateOf };
