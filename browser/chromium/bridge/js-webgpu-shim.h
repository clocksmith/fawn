/* SPDX-License-Identifier: MIT
 * Opt-in Chromium webgpu.h proc-table shim for the Doe JavaScript host.
 * Leaves Doe C / Dawn defaults untouched and fails closed when opt-in or JS host is missing. */
#ifndef DOE_JS_CHROMIUM_WEBGPU_SHIM_H
#define DOE_JS_CHROMIUM_WEBGPU_SHIM_H

#include "webgpu.h"
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

enum {
    DOE_JS_CHROMIUM_SHIM_ABI_VERSION = 2,
};

typedef enum DoeJsChromiumShimStatus {
    DOE_JS_SHIM_OK = 0,
    DOE_JS_SHIM_ERR_INVALID_ARGS = 1,
    DOE_JS_SHIM_ERR_OPT_IN_REQUIRED = 2,
    DOE_JS_SHIM_ERR_PROC_INCOMPLETE = 3,
} DoeJsChromiumShimStatus;

typedef void (*DoeJsProcDeviceSetUncapturedErrorCallback)(WGPUDevice device,
                                                          WGPUUncapturedErrorCallback callback,
                                                          void *userdata);
typedef void (*DoeJsProcDeviceSetDeviceLostCallback)(WGPUDevice device,
                                                     WGPUDeviceLostCallback callback,
                                                     void *userdata);
typedef void (*DoeJsProcDeviceTick)(WGPUDevice device);

typedef struct DoeJsChromiumWebGPUProcTable {
    uint32_t abi_version;
    uint32_t struct_size;
    WGPUProcGetProcAddress getProcAddress;
    WGPUProcCreateInstance createInstance;
    WGPUProcInstanceAddRef instanceAddRef;
    WGPUProcInstanceRelease instanceRelease;
    WGPUProcInstanceProcessEvents instanceProcessEvents;
    WGPUProcInstanceRequestAdapter instanceRequestAdapter;
    WGPUProcInstanceWaitAny instanceWaitAny;
    WGPUProcAdapterAddRef adapterAddRef;
    WGPUProcAdapterRelease adapterRelease;
    WGPUProcAdapterGetInfo adapterGetInfo;
    WGPUProcAdapterInfoFreeMembers adapterInfoFreeMembers;
    WGPUProcAdapterGetLimits adapterGetLimits;
    WGPUProcAdapterGetFeatures adapterGetFeatures;
    WGPUProcAdapterHasFeature adapterHasFeature;
    WGPUProcAdapterRequestDevice adapterRequestDevice;
    WGPUProcDeviceAddRef deviceAddRef;
    WGPUProcDeviceRelease deviceRelease;
    WGPUProcDeviceDestroy deviceDestroy;
    WGPUProcDeviceGetQueue deviceGetQueue;
    WGPUProcDeviceGetLimits deviceGetLimits;
    WGPUProcDeviceGetFeatures deviceGetFeatures;
    WGPUProcDeviceHasFeature deviceHasFeature;
    DoeJsProcDeviceSetUncapturedErrorCallback deviceSetUncapturedErrorCallback;
    DoeJsProcDeviceSetDeviceLostCallback deviceSetDeviceLostCallback;
    DoeJsProcDeviceTick deviceTick;
    WGPUProcDevicePushErrorScope devicePushErrorScope;
    WGPUProcDevicePopErrorScope devicePopErrorScope;
    WGPUProcDeviceCreateBuffer deviceCreateBuffer;
    WGPUProcDeviceCreateCommandEncoder deviceCreateCommandEncoder;
    WGPUProcDeviceCreateShaderModule deviceCreateShaderModule;
    WGPUProcDeviceCreateBindGroupLayout deviceCreateBindGroupLayout;
    WGPUProcDeviceCreatePipelineLayout deviceCreatePipelineLayout;
    WGPUProcDeviceCreateComputePipeline deviceCreateComputePipeline;
    WGPUProcDeviceCreateComputePipelineAsync deviceCreateComputePipelineAsync;
    WGPUProcDeviceCreateBindGroup deviceCreateBindGroup;
    WGPUProcQueueAddRef queueAddRef;
    WGPUProcQueueRelease queueRelease;
    WGPUProcQueueWriteBuffer queueWriteBuffer;
    WGPUProcQueueSubmit queueSubmit;
    WGPUProcQueueOnSubmittedWorkDone queueOnSubmittedWorkDone;
    WGPUProcBufferAddRef bufferAddRef;
    WGPUProcBufferRelease bufferRelease;
    WGPUProcBufferDestroy bufferDestroy;
    WGPUProcBufferGetSize bufferGetSize;
    WGPUProcBufferGetUsage bufferGetUsage;
    WGPUProcBufferGetMapState bufferGetMapState;
    WGPUProcBufferMapAsync bufferMapAsync;
    WGPUProcBufferGetMappedRange bufferGetMappedRange;
    WGPUProcBufferGetConstMappedRange bufferGetConstMappedRange;
    WGPUProcBufferUnmap bufferUnmap;
    WGPUProcCommandEncoderAddRef commandEncoderAddRef;
    WGPUProcCommandEncoderRelease commandEncoderRelease;
    WGPUProcCommandEncoderCopyBufferToBuffer commandEncoderCopyBufferToBuffer;
    WGPUProcCommandEncoderClearBuffer commandEncoderClearBuffer;
    WGPUProcCommandEncoderPushDebugGroup commandEncoderPushDebugGroup;
    WGPUProcCommandEncoderPopDebugGroup commandEncoderPopDebugGroup;
    WGPUProcCommandEncoderInsertDebugMarker commandEncoderInsertDebugMarker;
    WGPUProcCommandEncoderBeginComputePass commandEncoderBeginComputePass;
    WGPUProcCommandEncoderFinish commandEncoderFinish;
    WGPUProcCommandBufferAddRef commandBufferAddRef;
    WGPUProcCommandBufferRelease commandBufferRelease;
    WGPUProcComputePassEncoderAddRef computePassEncoderAddRef;
    WGPUProcComputePassEncoderRelease computePassEncoderRelease;
    WGPUProcComputePassEncoderSetPipeline computePassEncoderSetPipeline;
    WGPUProcComputePassEncoderSetBindGroup computePassEncoderSetBindGroup;
    WGPUProcComputePassEncoderDispatchWorkgroups computePassEncoderDispatchWorkgroups;
    WGPUProcComputePassEncoderPushDebugGroup computePassEncoderPushDebugGroup;
    WGPUProcComputePassEncoderPopDebugGroup computePassEncoderPopDebugGroup;
    WGPUProcComputePassEncoderInsertDebugMarker computePassEncoderInsertDebugMarker;
    WGPUProcComputePassEncoderEnd computePassEncoderEnd;
    WGPUProcShaderModuleAddRef shaderModuleAddRef;
    WGPUProcShaderModuleRelease shaderModuleRelease;
    WGPUProcShaderModuleGetCompilationInfo shaderModuleGetCompilationInfo;
    WGPUProcBindGroupLayoutAddRef bindGroupLayoutAddRef;
    WGPUProcBindGroupLayoutRelease bindGroupLayoutRelease;
    WGPUProcPipelineLayoutAddRef pipelineLayoutAddRef;
    WGPUProcPipelineLayoutRelease pipelineLayoutRelease;
    WGPUProcComputePipelineAddRef computePipelineAddRef;
    WGPUProcComputePipelineRelease computePipelineRelease;
    WGPUProcComputePipelineGetBindGroupLayout computePipelineGetBindGroupLayout;
    WGPUProcBindGroupAddRef bindGroupAddRef;
    WGPUProcBindGroupRelease bindGroupRelease;
    /* Version 2 appends these procedures after the original binary layout. */
    WGPUProcDeviceCreateSampler deviceCreateSampler;
    WGPUProcSamplerAddRef samplerAddRef;
    WGPUProcSamplerRelease samplerRelease;
    WGPUProcSamplerSetLabel samplerSetLabel;
    WGPUProcDeviceSetLabel deviceSetLabel;
    WGPUProcQueueSetLabel queueSetLabel;
    WGPUProcBufferSetLabel bufferSetLabel;
    WGPUProcCommandEncoderSetLabel commandEncoderSetLabel;
    WGPUProcCommandBufferSetLabel commandBufferSetLabel;
    WGPUProcBufferReadMappedRange bufferReadMappedRange;
    WGPUProcBufferWriteMappedRange bufferWriteMappedRange;
} DoeJsChromiumWebGPUProcTable;

/* Populate the Chromium proc table ONLY when DOE_CHROMIUM_WEBGPU_PROVIDER=doe-js. */
DoeJsChromiumShimStatus doeJsChromiumGetProcTable(DoeJsChromiumWebGPUProcTable *out, size_t struct_size);

/* Fail-closed createInstance and getProcAddress entrypoints. */
WGPUInstance doeJsChromiumCreateInstance(const WGPUInstanceDescriptor *desc);
WGPUProc doeJsChromiumGetProcAddress(WGPUStringView procName);

/* Diagnostic reason for the last shim failure or "ok". */
const char *doeJsChromiumLastError(void);

/* Verify connected JS host provider identity ("doe-js"). */
int doeJsChromiumVerifyInstanceIdentity(WGPUInstance instance, char *out, size_t capacity);

#ifdef __cplusplus
}
#endif
#endif
