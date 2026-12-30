// GPUDevice: the public object over a DeviceCore.
import { checkDriver } from './driver-contract.js';
import { createBindGroup } from './gpu-bind-group.js';
import { createBuffer, unmapAll } from './gpu-buffer.js';
import { DeviceCore } from './gpu-core.js';
import { createCommandEncoder } from './gpu-encoder.js';
import { ERROR_FILTERS, domException } from './gpu-errors.js';
import { InternalPasses } from './gpu-internal.js';
import { createBindGroupLayout, createPipelineLayout } from './gpu-layouts.js';
import { createFeatures, createLimits } from './gpu-limits.js';
import { defineInterface } from './gpu-object.js';
import {
  createComputePipeline,
  createComputePipelineAsync,
  createRenderPipeline,
  createRenderPipelineAsync,
} from './gpu-pipeline.js';
import { createQuerySet } from './gpu-query.js';
import { createQueue } from './gpu-queue.js';
import { createRenderBundleEncoder } from './gpu-render-bundle.js';
import { createSampler } from './gpu-sampler.js';
import { createShaderModule } from './gpu-shader.js';
import { createTexture } from './gpu-texture.js';
import { requireArguments, required, toDictionary, toEnum, toUSVString } from './webidl.js';

const CREATE = Symbol('create');
const UNCAPTURED_ERROR = 'uncapturederror';

class GPUDevice extends EventTarget {
  #core;
  #features;
  #limits;
  #adapterInfo;
  #queue;
  #label;
  #handler = null;
  #listener = null;

  constructor(key, core, adapterInfo, label, queueLabel) {
    if (key !== CREATE) throw new TypeError('Illegal constructor');
    super();
    this.#core = core;
    this.#adapterInfo = adapterInfo;
    this.#features = createFeatures(core.features);
    this.#limits = createLimits(core.limits);
    this.#queue = createQueue(core, queueLabel);
    this.#label = label;
  }

  get label() {
    return this.#label;
  }
  set label(value) {
    this.#label = toUSVString(value);
  }
  get features() {
    return this.#features;
  }
  get limits() {
    return this.#limits;
  }
  get adapterInfo() {
    return this.#adapterInfo;
  }
  get queue() {
    return this.#queue;
  }
  get lost() {
    return this.#core.lost;
  }

  get onuncapturederror() {
    return this.#handler;
  }
  set onuncapturederror(value) {
    this.#handler =
      typeof value === 'function' || (typeof value === 'object' && value !== null) ? value : null;
    if (this.#handler === null) {
      if (this.#listener !== null) this.removeEventListener(UNCAPTURED_ERROR, this.#listener);
      this.#listener = null;
    } else if (this.#listener === null) {
      // A replaced handler keeps its place among the listeners; one set after null goes to the end.
      this.#listener = event => {
        if (typeof this.#handler === 'function' && this.#handler.call(this, event) === false)
          event.preventDefault();
      };
      this.addEventListener(UNCAPTURED_ERROR, this.#listener);
    }
  }

  createBuffer(descriptor) {
    return create(this.#core, createBuffer, 'createBuffer', arguments);
  }
  createTexture(descriptor) {
    return create(this.#core, createTexture, 'createTexture', arguments);
  }
  createSampler(descriptor) {
    return createSampler(this.#core, descriptor);
  }
  createBindGroupLayout(descriptor) {
    return create(this.#core, createBindGroupLayout, 'createBindGroupLayout', arguments);
  }
  createPipelineLayout(descriptor) {
    return create(this.#core, createPipelineLayout, 'createPipelineLayout', arguments);
  }
  createBindGroup(descriptor) {
    return create(this.#core, createBindGroup, 'createBindGroup', arguments);
  }
  createShaderModule(descriptor) {
    return create(this.#core, createShaderModule, 'createShaderModule', arguments);
  }
  createComputePipeline(descriptor) {
    return create(this.#core, createComputePipeline, 'createComputePipeline', arguments);
  }
  createRenderPipeline(descriptor) {
    return create(this.#core, createRenderPipeline, 'createRenderPipeline', arguments);
  }
  createQuerySet(descriptor) {
    return create(this.#core, createQuerySet, 'createQuerySet', arguments);
  }
  createCommandEncoder(descriptor) {
    return createCommandEncoder(this.#core, descriptor);
  }
  createRenderBundleEncoder(descriptor) {
    return create(this.#core, createRenderBundleEncoder, 'createRenderBundleEncoder', arguments);
  }

  // An async function turns conversion failures into rejections, as WebIDL asks.
  async createComputePipelineAsync(descriptor) {
    return create(this.#core, createComputePipelineAsync, 'createComputePipelineAsync', arguments);
  }
  async createRenderPipelineAsync(descriptor) {
    return create(this.#core, createRenderPipelineAsync, 'createRenderPipelineAsync', arguments);
  }

  importExternalTexture(descriptor) {
    requireArguments(arguments.length, 1, 'importExternalTexture');
    required(toDictionary(descriptor, 'descriptor').source, 'descriptor.source');
    throw domException(
      'importExternalTexture is not supported: this host has no video sources',
      'NotSupportedError'
    );
  }

  pushErrorScope(filter) {
    requireArguments(arguments.length, 1, 'pushErrorScope');
    this.#core.pushScope(toEnum(filter, ERROR_FILTERS, 'filter'));
  }

  /** Not `async`, which would answer later: an error found just before a loss has to arrive before the loss. */
  popErrorScope() {
    try {
      return this.#core.popScope();
    } catch (error) {
      return Promise.reject(error); // `this` is no device
    }
  }

  destroy() {
    unmapAll(this.#core);
    this.#core.lose('destroyed', 'The device was destroyed');
  }
}
defineInterface(GPUDevice);

function create(core, action, name, args) {
  requireArguments(args.length, 1, name);
  return action(core, args[0]);
}

// Closes the driver of a device that the app dropped without destroy(). Nothing the driver holds may point back at the
// core, or neither would ever be collected. Closures of one function share their variables, so the loss callback
// is made in a function that never sees the core itself.
const abandoned = new FinalizationRegistry(driver => { driver.close().catch(() => {}); });

/** Where a driver reports loss. `core` is a WeakRef once the device exists; a loss before that is kept in `early`. */
function createLossReceiver() {
  const receiver = { core: null, early: null, onLost: null };
  receiver.onLost = (message, cause = null) => {
    if (receiver.core === null) receiver.early = message;
    else receiver.core.deref()?.lose('unknown', message, cause);
  };
  return receiver;
}

/** Open a device on a contract adapter. `features` and `limits` have been checked against it. */
async function openDevice(adapter, { features, limits, adapterInfo, label = '', queueLabel = '' }) {
  const receiver = createLossReceiver();
  const driver = checkDriver(await adapter.openDevice({ features, limits, onLost: receiver.onLost }));
  const isSoftware = adapter.info.adapterType === 'software';
  const core = new DeviceCore({ driver, features, limits, isSoftware, shaderStore: adapter.shaderStore,
    wgslCompiler: adapter.wgslCompiler, isSwitchable: adapter.isSwitchable });
  receiver.core = new WeakRef(core);
  core.internal = new InternalPasses(core);
  core.target = new GPUDevice(CREATE, core, adapterInfo, label, queueLabel);
  core.onClose = () => abandoned.unregister(core);
  abandoned.register(core, driver, core);
  if (receiver.early !== null) core.lose('unknown', receiver.early);
  return core.target;
}

export { GPUDevice, openDevice };
