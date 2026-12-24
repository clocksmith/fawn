// Recorded compute programs on the JavaScript runtime.
//
// `native-recorded` keeps a finished command buffer and encodes its commands for
// the GPU again on each run. `gpu-recorded` compiles them once and submits the
// result again, on drivers that can: Vulkan does, Metal and D3D12 do not.
import { programError } from './compute-program-contract.js';
import {
  addBindGroupDestroy, canRecordCommands, isInvalid, isLost, ownsDevice, recordCommands, submitRecorded,
} from './js-runtime.js';

// The highest `nativeContractVersion` whose rules this provider follows.
const PROGRAM_CONTRACT_VERSION = 2;
// WebGPU defines timestamps in nanoseconds.
const TIMESTAMPS = Object.freeze({ periodNs: 1, validBits: 64, source: 'webgpu-nanoseconds' });
const providers = new WeakMap();

function unsupported(expected, found) {
  return programError('DOE_PROGRAM_UNSUPPORTED', 'program', expected, found);
}

/** What `submit` and `release` do for one execution mode. `submit` returns false when the device refused the work. */
function openRecording(device, commandBuffer, execution) {
  if (execution !== 'gpu-recorded') return { submit: () => submitRecorded(device, commandBuffer), release() {} };
  const compiled = recordCommands(device, commandBuffer);
  if (!compiled) throw unsupported('commands the driver can compile once', 'a refusal; the device reported the reason');
  return compiled;
}

function createProvider(device) {
  return Object.freeze({
    contractVersion: PROGRAM_CONTRACT_VERSION,
    gpuRecorded: canRecordCommands(device),
    timestampInfo: () => TIMESTAMPS,
    isLost: () => isLost(device),
    materializeEncoder: encoder => encoder,
    ownResource: addBindGroupDestroy,
    prepare(commandBuffer, execution) {
      if (isInvalid(commandBuffer)) throw unsupported('a valid command buffer', 'an invalid one');
      const recording = openRecording(device, commandBuffer, execution);
      return {
        submit() {
          if (!recording.submit()) {
            throw programError('DOE_PROGRAM_INVALIDATED', 'program.submission', 'live resources', 'a refused submission');
          }
        },
        destroy() { recording.release(); },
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
