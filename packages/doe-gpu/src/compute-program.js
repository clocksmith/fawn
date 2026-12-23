// Node entry for managed compute programs and optional Doe recordings.
import { javascriptProgramProvider } from './compute-program-javascript.js';
import { nativeProgramProvider } from './compute-program-native.js';
import {
  DEFAULT_DISPATCH_POLICY, normalizeDispatchPolicy, planDispatchBatches,
} from './compute-program-policy.js';
import { nodeProgramPlatform } from './compute-program-platform-node.js';
import { identifyComputeProgram, planProgram, prepareProgram } from './compute-program-session.js';

const platform = Object.freeze({
  ...nodeProgramPlatform,
  nativeProgramProvider: device => nativeProgramProvider(device) ?? javascriptProgramProvider(device),
});

function planComputeProgram(descriptor) {
  return planProgram(descriptor, platform.schema);
}

/** Prepare a fixed-shape program on the device and execution path supplied by the caller. */
function prepareComputeProgram(device, descriptor, options) {
  return prepareProgram(platform, device, descriptor, options);
}

function validateComputeProgram(value) {
  return identifyComputeProgram(value, platform);
}

export {
  DEFAULT_DISPATCH_POLICY, normalizeDispatchPolicy, planDispatchBatches,
  planComputeProgram, prepareComputeProgram, validateComputeProgram,
};
