/* SPDX-License-Identifier: MIT
 * doe_napi_globals.c — Global variable definitions and library loading for doe_napi.
 *
 * Defines all function pointer globals, shared state globals, native-direct
 * method ref globals, and the doe_load_library N-API callback that resolves
 * symbols from the Doe shared library at runtime.
 */

#include "doe_napi_internal.h"
#include "doe_napi_library.h"
#include "doe_napi_pipeline.h"

#ifdef _WIN32
static SRWLOCK library_mutex = SRWLOCK_INIT;
static void library_lock(void) { AcquireSRWLockExclusive(&library_mutex); }
static void library_unlock(void) { ReleaseSRWLockExclusive(&library_mutex); }
#else
#include <pthread.h>
static pthread_mutex_t library_mutex = PTHREAD_MUTEX_INITIALIZER;
static void library_lock(void) { pthread_mutex_lock(&library_mutex); }
static void library_unlock(void) { pthread_mutex_unlock(&library_mutex); }
#endif

/* ================================================================
 * Function pointer definitions — DECL_PFN extern decls are in the header;
 * these are the actual storage definitions.
 * ================================================================ */

PFN_wgpuCreateInstance pfn_wgpuCreateInstance = NULL;
PFN_wgpuInstanceRelease pfn_wgpuInstanceRelease = NULL;
PFN_wgpuInstanceRequestAdapter pfn_wgpuInstanceRequestAdapter = NULL;
PFN_wgpuInstanceWaitAny pfn_wgpuInstanceWaitAny = NULL;
PFN_wgpuInstanceProcessEvents pfn_wgpuInstanceProcessEvents = NULL;
PFN_wgpuAdapterRelease pfn_wgpuAdapterRelease = NULL;
PFN_wgpuAdapterHasFeature pfn_wgpuAdapterHasFeature = NULL;
PFN_wgpuInstanceHasWGSLLanguageFeature pfn_wgpuInstanceHasWGSLLanguageFeature = NULL;
PFN_wgpuAdapterGetInfo pfn_wgpuAdapterGetInfo = NULL;
PFN_wgpuAdapterGetLimits pfn_wgpuAdapterGetLimits = NULL;
PFN_wgpuAdapterInfoFreeMembers pfn_wgpuAdapterInfoFreeMembers = NULL;
PFN_wgpuAdapterRequestDevice pfn_wgpuAdapterRequestDevice = NULL;
PFN_wgpuDeviceRelease pfn_wgpuDeviceRelease = NULL;
PFN_wgpuDeviceHasFeature pfn_wgpuDeviceHasFeature = NULL;
PFN_wgpuDeviceGetLimits pfn_wgpuDeviceGetLimits = NULL;
PFN_wgpuDeviceGetQueue pfn_wgpuDeviceGetQueue = NULL;
PFN_wgpuInstanceCreateSurface pfn_wgpuInstanceCreateSurface = NULL;
PFN_wgpuSurfaceGetCapabilities pfn_wgpuSurfaceGetCapabilities = NULL;
PFN_wgpuSurfaceConfigure pfn_wgpuSurfaceConfigure = NULL;
PFN_wgpuSurfaceGetCurrentTexture pfn_wgpuSurfaceGetCurrentTexture = NULL;
PFN_wgpuSurfacePresent pfn_wgpuSurfacePresent = NULL;
PFN_wgpuSurfaceUnconfigure pfn_wgpuSurfaceUnconfigure = NULL;
PFN_wgpuSurfaceRelease pfn_wgpuSurfaceRelease = NULL;
PFN_wgpuSurfaceCapabilitiesFreeMembers pfn_wgpuSurfaceCapabilitiesFreeMembers = NULL;
PFN_wgpuDeviceCreateBuffer pfn_wgpuDeviceCreateBuffer = NULL;
PFN_wgpuDeviceCreateShaderModule pfn_wgpuDeviceCreateShaderModule = NULL;
PFN_wgpuShaderModuleRelease pfn_wgpuShaderModuleRelease = NULL;
PFN_wgpuDeviceCreateComputePipeline pfn_wgpuDeviceCreateComputePipeline = NULL;
PFN_wgpuDeviceCreateComputePipelineAsync pfn_wgpuDeviceCreateComputePipelineAsync = NULL;
PFN_wgpuComputePipelineRelease pfn_wgpuComputePipelineRelease = NULL;
PFN_wgpuComputePipelineGetBindGroupLayout pfn_wgpuComputePipelineGetBindGroupLayout = NULL;
PFN_wgpuDeviceCreateBindGroupLayout pfn_wgpuDeviceCreateBindGroupLayout = NULL;
PFN_wgpuBindGroupLayoutRelease pfn_wgpuBindGroupLayoutRelease = NULL;
PFN_wgpuDeviceCreateBindGroup pfn_wgpuDeviceCreateBindGroup = NULL;
PFN_wgpuBindGroupRelease pfn_wgpuBindGroupRelease = NULL;
PFN_wgpuDeviceCreatePipelineLayout pfn_wgpuDeviceCreatePipelineLayout = NULL;
PFN_wgpuPipelineLayoutRelease pfn_wgpuPipelineLayoutRelease = NULL;
PFN_wgpuDeviceCreateCommandEncoder pfn_wgpuDeviceCreateCommandEncoder = NULL;
PFN_wgpuCommandEncoderRelease pfn_wgpuCommandEncoderRelease = NULL;
PFN_wgpuCommandEncoderBeginComputePass pfn_wgpuCommandEncoderBeginComputePass = NULL;
PFN_wgpuCommandEncoderCopyBufferToBuffer pfn_wgpuCommandEncoderCopyBufferToBuffer = NULL;
PFN_wgpuCommandEncoderCopyBufferToTexture pfn_wgpuCommandEncoderCopyBufferToTexture = NULL;
PFN_wgpuCommandEncoderCopyTextureToBuffer pfn_wgpuCommandEncoderCopyTextureToBuffer = NULL;
PFN_wgpuQueueWriteTexture pfn_wgpuQueueWriteTexture = NULL;
PFN_doeNativeCommandEncoderCopyBufferToTexture pfn_doeNativeCommandEncoderCopyBufferToTexture = NULL;
PFN_doeNativeCommandEncoderCopyTextureToBuffer pfn_doeNativeCommandEncoderCopyTextureToBuffer = NULL;
PFN_wgpuCommandEncoderFinish pfn_wgpuCommandEncoderFinish = NULL;
PFN_wgpuComputePassEncoderSetPipeline pfn_wgpuComputePassEncoderSetPipeline = NULL;
PFN_wgpuComputePassEncoderSetBindGroup pfn_wgpuComputePassEncoderSetBindGroup = NULL;
PFN_wgpuComputePassEncoderDispatchWorkgroups pfn_wgpuComputePassEncoderDispatchWorkgroups = NULL;
PFN_doeNativeComputePassDispatchBound pfn_doeNativeComputePassDispatchBound = NULL;
PFN_wgpuComputePassEncoderDispatchWorkgroupsIndirect pfn_wgpuComputePassEncoderDispatchWorkgroupsIndirect = NULL;
PFN_doeNativeComputePassDispatchIndirect pfn_doeNativeComputePassDispatchIndirect = NULL;
PFN_wgpuComputePassEncoderEnd pfn_wgpuComputePassEncoderEnd = NULL;
PFN_wgpuComputePassEncoderRelease pfn_wgpuComputePassEncoderRelease = NULL;
PFN_wgpuQueueSubmit pfn_wgpuQueueSubmit = NULL;
PFN_wgpuQueueWriteBuffer pfn_wgpuQueueWriteBuffer = NULL;
PFN_doeNativeQueueWriteBuffer pfn_doeNativeQueueWriteBuffer = NULL;
PFN_doeNativeQueueWriteBufferBatch pfn_doeNativeQueueWriteBufferBatch = NULL;
PFN_doeNativeQueueWriteBufferBatchDataPtrs pfn_doeNativeQueueWriteBufferBatchDataPtrs = NULL;
PFN_wgpuQueueOnSubmittedWorkDone pfn_wgpuQueueOnSubmittedWorkDone = NULL;
PFN_wgpuQueueRelease pfn_wgpuQueueRelease = NULL;
PFN_wgpuBufferRelease pfn_wgpuBufferRelease = NULL;
PFN_wgpuBufferDestroy pfn_wgpuBufferDestroy = NULL;
PFN_wgpuBufferUnmap pfn_wgpuBufferUnmap = NULL;
PFN_wgpuBufferGetConstMappedRange pfn_wgpuBufferGetConstMappedRange = NULL;
PFN_wgpuBufferGetMappedRange pfn_wgpuBufferGetMappedRange = NULL;
PFN_doeNativeBufferGetMapState pfn_doeNativeBufferGetMapState = NULL;
PFN_wgpuCommandBufferRelease pfn_wgpuCommandBufferRelease = NULL;
PFN_wgpuDeviceCreateTexture pfn_wgpuDeviceCreateTexture = NULL;
PFN_wgpuTextureCreateView pfn_wgpuTextureCreateView = NULL;
PFN_wgpuTextureRelease pfn_wgpuTextureRelease = NULL;
PFN_wgpuTextureDestroy pfn_wgpuTextureDestroy = NULL;
PFN_wgpuTextureViewRelease pfn_wgpuTextureViewRelease = NULL;
PFN_wgpuDeviceCreateSampler pfn_wgpuDeviceCreateSampler = NULL;
PFN_wgpuSamplerRelease pfn_wgpuSamplerRelease = NULL;
PFN_wgpuDeviceCreateRenderPipeline pfn_wgpuDeviceCreateRenderPipeline = NULL;
PFN_wgpuDeviceCreateRenderPipelineAsync pfn_wgpuDeviceCreateRenderPipelineAsync = NULL;
PFN_wgpuRenderPipelineRelease pfn_wgpuRenderPipelineRelease = NULL;
PFN_wgpuRenderPipelineGetBindGroupLayout pfn_wgpuRenderPipelineGetBindGroupLayout = NULL;
PFN_wgpuCommandEncoderBeginRenderPass pfn_wgpuCommandEncoderBeginRenderPass = NULL;
PFN_wgpuRenderPassEncoderSetPipeline pfn_wgpuRenderPassEncoderSetPipeline = NULL;
PFN_wgpuRenderPassEncoderSetBindGroup pfn_wgpuRenderPassEncoderSetBindGroup = NULL;
PFN_wgpuRenderPassEncoderSetVertexBuffer pfn_wgpuRenderPassEncoderSetVertexBuffer = NULL;
PFN_wgpuRenderPassEncoderSetIndexBuffer pfn_wgpuRenderPassEncoderSetIndexBuffer = NULL;
PFN_wgpuRenderPassEncoderDraw pfn_wgpuRenderPassEncoderDraw = NULL;
PFN_wgpuRenderPassEncoderDrawIndexed pfn_wgpuRenderPassEncoderDrawIndexed = NULL;
PFN_wgpuRenderPassEncoderEnd pfn_wgpuRenderPassEncoderEnd = NULL;
PFN_wgpuRenderPassEncoderRelease pfn_wgpuRenderPassEncoderRelease = NULL;
PFN_doeNativeAdapterGetLimits pfn_doeNativeAdapterGetLimits = NULL;
PFN_doeNativeDeviceGetLimits pfn_doeNativeDeviceGetLimits = NULL;
PFN_doeNativeAdapterHasFeature pfn_doeNativeAdapterHasFeature = NULL;
PFN_doeNativeDeviceHasFeature pfn_doeNativeDeviceHasFeature = NULL;
PFN_doeNativeCopyLastErrorMessage pfn_doeNativeCopyLastErrorMessage = NULL;
PFN_doeNativeCopyLastErrorStage pfn_doeNativeCopyLastErrorStage = NULL;
PFN_doeNativeCopyLastErrorKind pfn_doeNativeCopyLastErrorKind = NULL;
PFN_doeNativeGetLastErrorLine pfn_doeNativeGetLastErrorLine = NULL;
PFN_doeNativeGetLastErrorColumn pfn_doeNativeGetLastErrorColumn = NULL;
PFN_doeNativeCheckShaderSource pfn_doeNativeCheckShaderSource = NULL;
PFN_doeNativeShaderModuleGetBindings pfn_doeNativeShaderModuleGetBindings = NULL;
PFN_doeNativeShaderModuleGetBindingsForEntryPoint pfn_doeNativeShaderModuleGetBindingsForEntryPoint = NULL;
PFN_doeNativeAdapterRequestDevice pfn_doeNativeAdapterRequestDevice = NULL;
PFN_doeNativeInstanceCreateAdapter pfn_doeNativeInstanceCreateAdapter = NULL;
PFN_doeRequestAdapterFlat pfn_doeRequestAdapterFlat = NULL;
PFN_doeRequestDeviceFlat pfn_doeRequestDeviceFlat = NULL;
PFN_doeNativeDeviceCreateBufferBindGroupLayoutFlat4 pfn_doeNativeDeviceCreateBufferBindGroupLayoutFlat4 = NULL;
PFN_doeNativeDeviceCreateBufferBindGroupFlat4 pfn_doeNativeDeviceCreateBufferBindGroupFlat4 = NULL;
PFN_doeNativeDeviceCreatePipelineLayoutOne pfn_doeNativeDeviceCreatePipelineLayoutOne = NULL;
PFN_doeNativePipelineAdoptAutoBindGroupLayout pfn_doeNativePipelineAdoptAutoBindGroupLayout = NULL;
PFN_doeNativePackagePipelineCacheFlush pfn_doeNativePackagePipelineCacheFlush = NULL;
PFN_doeNativeWaitSubmittedWork pfn_doeNativeWaitSubmittedWork = NULL;
PFN_doeNativeQueueFlush pfn_doeNativeQueueFlush = NULL;
PFN_doeNativeQueueFlushBreakdown pfn_doeNativeQueueFlushBreakdown = NULL;
PFN_doeNativeQueueSyncInfo pfn_doeNativeQueueSyncInfo = NULL;
PFN_doeNativeQueueBundle pfn_doeNativeQueueBundle = NULL;
PFN_doeNativeQueueHandOver pfn_doeNativeQueueHandOver = NULL;
PFN_doeNativeQueuePipelineCacheInfo pfn_doeNativeQueuePipelineCacheInfo = NULL;
PFN_doeNativeQueuePipelineCacheWarmupCount pfn_doeNativeQueuePipelineCacheWarmupCount = NULL;
PFN_doeNativeQueuePipelineCacheWarmupNs pfn_doeNativeQueuePipelineCacheWarmupNs = NULL;
PFN_doeNativeQueuePipelineCacheFlush pfn_doeNativeQueuePipelineCacheFlush = NULL;
PFN_doeNativeQueueFamilyPolicyCode pfn_doeNativeQueueFamilyPolicyCode = NULL;
PFN_doeNativeQueueDeferredSubmissionSyncPolicyCode pfn_doeNativeQueueDeferredSubmissionSyncPolicyCode = NULL;
PFN_doeNativeQueueFamilyKindCode pfn_doeNativeQueueFamilyKindCode = NULL;
PFN_doeNativeQueueFamilyIndex pfn_doeNativeQueueFamilyIndex = NULL;
PFN_doeNativeQueueFamilyQueueCount pfn_doeNativeQueueFamilyQueueCount = NULL;
PFN_doeNativeQueueFamilyTimestampValidBits pfn_doeNativeQueueFamilyTimestampValidBits = NULL;
PFN_doeNativeQueueFamilySupportsGraphics pfn_doeNativeQueueFamilySupportsGraphics = NULL;
PFN_doeNativeComputeDispatchFlush pfn_doeNativeComputeDispatchFlush = NULL;
PFN_doeNativeComputeDispatchFlushBreakdown pfn_doeNativeComputeDispatchFlushBreakdown = NULL;
PFN_doeNativeComputeDispatchBatchFlush pfn_doeNativeComputeDispatchBatchFlush = NULL;
PFN_doeNativeComputeDispatchBatchCopyFlush pfn_doeNativeComputeDispatchBatchCopyFlush = NULL;
PFN_doeNativeComputeDispatchBatchCopyFlushBreakdown pfn_doeNativeComputeDispatchBatchCopyFlushBreakdown = NULL;
PFN_doeNativeComputePrewarmDispatchBindings pfn_doeNativeComputePrewarmDispatchBindings = NULL;
PFN_doeNativeDeviceCreateQuerySet pfn_doeNativeDeviceCreateQuerySet = NULL;
PFN_doeNativeCommandEncoderWriteTimestamp pfn_doeNativeCommandEncoderWriteTimestamp = NULL;
PFN_doeNativeCommandEncoderResolveQuerySet pfn_doeNativeCommandEncoderResolveQuerySet = NULL;
PFN_doeNativeQuerySetDestroy pfn_doeNativeQuerySetDestroy = NULL;
PFN_doeNativeQuerySetRelease pfn_doeNativeQuerySetRelease = NULL;
PFN_wgpuRenderPassEncoderSetViewport pfn_wgpuRenderPassEncoderSetViewport = NULL;
PFN_wgpuQuerySetSetLabel pfn_wgpuQuerySetSetLabel = NULL;
PFN_wgpuRenderPassEncoderSetScissorRect pfn_wgpuRenderPassEncoderSetScissorRect = NULL;
PFN_wgpuRenderPassEncoderSetBlendConstant pfn_wgpuRenderPassEncoderSetBlendConstant = NULL;
PFN_wgpuComputePassEncoderSetImmediates pfn_wgpuComputePassEncoderSetImmediates = NULL;
PFN_wgpuRenderPassEncoderSetImmediates pfn_wgpuRenderPassEncoderSetImmediates = NULL;
PFN_wgpuRenderBundleEncoderSetImmediates pfn_wgpuRenderBundleEncoderSetImmediates = NULL;
PFN_wgpuRenderPassEncoderSetStencilReference pfn_wgpuRenderPassEncoderSetStencilReference = NULL;
PFN_wgpuRenderPassEncoderBeginOcclusionQuery pfn_wgpuRenderPassEncoderBeginOcclusionQuery = NULL;
PFN_wgpuRenderPassEncoderEndOcclusionQuery pfn_wgpuRenderPassEncoderEndOcclusionQuery = NULL;
PFN_wgpuRenderPassEncoderPushDebugGroup pfn_wgpuRenderPassEncoderPushDebugGroup = NULL;
PFN_wgpuRenderPassEncoderPopDebugGroup pfn_wgpuRenderPassEncoderPopDebugGroup = NULL;
PFN_wgpuRenderPassEncoderInsertDebugMarker pfn_wgpuRenderPassEncoderInsertDebugMarker = NULL;
PFN_wgpuCommandEncoderPushDebugGroup pfn_wgpuCommandEncoderPushDebugGroup = NULL;
PFN_wgpuCommandEncoderPopDebugGroup pfn_wgpuCommandEncoderPopDebugGroup = NULL;
PFN_wgpuCommandEncoderInsertDebugMarker pfn_wgpuCommandEncoderInsertDebugMarker = NULL;
PFN_wgpuCommandEncoderClearBuffer pfn_wgpuCommandEncoderClearBuffer = NULL;
PFN_wgpuRenderBundleEncoderPushDebugGroup pfn_wgpuRenderBundleEncoderPushDebugGroup = NULL;
PFN_wgpuRenderBundleEncoderPopDebugGroup pfn_wgpuRenderBundleEncoderPopDebugGroup = NULL;
PFN_wgpuRenderBundleEncoderInsertDebugMarker pfn_wgpuRenderBundleEncoderInsertDebugMarker = NULL;
PFN_wgpuDeviceCreateQuerySet pfn_wgpuDeviceCreateQuerySet = NULL;
PFN_wgpuCommandEncoderWriteTimestamp pfn_wgpuCommandEncoderWriteTimestamp = NULL;
PFN_wgpuCommandEncoderResolveQuerySet pfn_wgpuCommandEncoderResolveQuerySet = NULL;
PFN_wgpuQuerySetDestroy pfn_wgpuQuerySetDestroy = NULL;
PFN_wgpuQuerySetRelease pfn_wgpuQuerySetRelease = NULL;
PFN_doeNativeBufferMapAsync pfn_doeNativeBufferMapAsync = NULL;
PFN_doeBufferMapReadCopyUnmapFlat pfn_doeBufferMapReadCopyUnmapFlat = NULL;

PFN_wgpuBufferMapAsync2 pfn_wgpuBufferMapAsync2 = NULL;

/* Manual Fn* function pointers */
FnAdapterGetPreferredCanvasFormat pfn_doeNativeAdapterGetPreferredCanvasFormat = NULL;
FnDeviceAddEventListener pfn_doeNativeDeviceAddEventListener = NULL;
FnDeviceRemoveEventListener pfn_doeNativeDeviceRemoveEventListener = NULL;
FnDeviceImportExternalTexture pfn_doeNativeDeviceImportExternalTexture = NULL;
FnObjectSetLabel pfn_doeNativeObjectSetLabel = NULL;
FnBindingCommandsSetImmediates pfn_doeNativeBindingCommandsSetImmediates = NULL;
FnComputePassSetImmediates pfn_doeNativeComputePassSetImmediates = NULL;
FnRenderPassSetImmediates pfn_doeNativeRenderPassSetImmediates = NULL;
FnRenderBundleEncoderSetImmediates pfn_doeNativeRenderBundleEncoderSetImmediates = NULL;
FnRenderPassSetViewport pfn_doeNativeRenderPassSetViewport = NULL;
FnRenderPassSetScissorRect pfn_doeNativeRenderPassSetScissorRect = NULL;
FnRenderPassSetBlendConstant pfn_doeNativeRenderPassSetBlendConstant = NULL;
FnRenderPassSetStencilReference pfn_doeNativeRenderPassSetStencilReference = NULL;
FnRenderPassBeginOcclusionQuery pfn_doeNativeRenderPassBeginOcclusionQuery = NULL;
FnRenderPassEndOcclusionQuery pfn_doeNativeRenderPassEndOcclusionQuery = NULL;
FnRenderPassPushDebugGroup pfn_doeNativeRenderPassPushDebugGroup = NULL;
FnRenderPassPopDebugGroup pfn_doeNativeRenderPassPopDebugGroup = NULL;
FnRenderPassInsertDebugMarker pfn_doeNativeRenderPassInsertDebugMarker = NULL;
FnRenderBundleEncoderPushDebugGroup pfn_doeNativeRenderBundleEncoderPushDebugGroup = NULL;
FnRenderBundleEncoderPopDebugGroup pfn_doeNativeRenderBundleEncoderPopDebugGroup = NULL;
FnRenderBundleEncoderInsertDebugMarker pfn_doeNativeRenderBundleEncoderInsertDebugMarker = NULL;
FnAdapterGetInfo pfn_doeNativeAdapterGetInfo = NULL;
FnAdapterFreeInfo pfn_doeNativeAdapterFreeInfo = NULL;
FnAdapterGetPciIdentity pfn_doeNativeAdapterGetPciIdentity = NULL;
FnShaderModuleGetCompilationInfo pfn_doeNativeShaderModuleGetCompilationInfo = NULL;
FnDevicePushErrorScope pfn_doeNativeDevicePushErrorScope = NULL;
FnDevicePopErrorScope pfn_doeNativeDevicePopErrorScope = NULL;
FnDevicePushErrorScope pfn_wgpuDevicePushErrorScope = NULL;
FnDevicePopErrorScope pfn_wgpuDevicePopErrorScope = NULL;
void* g_wgpuShaderModuleGetCompilationInfo = NULL; /* Standard procedure; typed at its call. */
FnDeviceSetUncapturedErrorCallback pfn_doeNativeDeviceSetUncapturedErrorCallback = NULL;
FnDeviceRegisterLostCallback pfn_doeNativeDeviceRegisterLostCallback = NULL;
FnRenderPipelineGetBindGroupLayout pfn_doeNativeRenderPipelineGetBindGroupLayout = NULL;
FnCommandEncoderClearBuffer pfn_doeNativeCommandEncoderClearBuffer = NULL;
FnCommandEncoderCopyTextureToTexture pfn_doeNativeCommandEncoderCopyTextureToTexture = NULL;
FnWgpuCommandEncoderCopyTextureToTexture pfn_wgpuCommandEncoderCopyTextureToTexture = NULL;
FnQueueWriteTexture pfn_doeNativeQueueWriteTexture = NULL;
FnDeviceCreateRenderBundleEncoder pfn_doeNativeDeviceCreateRenderBundleEncoder = NULL;
FnRenderBundleEncoderRelease pfn_doeNativeRenderBundleEncoderRelease = NULL;
FnRenderBundleEncoderSetPipeline pfn_doeNativeRenderBundleEncoderSetPipeline = NULL;
FnRenderBundleEncoderSetBindGroup pfn_doeNativeRenderBundleEncoderSetBindGroup = NULL;
FnRenderBundleEncoderSetVertexBuffer pfn_doeNativeRenderBundleEncoderSetVertexBuffer = NULL;
FnRenderBundleEncoderSetIndexBuffer pfn_doeNativeRenderBundleEncoderSetIndexBuffer = NULL;
FnRenderBundleEncoderDraw pfn_doeNativeRenderBundleEncoderDraw = NULL;
FnRenderBundleEncoderDrawIndexed pfn_doeNativeRenderBundleEncoderDrawIndexed = NULL;
FnRenderBundleEncoderFinish pfn_doeNativeRenderBundleEncoderFinish = NULL;
FnRenderBundleRelease pfn_doeNativeRenderBundleRelease = NULL;
FnMetalBridgeCreateSurfaceHost pfn_metalBridgeCreateSurfaceHost = NULL;
FnMetalBridgeConfigureSurfaceHost pfn_metalBridgeConfigureSurfaceHost = NULL;
FnMetalBridgeRelease pfn_metalBridgeRelease = NULL;

/* ================================================================
 * Shared state globals
 * ================================================================ */

FnWgpuComputePassEncoderPushDebugGroup pfn_wgpuComputePassEncoderPushDebugGroup = NULL;
FnWgpuComputePassEncoderPopDebugGroup pfn_wgpuComputePassEncoderPopDebugGroup = NULL;
FnWgpuComputePassEncoderInsertDebugMarker pfn_wgpuComputePassEncoderInsertDebugMarker = NULL;
FnWgpuRenderPassEncoderDrawIndirect pfn_wgpuRenderPassEncoderDrawIndirect = NULL;
FnWgpuRenderPassEncoderDrawIndexedIndirect pfn_wgpuRenderPassEncoderDrawIndexedIndirect = NULL;
FnDoeNativeRenderPassExecuteBundles pfn_doeNativeRenderPassExecuteBundles = NULL;
FnWgpuRenderBundleEncoderDrawIndirect pfn_wgpuRenderBundleEncoderDrawIndirect = NULL;
FnWgpuRenderBundleEncoderDrawIndexedIndirect pfn_wgpuRenderBundleEncoderDrawIndexedIndirect = NULL;
FnComputeProgramContractVersion pfn_doeNativeComputeProgramContractVersion = NULL;
FnComputeProgramTimestampInfo pfn_doeNativeComputeProgramTimestampNanoseconds = NULL;
FnComputeProgramTimestampInfo pfn_doeNativeComputeProgramTimestampInfo = NULL;
FnComputeProgramSupported pfn_doeNativeComputeProgramSupported = NULL;
FnComputeProgramPrepare pfn_doeNativeComputeProgramPrepare = NULL;
FnComputeProgramPrepare pfn_doeNativeComputeProgramPrepareHostReplay = NULL;
FnComputeProgramSubmit pfn_doeNativeComputeProgramSubmit = NULL;
FnComputeProgramRelease pfn_doeNativeComputeProgramRelease = NULL;

void* g_lib = NULL;

static void reset_loaded_symbols(void) {
    g_lib = NULL;
    g_zig_enum_order = false;
    g_device_events_standard = false;
    pfn_wgpuCreateInstance = NULL;
    pfn_wgpuInstanceRelease = NULL;
    pfn_wgpuInstanceRequestAdapter = NULL;
    pfn_wgpuInstanceWaitAny = NULL;
    pfn_wgpuInstanceProcessEvents = NULL;
    pfn_wgpuAdapterRelease = NULL;
    pfn_wgpuAdapterHasFeature = NULL;
    pfn_wgpuInstanceHasWGSLLanguageFeature = NULL;
    pfn_wgpuAdapterGetInfo = NULL;
    pfn_wgpuAdapterGetLimits = NULL;
    pfn_wgpuAdapterInfoFreeMembers = NULL;
    pfn_wgpuAdapterRequestDevice = NULL;
    pfn_wgpuDeviceRelease = NULL;
    pfn_wgpuDeviceHasFeature = NULL;
    pfn_wgpuDeviceGetLimits = NULL;
    pfn_wgpuDeviceGetQueue = NULL;
    pfn_wgpuInstanceCreateSurface = NULL;
    pfn_wgpuSurfaceGetCapabilities = NULL;
    pfn_wgpuSurfaceConfigure = NULL;
    pfn_wgpuSurfaceGetCurrentTexture = NULL;
    pfn_wgpuSurfacePresent = NULL;
    pfn_wgpuSurfaceUnconfigure = NULL;
    pfn_wgpuSurfaceRelease = NULL;
    pfn_wgpuSurfaceCapabilitiesFreeMembers = NULL;
    pfn_wgpuDeviceCreateBuffer = NULL;
    pfn_wgpuDeviceCreateShaderModule = NULL;
    pfn_wgpuShaderModuleRelease = NULL;
    pfn_wgpuDeviceCreateComputePipeline = NULL;
    pfn_wgpuDeviceCreateComputePipelineAsync = NULL;
    pfn_wgpuComputePipelineRelease = NULL;
    pfn_wgpuComputePipelineGetBindGroupLayout = NULL;
    pfn_wgpuDeviceCreateBindGroupLayout = NULL;
    pfn_wgpuBindGroupLayoutRelease = NULL;
    pfn_wgpuDeviceCreateBindGroup = NULL;
    pfn_wgpuBindGroupRelease = NULL;
    pfn_wgpuDeviceCreatePipelineLayout = NULL;
    pfn_wgpuPipelineLayoutRelease = NULL;
    pfn_wgpuDeviceCreateCommandEncoder = NULL;
    pfn_wgpuCommandEncoderRelease = NULL;
    pfn_wgpuCommandEncoderBeginComputePass = NULL;
    pfn_wgpuCommandEncoderCopyBufferToBuffer = NULL;
    pfn_wgpuCommandEncoderCopyBufferToTexture = NULL;
    pfn_wgpuCommandEncoderCopyTextureToBuffer = NULL;
    pfn_wgpuQueueWriteTexture = NULL;
    pfn_doeNativeCommandEncoderCopyBufferToTexture = NULL;
    pfn_doeNativeCommandEncoderCopyTextureToBuffer = NULL;
    pfn_wgpuCommandEncoderFinish = NULL;
    pfn_wgpuComputePassEncoderSetPipeline = NULL;
    pfn_wgpuComputePassEncoderSetBindGroup = NULL;
    pfn_wgpuComputePassEncoderDispatchWorkgroups = NULL;
    pfn_doeNativeComputePassDispatchBound = NULL;
    pfn_wgpuComputePassEncoderDispatchWorkgroupsIndirect = NULL;
    pfn_doeNativeComputePassDispatchIndirect = NULL;
    pfn_wgpuComputePassEncoderEnd = NULL;
    pfn_wgpuComputePassEncoderRelease = NULL;
    pfn_wgpuQueueSubmit = NULL;
    pfn_wgpuQueueWriteBuffer = NULL;
    pfn_doeNativeQueueWriteBuffer = NULL;
    pfn_doeNativeQueueWriteBufferBatch = NULL;
    pfn_doeNativeQueueWriteBufferBatchDataPtrs = NULL;
    pfn_wgpuQueueOnSubmittedWorkDone = NULL;
    pfn_wgpuQueueRelease = NULL;
    pfn_wgpuBufferRelease = NULL;
    pfn_wgpuBufferDestroy = NULL;
    pfn_wgpuBufferUnmap = NULL;
    pfn_wgpuBufferGetConstMappedRange = NULL;
    pfn_wgpuBufferGetMappedRange = NULL;
    pfn_doeNativeBufferGetMapState = NULL;
    pfn_wgpuCommandBufferRelease = NULL;
    pfn_wgpuDeviceCreateTexture = NULL;
    pfn_wgpuTextureCreateView = NULL;
    pfn_wgpuTextureRelease = NULL;
    pfn_wgpuTextureDestroy = NULL;
    pfn_wgpuTextureViewRelease = NULL;
    pfn_wgpuDeviceCreateSampler = NULL;
    pfn_wgpuSamplerRelease = NULL;
    pfn_wgpuDeviceCreateRenderPipeline = NULL;
    pfn_wgpuDeviceCreateRenderPipelineAsync = NULL;
    pfn_wgpuRenderPipelineRelease = NULL;
    pfn_wgpuRenderPipelineGetBindGroupLayout = NULL;
    pfn_wgpuCommandEncoderBeginRenderPass = NULL;
    pfn_wgpuRenderPassEncoderSetPipeline = NULL;
    pfn_wgpuRenderPassEncoderSetBindGroup = NULL;
    pfn_wgpuRenderPassEncoderSetVertexBuffer = NULL;
    pfn_wgpuRenderPassEncoderSetIndexBuffer = NULL;
    pfn_wgpuRenderPassEncoderDraw = NULL;
    pfn_wgpuRenderPassEncoderDrawIndexed = NULL;
    pfn_wgpuRenderPassEncoderEnd = NULL;
    pfn_wgpuRenderPassEncoderRelease = NULL;
    pfn_doeNativeAdapterGetLimits = NULL;
    pfn_doeNativeDeviceGetLimits = NULL;
    pfn_doeNativeAdapterHasFeature = NULL;
    pfn_doeNativeDeviceHasFeature = NULL;
    pfn_doeNativeCopyLastErrorMessage = NULL;
    pfn_doeNativeCopyLastErrorStage = NULL;
    pfn_doeNativeCopyLastErrorKind = NULL;
    pfn_doeNativeGetLastErrorLine = NULL;
    pfn_doeNativeGetLastErrorColumn = NULL;
    pfn_doeNativeCheckShaderSource = NULL;
    pfn_doeNativeShaderModuleGetBindings = NULL;
    pfn_doeNativeShaderModuleGetBindingsForEntryPoint = NULL;
    pfn_doeNativeAdapterRequestDevice = NULL;
    pfn_doeNativeInstanceCreateAdapter = NULL;
    pfn_doeRequestAdapterFlat = NULL;
    pfn_doeRequestDeviceFlat = NULL;
    pfn_doeNativeDeviceCreateBufferBindGroupLayoutFlat4 = NULL;
    pfn_doeNativeDeviceCreateBufferBindGroupFlat4 = NULL;
    pfn_doeNativeDeviceCreatePipelineLayoutOne = NULL;
    pfn_doeNativePipelineAdoptAutoBindGroupLayout = NULL;
    pfn_doeNativePackagePipelineCacheFlush = NULL;
    pfn_doeNativeWaitSubmittedWork = NULL;
    pfn_doeNativeQueueFlush = NULL;
    pfn_doeNativeQueueFlushBreakdown = NULL;
    pfn_doeNativeQueueSyncInfo = NULL;
    pfn_doeNativeQueueBundle = NULL;
    pfn_doeNativeQueueHandOver = NULL;
    pfn_doeNativeQueuePipelineCacheInfo = NULL;
    pfn_doeNativeQueuePipelineCacheWarmupCount = NULL;
    pfn_doeNativeQueuePipelineCacheWarmupNs = NULL;
    pfn_doeNativeQueuePipelineCacheFlush = NULL;
    pfn_doeNativeQueueFamilyPolicyCode = NULL;
    pfn_doeNativeQueueDeferredSubmissionSyncPolicyCode = NULL;
    pfn_doeNativeQueueFamilyKindCode = NULL;
    pfn_doeNativeQueueFamilyIndex = NULL;
    pfn_doeNativeQueueFamilyQueueCount = NULL;
    pfn_doeNativeQueueFamilyTimestampValidBits = NULL;
    pfn_doeNativeQueueFamilySupportsGraphics = NULL;
    pfn_doeNativeComputeDispatchFlush = NULL;
    pfn_doeNativeComputeDispatchFlushBreakdown = NULL;
    pfn_doeNativeComputeDispatchBatchFlush = NULL;
    pfn_doeNativeComputeDispatchBatchCopyFlush = NULL;
    pfn_doeNativeComputeDispatchBatchCopyFlushBreakdown = NULL;
    pfn_doeNativeComputePrewarmDispatchBindings = NULL;
    pfn_doeNativeDeviceCreateQuerySet = NULL;
    pfn_doeNativeCommandEncoderWriteTimestamp = NULL;
    pfn_doeNativeCommandEncoderResolveQuerySet = NULL;
    pfn_doeNativeQuerySetDestroy = NULL;
    pfn_doeNativeQuerySetRelease = NULL;
    pfn_wgpuRenderPassEncoderSetViewport = NULL;
    pfn_wgpuQuerySetSetLabel = NULL;
    pfn_wgpuRenderPassEncoderSetScissorRect = NULL;
    pfn_wgpuRenderPassEncoderSetBlendConstant = NULL;
    pfn_wgpuComputePassEncoderSetImmediates = NULL;
    pfn_wgpuRenderPassEncoderSetImmediates = NULL;
    pfn_wgpuRenderBundleEncoderSetImmediates = NULL;
    pfn_wgpuRenderPassEncoderSetStencilReference = NULL;
    pfn_wgpuRenderPassEncoderBeginOcclusionQuery = NULL;
    pfn_wgpuRenderPassEncoderEndOcclusionQuery = NULL;
    pfn_wgpuRenderPassEncoderPushDebugGroup = NULL;
    pfn_wgpuRenderPassEncoderPopDebugGroup = NULL;
    pfn_wgpuRenderPassEncoderInsertDebugMarker = NULL;
    pfn_wgpuCommandEncoderPushDebugGroup = NULL;
    pfn_wgpuCommandEncoderPopDebugGroup = NULL;
    pfn_wgpuCommandEncoderInsertDebugMarker = NULL;
    pfn_wgpuCommandEncoderClearBuffer = NULL;
    pfn_wgpuRenderBundleEncoderPushDebugGroup = NULL;
    pfn_wgpuRenderBundleEncoderPopDebugGroup = NULL;
    pfn_wgpuRenderBundleEncoderInsertDebugMarker = NULL;
    pfn_wgpuDeviceCreateQuerySet = NULL;
    pfn_wgpuCommandEncoderWriteTimestamp = NULL;
    pfn_wgpuCommandEncoderResolveQuerySet = NULL;
    pfn_wgpuQuerySetDestroy = NULL;
    pfn_wgpuQuerySetRelease = NULL;
    pfn_doeNativeBufferMapAsync = NULL;
    pfn_doeBufferMapReadCopyUnmapFlat = NULL;
    pfn_wgpuBufferMapAsync2 = NULL;
    pfn_doeNativeAdapterGetPreferredCanvasFormat = NULL;
    pfn_doeNativeDeviceAddEventListener = NULL;
    pfn_doeNativeDeviceRemoveEventListener = NULL;
    pfn_doeNativeDeviceImportExternalTexture = NULL;
    pfn_doeNativeObjectSetLabel = NULL;
    pfn_doeNativeBindingCommandsSetImmediates = NULL;
    pfn_doeNativeComputePassSetImmediates = NULL;
    pfn_doeNativeRenderPassSetImmediates = NULL;
    pfn_doeNativeRenderBundleEncoderSetImmediates = NULL;
    pfn_doeNativeRenderPassSetViewport = NULL;
    pfn_doeNativeRenderPassSetScissorRect = NULL;
    pfn_doeNativeRenderPassSetBlendConstant = NULL;
    pfn_doeNativeRenderPassSetStencilReference = NULL;
    pfn_doeNativeRenderPassBeginOcclusionQuery = NULL;
    pfn_doeNativeRenderPassEndOcclusionQuery = NULL;
    pfn_doeNativeRenderPassPushDebugGroup = NULL;
    pfn_doeNativeRenderPassPopDebugGroup = NULL;
    pfn_doeNativeRenderPassInsertDebugMarker = NULL;
    pfn_doeNativeRenderBundleEncoderPushDebugGroup = NULL;
    pfn_doeNativeRenderBundleEncoderPopDebugGroup = NULL;
    pfn_doeNativeRenderBundleEncoderInsertDebugMarker = NULL;
    pfn_doeNativeAdapterGetInfo = NULL;
    pfn_doeNativeAdapterFreeInfo = NULL;
    pfn_doeNativeAdapterGetPciIdentity = NULL;
    pfn_doeNativeShaderModuleGetCompilationInfo = NULL;
    pfn_doeNativeDevicePushErrorScope = NULL;
    pfn_doeNativeDevicePopErrorScope = NULL;
    pfn_wgpuDevicePushErrorScope = NULL;
    pfn_wgpuDevicePopErrorScope = NULL;
    g_wgpuShaderModuleGetCompilationInfo = NULL;
    pfn_doeNativeDeviceSetUncapturedErrorCallback = NULL;
    pfn_doeNativeDeviceRegisterLostCallback = NULL;
    pfn_doeNativeRenderPipelineGetBindGroupLayout = NULL;
    pfn_doeNativeCommandEncoderClearBuffer = NULL;
    pfn_doeNativeCommandEncoderCopyTextureToTexture = NULL;
    pfn_wgpuCommandEncoderCopyTextureToTexture = NULL;
    pfn_doeNativeQueueWriteTexture = NULL;
    pfn_doeNativeDeviceCreateRenderBundleEncoder = NULL;
    pfn_doeNativeRenderBundleEncoderRelease = NULL;
    pfn_doeNativeRenderBundleEncoderSetPipeline = NULL;
    pfn_doeNativeRenderBundleEncoderSetBindGroup = NULL;
    pfn_doeNativeRenderBundleEncoderSetVertexBuffer = NULL;
    pfn_doeNativeRenderBundleEncoderSetIndexBuffer = NULL;
    pfn_doeNativeRenderBundleEncoderDraw = NULL;
    pfn_doeNativeRenderBundleEncoderDrawIndexed = NULL;
    pfn_doeNativeRenderBundleEncoderFinish = NULL;
    pfn_doeNativeRenderBundleRelease = NULL;
    pfn_metalBridgeCreateSurfaceHost = NULL;
    pfn_metalBridgeConfigureSurfaceHost = NULL;
    pfn_metalBridgeRelease = NULL;
    pfn_wgpuComputePassEncoderPushDebugGroup = NULL;
    pfn_wgpuComputePassEncoderPopDebugGroup = NULL;
    pfn_wgpuComputePassEncoderInsertDebugMarker = NULL;
    pfn_wgpuRenderPassEncoderDrawIndirect = NULL;
    pfn_wgpuRenderPassEncoderDrawIndexedIndirect = NULL;
    pfn_doeNativeRenderPassExecuteBundles = NULL;
    pfn_wgpuRenderBundleEncoderDrawIndirect = NULL;
    pfn_wgpuRenderBundleEncoderDrawIndexedIndirect = NULL;
    pfn_doeNativeComputeProgramContractVersion = NULL;
    pfn_doeNativeComputeProgramTimestampNanoseconds = NULL;
    pfn_doeNativeComputeProgramTimestampInfo = NULL;
    pfn_doeNativeComputeProgramSupported = NULL;
    pfn_doeNativeComputeProgramPrepare = NULL;
    pfn_doeNativeComputeProgramPrepareHostReplay = NULL;
    pfn_doeNativeComputeProgramSubmit = NULL;
    pfn_doeNativeComputeProgramRelease = NULL;
}
/* ================================================================
 * Library loading
 * ================================================================ */

napi_value doe_load_library(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 1);
    size_t path_len = 0;
    if (_argc < 1 || napi_get_value_string_utf8(env, _args[0], NULL, 0, &path_len) != napi_ok)
        NAPI_THROW(env, "loadLibrary requires a library path string");
    if (!path_len || path_len == SIZE_MAX) NAPI_THROW(env, "Library path length is invalid");
    size_t expected_length = path_len;
    char* path = (char*)malloc(path_len + 1);
    if (!path) NAPI_THROW(env, "Out of memory retaining library path");
    if (napi_get_value_string_utf8(env, _args[0], path, path_len + 1, &path_len) != napi_ok ||
        path_len != expected_length || memchr(path, 0, path_len)) {
        free(path);
        NAPI_THROW(env, "Invalid library path");
    }

    /* Foreign module initialization runs outside the sole symbol-table lock. */
    doe_library_error load_error = {0};
    void* candidate = doe_library_open(path, path_len, &load_error);
    free(path);
    if (!candidate) NAPI_THROW(env, load_error.message);
    library_lock();
    if (g_lib) {
        const bool same_library = candidate == g_lib;
        library_unlock();
        LIB_CLOSE(candidate);
        if (!same_library)
            NAPI_THROW(env, "A different Doe native library is already loaded; use a separate process");
        doe_env_enter_library(env);
        napi_value result;
        napi_get_boolean(env, true, &result);
        return result;
    }
    /* Named symbol address lookup and table writes stay serialized by this
     * existing publication owner. Doe C/Zig exports are ordinary functions, not
     * foreign IFUNC resolvers. Module initialization/finalization stays outside.
     * Keep the accepted handle: native objects/workers may outlive an env. */
    g_lib = candidate;
    /* Only Zig runtime libraries carry the drop-in build info export. */
    g_zig_enum_order = LIB_SYM(g_lib, "doeWgpuDropinBuildInfoSchemaVersion") != NULL;

    LOAD_SYM(wgpuCreateInstance);
    LOAD_SYM(wgpuInstanceRelease);
    LOAD_SYM(wgpuInstanceRequestAdapter);
    LOAD_SYM(wgpuInstanceWaitAny);
    LOAD_SYM(wgpuInstanceProcessEvents);
    LOAD_SYM(wgpuAdapterRelease);
    LOAD_SYM(wgpuAdapterHasFeature);
    LOAD_SYM(wgpuAdapterGetLimits);
    LOAD_SYM(wgpuInstanceHasWGSLLanguageFeature);
    LOAD_SYM(wgpuAdapterRequestDevice);
    LOAD_SYM(wgpuDeviceRelease);
    LOAD_SYM(wgpuDeviceHasFeature);
    LOAD_SYM(wgpuDeviceGetQueue);
    pfn_wgpuInstanceCreateSurface = (PFN_wgpuInstanceCreateSurface)LIB_SYM(g_lib, "wgpuInstanceCreateSurface");
    pfn_wgpuSurfaceGetCapabilities = (PFN_wgpuSurfaceGetCapabilities)LIB_SYM(g_lib, "wgpuSurfaceGetCapabilities");
    pfn_wgpuSurfaceConfigure = (PFN_wgpuSurfaceConfigure)LIB_SYM(g_lib, "wgpuSurfaceConfigure");
    pfn_wgpuSurfaceGetCurrentTexture = (PFN_wgpuSurfaceGetCurrentTexture)LIB_SYM(g_lib, "wgpuSurfaceGetCurrentTexture");
    pfn_wgpuSurfacePresent = (PFN_wgpuSurfacePresent)LIB_SYM(g_lib, "wgpuSurfacePresent");
    pfn_wgpuSurfaceUnconfigure = (PFN_wgpuSurfaceUnconfigure)LIB_SYM(g_lib, "wgpuSurfaceUnconfigure");
    pfn_wgpuSurfaceRelease = (PFN_wgpuSurfaceRelease)LIB_SYM(g_lib, "wgpuSurfaceRelease");
    pfn_wgpuSurfaceCapabilitiesFreeMembers = (PFN_wgpuSurfaceCapabilitiesFreeMembers)LIB_SYM(g_lib, "wgpuSurfaceCapabilitiesFreeMembers");
    LOAD_SYM(wgpuDeviceCreateBuffer);
    LOAD_SYM(wgpuDeviceCreateShaderModule);
    LOAD_SYM(wgpuShaderModuleRelease);
    LOAD_SYM(wgpuDeviceCreateComputePipeline);
    LOAD_SYM(wgpuDeviceCreateComputePipelineAsync);
    LOAD_SYM(wgpuComputePipelineRelease);
    LOAD_SYM(wgpuComputePipelineGetBindGroupLayout);
    LOAD_SYM(wgpuDeviceCreateBindGroupLayout);
    LOAD_SYM(wgpuBindGroupLayoutRelease);
    LOAD_SYM(wgpuDeviceCreateBindGroup);
    LOAD_SYM(wgpuBindGroupRelease);
    LOAD_SYM(wgpuDeviceCreatePipelineLayout);
    LOAD_SYM(wgpuPipelineLayoutRelease);
    LOAD_SYM(wgpuDeviceCreateCommandEncoder);
    LOAD_SYM(wgpuCommandEncoderRelease);
    LOAD_SYM(wgpuCommandEncoderBeginComputePass);
    LOAD_SYM(wgpuCommandEncoderCopyBufferToBuffer);
    LOAD_SYM(wgpuCommandEncoderCopyBufferToTexture);
    LOAD_SYM(wgpuCommandEncoderCopyTextureToBuffer);
    LOAD_SYM(wgpuQueueWriteTexture);
    LOAD_SYM(doeNativeCommandEncoderCopyBufferToTexture);
    LOAD_SYM(doeNativeCommandEncoderCopyTextureToBuffer);
    LOAD_SYM(wgpuCommandEncoderFinish);
    LOAD_SYM(wgpuComputePassEncoderSetPipeline);
    LOAD_SYM(wgpuComputePassEncoderSetBindGroup);
    LOAD_SYM(wgpuComputePassEncoderDispatchWorkgroups);
    LOAD_SYM(doeNativeComputePassDispatchBound);
    LOAD_SYM(wgpuComputePassEncoderDispatchWorkgroupsIndirect);
    LOAD_SYM(doeNativeComputePassDispatchIndirect);
    LOAD_SYM(wgpuComputePassEncoderEnd);
    LOAD_SYM(wgpuComputePassEncoderRelease);
    LOAD_SYM(wgpuQueueSubmit);
    LOAD_SYM(wgpuQueueWriteBuffer);
    pfn_doeNativeQueueWriteBuffer = (PFN_doeNativeQueueWriteBuffer)LIB_SYM(g_lib, "doeNativeQueueWriteBuffer");
    pfn_doeNativeQueueWriteBufferBatch = (PFN_doeNativeQueueWriteBufferBatch)LIB_SYM(g_lib, "doeNativeQueueWriteBufferBatch");
    pfn_doeNativeQueueWriteBufferBatchDataPtrs = (PFN_doeNativeQueueWriteBufferBatchDataPtrs)LIB_SYM(g_lib, "doeNativeQueueWriteBufferBatchDataPtrs");
    LOAD_SYM(wgpuQueueOnSubmittedWorkDone);
    LOAD_SYM(wgpuQueueRelease);
    LOAD_SYM(wgpuBufferRelease);
    LOAD_SYM(wgpuBufferDestroy);
    LOAD_SYM(wgpuBufferUnmap);
    LOAD_SYM(wgpuBufferGetConstMappedRange);
    LOAD_SYM(wgpuBufferGetMappedRange);
    LOAD_SYM(wgpuCommandBufferRelease);
    LOAD_SYM(wgpuDeviceCreateTexture);
    LOAD_SYM(wgpuTextureCreateView);
    LOAD_SYM(wgpuTextureRelease);
    LOAD_SYM(wgpuTextureDestroy);
    LOAD_SYM(wgpuTextureViewRelease);
    LOAD_SYM(wgpuDeviceCreateSampler);
    LOAD_SYM(wgpuSamplerRelease);
    LOAD_SYM(wgpuDeviceCreateRenderPipeline);
    LOAD_SYM(wgpuDeviceCreateRenderPipelineAsync);
    LOAD_SYM(wgpuRenderPipelineRelease);
    LOAD_SYM(wgpuRenderPipelineGetBindGroupLayout);
    LOAD_SYM(wgpuCommandEncoderBeginRenderPass);
    LOAD_SYM(wgpuRenderPassEncoderSetPipeline);
    LOAD_SYM(wgpuRenderPassEncoderSetBindGroup);
    LOAD_SYM(wgpuRenderPassEncoderSetVertexBuffer);
    LOAD_SYM(wgpuRenderPassEncoderSetIndexBuffer);
    LOAD_SYM(wgpuRenderPassEncoderDraw);
    LOAD_SYM(wgpuRenderPassEncoderDrawIndexed);
    LOAD_SYM(wgpuRenderPassEncoderEnd);
    LOAD_SYM(wgpuRenderPassEncoderRelease);
    LOAD_SYM(wgpuDeviceGetLimits);
    pfn_doeNativeAdapterGetLimits = (PFN_doeNativeAdapterGetLimits)LIB_SYM(g_lib, "doeNativeAdapterGetLimits");
    pfn_doeNativeDeviceGetLimits = (PFN_doeNativeDeviceGetLimits)LIB_SYM(g_lib, "doeNativeDeviceGetLimits");
    pfn_doeNativeAdapterHasFeature = (PFN_doeNativeAdapterHasFeature)LIB_SYM(g_lib, "doeNativeAdapterHasFeature");
    pfn_doeNativeDeviceHasFeature = (PFN_doeNativeDeviceHasFeature)LIB_SYM(g_lib, "doeNativeDeviceHasFeature");
    pfn_doeNativeCopyLastErrorMessage = (PFN_doeNativeCopyLastErrorMessage)LIB_SYM(g_lib, "doeNativeCopyLastErrorMessage");
    pfn_doeNativeCopyLastErrorStage = (PFN_doeNativeCopyLastErrorStage)LIB_SYM(g_lib, "doeNativeCopyLastErrorStage");
    pfn_doeNativeCopyLastErrorKind = (PFN_doeNativeCopyLastErrorKind)LIB_SYM(g_lib, "doeNativeCopyLastErrorKind");
    pfn_doeNativeGetLastErrorLine = (PFN_doeNativeGetLastErrorLine)LIB_SYM(g_lib, "doeNativeGetLastErrorLine");
    pfn_doeNativeGetLastErrorColumn = (PFN_doeNativeGetLastErrorColumn)LIB_SYM(g_lib, "doeNativeGetLastErrorColumn");
    pfn_doeNativeCheckShaderSource = (PFN_doeNativeCheckShaderSource)LIB_SYM(g_lib, "doeNativeCheckShaderSource");
    pfn_doeNativeShaderModuleGetBindings = (PFN_doeNativeShaderModuleGetBindings)LIB_SYM(g_lib, "doeNativeShaderModuleGetBindings");
    pfn_doeNativeShaderModuleGetBindingsForEntryPoint = (PFN_doeNativeShaderModuleGetBindingsForEntryPoint)LIB_SYM(g_lib, "doeNativeShaderModuleGetBindingsForEntryPoint");
    pfn_doeNativeAdapterRequestDevice = (PFN_doeNativeAdapterRequestDevice)LIB_SYM(g_lib, "doeNativeAdapterRequestDevice");
    pfn_doeNativeInstanceCreateAdapter = (PFN_doeNativeInstanceCreateAdapter)LIB_SYM(g_lib, "doeNativeInstanceCreateAdapter");
    pfn_doeNativeBufferMapAsync = (PFN_doeNativeBufferMapAsync)LIB_SYM(g_lib, "doeNativeBufferMapAsync");
    pfn_doeBufferMapReadCopyUnmapFlat = (PFN_doeBufferMapReadCopyUnmapFlat)LIB_SYM(g_lib, "doeBufferMapReadCopyUnmapFlat");
    pfn_doeNativeBufferGetMapState = (PFN_doeNativeBufferGetMapState)LIB_SYM(g_lib, "doeNativeBufferGetMapState");
    pfn_doeRequestAdapterFlat = (PFN_doeRequestAdapterFlat)LIB_SYM(g_lib, "doeRequestAdapterFlat");
    if (!pfn_doeRequestAdapterFlat) {
        pfn_doeRequestAdapterFlat = (PFN_doeRequestAdapterFlat)LIB_SYM(g_lib, "doeNativeRequestAdapterFlat");
    }
    pfn_doeRequestDeviceFlat = (PFN_doeRequestDeviceFlat)LIB_SYM(g_lib, "doeRequestDeviceFlat");
    pfn_wgpuBufferMapAsync2 = (PFN_wgpuBufferMapAsync2)LIB_SYM(g_lib, "wgpuBufferMapAsync");
    pfn_doeNativeDeviceCreateBufferBindGroupLayoutFlat4 = (PFN_doeNativeDeviceCreateBufferBindGroupLayoutFlat4)LIB_SYM(g_lib, "doeNativeDeviceCreateBufferBindGroupLayoutFlat4");
    pfn_doeNativeDeviceCreateBufferBindGroupFlat4 = (PFN_doeNativeDeviceCreateBufferBindGroupFlat4)LIB_SYM(g_lib, "doeNativeDeviceCreateBufferBindGroupFlat4");
    pfn_doeNativeDeviceCreatePipelineLayoutOne = (PFN_doeNativeDeviceCreatePipelineLayoutOne)LIB_SYM(g_lib, "doeNativeDeviceCreatePipelineLayoutOne");
    pfn_doeNativePipelineAdoptAutoBindGroupLayout = (PFN_doeNativePipelineAdoptAutoBindGroupLayout)LIB_SYM(g_lib, "doeNativePipelineAdoptAutoBindGroupLayout");
    pfn_doeNativePackagePipelineCacheFlush = (PFN_doeNativePackagePipelineCacheFlush)LIB_SYM(g_lib, "doeNativePackagePipelineCacheFlush");
    pfn_doeNativeWaitSubmittedWork = (PFN_doeNativeWaitSubmittedWork)LIB_SYM(g_lib, "doeNativeWaitSubmittedWork");
    pfn_doeNativeQueueFlush = (PFN_doeNativeQueueFlush)LIB_SYM(g_lib, "doeNativeQueueFlush");
    pfn_doeNativeQueueFlushBreakdown = (PFN_doeNativeQueueFlushBreakdown)LIB_SYM(g_lib, "doeNativeQueueFlushBreakdown");
    pfn_doeNativeQueueSyncInfo = (PFN_doeNativeQueueSyncInfo)LIB_SYM(g_lib, "doeNativeQueueSyncInfo");
    pfn_doeNativeQueueBundle = (PFN_doeNativeQueueBundle)LIB_SYM(g_lib, "doeNativeQueueBundle");
    pfn_doeNativeQueueHandOver = (PFN_doeNativeQueueHandOver)LIB_SYM(g_lib, "doeNativeQueueHandOver");
    pfn_doeNativeQueuePipelineCacheInfo = (PFN_doeNativeQueuePipelineCacheInfo)LIB_SYM(g_lib, "doeNativeQueuePipelineCacheInfo");
    pfn_doeNativeQueuePipelineCacheWarmupCount = (PFN_doeNativeQueuePipelineCacheWarmupCount)LIB_SYM(g_lib, "doeNativeQueuePipelineCacheWarmupCount");
    pfn_doeNativeQueuePipelineCacheWarmupNs = (PFN_doeNativeQueuePipelineCacheWarmupNs)LIB_SYM(g_lib, "doeNativeQueuePipelineCacheWarmupNs");
    pfn_doeNativeQueuePipelineCacheFlush = (PFN_doeNativeQueuePipelineCacheFlush)LIB_SYM(g_lib, "doeNativeQueuePipelineCacheFlush");
    pfn_doeNativeQueueFamilyPolicyCode = (PFN_doeNativeQueueFamilyPolicyCode)LIB_SYM(g_lib, "doeNativeQueueFamilyPolicyCode");
    pfn_doeNativeQueueDeferredSubmissionSyncPolicyCode = (PFN_doeNativeQueueDeferredSubmissionSyncPolicyCode)LIB_SYM(g_lib, "doeNativeQueueDeferredSubmissionSyncPolicyCode");
    pfn_doeNativeQueueFamilyKindCode = (PFN_doeNativeQueueFamilyKindCode)LIB_SYM(g_lib, "doeNativeQueueFamilyKindCode");
    pfn_doeNativeQueueFamilyIndex = (PFN_doeNativeQueueFamilyIndex)LIB_SYM(g_lib, "doeNativeQueueFamilyIndex");
    pfn_doeNativeQueueFamilyQueueCount = (PFN_doeNativeQueueFamilyQueueCount)LIB_SYM(g_lib, "doeNativeQueueFamilyQueueCount");
    pfn_doeNativeQueueFamilyTimestampValidBits = (PFN_doeNativeQueueFamilyTimestampValidBits)LIB_SYM(g_lib, "doeNativeQueueFamilyTimestampValidBits");
    pfn_doeNativeQueueFamilySupportsGraphics = (PFN_doeNativeQueueFamilySupportsGraphics)LIB_SYM(g_lib, "doeNativeQueueFamilySupportsGraphics");
    pfn_doeNativeComputeDispatchFlush = (PFN_doeNativeComputeDispatchFlush)LIB_SYM(g_lib, "doeNativeComputeDispatchFlush");
    pfn_doeNativeComputeDispatchFlushBreakdown = (PFN_doeNativeComputeDispatchFlushBreakdown)LIB_SYM(g_lib, "doeNativeComputeDispatchFlushBreakdown");
    pfn_doeNativeComputeDispatchBatchFlush = (PFN_doeNativeComputeDispatchBatchFlush)LIB_SYM(g_lib, "doeNativeComputeDispatchBatchFlush");
    pfn_doeNativeComputeDispatchBatchCopyFlush = (PFN_doeNativeComputeDispatchBatchCopyFlush)LIB_SYM(g_lib, "doeNativeComputeDispatchBatchCopyFlush");
    pfn_doeNativeComputeDispatchBatchCopyFlushBreakdown = (PFN_doeNativeComputeDispatchBatchCopyFlushBreakdown)LIB_SYM(g_lib, "doeNativeComputeDispatchBatchCopyFlushBreakdown");
    pfn_doeNativeComputePrewarmDispatchBindings = (PFN_doeNativeComputePrewarmDispatchBindings)LIB_SYM(g_lib, "doeNativeComputePrewarmDispatchBindings");
    pfn_doeNativeDeviceCreateQuerySet = (PFN_doeNativeDeviceCreateQuerySet)LIB_SYM(g_lib, "doeNativeDeviceCreateQuerySet");
    pfn_doeNativeCommandEncoderWriteTimestamp = (PFN_doeNativeCommandEncoderWriteTimestamp)LIB_SYM(g_lib, "doeNativeCommandEncoderWriteTimestamp");
    pfn_doeNativeCommandEncoderResolveQuerySet = (PFN_doeNativeCommandEncoderResolveQuerySet)LIB_SYM(g_lib, "doeNativeCommandEncoderResolveQuerySet");
    pfn_doeNativeQuerySetDestroy = (PFN_doeNativeQuerySetDestroy)LIB_SYM(g_lib, "doeNativeQuerySetDestroy");
    pfn_doeNativeQuerySetRelease = (PFN_doeNativeQuerySetRelease)LIB_SYM(g_lib, "doeNativeQuerySetRelease");
    LOAD_SYM(wgpuRenderPassEncoderSetViewport);
    LOAD_SYM(wgpuQuerySetSetLabel);
    LOAD_SYM(wgpuRenderPassEncoderSetScissorRect);
    LOAD_SYM(wgpuRenderPassEncoderSetBlendConstant);
    LOAD_SYM(wgpuComputePassEncoderSetImmediates);
    LOAD_SYM(wgpuRenderPassEncoderSetImmediates);
    LOAD_SYM(wgpuRenderBundleEncoderSetImmediates);
    LOAD_SYM(wgpuRenderPassEncoderSetStencilReference);
    LOAD_SYM(wgpuRenderPassEncoderBeginOcclusionQuery);
    LOAD_SYM(wgpuRenderPassEncoderEndOcclusionQuery);
    LOAD_SYM(wgpuRenderPassEncoderPushDebugGroup);
    LOAD_SYM(wgpuRenderPassEncoderPopDebugGroup);
    LOAD_SYM(wgpuRenderPassEncoderInsertDebugMarker);
    LOAD_SYM(wgpuCommandEncoderPushDebugGroup);
    LOAD_SYM(wgpuCommandEncoderPopDebugGroup);
    LOAD_SYM(wgpuCommandEncoderInsertDebugMarker);
    LOAD_SYM(wgpuCommandEncoderClearBuffer);
    LOAD_SYM(wgpuDeviceCreateQuerySet);
    LOAD_SYM(wgpuCommandEncoderWriteTimestamp);
    LOAD_SYM(wgpuCommandEncoderResolveQuerySet);
    LOAD_SYM(wgpuQuerySetDestroy);
    LOAD_SYM(wgpuQuerySetRelease);

    /* Optional symbols for 14-binding expansion — absent until delivered. */
    pfn_doeNativeAdapterGetPreferredCanvasFormat = (FnAdapterGetPreferredCanvasFormat)LIB_SYM(g_lib, "doeNativeAdapterGetPreferredCanvasFormat");
    pfn_doeNativeDeviceAddEventListener = (FnDeviceAddEventListener)LIB_SYM(g_lib, "doeNativeDeviceAddEventListener");
    pfn_doeNativeDeviceRemoveEventListener = (FnDeviceRemoveEventListener)LIB_SYM(g_lib, "doeNativeDeviceRemoveEventListener");
    pfn_doeNativeDeviceImportExternalTexture = (FnDeviceImportExternalTexture)LIB_SYM(g_lib, "doeNativeDeviceImportExternalTexture");
    pfn_doeNativeObjectSetLabel = (FnObjectSetLabel)LIB_SYM(g_lib, "doeNativeObjectSetLabel");
    pfn_doeNativeBindingCommandsSetImmediates = (FnBindingCommandsSetImmediates)LIB_SYM(g_lib, "doeNativeBindingCommandsSetImmediates");
    pfn_doeNativeComputePassSetImmediates = (FnComputePassSetImmediates)LIB_SYM(g_lib, "doeNativeComputePassSetImmediates");
    pfn_doeNativeRenderPassSetImmediates = (FnRenderPassSetImmediates)LIB_SYM(g_lib, "doeNativeRenderPassSetImmediates");
    pfn_doeNativeRenderBundleEncoderSetImmediates = (FnRenderBundleEncoderSetImmediates)LIB_SYM(g_lib, "doeNativeRenderBundleEncoderSetImmediates");

    /* GPUAdapter.info and GPUShaderModule.getCompilationInfo — optional; absent on older builds. */
    pfn_wgpuAdapterGetInfo = (PFN_wgpuAdapterGetInfo)LIB_SYM(g_lib, "wgpuAdapterGetInfo");
    pfn_wgpuAdapterInfoFreeMembers = (PFN_wgpuAdapterInfoFreeMembers)LIB_SYM(g_lib, "wgpuAdapterInfoFreeMembers");
    pfn_doeNativeAdapterGetInfo = (FnAdapterGetInfo)LIB_SYM(g_lib, "doeNativeAdapterGetInfo");
    pfn_doeNativeAdapterFreeInfo = (FnAdapterFreeInfo)LIB_SYM(g_lib, "doeNativeAdapterFreeInfo");
    pfn_doeNativeAdapterGetPciIdentity = (FnAdapterGetPciIdentity)LIB_SYM(g_lib, "doeNativeAdapterGetPciIdentity");
    pfn_doeNativeShaderModuleGetCompilationInfo = (FnShaderModuleGetCompilationInfo)LIB_SYM(g_lib, "doeNativeShaderModuleGetCompilationInfo");
    g_wgpuShaderModuleGetCompilationInfo = LIB_SYM(g_lib, "wgpuShaderModuleGetCompilationInfo");
    pfn_doeNativeDevicePushErrorScope = (FnDevicePushErrorScope)LIB_SYM(g_lib, "doeNativeDevicePushErrorScope");
    pfn_doeNativeDevicePopErrorScope = (FnDevicePopErrorScope)LIB_SYM(g_lib, "doeNativeDevicePopErrorScope");
    pfn_wgpuDevicePushErrorScope = (FnDevicePushErrorScope)LIB_SYM(g_lib, "wgpuDevicePushErrorScope");
    pfn_wgpuDevicePopErrorScope = (FnDevicePopErrorScope)LIB_SYM(g_lib, "wgpuDevicePopErrorScope");
    pfn_doeNativeDeviceSetUncapturedErrorCallback = (FnDeviceSetUncapturedErrorCallback)LIB_SYM(g_lib, "doeNativeDeviceSetUncapturedErrorCallback");
    pfn_doeNativeDeviceRegisterLostCallback = (FnDeviceRegisterLostCallback)LIB_SYM(g_lib, "doeNativeDeviceRegisterLostCallback");
    pfn_doeNativeComputeProgramContractVersion = (FnComputeProgramContractVersion)LIB_SYM(g_lib, "doeNativeComputeProgramContractVersion");
    pfn_doeNativeComputeProgramTimestampNanoseconds = (FnComputeProgramTimestampInfo)LIB_SYM(g_lib, "doeNativeComputeProgramTimestampNanoseconds");
    pfn_doeNativeComputeProgramTimestampInfo = (FnComputeProgramTimestampInfo)LIB_SYM(g_lib, "doeNativeComputeProgramTimestampInfo");
    pfn_doeNativeComputeProgramSupported = (FnComputeProgramSupported)LIB_SYM(g_lib, "doeNativeComputeProgramSupported");
    pfn_doeNativeComputeProgramPrepare = (FnComputeProgramPrepare)LIB_SYM(g_lib, "doeNativeComputeProgramPrepare");
    pfn_doeNativeComputeProgramPrepareHostReplay = (FnComputeProgramPrepare)LIB_SYM(g_lib, "doeNativeComputeProgramPrepareHostReplay");
    pfn_doeNativeComputeProgramSubmit = (FnComputeProgramSubmit)LIB_SYM(g_lib, "doeNativeComputeProgramSubmit");
    pfn_doeNativeComputeProgramRelease = (FnComputeProgramRelease)LIB_SYM(g_lib, "doeNativeComputeProgramRelease");

    /* GPURenderPassEncoder control methods — optional; absent on older builds. */
    pfn_doeNativeRenderPassSetViewport = (FnRenderPassSetViewport)LIB_SYM(g_lib, "doeNativeRenderPassSetViewport");
    pfn_doeNativeRenderPassSetScissorRect = (FnRenderPassSetScissorRect)LIB_SYM(g_lib, "doeNativeRenderPassSetScissorRect");
    pfn_doeNativeRenderPassSetBlendConstant = (FnRenderPassSetBlendConstant)LIB_SYM(g_lib, "doeNativeRenderPassSetBlendConstant");
    pfn_doeNativeRenderPassSetStencilReference = (FnRenderPassSetStencilReference)LIB_SYM(g_lib, "doeNativeRenderPassSetStencilReference");
    pfn_doeNativeRenderPassBeginOcclusionQuery = (FnRenderPassBeginOcclusionQuery)LIB_SYM(g_lib, "doeNativeRenderPassBeginOcclusionQuery");
    pfn_doeNativeRenderPassEndOcclusionQuery = (FnRenderPassEndOcclusionQuery)LIB_SYM(g_lib, "doeNativeRenderPassEndOcclusionQuery");
    pfn_doeNativeRenderPassPushDebugGroup = (FnRenderPassPushDebugGroup)LIB_SYM(g_lib, "doeNativeRenderPassPushDebugGroup");
    pfn_doeNativeRenderPassPopDebugGroup = (FnRenderPassPopDebugGroup)LIB_SYM(g_lib, "doeNativeRenderPassPopDebugGroup");
    pfn_doeNativeRenderPassInsertDebugMarker = (FnRenderPassInsertDebugMarker)LIB_SYM(g_lib, "doeNativeRenderPassInsertDebugMarker");

    /* clearBuffer / copyTextureToTexture / writeTexture — optional; absent on older builds. */
    pfn_doeNativeCommandEncoderClearBuffer = (FnCommandEncoderClearBuffer)LIB_SYM(g_lib, "doeNativeCommandEncoderClearBuffer");
    pfn_doeNativeCommandEncoderCopyTextureToTexture = (FnCommandEncoderCopyTextureToTexture)LIB_SYM(g_lib, "doeNativeCommandEncoderCopyTextureToTexture");
    pfn_wgpuCommandEncoderCopyTextureToTexture = (FnWgpuCommandEncoderCopyTextureToTexture)LIB_SYM(g_lib, "wgpuCommandEncoderCopyTextureToTexture");
    pfn_doeNativeQueueWriteTexture = (FnQueueWriteTexture)LIB_SYM(g_lib, "doeNativeQueueWriteTexture");

    /* renderPipelineGetBindGroupLayout — optional; absent on older builds. */
    pfn_doeNativeRenderPipelineGetBindGroupLayout = (FnRenderPipelineGetBindGroupLayout)LIB_SYM(g_lib, "doeNativeRenderPipelineGetBindGroupLayout");

    /* GPURenderBundleEncoder / GPURenderBundle — optional; absent on older builds. */
    pfn_doeNativeDeviceCreateRenderBundleEncoder   = (FnDeviceCreateRenderBundleEncoder)LIB_SYM(g_lib, "doeNativeDeviceCreateRenderBundleEncoder");
    pfn_doeNativeRenderBundleEncoderRelease        = (FnRenderBundleEncoderRelease)LIB_SYM(g_lib, "doeNativeRenderBundleEncoderRelease");
    pfn_doeNativeRenderBundleEncoderSetPipeline    = (FnRenderBundleEncoderSetPipeline)LIB_SYM(g_lib, "doeNativeRenderBundleEncoderSetPipeline");
    pfn_doeNativeRenderBundleEncoderSetBindGroup   = (FnRenderBundleEncoderSetBindGroup)LIB_SYM(g_lib, "doeNativeRenderBundleEncoderSetBindGroup");
    pfn_doeNativeRenderBundleEncoderSetVertexBuffer = (FnRenderBundleEncoderSetVertexBuffer)LIB_SYM(g_lib, "doeNativeRenderBundleEncoderSetVertexBuffer");
    pfn_doeNativeRenderBundleEncoderSetIndexBuffer  = (FnRenderBundleEncoderSetIndexBuffer)LIB_SYM(g_lib, "doeNativeRenderBundleEncoderSetIndexBuffer");
    pfn_doeNativeRenderBundleEncoderDraw           = (FnRenderBundleEncoderDraw)LIB_SYM(g_lib, "doeNativeRenderBundleEncoderDraw");
    pfn_doeNativeRenderBundleEncoderDrawIndexed    = (FnRenderBundleEncoderDrawIndexed)LIB_SYM(g_lib, "doeNativeRenderBundleEncoderDrawIndexed");
    pfn_doeNativeRenderBundleEncoderPushDebugGroup = (FnRenderBundleEncoderPushDebugGroup)LIB_SYM(g_lib, "doeNativeRenderBundleEncoderPushDebugGroup");
    pfn_doeNativeRenderBundleEncoderPopDebugGroup = (FnRenderBundleEncoderPopDebugGroup)LIB_SYM(g_lib, "doeNativeRenderBundleEncoderPopDebugGroup");
    pfn_doeNativeRenderBundleEncoderInsertDebugMarker = (FnRenderBundleEncoderInsertDebugMarker)LIB_SYM(g_lib, "doeNativeRenderBundleEncoderInsertDebugMarker");
    pfn_doeNativeRenderBundleEncoderFinish         = (FnRenderBundleEncoderFinish)LIB_SYM(g_lib, "doeNativeRenderBundleEncoderFinish");
    pfn_doeNativeRenderBundleRelease               = (FnRenderBundleRelease)LIB_SYM(g_lib, "doeNativeRenderBundleRelease");
    pfn_metalBridgeCreateSurfaceHost = (FnMetalBridgeCreateSurfaceHost)LIB_SYM(g_lib, "metal_bridge_create_surface_host");
    pfn_metalBridgeConfigureSurfaceHost = (FnMetalBridgeConfigureSurfaceHost)LIB_SYM(g_lib, "metal_bridge_configure_surface_host");
    pfn_metalBridgeRelease = (FnMetalBridgeRelease)LIB_SYM(g_lib, "metal_bridge_release");

    pfn_wgpuComputePassEncoderPushDebugGroup = (FnWgpuComputePassEncoderPushDebugGroup)LIB_SYM(g_lib, "wgpuComputePassEncoderPushDebugGroup");
    pfn_wgpuComputePassEncoderPopDebugGroup = (FnWgpuComputePassEncoderPopDebugGroup)LIB_SYM(g_lib, "wgpuComputePassEncoderPopDebugGroup");
    pfn_wgpuComputePassEncoderInsertDebugMarker = (FnWgpuComputePassEncoderInsertDebugMarker)LIB_SYM(g_lib, "wgpuComputePassEncoderInsertDebugMarker");
    pfn_wgpuRenderPassEncoderDrawIndirect = (FnWgpuRenderPassEncoderDrawIndirect)LIB_SYM(g_lib, "wgpuRenderPassEncoderDrawIndirect");
    pfn_wgpuRenderPassEncoderDrawIndexedIndirect = (FnWgpuRenderPassEncoderDrawIndexedIndirect)LIB_SYM(g_lib, "wgpuRenderPassEncoderDrawIndexedIndirect");
    pfn_doeNativeRenderPassExecuteBundles = (FnDoeNativeRenderPassExecuteBundles)LIB_SYM(g_lib, "doeNativeRenderPassExecuteBundles");
    /* Providers without the Doe bundle entries: bind the standard procedures.
     * Their C signatures, WGPURenderBundleEncoderDescriptor layout and
     * WGPUIndexFormat values are identical. Debug markers take WGPUStringView
     * and are resolved separately below. */
    if (!pfn_doeNativeDeviceCreateRenderBundleEncoder) pfn_doeNativeDeviceCreateRenderBundleEncoder = (FnDeviceCreateRenderBundleEncoder)LIB_SYM(g_lib, "wgpuDeviceCreateRenderBundleEncoder");
    if (!pfn_doeNativeRenderBundleEncoderRelease) pfn_doeNativeRenderBundleEncoderRelease = (FnRenderBundleEncoderRelease)LIB_SYM(g_lib, "wgpuRenderBundleEncoderRelease");
    if (!pfn_doeNativeRenderBundleEncoderSetPipeline) pfn_doeNativeRenderBundleEncoderSetPipeline = (FnRenderBundleEncoderSetPipeline)LIB_SYM(g_lib, "wgpuRenderBundleEncoderSetPipeline");
    if (!pfn_doeNativeRenderBundleEncoderSetBindGroup) pfn_doeNativeRenderBundleEncoderSetBindGroup = (FnRenderBundleEncoderSetBindGroup)LIB_SYM(g_lib, "wgpuRenderBundleEncoderSetBindGroup");
    if (!pfn_doeNativeRenderBundleEncoderSetVertexBuffer) pfn_doeNativeRenderBundleEncoderSetVertexBuffer = (FnRenderBundleEncoderSetVertexBuffer)LIB_SYM(g_lib, "wgpuRenderBundleEncoderSetVertexBuffer");
    if (!pfn_doeNativeRenderBundleEncoderSetIndexBuffer) pfn_doeNativeRenderBundleEncoderSetIndexBuffer = (FnRenderBundleEncoderSetIndexBuffer)LIB_SYM(g_lib, "wgpuRenderBundleEncoderSetIndexBuffer");
    if (!pfn_doeNativeRenderBundleEncoderDraw) pfn_doeNativeRenderBundleEncoderDraw = (FnRenderBundleEncoderDraw)LIB_SYM(g_lib, "wgpuRenderBundleEncoderDraw");
    if (!pfn_doeNativeRenderBundleEncoderDrawIndexed) pfn_doeNativeRenderBundleEncoderDrawIndexed = (FnRenderBundleEncoderDrawIndexed)LIB_SYM(g_lib, "wgpuRenderBundleEncoderDrawIndexed");
    if (!pfn_doeNativeRenderBundleEncoderFinish) pfn_doeNativeRenderBundleEncoderFinish = (FnRenderBundleEncoderFinish)LIB_SYM(g_lib, "wgpuRenderBundleEncoderFinish");
    if (!pfn_doeNativeRenderBundleRelease) pfn_doeNativeRenderBundleRelease = (FnRenderBundleRelease)LIB_SYM(g_lib, "wgpuRenderBundleRelease");
    if (!pfn_doeNativeRenderPassExecuteBundles) pfn_doeNativeRenderPassExecuteBundles = (FnDoeNativeRenderPassExecuteBundles)LIB_SYM(g_lib, "wgpuRenderPassEncoderExecuteBundles");
    LOAD_SYM(wgpuRenderBundleEncoderPushDebugGroup);
    LOAD_SYM(wgpuRenderBundleEncoderPopDebugGroup);
    LOAD_SYM(wgpuRenderBundleEncoderInsertDebugMarker);
    pfn_wgpuRenderBundleEncoderDrawIndirect = (FnWgpuRenderBundleEncoderDrawIndirect)LIB_SYM(g_lib, "wgpuRenderBundleEncoderDrawIndirect");
    pfn_wgpuRenderBundleEncoderDrawIndexedIndirect = (FnWgpuRenderBundleEncoderDrawIndexedIndirect)LIB_SYM(g_lib, "wgpuRenderBundleEncoderDrawIndexedIndirect");

    /* Validate all critical function pointers were resolved. */
    if (!pfn_wgpuCreateInstance || !pfn_wgpuInstanceRelease || !pfn_wgpuInstanceRequestAdapter ||
        !pfn_wgpuInstanceWaitAny || !pfn_wgpuInstanceProcessEvents ||
        !pfn_wgpuAdapterRequestDevice ||
        !pfn_wgpuDeviceGetQueue || !pfn_wgpuDeviceCreateBuffer ||
        !pfn_wgpuDeviceCreateShaderModule || !pfn_wgpuDeviceCreateComputePipeline ||
        !pfn_wgpuDeviceCreateCommandEncoder || !pfn_wgpuCommandEncoderBeginComputePass ||
        !pfn_wgpuCommandEncoderFinish || !pfn_wgpuQueueSubmit ||
        !pfn_wgpuQueueOnSubmittedWorkDone ||
        !pfn_wgpuBufferMapAsync2) {
        void *rejected = g_lib;
        reset_loaded_symbols();
        library_unlock();
        LIB_CLOSE(rejected);
        NAPI_THROW(env, "Failed to resolve required symbols from libwebgpu_doe");
    }

    device_events_install(); /* Standard descriptor callbacks when the Doe setters are absent. */
    library_unlock();
    doe_env_enter_library(env);
    napi_value result;
    napi_get_boolean(env, true, &result);
    return result;
}
