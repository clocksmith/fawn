// Capture and replay with ordinary WebGPU receivers and native resource objects.
import { COMMAND_METHODS, PASS_KINDS, createCommandRecording, mapCommandValue } from './command-recording.js';
import { isInvalidResource } from './resource-lifecycle.js';

const devices = new WeakSet();
const recordings = new WeakMap();

function enableWebGpuCommandRecording(device) {
  devices.add(device);
}

function capturedWebGpuCommands(commandBufferOrBundle) {
  return recordings.get(commandBufferOrBundle);
}

function observeDeviceCommandEncoder(device, encoder, kind, descriptor) {
  if (devices.has(device)) {
    observeWebGpuCommandEncoder(encoder, kind, descriptor,
      (result, recording) => recordings.set(result, recording));
  }
  return encoder;
}

function observeWebGpuCommandEncoder(encoder, kind, descriptor, onFinish) {
  // Defer to the existing encoder on each call so validation retains its scope.
  let recording;
  try { recording = createCommandRecording(kind, descriptor); }
  catch { return encoder; }
  function observe(receiver, target, receiverKind) {
    // Byte-addressed immediate data has a separate snapshot contract. A
    // recording containing that extension cannot masquerade as a complete batch.
    if (typeof receiver.setImmediates === 'function') {
      const setImmediates = receiver.setImmediates;
      Object.defineProperty(receiver, 'setImmediates', {
        configurable: true, writable: true, value(...args) {
          recording = undefined;
          return setImmediates.apply(receiver, args);
        },
      });
    }
    for (const method of COMMAND_METHODS[receiverKind]) {
      const invoke = receiver[method];
      if (typeof invoke !== 'function') continue;
      Object.defineProperty(receiver, method, { configurable: true, writable: true, value(...args) {
        const child = invoke.apply(receiver, args);
        if (!recording) return child;
        const childKind = Object.hasOwn(PASS_KINDS, method) ? PASS_KINDS[method] : undefined;
        let result;
        try { result = recording.append(target, method, args, childKind); }
        catch {
          recording = undefined;
          return child;
        }
        return childKind === undefined ? child : observe(child, result, childKind);
      } });
    }
    if (target === 0) {
      const finish = receiver.finish;
      Object.defineProperty(receiver, 'finish', { configurable: true, writable: true, value(finishDescriptor) {
        const result = finish.call(receiver, finishDescriptor);
        if (!recording) return result;
        const completed = recording;
        recording = undefined;
        if (isInvalidResource(result)) return result;
        try { onFinish(result, completed.seal(finishDescriptor)); }
        catch { /* Accessor-based descriptors still execute normally through WebGPU. */ }
        return result;
      } });
    }
    return receiver;
  }
  return observe(encoder, 0, kind);
}

function replayWebGpuCommandRecording(device, recording, rebindResource = (resource) => resource) {
  const { kind, encoderDescriptor, finishDescriptor, commands } = recording;
  if (kind !== 'command' && kind !== 'bundle') throw new TypeError('Unknown WebGPU encoder kind.');
  const encoder = kind === 'bundle'
    ? device.createRenderBundleEncoder(encoderDescriptor)
    : device.createCommandEncoder(encoderDescriptor);
  const targets = new Map([[0, { encoder, kind }]]);
  for (const { target, method, args, result } of commands) {
    const receiver = targets.get(target);
    if (!receiver || !COMMAND_METHODS[receiver.kind].has(method)
        || typeof receiver.encoder[method] !== 'function') {
      throw new TypeError(`Unsupported WebGPU recording command: ${method}.`);
    }
    const childKind = Object.hasOwn(PASS_KINDS, method) ? PASS_KINDS[method] : undefined;
    if (childKind !== undefined
        && (!Number.isSafeInteger(result) || result < 1 || targets.has(result))) {
      throw new TypeError('Invalid WebGPU recording pass target.');
    }
    const child = receiver.encoder[method](...mapCommandValue(args, rebindResource));
    if (childKind !== undefined) targets.set(result, { encoder: child, kind: childKind });
    if (method === 'end') targets.delete(target);
  }
  return encoder.finish(finishDescriptor);
}

export {
  capturedWebGpuCommands, enableWebGpuCommandRecording, observeDeviceCommandEncoder,
  replayWebGpuCommandRecording,
};
