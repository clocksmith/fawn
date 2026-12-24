// GPU, GPUAdapter and GPUAdapterInfo over a driver host's openAdapter().
import { checkAdapter } from './driver-contract.js';
import { openDevice } from './gpu-device.js';
import { domException, operationError } from './gpu-errors.js';
import {
  FEATURE_NAMES, completeLimits, convertRequiredFeatures, convertRequiredLimits, createFeatures,
  createLanguageFeatures, createLimits, resolveFeatures, resolveLimits, CORE_FEATURE,
} from './gpu-limits.js';
import { defineInterface } from './gpu-object.js';
import { toDictionary, toEnum, toLabel } from './webidl.js';

const CREATE = Symbol('create');
const POWER_PREFERENCES = Object.freeze(new Set(['low-power', 'high-performance']));
const FEATURE_LEVELS = Object.freeze(new Set(['core', 'compatibility']));
const PREFERRED_CANVAS_FORMAT = 'bgra8unorm';
const DEFAULT_SUBGROUP_SIZES = Object.freeze({ min: 4, max: 128 });

/** A name as a "normalized identifier string": lowercase words of letters and digits with dashes between. */
const toIdentifier = name => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

class GPUAdapterInfo {
  #info;

  constructor(key, info) {
    if (key !== CREATE) throw new TypeError('Illegal constructor');
    this.#info = info;
  }

  get vendor() { return this.#info.vendor ?? ''; }
  get architecture() { return this.#info.architecture ?? ''; }
  get device() { return toIdentifier(this.#info.device ?? ''); }
  get description() { return this.#info.description ?? ''; }
  get subgroupMinSize() { return this.#info.subgroupMinSize ?? DEFAULT_SUBGROUP_SIZES.min; }
  get subgroupMaxSize() { return this.#info.subgroupMaxSize ?? DEFAULT_SUBGROUP_SIZES.max; }
  get isFallbackAdapter() { return this.#info.adapterType === 'software'; }
  // Doe extensions, as in the C runtime: PCI ids as numbers, 0 when the backend has none.
  get vendorID() { return this.#info.vendorID ?? 0; }
  get deviceID() { return this.#info.deviceID ?? 0; }
}
defineInterface(GPUAdapterInfo);

const unusedAdapters = new FinalizationRegistry(adapter => adapter.close());

/** Close the native side of an adapter now, unless it was asked for a device. It can give out none afterwards. */
let releaseAdapter;

class GPUAdapter {
  #adapter;
  #info;
  #features;
  #limits;
  #supported;
  #isConsumed = false;
  #isReleased = false;

  static {
    releaseAdapter = adapter => {
      if (adapter.#isConsumed || adapter.#isReleased) return;
      adapter.#isReleased = true;
      unusedAdapters.unregister(adapter);
      adapter.#adapter.close();
    };
  }

  constructor(key, adapter) {
    if (key !== CREATE) throw new TypeError('Illegal constructor');
    this.#adapter = adapter;
    this.#info = new GPUAdapterInfo(CREATE, adapter.info);
    this.#supported = completeLimits(adapter.limits);
    this.#features = createFeatures(
      new Set([CORE_FEATURE, ...adapter.features.filter(name => FEATURE_NAMES.has(name))])
    );
    this.#limits = createLimits(this.#supported);
    unusedAdapters.register(this, adapter, this);
  }

  get info() { return this.#info; }
  get features() { return this.#features; }
  get limits() { return this.#limits; }

  async requestDevice(descriptor) {
    const raw = toDictionary(descriptor, 'descriptor');
    const label = toLabel(raw);
    const queueLabel = toLabel(toDictionary(raw.defaultQueue, 'descriptor.defaultQueue'));
    const requested = convertRequiredFeatures(raw.requiredFeatures);
    const requiredLimits = convertRequiredLimits(raw.requiredLimits);
    for (const name of requested) {
      if (!this.#features.has(name)) {
        throw new TypeError(`requiredFeatures: the adapter does not support "${name}"`);
      }
    }
    const { limits, problem } = resolveLimits(requiredLimits, this.#supported);
    if (problem !== undefined) throw operationError(problem);
    if (this.#isReleased) throw operationError('This adapter was destroyed; request a new adapter');
    if (this.#isConsumed) throw operationError('This adapter already gave out its device; request a new adapter');
    this.#isConsumed = true;
    try {
      const device = await openDevice(this.#adapter, {
        features: resolveFeatures(requested),
        limits,
        adapterInfo: new GPUAdapterInfo(CREATE, this.#adapter.info),
        label,
        queueLabel,
      });
      unusedAdapters.unregister(this); // the driver owns the native side now
      return device;
    } catch (error) {
      throw domException(`The device could not be opened: ${error.message}`, {
        name: 'OperationError',
        cause: error,
      });
    }
  }
}
defineInterface(GPUAdapter);

class GPU {
  #openAdapter;
  #languageFeatures;

  constructor(key, openAdapter, languageFeatures) {
    if (key !== CREATE) throw new TypeError('Illegal constructor');
    this.#openAdapter = openAdapter;
    this.#languageFeatures = createLanguageFeatures(languageFeatures);
  }

  get wgslLanguageFeatures() { return this.#languageFeatures; }
  getPreferredCanvasFormat() { return PREFERRED_CANVAS_FORMAT; }

  async requestAdapter(options) {
    const raw = toDictionary(options, 'options');
    const featureLevel = raw.featureLevel === undefined ? 'core' : `${raw.featureLevel}`;
    const forceFallbackAdapter = Boolean(raw.forceFallbackAdapter);
    const powerPreference =
      raw.powerPreference === undefined
        ? undefined
        : toEnum(raw.powerPreference, POWER_PREFERENCES, 'options.powerPreference');
    if (!FEATURE_LEVELS.has(featureLevel)) return null;
    const adapter = await this.#openAdapter({ forceFallbackAdapter, powerPreference });
    return adapter === null ? null : new GPUAdapter(CREATE, checkAdapter(adapter));
  }
}
defineInterface(GPU);

/**
 * `openAdapter({ forceFallbackAdapter, powerPreference })` returns a contract adapter, null, or a promise of either.
 * `languageFeatures` are the WGSL language features the compiler implements.
 */
const createGPUObject = (openAdapter, languageFeatures = []) => new GPU(CREATE, openAdapter, languageFeatures);

export { GPU, GPUAdapter, GPUAdapterInfo, createGPUObject, releaseAdapter };
