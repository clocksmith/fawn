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
type JSColorFormat = 'rgba8unorm' | 'rgba8unorm-srgb' | 'rgba8snorm' | 'rgba8uint' | 'rgba8sint' |
  'bgra8unorm' | 'bgra8unorm-srgb' | 'rgb10a2unorm' | 'rgb10a2uint' | 'rg11b10ufloat' | 'rgb9e5ufloat' |
  'rg16uint' | 'rg16sint' | 'rg16float' | 'rgba16uint' | 'rgba16sint' | 'rgba16float' |
  'r32uint' | 'r32sint' | 'r32float' | 'rg32uint' | 'rg32sint' | 'rg32float' |
  'rgba32uint' | 'rgba32sint' | 'rgba32float';
type JSColorExtent = readonly [number, number?, number?] | { width: number; height?: number; depthOrArrayLayers?: number };
type JSColorDimension = '1d' | '2d' | '3d';
type JSColorOrigin = readonly [number?, number?, number?] | { x?: number; y?: number; z?: number };
interface JSImageLayout { offset?: number; bytesPerRow?: number; rowsPerImage?: number }
interface JSTextureRegion {
  texture: JSColorTexture; origin?: JSColorOrigin; aspect?: 'all'; mipLevel?: number;
}
export interface JSColorTexture {
  label: string;
  readonly width: number; readonly height: number; readonly depthOrArrayLayers: number;
  readonly dimension: JSColorDimension; readonly format: JSColorFormat; readonly usage: number;
  readonly mipLevelCount: number; readonly sampleCount: 1;
  createView(descriptor?: Label & {
    format?: JSColorFormat; dimension?: JSColorDimension | '2d-array' | 'cube' | 'cube-array'; aspect?: 'all'; usage?: number;
    baseMipLevel?: number; mipLevelCount?: number; baseArrayLayer?: number; arrayLayerCount?: number;
  }): { label: string };
  destroy(): void;
}
type JSAddressMode = 'clamp-to-edge' | 'repeat' | 'mirror-repeat';
type JSFilterMode = 'nearest' | 'linear';
export interface JSTextureComputeDevice extends JSComputeDevice {
  createTexture(descriptor: Label & {
    size: JSColorExtent; format: JSColorFormat; usage: number; dimension?: JSColorDimension;
    mipLevelCount?: number; sampleCount?: 1; viewFormats?: readonly JSColorFormat[];
  }): JSColorTexture;
  createSampler(descriptor?: Label & {
    addressModeU?: JSAddressMode; addressModeV?: JSAddressMode; addressModeW?: JSAddressMode;
    magFilter?: JSFilterMode; minFilter?: JSFilterMode; mipmapFilter?: JSFilterMode;
    lodMinClamp?: number; lodMaxClamp?: number; maxAnisotropy?: number;
    compare?: 'never' | 'less' | 'equal' | 'less-equal' | 'greater' | 'not-equal' | 'greater-equal' | 'always';
  }): { label: string };
  createCommandEncoder(descriptor?: Label): ComputeEncoder & {
    beginRenderPass?(descriptor: Label & { maxDrawCount?: number;
      colorAttachments: Iterable<{
        view: JSColorTexture | { label: string };
        loadOp: 'clear' | 'load'; storeOp: 'store' | 'discard';
        clearValue?: readonly [number, number, number, number] | { r: number; g: number; b: number; a: number };
      }>;
    }): { label: string; pushDebugGroup(label: string): void; popDebugGroup(): void; insertDebugMarker(label: string): void; end(): void };
    copyTextureToTexture(src: JSTextureRegion, dst: JSTextureRegion, extent: JSColorExtent): void;
    copyBufferToTexture(src: JSImageLayout & { buffer: JSBuffer }, dst: JSTextureRegion, extent: JSColorExtent): void;
    copyTextureToBuffer(src: JSTextureRegion, dst: JSImageLayout & { buffer: JSBuffer }, extent: JSColorExtent): void;
  };
  queue: JSBufferDevice['queue'] & {
    writeTexture(dst: JSTextureRegion, data: ArrayBufferLike | ArrayBufferView, layout: JSImageLayout, extent: JSColorExtent): void;
  };
}
interface JSRenderPipelineDescriptor extends Label {
  layout: 'auto' | object;
  vertex: { module: JSShaderModule; entryPoint?: string; buffers?: Iterable<null | {
    arrayStride: number; stepMode?: 'vertex' | 'instance';
    attributes: Iterable<{ shaderLocation: number; format: string; offset: number }>;
  }> };
  fragment: { module: JSShaderModule; entryPoint?: string; targets: Iterable<{
    format: 'rgba8unorm'; writeMask?: number; blend?: { color: object; alpha: object };
  }> };
  primitive?: { topology?: 'point-list' | 'line-list' | 'line-strip' | 'triangle-list' | 'triangle-strip';
    stripIndexFormat?: 'uint16' | 'uint32'; frontFace?: 'ccw' | 'cw'; cullMode?: 'none' | 'front' | 'back' };
  multisample?: { count?: 1; mask?: number; alphaToCoverageEnabled?: false };
}
type JSColorCommandEncoder = ReturnType<JSTextureComputeDevice['createCommandEncoder']>;
type JSColorPassMethod = NonNullable<JSColorCommandEncoder['beginRenderPass']>;
interface JSVertexRenderPass {
  executeBundles(bundles: Iterable<Label>): void;
  setViewport(x: number, y: number, width: number, height: number, minDepth: number, maxDepth: number): void;
  setScissorRect(x: number, y: number, width: number, height: number): void;
  setBlendConstant(color: readonly [number, number, number, number] | { r: number; g: number; b: number; a: number }): void;
  setStencilReference(reference: number): void;
  setBindGroup(index: number, group: object | null, offsets?: readonly number[]): void;
  setPipeline(pipeline: JSPipeline): void;
  setVertexBuffer(slot: number, buffer: JSBuffer | null, offset?: number, size?: number): void;
  setIndexBuffer(buffer: JSBuffer, format: 'uint16' | 'uint32', offset?: number, size?: number): void;
  draw(vertexCount: number, instanceCount?: number, firstVertex?: number, firstInstance?: number): void;
  drawIndirect(indirectBuffer: JSBuffer, indirectOffset: number): void;
  drawIndexedIndirect(indirectBuffer: JSBuffer, indirectOffset: number): void;
  drawIndexed(indexCount: number, instanceCount?: number, firstIndex?: number, baseVertex?: number, firstInstance?: number): void;
}
export interface JSVulkanDevice extends JSTextureComputeDevice {
  createRenderBundleEncoder?(descriptor: Label & { colorFormats: Iterable<string | null>; sampleCount?: number;
    depthStencilFormat?: string; depthReadOnly?: boolean; stencilReadOnly?: boolean }): Omit<JSVertexRenderPass,
      'executeBundles' | 'setViewport' | 'setScissorRect' | 'setBlendConstant' | 'setStencilReference'> & Label & {
    finish(descriptor?: Label): Label; pushDebugGroup(label: string): void; popDebugGroup(): void; insertDebugMarker(label: string): void;
  };
  createRenderPipeline?(descriptor: JSRenderPipelineDescriptor): JSPipeline;
  createRenderPipelineAsync?(descriptor: JSRenderPipelineDescriptor): Promise<JSPipeline>;
  createCommandEncoder(descriptor?: Label): Omit<JSColorCommandEncoder, 'beginRenderPass'> & {
    beginRenderPass?(descriptor: Parameters<JSColorPassMethod>[0]): ReturnType<JSColorPassMethod> & JSVertexRenderPass;
  };
}
export function requestRawDevice(options: { backend: 'metal'; abiPath?: string }): Promise<JSTextureComputeDevice>;
export function requestRawDevice(options: { backend: 'vulkan'; abiPath?: string; adapterType: 'software' | 'hardware' }): Promise<JSVulkanDevice>;
export function requestRawDevice(options: { backend: 'd3d12'; abiPath?: string; adapterKind?: 'hardware' | 'warp'; dxcPath: string }): Promise<JSComputeDevice>;
export function requestRawDevice(options: { backend: 'd3d12'; abiPath?: string; adapterKind?: 'hardware' | 'warp' }): Promise<JSBufferDevice>;
interface JSAdapterInfo {
  readonly vendor: string;
  readonly architecture: string;
  readonly device: string;
  readonly description: string;
  readonly isFallbackAdapter: boolean;
}
interface JSGPU {
  requestAdapter(options?: { forceFallbackAdapter?: boolean; featureLevel?: string; powerPreference?: 'high-performance' | 'low-power' }): Promise<null | {
    readonly info: JSAdapterInfo;
    readonly limits: JSBufferDevice['limits'];
    readonly features: ReadonlySet<string>;
    requestDevice(descriptor?: Label & {
      requiredFeatures?: Iterable<string>;
      requiredLimits?: Record<string, number | undefined>;
      defaultQueue?: Label;
    }): Promise<JSVulkanDevice & { readonly adapterInfo: JSAdapterInfo }>;
  }>;
}
type JSBackend = 'metal' | 'vulkan' | 'd3d12';
type JSAdapterType = 'hardware' | 'software';
/** Options left out come from DOE_JS_BACKEND and DOE_JS_ADAPTER_TYPE, then from this machine. */
export interface JSHostOptions { backend?: JSBackend; adapterType?: JSAdapterType; abiPath?: string }
export interface JSHost {
  readonly backend: JSBackend;
  readonly adapterType: JSAdapterType;
  readonly host: 'node' | 'bun' | 'deno';
  readonly libraryPath: string;
  /** Whether the host runs on the shared WebGPU frontend. */
  readonly isShared: boolean;
}
export function createGPU(options: { backend: JSBackend; adapterType: JSAdapterType; abiPath?: string }): JSGPU;
export function resolveHost(options?: JSHostOptions): JSHost;
export function createHostGPU(options?: JSHostOptions): JSGPU & {
  readonly wgslLanguageFeatures: ReadonlySet<string>;
  getPreferredCanvasFormat(): 'bgra8unorm' | 'rgba8unorm';
};
/** The WebGPU interface objects an app expects as globals. */
export function hostInterfaces(host: JSHost): Readonly<Record<string, Function>>;
export function isDevice(value: unknown): boolean;
export function isInvalid(object: unknown): boolean;
export function isLost(device: unknown): boolean;
/** Submit command buffers that can run again. False when they were refused; the device has the error. */
export function submitRecorded(queue: unknown, commandBuffers: readonly unknown[]): boolean;
export function preflightShaderSource(code: string): {
  ok: boolean; stage: string; kind: string; message: string; reasons: string[]; line?: number; column?: number;
};
