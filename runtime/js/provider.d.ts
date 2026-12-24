// The WebGPU types are the ambient ones of lib.dom or @webgpu/types, as in doe-gpu.
export type JSBackend = 'metal' | 'vulkan' | 'd3d12';
export type JSAdapterType = 'hardware' | 'software';

/** Options left out come from DOE_JS_BACKEND and DOE_JS_ADAPTER_TYPE, then from this machine. */
export interface JSHostOptions {
  backend?: JSBackend;
  adapterType?: JSAdapterType;
  /** An absolute path of the native library, in place of the one build-host-library.js makes. */
  abiPath?: string;
}

export interface JSHost {
  readonly backend: JSBackend;
  readonly adapterType: JSAdapterType;
  readonly host: 'node' | 'bun' | 'deno';
  readonly module: string;
  readonly libraryPath: string;
}

/** What createGPU() would use. Throws when this machine cannot run it. */
export function resolveHost(options?: JSHostOptions): JSHost;
export function createGPU(options?: JSHostOptions): GPU;

/** The WebGPU interface objects an app expects as globals. */
export const interfaces: Readonly<Record<string, Function>>;
/** Close the native side of an adapter now, unless it was asked for a device. It can give out none afterwards. */
export function releaseAdapter(adapter: GPUAdapter): void;
/** Hand a bind group's native part back now, not at garbage collection. The group is invalid afterwards. */
export function releaseBindGroup(group: GPUBindGroup): void;
export function isDevice(value: unknown): boolean;
export function isInvalid(object: unknown): boolean;
export function isLost(device: GPUDevice): boolean;
/** Submit command buffers that can run again. False when they were refused; the device has the error. */
export function submitRecorded(queue: GPUQueue, commandBuffers: readonly GPUCommandBuffer[]): boolean;
/** Whether this queue's driver compiles commands once and runs them many times. */
export function canRecordCommands(queue: GPUQueue): boolean;
/** Compile command buffers for repeated runs, which spends them. Null when they were refused; the device has the error. */
export function recordCommands(queue: GPUQueue, commandBuffers: readonly GPUCommandBuffer[]): { submit(): boolean; release(): void } | null;
export function preflightShaderSource(code: string): {
  ok: boolean; stage: string; kind: string; message: string; reasons: string[]; line?: number; column?: number;
};
