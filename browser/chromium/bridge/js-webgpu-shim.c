/* SPDX-License-Identifier: MIT
 * Opt-in Chromium webgpu.h proc-table shim routing wgpuCreateInstance -> Doe JS host.
 * Never invokes Doe C, Dawn, or CPU fallbacks; fails closed if opt-in or host is absent. */
#include "js-webgpu-shim.h"
#include "native-abi.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static _Thread_local char g_shim_error[256] = "opt_in_required";

static int is_doe_js_opted_in(void)
{
    const char *selector = getenv("DOE_CHROMIUM_WEBGPU_PROVIDER");
    return selector != NULL && strcmp(selector, "doe-js") == 0;
}

static void set_shim_error(const char *msg)
{
    snprintf(g_shim_error, sizeof(g_shim_error), "%s", msg ? msg : "unknown");
}

const char *doeJsChromiumLastError(void)
{
    return g_shim_error;
}

WGPUInstance doeJsChromiumCreateInstance(const WGPUInstanceDescriptor *desc)
{
    if (!is_doe_js_opted_in()) {
        set_shim_error("opt_in_required");
        return NULL;
    }
    if (!doe_js_abi_is_attached() && !doe_js_abi_connect_env()) {
        set_shim_error(doe_js_abi_last_error());
        return NULL;
    }
    char identity[64] = {0};
    if (!doe_js_abi_query_identity(identity, sizeof(identity)) || strcmp(identity, "doe-js") != 0) {
        set_shim_error("provider_identity_mismatch");
        doe_js_abi_detach();
        return NULL;
    }
    WGPUInstance instance = wgpuCreateInstance(desc);
    if (!instance) {
        set_shim_error(doe_js_abi_last_error());
        return NULL;
    }
    set_shim_error("ok");
    return instance;
}

WGPUProc doeJsChromiumGetProcAddress(WGPUStringView procName)
{
    if (!is_doe_js_opted_in()) {
        set_shim_error("opt_in_required");
        return NULL;
    }
    if (!procName.data)
        return NULL;
    size_t len = (procName.length == WGPU_STRLEN) ? strlen(procName.data) : procName.length;
    if (len == strlen("wgpuCreateInstance") && memcmp(procName.data, "wgpuCreateInstance", len) == 0)
        return (WGPUProc)doeJsChromiumCreateInstance;
    if (len == strlen("wgpuGetProcAddress") && memcmp(procName.data, "wgpuGetProcAddress", len) == 0)
        return (WGPUProc)doeJsChromiumGetProcAddress;
    return wgpuGetProcAddress(procName);
}

static int bind_proc(WGPUProc *slot, const char *name)
{
    WGPUProc proc = doeJsChromiumGetProcAddress((WGPUStringView){name, WGPU_STRLEN});
    if (!proc)
        return 0;
    *slot = proc;
    return 1;
}

DoeJsChromiumShimStatus doeJsChromiumGetProcTable(DoeJsChromiumWebGPUProcTable *destination, size_t struct_size)
{
    const size_t original_size = offsetof(DoeJsChromiumWebGPUProcTable, deviceCreateSampler);
    DoeJsChromiumWebGPUProcTable table = {0};
    DoeJsChromiumWebGPUProcTable *out = &table;
    if (!destination || (struct_size != sizeof(table) && struct_size != original_size)) {
        set_shim_error("invalid_proc_table_args");
        return DOE_JS_SHIM_ERR_INVALID_ARGS;
    }
    memset(destination, 0, struct_size);
    if (!is_doe_js_opted_in()) {
        set_shim_error("opt_in_required");
        return DOE_JS_SHIM_ERR_OPT_IN_REQUIRED;
    }

    out->abi_version = struct_size == original_size ? 1 : DOE_JS_CHROMIUM_SHIM_ABI_VERSION;
    out->struct_size = (uint32_t)struct_size;
    out->getProcAddress = doeJsChromiumGetProcAddress;
    out->createInstance = doeJsChromiumCreateInstance;

    int ok = 1;
    ok &= bind_proc((WGPUProc *)&out->instanceAddRef, "wgpuInstanceAddRef");
    ok &= bind_proc((WGPUProc *)&out->instanceRelease, "wgpuInstanceRelease");
    ok &= bind_proc((WGPUProc *)&out->instanceProcessEvents, "wgpuInstanceProcessEvents");
    ok &= bind_proc((WGPUProc *)&out->instanceRequestAdapter, "wgpuInstanceRequestAdapter");
    ok &= bind_proc((WGPUProc *)&out->instanceWaitAny, "wgpuInstanceWaitAny");
    ok &= bind_proc((WGPUProc *)&out->adapterAddRef, "wgpuAdapterAddRef");
    ok &= bind_proc((WGPUProc *)&out->adapterRelease, "wgpuAdapterRelease");
    ok &= bind_proc((WGPUProc *)&out->adapterGetInfo, "wgpuAdapterGetInfo");
    ok &= bind_proc((WGPUProc *)&out->adapterInfoFreeMembers, "wgpuAdapterInfoFreeMembers");
    ok &= bind_proc((WGPUProc *)&out->adapterGetLimits, "wgpuAdapterGetLimits");
    ok &= bind_proc((WGPUProc *)&out->adapterGetFeatures, "wgpuAdapterGetFeatures");
    ok &= bind_proc((WGPUProc *)&out->adapterHasFeature, "wgpuAdapterHasFeature");
    ok &= bind_proc((WGPUProc *)&out->adapterRequestDevice, "wgpuAdapterRequestDevice");
    ok &= bind_proc((WGPUProc *)&out->deviceAddRef, "wgpuDeviceAddRef");
    ok &= bind_proc((WGPUProc *)&out->deviceRelease, "wgpuDeviceRelease");
    ok &= bind_proc((WGPUProc *)&out->deviceDestroy, "wgpuDeviceDestroy");
    ok &= bind_proc((WGPUProc *)&out->deviceGetQueue, "wgpuDeviceGetQueue");
    ok &= bind_proc((WGPUProc *)&out->deviceGetLimits, "wgpuDeviceGetLimits");
    ok &= bind_proc((WGPUProc *)&out->deviceGetFeatures, "wgpuDeviceGetFeatures");
    ok &= bind_proc((WGPUProc *)&out->deviceHasFeature, "wgpuDeviceHasFeature");
    ok &= bind_proc((WGPUProc *)&out->deviceSetUncapturedErrorCallback, "wgpuDeviceSetUncapturedErrorCallback");
    ok &= bind_proc((WGPUProc *)&out->deviceSetDeviceLostCallback, "wgpuDeviceSetDeviceLostCallback");
    ok &= bind_proc((WGPUProc *)&out->deviceTick, "wgpuDeviceTick");
    ok &= bind_proc((WGPUProc *)&out->devicePushErrorScope, "wgpuDevicePushErrorScope");
    ok &= bind_proc((WGPUProc *)&out->devicePopErrorScope, "wgpuDevicePopErrorScope");
    ok &= bind_proc((WGPUProc *)&out->deviceCreateBuffer, "wgpuDeviceCreateBuffer");
    ok &= bind_proc((WGPUProc *)&out->deviceCreateCommandEncoder, "wgpuDeviceCreateCommandEncoder");
    ok &= bind_proc((WGPUProc *)&out->deviceCreateShaderModule, "wgpuDeviceCreateShaderModule");
    ok &= bind_proc((WGPUProc *)&out->deviceCreateBindGroupLayout, "wgpuDeviceCreateBindGroupLayout");
    ok &= bind_proc((WGPUProc *)&out->deviceCreatePipelineLayout, "wgpuDeviceCreatePipelineLayout");
    ok &= bind_proc((WGPUProc *)&out->deviceCreateComputePipeline, "wgpuDeviceCreateComputePipeline");
    ok &= bind_proc((WGPUProc *)&out->deviceCreateComputePipelineAsync, "wgpuDeviceCreateComputePipelineAsync");
    ok &= bind_proc((WGPUProc *)&out->deviceCreateBindGroup, "wgpuDeviceCreateBindGroup");
    ok &= bind_proc((WGPUProc *)&out->queueAddRef, "wgpuQueueAddRef");
    ok &= bind_proc((WGPUProc *)&out->queueRelease, "wgpuQueueRelease");
    ok &= bind_proc((WGPUProc *)&out->queueWriteBuffer, "wgpuQueueWriteBuffer");
    ok &= bind_proc((WGPUProc *)&out->queueSubmit, "wgpuQueueSubmit");
    ok &= bind_proc((WGPUProc *)&out->queueOnSubmittedWorkDone, "wgpuQueueOnSubmittedWorkDone");
    ok &= bind_proc((WGPUProc *)&out->bufferAddRef, "wgpuBufferAddRef");
    ok &= bind_proc((WGPUProc *)&out->bufferRelease, "wgpuBufferRelease");
    ok &= bind_proc((WGPUProc *)&out->bufferDestroy, "wgpuBufferDestroy");
    ok &= bind_proc((WGPUProc *)&out->bufferGetSize, "wgpuBufferGetSize");
    ok &= bind_proc((WGPUProc *)&out->bufferGetUsage, "wgpuBufferGetUsage");
    ok &= bind_proc((WGPUProc *)&out->bufferGetMapState, "wgpuBufferGetMapState");
    ok &= bind_proc((WGPUProc *)&out->bufferMapAsync, "wgpuBufferMapAsync");
    ok &= bind_proc((WGPUProc *)&out->bufferGetMappedRange, "wgpuBufferGetMappedRange");
    ok &= bind_proc((WGPUProc *)&out->bufferGetConstMappedRange, "wgpuBufferGetConstMappedRange");
    ok &= bind_proc((WGPUProc *)&out->bufferUnmap, "wgpuBufferUnmap");
    ok &= bind_proc((WGPUProc *)&out->commandEncoderAddRef, "wgpuCommandEncoderAddRef");
    ok &= bind_proc((WGPUProc *)&out->commandEncoderRelease, "wgpuCommandEncoderRelease");
    ok &= bind_proc((WGPUProc *)&out->commandEncoderCopyBufferToBuffer, "wgpuCommandEncoderCopyBufferToBuffer");
    ok &= bind_proc((WGPUProc *)&out->commandEncoderClearBuffer, "wgpuCommandEncoderClearBuffer");
    ok &= bind_proc((WGPUProc *)&out->commandEncoderPushDebugGroup, "wgpuCommandEncoderPushDebugGroup");
    ok &= bind_proc((WGPUProc *)&out->commandEncoderPopDebugGroup, "wgpuCommandEncoderPopDebugGroup");
    ok &= bind_proc((WGPUProc *)&out->commandEncoderInsertDebugMarker, "wgpuCommandEncoderInsertDebugMarker");
    ok &= bind_proc((WGPUProc *)&out->commandEncoderBeginComputePass, "wgpuCommandEncoderBeginComputePass");
    ok &= bind_proc((WGPUProc *)&out->commandEncoderFinish, "wgpuCommandEncoderFinish");
    ok &= bind_proc((WGPUProc *)&out->commandBufferAddRef, "wgpuCommandBufferAddRef");
    ok &= bind_proc((WGPUProc *)&out->commandBufferRelease, "wgpuCommandBufferRelease");
    ok &= bind_proc((WGPUProc *)&out->computePassEncoderAddRef, "wgpuComputePassEncoderAddRef");
    ok &= bind_proc((WGPUProc *)&out->computePassEncoderRelease, "wgpuComputePassEncoderRelease");
    ok &= bind_proc((WGPUProc *)&out->computePassEncoderSetPipeline, "wgpuComputePassEncoderSetPipeline");
    ok &= bind_proc((WGPUProc *)&out->computePassEncoderSetBindGroup, "wgpuComputePassEncoderSetBindGroup");
    ok &= bind_proc((WGPUProc *)&out->computePassEncoderDispatchWorkgroups,
                    "wgpuComputePassEncoderDispatchWorkgroups");
    ok &= bind_proc((WGPUProc *)&out->computePassEncoderPushDebugGroup, "wgpuComputePassEncoderPushDebugGroup");
    ok &= bind_proc((WGPUProc *)&out->computePassEncoderPopDebugGroup, "wgpuComputePassEncoderPopDebugGroup");
    ok &= bind_proc((WGPUProc *)&out->computePassEncoderInsertDebugMarker,
                    "wgpuComputePassEncoderInsertDebugMarker");
    ok &= bind_proc((WGPUProc *)&out->computePassEncoderEnd, "wgpuComputePassEncoderEnd");
    ok &= bind_proc((WGPUProc *)&out->shaderModuleAddRef, "wgpuShaderModuleAddRef");
    ok &= bind_proc((WGPUProc *)&out->shaderModuleRelease, "wgpuShaderModuleRelease");
    ok &= bind_proc((WGPUProc *)&out->shaderModuleGetCompilationInfo, "wgpuShaderModuleGetCompilationInfo");
    ok &= bind_proc((WGPUProc *)&out->bindGroupLayoutAddRef, "wgpuBindGroupLayoutAddRef");
    ok &= bind_proc((WGPUProc *)&out->bindGroupLayoutRelease, "wgpuBindGroupLayoutRelease");
    ok &= bind_proc((WGPUProc *)&out->pipelineLayoutAddRef, "wgpuPipelineLayoutAddRef");
    ok &= bind_proc((WGPUProc *)&out->pipelineLayoutRelease, "wgpuPipelineLayoutRelease");
    ok &= bind_proc((WGPUProc *)&out->computePipelineAddRef, "wgpuComputePipelineAddRef");
    ok &= bind_proc((WGPUProc *)&out->computePipelineRelease, "wgpuComputePipelineRelease");
    ok &= bind_proc((WGPUProc *)&out->computePipelineGetBindGroupLayout, "wgpuComputePipelineGetBindGroupLayout");
    ok &= bind_proc((WGPUProc *)&out->bindGroupAddRef, "wgpuBindGroupAddRef");
    ok &= bind_proc((WGPUProc *)&out->bindGroupRelease, "wgpuBindGroupRelease");

    if (struct_size == sizeof(table)) {
        ok &= bind_proc((WGPUProc *)&out->deviceCreateSampler, "wgpuDeviceCreateSampler");
        ok &= bind_proc((WGPUProc *)&out->samplerAddRef, "wgpuSamplerAddRef");
        ok &= bind_proc((WGPUProc *)&out->samplerRelease, "wgpuSamplerRelease");
        ok &= bind_proc((WGPUProc *)&out->samplerSetLabel, "wgpuSamplerSetLabel");
        ok &= bind_proc((WGPUProc *)&out->deviceSetLabel, "wgpuDeviceSetLabel");
        ok &= bind_proc((WGPUProc *)&out->queueSetLabel, "wgpuQueueSetLabel");
        ok &= bind_proc((WGPUProc *)&out->bufferSetLabel, "wgpuBufferSetLabel");
        ok &= bind_proc((WGPUProc *)&out->commandEncoderSetLabel, "wgpuCommandEncoderSetLabel");
        ok &= bind_proc((WGPUProc *)&out->commandBufferSetLabel, "wgpuCommandBufferSetLabel");
        ok &= bind_proc((WGPUProc *)&out->bufferReadMappedRange, "wgpuBufferReadMappedRange");
        ok &= bind_proc((WGPUProc *)&out->bufferWriteMappedRange, "wgpuBufferWriteMappedRange");
    }
    if (!ok) {
        set_shim_error("wire_proc_table_incomplete");
        return DOE_JS_SHIM_ERR_PROC_INCOMPLETE;
    }
    memcpy(destination, out, struct_size);
    set_shim_error("ok");
    return DOE_JS_SHIM_OK;
}

int doeJsChromiumVerifyInstanceIdentity(WGPUInstance instance, char *out, size_t capacity)
{
    if (!instance || !out || capacity == 0)
        return 0;
    return doe_js_abi_query_identity(out, capacity);
}
