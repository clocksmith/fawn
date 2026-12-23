// Adapter discovery and one-shot device negotiation for the independent Vulkan host.
import { loadVulkanHost } from './vulkan-host.js';
import { DEFAULT_JS_LIMITS } from './buffer-device.js';

const ALIGNMENT_LIMITS = new Set([
  'minUniformBufferOffsetAlignment',
  'minStorageBufferOffsetAlignment',
]);
const MAX_ALIGNMENT_LIMIT = 2 ** 31;
const limits = DEFAULT_JS_LIMITS;

function isPowerOfTwo(value) {
  return Number.isInteger(value) && value > 0 && (value & (value - 1)) === 0;
}

function asDictionary(value, label) {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`${label} must be a dictionary object`);
  }
  return value;
}

function resolveRequestedLimits(requiredLimits) {
  const resolved = { ...limits };
  if (requiredLimits === undefined || requiredLimits === null) {
    return Object.freeze(resolved);
  }
  const dict = asDictionary(requiredLimits, 'requiredLimits');
  for (const [name, raw] of Object.entries(dict)) {
    if (raw === undefined) continue;
    if (typeof raw === 'bigint' || typeof raw === 'symbol') {
      throw new TypeError('Invalid required limit ' + name);
    }
    const number = Number(raw);
    if (!Number.isFinite(number) || number < 0 || number > Number.MAX_SAFE_INTEGER) {
      throw new TypeError('Invalid required limit ' + name);
    }
    const value = Math.trunc(number);
    if (!Object.hasOwn(limits, name)) {
      throw new DOMException('Unsupported required limit ' + name, 'OperationError');
    }
    if (ALIGNMENT_LIMITS.has(name)) {
      if (value > MAX_ALIGNMENT_LIMIT || !isPowerOfTwo(value) || value < limits[name]) {
        throw new DOMException('Unsupported required limit ' + name, 'OperationError');
      }
      resolved[name] = Math.min(limits[name], value);
    } else {
      if (value > limits[name]) {
        throw new DOMException('Unsupported required limit ' + name, 'OperationError');
      }
      resolved[name] = Math.max(limits[name], value);
    }
  }
  return Object.freeze(resolved);
}

// An iterator over an immutable empty feature set. No optional features are qualified.
const emptyFeatures = Object.freeze({
  size: 0,
  has: () => false,
  keys: () => [][Symbol.iterator](),
  values: () => [][Symbol.iterator](),
  entries: () => [][Symbol.iterator](),
  [Symbol.iterator]: () => [][Symbol.iterator](),
  forEach() {},
});

const adapterInfoKey = Symbol('GPUAdapterInfo');
const identities = new WeakMap();

export class GPUAdapterInfo {
  constructor(key, selected) {
    if (key !== adapterInfoKey) throw new TypeError('GPUAdapterInfo requires an adapter');
    identities.set(this, Object.freeze({
      vendor: selected.vendorId.toString(16),
      architecture: '',
      device: selected.deviceId.toString(16),
      description: selected.adapterName,
      isFallbackAdapter: selected.adapterType === 'software',
    }));
  }
}

for (const field of ['vendor', 'architecture', 'device', 'description', 'isFallbackAdapter']) {
  Object.defineProperty(GPUAdapterInfo.prototype, field, {
    configurable: true,
    enumerable: true,
    get() {
      const values = identities.get(this);
      if (!values) throw new TypeError('Expected GPUAdapterInfo');
      return values[field];
    },
  });
}

/** Select a host backend once. requestAdapter probes the actual backend driver. */
async function loadBackendHost(backend) {
  if (backend === 'metal') return typeof Bun === 'undefined' ? import('./node-metal.js') : import('./bun-metal.js');
  return loadVulkanHost();
}

function sameAdapterIdentity(backend, selected, actual) {
  if (actual.vendorId !== selected.vendorId || actual.deviceId !== selected.deviceId ||
      actual.adapterName !== selected.adapterName) return false;
  return backend === 'metal' || actual.queueFamily === selected.queueFamily;
}

export function createGPU({ backend, adapterType, abiPath }) {
  if (!['vulkan', 'metal'].includes(backend) || !['software', 'hardware'].includes(adapterType)) {
    throw new TypeError('Adapter discovery requires vulkan or metal and an explicit adapterType');
  }
  if (backend === 'metal' && (adapterType !== 'hardware' || process.platform !== 'darwin')) {
    throw new TypeError('Metal adapter discovery requires macOS and adapterType=hardware');
  }
  const options = Object.freeze({ backend, adapterType, abiPath });
  return {
    async requestAdapter(rawOptions) {
      const requestOptions = asDictionary(rawOptions, 'requestAdapter options');
      const { forceFallbackAdapter = false, featureLevel = 'core', powerPreference } = requestOptions;
      if (powerPreference !== undefined && !['high-performance', 'low-power'].includes(String(powerPreference))) {
        throw new TypeError('Unknown GPU powerPreference');
      }
      if (!['core', 'compatibility'].includes(String(featureLevel))) return null;
      if (Boolean(forceFallbackAdapter) && adapterType !== 'software') return null;
      const host = await loadBackendHost(backend);
      const selected = host.inspectAdapter(options);
      if (!selected) return null;
      const info = Object.freeze(new GPUAdapterInfo(adapterInfoKey, selected));
      let reserved = false;
      return Object.freeze({
        info, features: emptyFeatures, limits,
        async requestDevice(rawDescriptor) {
          const descriptor = asDictionary(rawDescriptor, 'requestDevice descriptor');
          const { requiredFeatures = [], requiredLimits, label = '', defaultQueue = {} } = descriptor;
          if ([...requiredFeatures].length) throw new TypeError('This profile exposes no optional GPU features');
          const resolvedLimits = resolveRequestedLimits(requiredLimits);
          const queueDict = asDictionary(defaultQueue, 'defaultQueue');
          const deviceLabel = String(label);
          const queueLabel = String(queueDict.label ?? '');
          if (reserved) throw new DOMException('The adapter has already been consumed', 'OperationError');
          reserved = true;
          try {
            const device = await host.requestRawDevice(options);
            const actual = device.adapterInfo;
            if (!sameAdapterIdentity(backend, selected, actual)) {
              device.destroy();
              throw new DOMException('The selected adapter changed', 'OperationError');
            }
            const deviceInfo = Object.assign(new GPUAdapterInfo(adapterInfoKey, actual), actual);
            Object.defineProperty(device, 'adapterInfo', {
              value: Object.freeze(deviceInfo), enumerable: true, writable: false, configurable: false,
            });
            Object.defineProperty(device, 'features', { value: emptyFeatures, enumerable: true });
            Object.defineProperty(device, 'limits', { value: resolvedLimits, enumerable: true, configurable: true });
            device.label = deviceLabel;
            device.queue.label = queueLabel;
            return device;
          } catch (error) {
            reserved = false;
            throw error;
          }
        },
      });
    },
  };
}
