/* SPDX-License-Identifier: MIT */
#include "internal.h"
#include "snapshot.h"
#include "d3d12_frontend.h"
#include "program_journal.h"
#include "doe_vk_cache.h"
#include "../../backends/d3d12/include/doe_d3d12_cache.h"
#include <stdlib.h>
#include <string.h>

void native_pipeline_release(void *userdata, void *handle)
{
    (void)userdata;
    native_pipeline *payload = handle;
    native_lock(payload->device);
    if (payload->device->backend.kind == WGPUBackendType_Vulkan) {
        doe_vk_dispatch_validator_release(payload->dispatch_guard.vulkan);
        doe_vk_pipeline_release(payload->handle.vulkan);
    } else if (payload->device->backend.kind == WGPUBackendType_Metal) {
        doe_mtl_dispatch_guard_release(payload->dispatch_guard.metal);
        doe_mtl_pipeline_release(payload->handle.metal);
    } else if (payload->device->backend.kind == WGPUBackendType_D3D12) native_d3d12_pipeline_close(payload);
    native_unlock(payload->device);
    free(payload->metal_compute);
    free(payload->journal);
    free(payload);
}

/* https://gpuweb.github.io/gpuweb/#dom-gpucomputepassencoder-dispatchworkgroups:
 * a linear index that the shader reads must fit in u32 for the whole dispatch. */
static uint32_t maximum_groups(const DoeCompilerEntryV5 *entry)
{
    const uint32_t global = UINT32_C(1) << 9, group = UINT32_C(1) << 10;
    if (entry->static_builtin_mask & global)
        return UINT32_MAX / (entry->workgroup_size[0] * entry->workgroup_size[1] * entry->workgroup_size[2]);
    return entry->static_builtin_mask & group ? UINT32_MAX : 0;
}

/* SPIR-V strings use little-endian packed bytes independent of host byte order.
 * Require exact length and zero padding, not a prefix or an arbitrary extension. */
static bool extension_name(const uint32_t *words, size_t count, const char *name)
{
    size_t size = strlen(name) + 1;
    if (count != (size + 3) / 4) return false;
    for (size_t i = 0; i < count * 4; ++i) {
        unsigned expected = i < size ? (unsigned char)name[i] : 0;
        if (((words[i / 4] >> ((i % 4) * 8)) & 255u) != expected) return false;
    }
    return true;
}

/* Target capability admission, not source validation. The compiler owns valid
 * words. Demote is admitted only after actual extension/feature enablement. */
static bool subgroup_capability(const doe_shader_view *view, const doe_vk_caps *caps, uint32_t capability)
{
    if (capability < 61 || capability > 68) return false;
    uint32_t operation = UINT32_C(1) << (capability - 61);
    if (!(caps->subgroup_operations & operation)) return false;
    for (size_t i = 0; i < view->counts.entries; ++i) {
        uint32_t stage = view->entries[i].stage == DOE_COMPILER_STAGE_COMPUTE ? 32u :
            view->entries[i].stage == DOE_COMPILER_STAGE_FRAGMENT ? 16u : 0u;
        if (!stage || !(caps->subgroup_stages & stage)) return false;
    }
    return view->counts.entries != 0;
}

bool native_shader_capabilities(const doe_shader_view *view, const doe_vk_caps *caps)
{
    if (!view || !caps || view->counts.words < 5 || view->words[1] > UINT32_C(0x00010300)) return false;
    for (size_t at = 5; at < view->counts.words;) {
        uint32_t length = view->words[at] >> 16;
        uint32_t opcode = view->words[at] & 65535u;
        if (!length || length > view->counts.words - at) return false;
        if (opcode == 17) {
            if (length != 2) return false;
            uint32_t capability = view->words[at + 1];
            if (capability != 0 && capability != 1 && capability != 43 && capability != 44 && capability != 50 && capability != 51 &&
                !((capability == 9 || capability == 4433 || capability == 4434) && caps->shader_f16) &&
                !(capability == 2 && caps->geometry_shader) &&
                !(capability == 32 && caps->shader_clip_distance) &&
                !(capability == 4441 && caps->variable_pointers_storage) &&
                !(capability == 4442 && caps->variable_pointers) &&
                !subgroup_capability(view, caps, capability) &&
                !(capability == 45 && caps->image_cube_array) &&
                !(capability == 49 && caps->storage_image_extended_formats) &&
                !(capability == 55 && caps->storage_image_read_without_format) &&
                !(capability == 56 && caps->storage_image_write_without_format) &&
                !(capability == 35 && caps->sample_rate_shading) &&
                !(capability == 5379 && caps->shader_demote_to_helper_invocation)) return false;
        }
        if (opcode == 10 && (!caps->shader_demote_to_helper_invocation ||
            !extension_name(view->words + at + 1, length - 1, "SPV_EXT_demote_to_helper_invocation"))) return false;
        at += length;
    }
    return true;
}

static void pipeline_failure(native_pipeline_error *error, WGPUErrorType type, const char *message)
{
    error->type = type;
    native_failure failure = native_failure_status(NATIVE_FAILURE);
    native_failure_format(&failure, message, error->message);
}

/* The compiler owns entry geometry and workgroup allocation. No source/SPIR-V
 * replay is needed to select the explicitly requested runtime optimization. */
static uint32_t required_subgroup(const native_backend *backend, const DoeCompilerEntryV5 *entry)
{
    const doe_vk_caps *caps = &backend->value.vulkan.caps;
    doe_vk_subgroup_selection policy = backend->value.vulkan.options.subgroup_selection;
    if (policy == DOE_VK_SUBGROUP_LEGACY || !caps->subgroup_size_control ||
        !(caps->subgroup_required_stages & 32u) || caps->subgroup_min_size > 32 ||
        caps->subgroup_max_size < 32) return 0;
    if (policy >= DOE_VK_SUBGROUP_SUPPRESS_MEMORY256 && entry->workgroup_size[0] >= 256 &&
        entry->workgroup_storage_bytes) return 0;
    if (policy == DOE_VK_SUBGROUP_SUPPRESS_MEMORY256_OR_SINGLE &&
        entry->workgroup_size[0] == 1 && entry->workgroup_size[1] == 1 && entry->workgroup_size[2] == 1) return 0;
    uint64_t invocations = (uint64_t)entry->workgroup_size[0] * entry->workgroup_size[1] * entry->workgroup_size[2];
    if (!caps->max_compute_workgroup_subgroups ||
        (invocations + 31) / 32 > caps->max_compute_workgroup_subgroups) return 0;
    return 32;
}

void native_receive_blob(void *receiver, const void *value, size_t size)
{
    native_blob *blob = receiver;
    if (blob->bytes || !value || !size || size > DOE_VK_CACHE_BLOB_LIMIT) return;
    blob->bytes = malloc(size);
    if (!blob->bytes) return;
    memcpy(blob->bytes, value, size);
    blob->size = size;
}

static WGPUComputePipeline create_compute_pipeline(native_device *device,
    const WGPUComputePipelineDescriptor *descriptor, const native_stage *selected, native_pipeline_error *error)
{
    const native_stage stage = *selected;
    const doe_shader_view *view = &stage.view;
    const DoeCompilerEntryV5 *entry = stage.entry;
    /* The C compiler clamps storage and uniform indices to their last element,
     * reading runtime-tail lengths with OpArrayLength (compiler/src/spirv_clamp.c),
     * except runtime tails on a device with robustBufferAccess2, which bounds them
     * by the binding (DOE_COMPILER_BOUNDED_BUFFER_ACCESS, shader_modules.c).
     * This baseline Vulkan context also requires robustBufferAccess, which bounds a
     * below-minimum empty tail. No TranslationInfo
     * metadata is fabricated; texture bounds use the compiler image guards; subgroup paths remain unprovided. */
    if (!entry || entry->stage != DOE_COMPILER_STAGE_COMPUTE || entry->workgroup_storage_bytes > device->backend.limits.maxComputeWorkgroupStorageSize) {
        pipeline_failure(error, WGPUErrorType_Validation,
            "selected entry missing or workgroup storage exceeds native limit");
        return NULL;
    }
    uint32_t dimensions[3] = {device->backend.limits.maxComputeWorkgroupSizeX,
        device->backend.limits.maxComputeWorkgroupSizeY,device->backend.limits.maxComputeWorkgroupSizeZ};
    uint64_t invocations = 1;
    for (size_t i = 0; i < 3; ++i) {
        if (!entry->workgroup_size[i] || entry->workgroup_size[i] > dimensions[i] ||
            invocations > device->backend.limits.maxComputeInvocationsPerWorkgroup / entry->workgroup_size[i]) {
            pipeline_failure(error, WGPUErrorType_Validation, "workgroup size exceeds native limit");
            return NULL;
        }
        invocations *= entry->workgroup_size[i];
    }
    bool d3d12 = device->backend.kind == WGPUBackendType_D3D12;
    if (d3d12) {
        size_t selected_index = (size_t)(entry - view->entries);
        for (size_t i = 0; i < view->hlsl_entry_count; ++i) {
            const DoeCompilerHlslEntryV11 *target = &view->hlsl_entries[i];
            if (target->entry_index != selected_index || !(target->flags & DOE_COMPILER_HLSL_ENTRY_WAVE_COUNTER)) continue;
            uint64_t limit = device->backend.limits.maxComputeWorkgroupStorageSize;
            if (limit < DOE_COMPILER_HLSL_WAVE_COUNTER_BYTES ||
                entry->workgroup_storage_bytes > limit - DOE_COMPILER_HLSL_WAVE_COUNTER_BYTES) {
                pipeline_failure(error, WGPUErrorType_Validation,
                    "subgroup counter plus declared workgroup storage exceeds device limit");
                return NULL;
            }
        }
    }
    doe_dx_shader *compiled = NULL;
    if (d3d12) {
        /* SDK loading/compilation and final module release occur outside every
         * owner lock. This ordinary call lease protects the frontend throughout. */
        native_failure failure = native_d3d12_compile_compute(&device->backend, &stage, &compiled);
        if (failure.status != NATIVE_OK) {
            native_d3d12_compiler_release(compiled);
            error->type = native_result_error(failure.status);
            native_failure_format(&failure, "D3D12 shader compilation failed", error->message);
            return NULL;
        }
    }
    /* Embedder pipeline blobs: lookup and store run without any Doe lock. */
    DoeNativePipelineBlobStore blobs = {0};
    uint8_t build[32] = {0}, blob_key[32];
    native_lock(device);
    if (device->backend.kind == WGPUBackendType_Vulkan
#if defined(_WIN32)
        || device->backend.kind == WGPUBackendType_D3D12
#endif
    ) {
        blobs = device->pipeline_blobs;
        memcpy(build, device->build_identity, sizeof(build));
    }
    native_unlock(device);
    const uint32_t subgroup = device->backend.kind == WGPUBackendType_Vulkan && !stage.imported ?
        required_subgroup(&device->backend, entry) : 0;
    native_blob loaded = {0};
    doe_vk_pipeline_blob blob = {0};
    const bool use_blobs = device->backend.kind == WGPUBackendType_Vulkan && blobs.load &&
        doe_vk_pipeline_blob_key(device->backend.value.vulkan.context,
            stage.source_key, build, view->words, view->counts.words, stage.name, subgroup, blob_key);
    if (use_blobs) {
        blobs.load(blobs.userdata, blob_key, sizeof(blob_key), native_receive_blob, &loaded);
        blob.loaded = loaded.bytes;
        blob.loaded_size = loaded.size;
        /* A miss hands its driver cache to the publisher (pipeline_blob_publisher.h). */
        blob.defer = true;
    }
    doe_dx_pipeline_blob dx_blob = {0};
    if (d3d12 && blobs.load) {
        dx_blob.userdata = blobs.userdata;
        dx_blob.load = blobs.load;
        dx_blob.build_identity = build;
        dx_blob.source_keys[0] = stage.source_key;
    }
    native_pipeline *payload = calloc(1, sizeof(*payload));
    if (!payload) {
        free(loaded.bytes);
        native_d3d12_compiler_release(compiled);
        pipeline_failure(error, WGPUErrorType_OutOfMemory, "pipeline allocation failed");
        return NULL;
    }
    payload->device = device;
    payload->maximum_groups = maximum_groups(entry);
    native_lock(device);
    doe_resource_pipeline_layout *layout = (doe_resource_pipeline_layout *)descriptor->layout;
    bool automatic = !layout;
    doe_resource_status resource_status = automatic ?
        native_automatic_layout(device, &stage, 1, &layout) : DOE_RESOURCE_OK;
    doe_resource_pipeline *pipeline = NULL;
    native_failure backend_failure = native_failure_status(native_device_result(device));
    if (resource_status == DOE_RESOURCE_OK && (!layout || doe_resource_pipeline_layout_device(layout) != device ||
        !native_device_alive(device) || !native_pipeline_bindings(payload, &stage, 1, layout)))
        resource_status = DOE_RESOURCE_LAYOUT;
    if (resource_status == DOE_RESOURCE_OK && !native_marks_pipeline(payload, view))
        resource_status = DOE_RESOURCE_UNSUPPORTED;
    if (resource_status == DOE_RESOURCE_OK && backend_failure.status == NATIVE_OK) {
        if (device->backend.kind == WGPUBackendType_Vulkan) {
            doe_vk_binding_layout native_bindings[NATIVE_MAX_PIPELINE_BINDINGS];
            if (!native_vulkan_binding_layout(payload,native_bindings)) backend_failure = native_failure_status(NATIVE_UNSUPPORTED);
            else {
                /* The hidden mark binding and immediates (compiler/src/spirv_marks.c). */
                size_t native_count = payload->binding_count;
                if (payload->marked) native_bindings[native_count++] = (doe_vk_binding_layout){
                    DOE_COMPILER_WRITE_MARK_GROUP,DOE_COMPILER_WRITE_MARK_BINDING,DOE_VK_BINDING_STORAGE};
                doe_vk_error detail = {0};
                const doe_outside outside = native_outside(device);
                doe_vk_status status = doe_vk_pipeline_create_blob(device->backend.value.vulkan.context,
                    view->words, view->counts.words, stage.name, native_bindings, native_count, subgroup,
                    payload->marked ? 8u * payload->mark_slot_count : payload->immediate_bytes,
                    use_blobs ? &blob : NULL, &outside, &payload->handle.vulkan, &detail);
                backend_failure = native_failure_vulkan(status, &detail);
            }
        } else if (device->backend.kind == WGPUBackendType_Metal)
            backend_failure = native_metal_pipeline_create(payload,&stage);
        else if (d3d12) backend_failure = native_d3d12_pipeline_create(payload, &stage, compiled,
            blobs.load ? &dx_blob : NULL);
        else backend_failure = native_failure_status(NATIVE_UNSUPPORTED);
        if (backend_failure.status == NATIVE_OK)
            resource_status = doe_resource_pipeline_create(&device->resources, layout,
                (doe_resource_native){payload, NULL, native_pipeline_release}, entry->workgroup_size, &pipeline);
        if (pipeline) {
            /* The shader's buffer sizes, enforced per dispatch by the resource owner. */
            doe_resource_binding_minimum minimums[NATIVE_MAX_PIPELINE_BINDINGS];
            resource_status = doe_resource_pipeline_require_minimums(pipeline, minimums,
                native_pipeline_minimums(payload, minimums));
            if (resource_status == DOE_RESOURCE_OK)
                resource_status = doe_resource_pipeline_require_immediates(pipeline, payload->immediate_required_bytes);
            if (resource_status == DOE_RESOURCE_OK)
                resource_status = doe_resource_pipeline_limit_groups(pipeline, payload->maximum_groups);
        }
    }
    if (automatic) doe_resource_pipeline_layout_release(layout);
    native_unlock(device);
    free(loaded.bytes);
    if (blob.produced) blobs.store(blobs.userdata, blob_key, sizeof(blob_key), blob.produced, blob.produced_size);
    free(blob.produced);
    if (blob.deferred) native_blob_publisher_submit(device, blob.deferred, blob_key);
#if defined(_WIN32)
    if (dx_blob.deferred) native_blob_publisher_submit(device, dx_blob.deferred, dx_blob.deferred_key);
#endif
    native_d3d12_compiler_release(compiled);
    if (pipeline && resource_status != DOE_RESOURCE_OK) {
        /* Its release, outside the device lock, also releases the payload. */
        doe_resource_pipeline_release(pipeline);
        pipeline = NULL;
        payload = NULL;
    }
    if (!pipeline) {
        if (payload) native_pipeline_release(NULL, payload);
        WGPUErrorType type = backend_failure.status != NATIVE_OK ?
            native_result_error(backend_failure.status) : native_resource_error(resource_status);
        const char *fallback = "the compute pipeline does not fit its layout, or a filtering sampler reads a texture whose sample type is not float";
        if (backend_failure.status != NATIVE_OK) {
            error->type = type;
            native_failure_format(&backend_failure, fallback, error->message);
        } else pipeline_failure(error, type, fallback);
    }
    if (pipeline) {
        if (device->backend.kind == WGPUBackendType_Vulkan && native_journal_enabled())
            native_journal_pipeline(payload, &stage, &descriptor->compute.module, 1);
        size_t label_size;
        doe_label_status label_status = DOE_LABEL_INVALID_ARGUMENT;
        if (native_string_size(descriptor->label, &label_size))
            label_status = doe_label_store_set(device->labels, pipeline,
                (const unsigned char *)descriptor->label.data, label_size);
        if (label_status != DOE_LABEL_OK) {
            doe_resource_pipeline_release(pipeline);
            pipeline = NULL;
            pipeline_failure(error, native_label_error(label_status), "pipeline label storage failed");
        }
    }
    return (WGPUComputePipeline)pipeline;
}
WGPUComputePipeline native_create_compute_pipeline(native_device *device,
    const WGPUComputePipelineDescriptor *descriptor, native_pipeline_error *error)
{
    if (!device) return NULL;
    if (!descriptor || descriptor->nextInChain || descriptor->compute.nextInChain) {
        pipeline_failure(error,WGPUErrorType_Validation,"compute pipeline descriptor or chain is invalid");
        return NULL;
    }
    native_device_retain(device);
    native_stage stage = {0};
    WGPUComputePipeline pipeline = NULL;
    if (native_stage_load(device,descriptor->compute.module,descriptor->compute.entryPoint,
        DOE_COMPILER_STAGE_COMPUTE,descriptor->compute.constants,descriptor->compute.constantCount,&stage,error))
        pipeline = create_compute_pipeline(device,descriptor,&stage,error);
    native_stage_release(&stage);
    native_device_release(device);
    return pipeline;
}
WGPUComputePipeline wgpuDeviceCreateComputePipeline(WGPUDevice handle,
    const WGPUComputePipelineDescriptor *descriptor)
{
    native_device *device = (native_device *)handle;
    if (!device) return NULL;
    if (native_device_dead(device)) return native_lost_compute_pipeline(device, (descriptor ? descriptor->label : (WGPUStringView){NULL, 0}));
    native_pipeline_error error = {WGPUErrorType_Internal, "compute pipeline creation failed"};
    WGPUComputePipeline pipeline = native_create_compute_pipeline(device, descriptor, &error);
    if (!pipeline && native_device_dead(device)) /* Destroyed meanwhile. */
        return native_lost_compute_pipeline(device, (descriptor ? descriptor->label : (WGPUStringView){NULL, 0}));
    if (!pipeline) native_error(device, error.type, error.message);
    return pipeline;
}

void wgpuComputePipelineAddRef(WGPUComputePipeline pipeline) { doe_resource_pipeline_retain((doe_resource_pipeline *)pipeline); }
void wgpuComputePipelineRelease(WGPUComputePipeline pipeline) { doe_resource_pipeline_release((doe_resource_pipeline *)pipeline); }
WGPUBindGroupLayout wgpuComputePipelineGetBindGroupLayout(WGPUComputePipeline handle, uint32_t index)
{
    doe_resource_pipeline *pipeline = (doe_resource_pipeline *)handle;
    native_device *device = doe_resource_pipeline_device(pipeline);
    if (!device) return NULL;
    if (native_device_dead(device)) return native_lost_bind_group_layout(device, (WGPUStringView){NULL, 0});
    native_lock(device);
    doe_resource_layout *layout = NULL;
    doe_resource_status status = index < device->backend.limits.maxBindGroups ?
        doe_resource_pipeline_layout_get_group(doe_resource_pipeline_get_layout(pipeline), index, &layout) :
        DOE_RESOURCE_RANGE;
    if (status == DOE_RESOURCE_OK) doe_resource_layout_retain(layout);
    native_unlock(device);
    if (status != DOE_RESOURCE_OK) native_error(device, native_resource_error(status),
        "pipeline bind group layout unavailable or index out of range");
    return (WGPUBindGroupLayout)layout;
}
