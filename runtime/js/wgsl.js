// Public WGSL compiler entry points. No native compiler dependency.
import { denseSlots, emitMetal } from './wgsl-msl.js';
import { entryMetadata, resolveWGSL } from './wgsl-resolve.js';
export { createWGSLModule, reflectWGSL } from './wgsl-module.js';
export { generateHLSL } from './wgsl-hlsl.js';
export { generateMSL } from './wgsl-msl.js';
export { generateSPIRV } from './wgsl-spirv.js';
export { validateWGSL, validateWGSLEntryPoints } from './wgsl-resolve.js';
export { WGSLError } from './wgsl-parse.js';

export function compileWGSL(source, entryPoint = 'main', stage = 'compute', constants) {
  const ir = resolveWGSL(source, entryPoint, stage, constants);
  return { msl: emitMetal(ir, denseSlots(ir.bindings)), ...entryMetadata(ir) };
}
