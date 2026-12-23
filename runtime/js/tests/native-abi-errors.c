/* SPDX-License-Identifier: MIT
 * Each WebGPU error type reaches a C caller as itself. The host's driver fails
 * one buffer for want of memory and one pipeline for a reason of its own. */
#include "webgpu.h"
#include <assert.h>
#include <stdio.h>

enum { FAILING_BUFFER_SIZE = 4096 }; /* the size native-abi.test.js makes the driver refuse */

static void on_adapter(WGPURequestAdapterStatus status, WGPUAdapter adapter, WGPUStringView message, void *result, void *unused)
{
    (void)message;
    (void)unused;
    assert(status == WGPURequestAdapterStatus_Success);
    *(WGPUAdapter *)result = adapter;
}

static void on_device(WGPURequestDeviceStatus status, WGPUDevice device, WGPUStringView message, void *result, void *unused)
{
    (void)message;
    (void)unused;
    assert(status == WGPURequestDeviceStatus_Success);
    *(WGPUDevice *)result = device;
}

static void on_scope(WGPUPopErrorScopeStatus status, WGPUErrorType type, WGPUStringView message, void *result, void *unused)
{
    (void)unused;
    assert(status == WGPUPopErrorScopeStatus_Success);
    assert((type == WGPUErrorType_NoError) == (message.length == 0));
    *(WGPUErrorType *)result = type;
}

static void wait_for(WGPUInstance instance, WGPUFuture future)
{
    WGPUFutureWaitInfo info = {.future = future};
    assert(wgpuInstanceWaitAny(instance, 1, &info, UINT64_C(5000000000)) == WGPUWaitStatus_Success && info.completed);
}

static WGPUErrorType pop(WGPUInstance instance, WGPUDevice device)
{
    WGPUErrorType type = 0;
    WGPUPopErrorScopeCallbackInfo callback = {.mode = WGPUCallbackMode_WaitAnyOnly, .callback = on_scope, .userdata1 = &type};
    wait_for(instance, wgpuDevicePopErrorScope(device, callback));
    return type;
}

static WGPUErrorType buffer_error(WGPUInstance instance, WGPUDevice device, WGPUErrorFilter filter, uint64_t size, WGPUBufferUsage usage)
{
    WGPUBufferDescriptor descriptor = {.size = size, .usage = usage};
    wgpuDevicePushErrorScope(device, filter);
    WGPUBuffer buffer = wgpuDeviceCreateBuffer(device, &descriptor);
    assert(buffer); /* an invalid buffer is still an object */
    wgpuBufferRelease(buffer);
    return pop(instance, device);
}

static WGPUErrorType pipeline_error(WGPUInstance instance, WGPUDevice device)
{
    WGPUShaderSourceWGSL source = {.chain = {.sType = WGPUSType_ShaderSourceWGSL},
                                   .code = {"@compute @workgroup_size(1) fn main() {}", WGPU_STRLEN}};
    WGPUShaderModuleDescriptor module_descriptor = {.nextInChain = &source.chain};
    WGPUShaderModule module = wgpuDeviceCreateShaderModule(device, &module_descriptor);
    WGPUComputePipelineDescriptor descriptor = {.compute = {.module = module, .entryPoint = {"main", WGPU_STRLEN}}};
    wgpuDevicePushErrorScope(device, WGPUErrorFilter_Internal);
    WGPUComputePipeline pipeline = wgpuDeviceCreateComputePipeline(device, &descriptor);
    assert(pipeline);
    wgpuComputePipelineRelease(pipeline);
    wgpuShaderModuleRelease(module);
    return pop(instance, device);
}

int main(void)
{
    WGPUInstance instance = wgpuCreateInstance(NULL);
    WGPUAdapter adapter = NULL;
    WGPURequestAdapterCallbackInfo adapter_callback = {.mode = WGPUCallbackMode_WaitAnyOnly, .callback = on_adapter, .userdata1 = &adapter};
    wait_for(instance, wgpuInstanceRequestAdapter(instance, NULL, adapter_callback));
    WGPUDevice device = NULL;
    WGPURequestDeviceCallbackInfo device_callback = {.mode = WGPUCallbackMode_WaitAnyOnly, .callback = on_device, .userdata1 = &device};
    wait_for(instance, wgpuAdapterRequestDevice(adapter, NULL, device_callback));

    assert(buffer_error(instance, device, WGPUErrorFilter_Validation, 16, WGPUBufferUsage_Storage) == WGPUErrorType_NoError);
    assert(buffer_error(instance, device, WGPUErrorFilter_Validation, 16, WGPUBufferUsage_MapRead | WGPUBufferUsage_MapWrite) == WGPUErrorType_Validation);
    assert(buffer_error(instance, device, WGPUErrorFilter_OutOfMemory, FAILING_BUFFER_SIZE, WGPUBufferUsage_Storage) == WGPUErrorType_OutOfMemory);
    assert(pipeline_error(instance, device) == WGPUErrorType_Internal);

    wgpuDeviceDestroy(device);
    wgpuDeviceRelease(device);
    wgpuAdapterRelease(adapter);
    wgpuInstanceRelease(instance);
    printf("PASS native-abi-errors: none, validation, out of memory and internal\n");
    return 0;
}
