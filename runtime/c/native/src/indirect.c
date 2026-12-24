/* SPDX-License-Identifier: MIT */
#include "internal.h"
#include "metal_draw_guard.h"
#include "metal_indirect.h"
#include "d3d12_indirect.h"
#include "../../common/include/doe_dispatch_guard.h"
#include <string.h>

/* The backend owns guard meaning, private scratch and GPU ordering. Compile its
 * exact generated source, never inspect or snapshot caller argument bytes here. */
static doe_vk_status compile_guard(native_device *device, const char *source,
    size_t length, doe_shader **shader, doe_shader_view *view)
{
    doe_shader_error error = {0};
    doe_shader_status status = native_compile_shader(source,length,shader,&error);
    if (status != DOE_SHADER_OK)
        return status == DOE_SHADER_OUT_OF_MEMORY ? DOE_VK_OUT_OF_MEMORY : DOE_VK_NATIVE_FAILURE;
    if (doe_shader_borrow(*shader,view) != DOE_SHADER_OK ||
        !native_shader_capabilities(view,&device->backend.value.vulkan.caps)) {
        doe_shader_release(*shader);
        *shader = NULL;
        return DOE_VK_NATIVE_FAILURE;
    }
    return DOE_VK_OK;
}

doe_vk_status native_dispatch_guard_initialize(native_device *device, native_pipeline *pipeline)
{
    if (device->backend.kind != WGPUBackendType_Vulkan) return DOE_VK_UNSUPPORTED;
    const uint32_t total = pipeline ? pipeline->maximum_groups : 0;
    doe_vk_dispatch_validator **guard = total ? &pipeline->dispatch_guard.vulkan : &device->dispatch_validator;
    if (*guard) return DOE_VK_OK;
    uint32_t bound = device->backend.limits.maxComputeWorkgroupsPerDimension;
    uint32_t limits[3] = {bound,bound,bound};
    doe_vk_status status = doe_vk_dispatch_validator_validate(&device->backend.value.vulkan.caps,limits);
    char source[DOE_DISPATCH_GUARD_SOURCE_CAPACITY];
    size_t length = 0;
    if (status == DOE_VK_OK && doe_dispatch_guard_source_total(limits,total,source,sizeof(source),&length) !=
        DOE_DISPATCH_GUARD_SOURCE_OK) status = DOE_VK_INVALID_STATE;
    doe_shader *shader = NULL;
    doe_shader_view view;
    if (status == DOE_VK_OK) status = compile_guard(device,source,length,&shader,&view);
    if (status == DOE_VK_OK) {
        doe_vk_dispatch_validator_desc descriptor = {.spirv=view.words,.word_count=view.counts.words};
        memcpy(descriptor.max_workgroup_count,limits,sizeof(limits));
        status = doe_vk_dispatch_validator_create(device->backend.value.vulkan.context,
            &descriptor,guard,NULL);
    }
    doe_shader_release(shader);
    return status;
}

doe_vk_status native_draw_guard_initialize(native_device *device)
{
    if (device->backend.kind != WGPUBackendType_Vulkan) return DOE_VK_UNSUPPORTED;
    if (device->draw_validator) return DOE_VK_OK;
    doe_vk_status status = doe_vk_draw_validator_validate(&device->backend.value.vulkan.caps);
    char source[DOE_VK_DRAW_INDIRECT_BATCH_SOURCE_CAPACITY];
    size_t length = 0;
    if (status == DOE_VK_OK) status = doe_vk_draw_validator_batch_source(source,sizeof(source),&length);
    doe_shader *shader = NULL;
    doe_shader_view view;
    if (status == DOE_VK_OK) status = compile_guard(device,source,length,&shader,&view);
    if (status == DOE_VK_OK)
        status = doe_vk_draw_validator_create_batch(device->backend.value.vulkan.context,
            view.words,view.counts.words,&device->draw_validator,NULL);
    doe_shader_release(shader);
    return status;
}

void native_indirect_guards_release(native_device *device)
{
    doe_vk_dispatch_validator_release(device->dispatch_validator);
    doe_vk_draw_validator_release(device->draw_validator);
    device->dispatch_validator = NULL;
    device->draw_validator = NULL;
    native_d3d12_guard_reset(device);
}

void wgpuComputePassEncoderDispatchWorkgroupsIndirect(WGPUComputePassEncoder handle,
    WGPUBuffer arguments, uint64_t offset)
{
    doe_resource_compute_pass *pass = (doe_resource_compute_pass *)handle;
    native_device *device = doe_resource_compute_pass_device(pass);
    if (!device) return;
    native_device_retain(device);
    native_lock(device);
    doe_resource_compute_pass_retain(pass);
    const bool ended = doe_resource_compute_pass_ended(pass);
    bool metal = device->backend.kind == WGPUBackendType_Metal;
    doe_resource_status status = (device->backend.kind == WGPUBackendType_Vulkan ||
        device->backend.kind == WGPUBackendType_D3D12 || metal) ?
        doe_resource_compute_pass_dispatch_indirect(pass,(doe_resource_buffer *)arguments,offset) :
        doe_resource_compute_pass_invalidate(pass,DOE_RESOURCE_UNSUPPORTED);
    doe_resource_pipeline *current = doe_resource_compute_pass_pipeline(pass);
    doe_resource_pipeline_retain(current);
    native_unlock(device);
    native_pipeline *pipeline = doe_resource_pipeline_native(current);
    native_failure failure = native_failure_status(NATIVE_OK);
    if (metal && status == DOE_RESOURCE_OK) failure = native_metal_guard_initialize(device,pipeline);
    if (device->backend.kind == WGPUBackendType_D3D12 && status == DOE_RESOURCE_OK)
        failure = native_d3d12_guard_initialize(device,pipeline);
    if (failure.status != NATIVE_OK) {
        native_lock(device);
        doe_resource_status rejection = failure.status == NATIVE_OUT_OF_MEMORY ? DOE_RESOURCE_OUT_OF_MEMORY :
            native_result_error(failure.status) == WGPUErrorType_Internal ? DOE_RESOURCE_EXECUTION_FAILED :
            DOE_RESOURCE_INVALID_ARGUMENT;
        (void)doe_resource_compute_pass_invalidate(pass,rejection);
        native_unlock(device);
        char message[NATIVE_FAILURE_MESSAGE_CAPACITY];
        native_failure_format(&failure,"indirect guard preparation failed",message);
        native_error(device,native_result_error(failure.status),message);
    } else native_encoding_error(device, ended, status, "indirect dispatch admission failed or selected backend unsupported");
    native_lock(device);
    /* This call's ordinary device lease prevents a final drop under its mutex. */
    doe_resource_compute_pass_release(pass);
    native_unlock(device);
    doe_resource_pipeline_release(current);
    native_device_release(device);
}

static void pass_indirect(WGPURenderPassEncoder handle, WGPUBuffer arguments, uint64_t offset, bool indexed)
{
    doe_resource_render_pass *pass = (doe_resource_render_pass *)handle;
    native_device *device = doe_resource_render_pass_device(pass);
    if (!device) return;
    native_device_retain(device);
    native_lock(device);
    doe_resource_render_pass_retain(pass);
    const bool ended = doe_resource_render_pass_ended(pass);
    doe_resource_status status = (device->backend.kind == WGPUBackendType_Vulkan || device->backend.kind == WGPUBackendType_Metal ||
        device->backend.kind == WGPUBackendType_D3D12) ?
        doe_resource_render_pass_draw_indirect(pass,(doe_resource_buffer *)arguments,offset,indexed) :
        doe_resource_render_pass_invalidate(pass,DOE_RESOURCE_UNSUPPORTED);
    native_unlock(device);
    native_metal_draw_guard_finish(device,pass,NULL,status,ended,"indirect draw admission failed or selected backend unsupported");
    native_lock(device);
    /* The ordinary device call lease protects this owner drop under its mutex. */
    doe_resource_render_pass_release(pass);
    native_unlock(device);
    native_device_release(device);
}

static void bundle_indirect(WGPURenderBundleEncoder handle, WGPUBuffer arguments, uint64_t offset, bool indexed)
{
    doe_resource_bundle_encoder *encoder = (doe_resource_bundle_encoder *)handle;
    native_device *device = doe_resource_bundle_encoder_device(encoder);
    if (!device) return;
    native_device_retain(device);
    native_lock(device);
    doe_resource_bundle_encoder_retain(encoder);
    const bool ended = doe_resource_bundle_encoder_ended(encoder);
    doe_resource_status status = (device->backend.kind == WGPUBackendType_Vulkan || device->backend.kind == WGPUBackendType_Metal ||
        device->backend.kind == WGPUBackendType_D3D12) ?
        doe_resource_bundle_encoder_draw_indirect(encoder,(doe_resource_buffer *)arguments,offset,indexed) :
        doe_resource_bundle_encoder_invalidate(encoder,DOE_RESOURCE_UNSUPPORTED);
    native_unlock(device);
    native_metal_draw_guard_finish(device,NULL,encoder,status,ended,"indirect bundle draw admission failed or selected backend unsupported");
    native_lock(device);
    /* The ordinary device call lease protects this owner drop under its mutex. */
    doe_resource_bundle_encoder_release(encoder);
    native_unlock(device);
    native_device_release(device);
}

void wgpuRenderPassEncoderDrawIndirect(WGPURenderPassEncoder handle, WGPUBuffer arguments, uint64_t offset)
{
    pass_indirect(handle,arguments,offset,false);
}

void wgpuRenderPassEncoderDrawIndexedIndirect(WGPURenderPassEncoder handle, WGPUBuffer arguments, uint64_t offset)
{
    pass_indirect(handle,arguments,offset,true);
}

void wgpuRenderBundleEncoderDrawIndirect(WGPURenderBundleEncoder handle, WGPUBuffer arguments, uint64_t offset)
{
    bundle_indirect(handle,arguments,offset,false);
}

void wgpuRenderBundleEncoderDrawIndexedIndirect(WGPURenderBundleEncoder handle, WGPUBuffer arguments, uint64_t offset)
{
    bundle_indirect(handle,arguments,offset,true);
}
