// Recorded compute programs on the JavaScript runtime.
//
// The runtime keeps the encoder calls of a prepared program and encodes them
// into a new command buffer on each run. That is the `native-recorded` mode.
// `gpu-recorded` needs command buffers the GPU can run again; the drivers do not
// offer them yet, so the mode is refused.
import { observeEncoder } from './command-recording.js';
import { programError } from './compute-program-contract.js';
import { ownsDevice } from './js-runtime.js';
import { capturedWebGpuCommands, replayWebGpuCommandRecording } from './vendor/webgpu/shared/command-replay-webgpu.js';

// The highest `nativeContractVersion` whose rules this provider follows.
const PROGRAM_CONTRACT_VERSION = 2;
// WebGPU defines timestamps in nanoseconds.
const TIMESTAMPS = Object.freeze({ periodNs: 1, validBits: 64, source: 'webgpu-nanoseconds' });
const providers = new WeakMap();

function createProvider(device) {
  let lost = false;
  device.lost.then(() => { lost = true; });
  return Object.freeze({
    contractVersion: PROGRAM_CONTRACT_VERSION,
    gpuRecorded: false,
    timestampInfo: () => TIMESTAMPS,
    isLost: () => lost,
    materializeEncoder: encoder => observeEncoder(encoder, 'command'),
    prepare(commandBuffer) {
      let recording = capturedWebGpuCommands(commandBuffer);
      if (!recording) {
        throw programError('DOE_PROGRAM_UNSUPPORTED', 'program', 'a command recording that can be replayed', 'none');
      }
      return {
        submit() { device.queue.submit([replayWebGpuCommandRecording(device, recording)]); },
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
