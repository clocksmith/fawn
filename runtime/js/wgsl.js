// Public WGSL compiler entry points. No native compiler dependency.
import { denseSlots, emitMetal } from './wgsl-msl.js';
import { checkWGSL } from './wgsl-check.js';
import { LANGUAGE_FEATURES } from './wgsl-names.js';
import { entryMetadata, resolveWGSL } from './wgsl-resolve.js';
export { createWGSLModule, reflectWGSL } from './wgsl-module.js';
export { generateHLSL } from './wgsl-hlsl.js';
export { generateMSL } from './wgsl-msl.js';
export { generateSPIRV } from './wgsl-spirv.js';
export { WGSLError } from './wgsl-error.js';

export function compileWGSL(source, entryPoint = 'main', stage = 'compute', constants) {
  const ir = resolveWGSL(source, entryPoint, stage, constants);
  return { msl: emitMetal(ir, denseSlots(ir.bindings)), ...entryMetadata(ir) };
}

/** Language features for `navigator.gpu.wgslLanguageFeatures`. */
export const WGSL_LANGUAGE_FEATURES = LANGUAGE_FEATURES;

/** Validate the whole module and list the entry points a pipeline can select. */
export function validateWGSLEntryPoints(source) {
  return checkWGSL(source).entryPoints.map(({ name, stage }) => ({ name, stage }));
}

export function validateWGSL(source) {
  return validateWGSLEntryPoints(source).map(entry => entry.name);
}
