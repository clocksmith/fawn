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
  layout: 'auto' | object;
  compute: { module: object; entryPoint?: string };
}
interface JSShaderModule {
  label: string;
  getCompilationInfo(): Promise<{ messages: ReadonlyArray<{ type: string; message: string }> }>;
}
export interface JSBufferDevice extends EventTarget {
  readonly limits: Record<string, number> & {
    readonly maxBufferSize: number;
    readonly maxComputeWorkgroupsPerDimension: number;
  };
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
  createBindGroupLayout(descriptor: Label & { entries: Iterable<{
    binding: number; visibility: number;
    buffer: { type: 'storage' | 'read-only-storage'; hasDynamicOffset?: false; minBindingSize?: number };
  }> }): object;
  createPipelineLayout(descriptor: Label & { bindGroupLayouts: Iterable<object | null> }): object;
  createComputePipeline(descriptor: PipelineDescriptor): JSPipeline;
  createComputePipelineAsync(descriptor: PipelineDescriptor): Promise<JSPipeline>;
  createBindGroup(descriptor: Label & { layout: object; entries: Iterable<{ binding: number; resource: BufferBinding }> }): object;
}
export type JS2DExtent = readonly [number, number?, 1?] | { width: number; height?: number; depthOrArrayLayers?: 1 };
type JS2DOrigin = readonly [number?, number?, 0?] | { x?: number; y?: number; z?: 0 };
interface JSImageLayout { offset?: number; bytesPerRow?: number; rowsPerImage?: number }
interface JSTextureRegion {
  texture: JSColorTexture; origin?: JS2DOrigin; aspect?: 'all'; mipLevel?: 0;
}
export interface JSColorTexture {
  label: string;
  readonly width: number; readonly height: number; readonly depthOrArrayLayers: 1;
  readonly dimension: '2d'; readonly format: 'rgba8unorm'; readonly usage: number;
  readonly mipLevelCount: 1; readonly sampleCount: 1;
  createView(descriptor?: Label & {
    format?: 'rgba8unorm'; dimension?: '2d'; aspect?: 'all'; usage?: number;
    baseMipLevel?: 0; mipLevelCount?: 1; baseArrayLayer?: 0; arrayLayerCount?: 1;
  }): { label: string };
  destroy(): void;
}
type JSAddressMode = 'clamp-to-edge' | 'repeat' | 'mirror-repeat';
type JSFilterMode = 'nearest' | 'linear';
export interface JSTextureComputeDevice extends JSComputeDevice {
  createTexture(descriptor: Label & {
    size: JS2DExtent; format: 'rgba8unorm'; usage: number; dimension?: '2d';
    mipLevelCount?: 1; sampleCount?: 1; viewFormats?: readonly [];
  }): JSColorTexture;
  createSampler(descriptor?: Label & {
    addressModeU?: JSAddressMode; addressModeV?: JSAddressMode; addressModeW?: JSAddressMode;
    magFilter?: JSFilterMode; minFilter?: JSFilterMode; mipmapFilter?: JSFilterMode;
    lodMinClamp?: number; lodMaxClamp?: number; maxAnisotropy?: number;
    compare?: 'never' | 'less' | 'equal' | 'less-equal' | 'greater' | 'not-equal' | 'greater-equal' | 'always';
  }): { label: string };
  createCommandEncoder(descriptor?: Label): ComputeEncoder & {
    beginRenderPass?(descriptor: Label & {
      colorAttachments: Iterable<{
        view: JSColorTexture | { label: string };
        loadOp: 'clear' | 'load'; storeOp: 'store' | 'discard';
        clearValue?: readonly [number, number, number, number] | { r: number; g: number; b: number; a: number };
      }>;
    }): { label: string; pushDebugGroup(label: string): void; popDebugGroup(): void; insertDebugMarker(label: string): void; end(): void };
    copyBufferToTexture(src: JSImageLayout & { buffer: JSBuffer }, dst: JSTextureRegion, extent: JS2DExtent): void;
    copyTextureToBuffer(src: JSTextureRegion, dst: JSImageLayout & { buffer: JSBuffer }, extent: JS2DExtent): void;
  };
  queue: JSBufferDevice['queue'] & {
    writeTexture(dst: JSTextureRegion, data: ArrayBufferLike | ArrayBufferView, layout: JSImageLayout, extent: JS2DExtent): void;
  };
}
export function requestRawDevice(options: { backend: 'metal'; abiPath?: string }): Promise<JSTextureComputeDevice>;
export function requestRawDevice(options: { backend: 'vulkan'; abiPath?: string; adapterType: 'software' | 'hardware' }): Promise<JSTextureComputeDevice>;
export function requestRawDevice(options: { backend: 'd3d12'; abiPath?: string; adapterKind?: 'hardware' | 'warp'; dxcPath: string }): Promise<JSComputeDevice>;
export function requestRawDevice(options: { backend: 'd3d12'; abiPath?: string; adapterKind?: 'hardware' | 'warp' }): Promise<JSBufferDevice>;
interface JSAdapterInfo {
  readonly vendor: string;
  readonly architecture: string;
  readonly device: string;
  readonly description: string;
  readonly isFallbackAdapter: boolean;
}
export function createGPU(options: { backend: 'vulkan'; adapterType: 'software' | 'hardware'; abiPath?: string }): {
  requestAdapter(options?: { forceFallbackAdapter?: boolean; featureLevel?: string; powerPreference?: 'high-performance' | 'low-power' }): Promise<null | {
    readonly info: JSAdapterInfo;
    readonly limits: JSBufferDevice['limits'];
    readonly features: ReadonlySet<string>;
    requestDevice(descriptor?: Label & {
      requiredFeatures?: Iterable<string>;
      requiredLimits?: Record<string, number | undefined>;
      defaultQueue?: Label;
    }): Promise<JSTextureComputeDevice & { readonly adapterInfo: JSAdapterInfo }>;
  }>;
};
