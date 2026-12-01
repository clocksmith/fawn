// Opt-in command transport for a device with Fawn's compiled batch capability.
import { COMMAND_BATCH_VERSION, encodeCommandBatch } from './shared/command-batch-wire.js';
import { failUnsupported, failValidation } from './shared/resource-lifecycle.js';

/**
 * Bind a caller-supplied native bridge to this device. submitCommandBatch must
 * enqueue synchronously, in queue order, and return its completion promise.
 * This adapter never selects or probes the runtime on behalf of the caller.
 */
function createFawnCommandBackend(device, bridge) {
  const path = 'FawnCommandBackend';
  if (!device || typeof device !== 'object') failValidation(path, 'expected a GPUDevice');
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
