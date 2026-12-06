export interface JSBuffer {
  label: string;
  readonly size: number;
  readonly usage: number;
  readonly mapState: 'unmapped' | 'pending' | 'mapped';
  mapAsync(mode: number, offset?: number, size?: number): Promise<void>;
  getMappedRange(offset?: number, size?: number): ArrayBuffer;
  unmap(): void;
  destroy(): void;
}

interface Label { label?: string }
interface BufferBinding { buffer: JSBuffer; offset?: number; size?: number }
interface ComputePass {
  setPipeline(pipeline: JSPipeline): void;
  setBindGroup(index: number, group: object | null, offsets?: readonly number[]): void;
  dispatchWorkgroups(x: number, y?: number, z?: number): void;
  end(): void;
}
interface CopyEncoder {
  clearBuffer(buffer: JSBuffer, offset?: number, size?: number): void;
  copyBufferToBuffer(src: JSBuffer, dst: JSBuffer, size?: number): void;
  copyBufferToBuffer(src: JSBuffer, srcOffset: number, dst: JSBuffer, dstOffset: number, size?: number): void;
  finish(descriptor?: Label): object;
}
interface ComputeEncoder extends CopyEncoder {
  beginComputePass(descriptor?: Label): ComputePass;
}
interface JSPipeline { label: string; getBindGroupLayout(index: number): object }
interface PipelineDescriptor extends Label {
  layout: 'auto';
  compute: { module: object; entryPoint?: string };
}
interface JSShaderModule {
  label: string;
  getCompilationInfo(): Promise<{ messages: ReadonlyArray<{ type: string; message: string }> }>;
}
export interface JSBufferDevice extends EventTarget {
  readonly limits: { readonly maxBufferSize: number; readonly maxComputeWorkgroupsPerDimension: number };
  readonly lost: Promise<{ readonly reason: string; readonly message: string }>;
  onuncapturederror: ((event: Event & { readonly error: Error }) => void) | null;
  pushErrorScope(filter: 'validation' | 'out-of-memory' | 'internal'): void;
  popErrorScope(): Promise<Error | null>;
  createBuffer(descriptor: Label & { size: number; usage: number; mappedAtCreation?: boolean }): JSBuffer;
  createCommandEncoder(descriptor?: Label): CopyEncoder;
  queue: {
    writeBuffer(buffer: JSBuffer, offset: number, data: ArrayBufferLike | ArrayBufferView, dataOffset?: number, size?: number): void;
    submit(commands: Iterable<object>): void;
    onSubmittedWorkDone(): Promise<void>;
  };
  destroy(): void;
}
export interface JSComputeDevice extends JSBufferDevice {
  createCommandEncoder(descriptor?: Label): ComputeEncoder;
  createShaderModule(descriptor: Label & { code: string }): JSShaderModule;
  createComputePipeline(descriptor: PipelineDescriptor): JSPipeline;
  createComputePipelineAsync(descriptor: PipelineDescriptor): Promise<JSPipeline>;
  createBindGroup(descriptor: Label & { layout: object; entries: Iterable<{ binding: number; resource: BufferBinding }> }): object;
}
export function requestRawDevice(options: { backend: 'metal'; abiPath?: string }): Promise<JSComputeDevice>;
export function requestRawDevice(options: { backend: 'vulkan'; abiPath?: string; adapterType: 'software' | 'hardware' }): Promise<JSComputeDevice>;
export function requestRawDevice(options: { backend: 'd3d12'; abiPath?: string; adapterKind?: 'hardware' | 'warp' }): Promise<JSBufferDevice>;
