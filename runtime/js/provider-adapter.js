// Adapter discovery and one-shot device negotiation for the independent Vulkan host.
import { loadVulkanHost } from './vulkan-host.js';
import { MAX_EXPERIMENT_BUFFER_BYTES } from './buffer-core.js';

const limits = Object.freeze({
  maxBufferSize: MAX_EXPERIMENT_BUFFER_BYTES,
  maxComputeWorkgroupsPerDimension: 65535,
});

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

/** Select a host backend once. requestAdapter probes the actual Vulkan driver. */
export function createGPU({ backend, adapterType, abiPath }) {
  if (backend !== 'vulkan' || !['software', 'hardware'].includes(adapterType)) {
    throw new TypeError('Adapter discovery requires Vulkan and an explicit adapterType');
  }
  const options = Object.freeze({ backend, adapterType, abiPath });
  return {
    async requestAdapter({ forceFallbackAdapter = false, featureLevel = 'core', powerPreference } = {}) {
      if (powerPreference !== undefined && !['high-performance', 'low-power'].includes(String(powerPreference))) {
        throw new TypeError('Unknown GPU powerPreference');
      }
      if (!['core', 'compatibility'].includes(String(featureLevel))) return null;
      if (forceFallbackAdapter && adapterType !== 'software') return null;
      const host = await loadVulkanHost();
      const selected = host.inspectAdapter(options);
      if (!selected) return null;
      const info = Object.freeze(new GPUAdapterInfo(adapterInfoKey, selected));
      let reserved = false;
      return Object.freeze({
        info, features: emptyFeatures, limits,
        async requestDevice({ requiredFeatures = [], requiredLimits = {}, label = '', defaultQueue = {} } = {}) {
          if ([...requiredFeatures].length) throw new TypeError('This profile exposes no optional GPU features');
          for (const [name, value] of Object.entries(requiredLimits)) {
            if (value === undefined) continue;
            if (!Number.isSafeInteger(value) || value < 0) throw new TypeError('Invalid required limit ' + name);
            if (!Object.hasOwn(limits, name) || value > limits[name]) {
              throw new DOMException('Unsupported required limit ' + name, 'OperationError');
            }
          }
          const deviceLabel = String(label);
          const queueLabel = String(defaultQueue.label ?? '');
          if (reserved) throw new DOMException('The adapter has already been consumed', 'OperationError');
          reserved = true;
          try {
            const device = await host.requestRawDevice(options);
            const actual = device.adapterInfo;
            if (actual.vendorId !== selected.vendorId || actual.deviceId !== selected.deviceId ||
                actual.adapterName !== selected.adapterName || actual.queueFamily !== selected.queueFamily) {
              device.destroy();
              throw new DOMException('The selected adapter changed', 'OperationError');
            }
            const deviceInfo = Object.assign(new GPUAdapterInfo(adapterInfoKey, actual), actual);
            Object.defineProperty(device, 'adapterInfo', {
              value: Object.freeze(deviceInfo), enumerable: true, writable: false, configurable: false,
            });
            Object.defineProperty(device, 'features', { value: emptyFeatures, enumerable: true });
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
