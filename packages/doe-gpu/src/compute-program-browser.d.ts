import type {
  ComputeProgram, ComputeProgramDescriptor, ComputeProgramPlan, ComputeProgramUpdateAssessment,
} from './compute-program.js';

export { planComputeProgram } from './compute-program.js';

export interface BrowserComputeProgram extends Omit<ComputeProgram, 'assessUpdate' | 'update'> {
  /** Web Crypto computes the next descriptor hash asynchronously. */
  assessUpdate(descriptor: ComputeProgramDescriptor): Promise<ComputeProgramUpdateAssessment>;
  update(
    descriptor: ComputeProgramDescriptor,
    options?: Parameters<ComputeProgram['update']>[1],
  ): Promise<BrowserComputeProgram>;
}

/** Use the supplied standard WebGPU device and own the program's buffers until close. */
export function prepareComputeProgram(
  device: any,
  descriptor: ComputeProgramDescriptor,
  options?: { execution?: 'webgpu'; gpuTiming?: 'off' | 'timestamp-query'; readback?: 'output' | 'none' },
): Promise<BrowserComputeProgram>;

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
