import type { ComputeProgramDescriptor, ComputeProgramPlan } from './compute-program.js';

export { planComputeProgram } from './compute-program.js';

/** Device and caller-owned buffers must be standard WebGPU objects from the same device. */
export function prepareComputeProgramCommands(
  device: any,
  descriptor: ComputeProgramDescriptor,
  buffers: ReadonlyMap<string, { readonly size: number; readonly usage: number }>,
): Promise<{
  readonly plan: ComputeProgramPlan;
  /** Produces a fresh GPUCommandBuffer. Upload, submission and readback are caller-owned. */
  encode(): any;
}>;
