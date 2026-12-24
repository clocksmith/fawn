// Public WGSL compiler entry points. No native compiler dependency.
import { emitMetal } from './wgsl-msl.js';
import { HLSL_TARGET } from './wgsl-hlsl-target.js';
import { MSL_TARGET } from './wgsl-msl-target.js';
import { SPIRV_ROBUST_TARGET, SPIRV_TARGET } from './wgsl-spirv-target.js';
import { checkWGSL } from './wgsl-check.js';
import { LANGUAGE_FEATURES } from './wgsl-names.js';
import { buildProgram } from './wgsl-program.js';
import { entryMetadata } from './wgsl-reflect.js';
export { createWGSLModule, reflectWGSL } from './wgsl-module.js';
export { generateHLSL } from './wgsl-hlsl.js';
export { generateMSL } from './wgsl-msl.js';
export { generateSPIRV } from './wgsl-spirv.js';
export { WGSLError } from './wgsl-error.js';
export { HLSL_TARGET, MSL_TARGET, SPIRV_ROBUST_TARGET, SPIRV_TARGET };

/** Parse, check and generate Metal source in one call. */
export function compileWGSL(source, entryPoint = 'main', stage = 'compute', constants) {
  const program = buildProgram(checkWGSL(source), { stage, entryPoint, constants }, MSL_TARGET);
  return { msl: emitMetal(program).msl, ...entryMetadata(program) };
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
