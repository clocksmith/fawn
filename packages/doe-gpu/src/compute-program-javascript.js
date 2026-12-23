// Recorded compute programs on the JavaScript runtime.
//
// The runtime keeps a finished command buffer and encodes its commands for the
// GPU again on each run. That is the `native-recorded` mode. `gpu-recorded`
// needs a compiled GPU command buffer that runs again as it is; the drivers
// encode a new one for every submission, so the mode is refused.
import { programError } from './compute-program-contract.js';
import { isInvalid, isLost, ownsDevice, submitRecorded } from './js-runtime.js';

// The highest `nativeContractVersion` whose rules this provider follows.
const PROGRAM_CONTRACT_VERSION = 2;
// WebGPU defines timestamps in nanoseconds.
const TIMESTAMPS = Object.freeze({ periodNs: 1, validBits: 64, source: 'webgpu-nanoseconds' });
const providers = new WeakMap();

function createProvider(device) {
  return Object.freeze({
    contractVersion: PROGRAM_CONTRACT_VERSION,
    gpuRecorded: false,
    timestampInfo: () => TIMESTAMPS,
    isLost: () => isLost(device),
    materializeEncoder: encoder => encoder,
    prepare(commandBuffer) {
      let recording = isInvalid(commandBuffer) ? null : commandBuffer;
      if (!recording) throw programError('DOE_PROGRAM_UNSUPPORTED', 'program', 'a valid command buffer', 'an invalid one');
      return {
        submit() {
          if (!submitRecorded(device, recording)) {
            throw programError('DOE_PROGRAM_INVALIDATED', 'program.submission', 'live resources', 'a refused submission');
          }
        },
        destroy() { recording = null; },
      };
    },
  });
}

/** The program provider of a device this process's JavaScript runtime opened, else undefined. */
function javascriptProgramProvider(device) {
  if (!ownsDevice(device)) return undefined;
  if (!providers.has(device)) providers.set(device, createProvider(device));
  return providers.get(device);
}

export { javascriptProgramProvider };
