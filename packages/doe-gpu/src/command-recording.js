// Command recording for devices of any provider.
//
// Encoders are observed where the device hands them out, so a device needs no
// recording support of its own and an app keeps the feature on either runtime.
import {
  capturedWebGpuCommands as observedCommands, enableWebGpuCommandRecording as enableObserver, observeDeviceCommandEncoder,
} from './vendor/webgpu/shared/command-replay-webgpu.js';

const ENCODER_FACTORIES = Object.freeze({ createCommandEncoder: 'command', createRenderBundleEncoder: 'bundle' });
// The observer watches encoders of the devices enabled on it. This one key stands
// for all devices enabled here; enabling the C provider's own device as well
// would record each of its calls twice.
const OBSERVED = Object.freeze({});
const devices = new WeakSet();
const validityChecks = [];
enableObserver(OBSERVED);

/** Let a runtime say which of its objects are invalid; the C provider marks its own. */
function addValidityCheck(isInvalid) {
  validityChecks.push(isInvalid);
}

/** The sealed recording behind a finished command buffer or bundle; undefined when it was not recorded or is invalid. */
function capturedWebGpuCommands(finished) {
  return validityChecks.some(isInvalid => isInvalid(finished)) ? undefined : observedCommands(finished);
}

/** Record the calls of one encoder. */
function observeEncoder(encoder, kind, descriptor) {
  return observeDeviceCommandEncoder(OBSERVED, encoder, kind, descriptor);
}

/** Record every encoder this device creates from now on. */
function enableWebGpuCommandRecording(device) {
  if (devices.has(device)) return;
  devices.add(device);
  for (const [factory, kind] of Object.entries(ENCODER_FACTORIES)) {
    const create = device[factory];
    if (typeof create !== 'function') continue;
    Object.defineProperty(device, factory, {
      configurable: true,
      writable: true,
      value(...args) { return observeEncoder(create.apply(device, args), kind, args[0]); },
    });
  }
}

export { addValidityCheck, capturedWebGpuCommands, enableWebGpuCommandRecording, observeEncoder };
