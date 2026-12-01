// Opt-in command transport for a device with Fawn's compiled batch capability.
import { unwrapBrowserResource } from './browser.js';
import { COMMAND_BATCH_VERSION, encodeCommandBatch } from './shared/command-batch-wire.js';
import { failUnsupported, failValidation } from './shared/resource-lifecycle.js';

function bindFawnQueue(device) {
  const queue = unwrapBrowserResource(device)?.queue;
  if (typeof queue?.fawnSubmitCommandBatch !== 'function') {
    failUnsupported('FawnCommandBackend', 'native command batch v1 is unavailable');
  }

  function prepare(recording) {
    const resources = [];
    const ids = new WeakMap();
    const packet = encodeCommandBatch(recording, (resource, kind) => {
      const native = unwrapBrowserResource(resource);
      if (!native || typeof native !== 'object') {
        failValidation('FawnCommandBackend', `expected a device-owned ${kind}`);
      }
      let id = ids.get(native);
      if (id === undefined) {
        id = resources.push(native);
        ids.set(native, id);
      }
      return id;
    });
    return { packet, resources };
  }

  return Object.freeze({
    encode(recording) { return prepare(recording).packet; },
    submit(recording) {
      const { packet, resources } = prepare(recording);
      return queue.fawnSubmitCommandBatch(packet.buffer, resources);
    },
  });
}

/**
 * Bind a caller-supplied native bridge to this device. submitCommandBatch must
 * enqueue synchronously, in queue order, and return its completion promise.
 * Without an explicit bridge, bind the supplied browser device's opt-in Fawn
 * queue method. The adapter leaves runtime selection with the browser.
 */
function createFawnCommandBackend(device, bridge) {
  const path = 'FawnCommandBackend';
  if (!device || typeof device !== 'object') failValidation(path, 'expected a GPUDevice');
  if (bridge === undefined) return bindFawnQueue(device);
  if (bridge?.commandBatchVersion !== COMMAND_BATCH_VERSION
    || typeof bridge.resourceId !== 'function' || typeof bridge.submitCommandBatch !== 'function') {
    failUnsupported(path, `native command batch v${COMMAND_BATCH_VERSION} is unavailable`);
  }
  const encode = recording => encodeCommandBatch(
    recording,
    (resource, kind) => bridge.resourceId(device, resource, kind),
  );
  return Object.freeze({
    encode,
    submit(recording) {
      const packet = encode(recording);
      return bridge.submitCommandBatch(device, packet);
    },
  });
}

export { createFawnCommandBackend };
