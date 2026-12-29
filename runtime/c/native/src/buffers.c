/* SPDX-License-Identifier: MIT */
#include "vulkan_writes.h"
#include "internal.h"
#include "snapshot.h"
#include "d3d12_frontend.h"
#include "../../backends/metal/src/progress.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

void native_buffer_release(void *userdata, void *handle)
{
    (void)userdata;
    native_buffer *payload = handle;
    free(payload->mapping);
    native_lock(payload->device);
    native_buffer_host_return(payload);
    native_buffer_close(payload);
    native_unlock(payload->device);
    free(payload);
}

WGPUBuffer wgpuDeviceCreateBuffer(WGPUDevice handle, const WGPUBufferDescriptor *descriptor)
{
    native_device *device = (native_device *)handle;
    if (!device) return NULL;
    if (native_device_dead(device)) return native_lost_buffer(device, descriptor);
    return native_device_create_buffer(device, descriptor, device->backend.limits.maxBufferSize);
}

uint64_t native_allocation_bound(const native_device *device)
{
    /* One backend allocation backs one buffer; private staging uses the native
     * allocation bound independently of requested public buffer limits. */
    if (device->backend.kind == WGPUBackendType_Vulkan && device->backend.value.vulkan.caps.max_buffer_size)
        return device->backend.value.vulkan.caps.max_buffer_size;
    if (device->backend.kind == WGPUBackendType_Metal)
        return device->backend.value.metal.caps.max_buffer_length;
    if (device->backend.kind == WGPUBackendType_D3D12)
        return device->backend.value.d3d12.caps.limits.max_buffer_size;
    return UINT64_MAX;
}

native_buffer_creation native_device_create_buffer_result(native_device *device, const WGPUBufferDescriptor *descriptor,
    uint64_t max_size)
{
    native_buffer_creation result = {.failure=native_failure_status(NATIVE_OK),
        .status=DOE_RESOURCE_OK,.message="buffer creation failed or unsupported usage"};
    if (!descriptor || descriptor->nextInChain || descriptor->size > SIZE_MAX || descriptor->size > max_size) {
        result.status = DOE_RESOURCE_INVALID_ARGUMENT;
        result.message = "buffer descriptor unsupported or exceeds limit";
        return result;
    }
    doe_resource_buffer_desc desc = {descriptor->size, descriptor->usage, descriptor->mappedAtCreation != 0};
    result.status = doe_resource_buffer_validate(&desc);
    if (result.status != DOE_RESOURCE_OK) {
        result.message = "buffer descriptor validation failed";
        return result;
    }
    native_buffer *payload = calloc(1, sizeof(*payload));
    if (!payload) {
        result.failure = native_failure_status(NATIVE_OUT_OF_MEMORY);
        result.message = "buffer allocation failed";
        return result;
    }
    payload->device = device;
    const WGPUBufferUsage supported = WGPUBufferUsage_MapRead | WGPUBufferUsage_MapWrite |
        WGPUBufferUsage_CopySrc | WGPUBufferUsage_CopyDst | WGPUBufferUsage_Uniform |
        WGPUBufferUsage_Storage | WGPUBufferUsage_Indirect | WGPUBufferUsage_QueryResolve |
        WGPUBufferUsage_Vertex | WGPUBufferUsage_Index;
    doe_resource_buffer *buffer = NULL;
    native_lock(device);
    native_failure failure = native_failure_status(descriptor->usage & ~supported ?
        NATIVE_UNSUPPORTED : native_device_result(device));
    if (failure.status == NATIVE_OK)
        failure = native_buffer_create(payload, descriptor->size ? descriptor->size : 4, descriptor->usage,
            descriptor->usage & WGPUBufferUsage_MapWrite ? NATIVE_BUFFER_MAP_WRITE :
            (descriptor->usage & WGPUBufferUsage_MapRead) && !descriptor->mappedAtCreation ?
                NATIVE_BUFFER_MAP_READ : NATIVE_BUFFER_GENERAL,
            (descriptor->usage & (WGPUBufferUsage_MapRead | WGPUBufferUsage_MapWrite)) != 0);
    doe_resource_status created = DOE_RESOURCE_OK;
    if (failure.status == NATIVE_OK) {
        created = doe_resource_buffer_create(&device->resources, &desc,
            (doe_resource_native){payload, NULL, native_buffer_release}, &buffer);
        if (created == DOE_RESOURCE_OK && descriptor->mappedAtCreation) {
            unsigned char *direct = NULL;
            if (native_buffer_host_writable(payload)) {
                failure = native_buffer_host_write_range(payload, 0, (size_t)descriptor->size, &direct);
                created = failure.status == NATIVE_OK ?
                    doe_resource_buffer_map_complete(buffer, 0, true, direct) : DOE_RESOURCE_EXECUTION_FAILED;
            } else {
                payload->mapping = calloc(1, descriptor->size ? (size_t)descriptor->size : 1);
                created = payload->mapping ? doe_resource_buffer_map_complete(buffer, 0, true,
                    payload->mapping) : DOE_RESOURCE_OUT_OF_MEMORY;
            }
            if (created != DOE_RESOURCE_OK) {
                doe_resource_buffer_release(buffer);
                buffer = NULL;
                payload = NULL;
            }
        } else if (created != DOE_RESOURCE_OK) buffer = NULL;
    }
    native_unlock(device);
    if (!buffer && payload) native_buffer_release(NULL, payload);
    result.buffer = (WGPUBuffer)buffer;
    result.failure = failure;
    result.status = created;
    return result;
}

WGPUBuffer native_device_create_buffer(native_device *device, const WGPUBufferDescriptor *descriptor,
    uint64_t max_size)
{
    native_device_retain(device); /* Protect error/label callback reentry through return. */
    native_buffer_creation result = native_device_create_buffer_result(device, descriptor, max_size);
    if (!result.buffer) {
        char message[NATIVE_FAILURE_MESSAGE_CAPACITY];
        if (result.failure.status == NATIVE_OK) result.failure = native_failure_status(NATIVE_INVALID_STATE);
        native_failure_format(&result.failure, result.message, message);
        native_error(device, result.status != DOE_RESOURCE_OK ? native_resource_error(result.status) :
            native_result_error(result.failure.status), message);
    }
    if (result.buffer) native_label(device, result.buffer, descriptor->label);
    native_device_release(device);
    return result.buffer;
}

void wgpuBufferAddRef(WGPUBuffer buffer) { doe_resource_buffer_retain((doe_resource_buffer *)buffer); }
void wgpuBufferRelease(WGPUBuffer buffer) { doe_resource_buffer_release((doe_resource_buffer *)buffer); }
uint64_t wgpuBufferGetSize(WGPUBuffer buffer)
{
    const doe_resource_buffer_desc *desc = doe_resource_buffer_description((doe_resource_buffer *)buffer);
    return desc ? desc->size : 0;
}
WGPUBufferUsage wgpuBufferGetUsage(WGPUBuffer buffer)
{
    const doe_resource_buffer_desc *desc = doe_resource_buffer_description((doe_resource_buffer *)buffer);
    return desc ? desc->usage : WGPUBufferUsage_None;
}
WGPUBufferMapState wgpuBufferGetMapState(WGPUBuffer handle)
{
    doe_resource_buffer *buffer = (doe_resource_buffer *)handle;
    native_device *device = doe_resource_buffer_device(buffer);
    if (!device) return WGPUBufferMapState_Unmapped;
    native_lock(device);
    WGPUBufferMapState state = doe_resource_buffer_map_state(buffer);
    native_unlock(device);
    return state;
}

void wgpuBufferDestroy(WGPUBuffer handle)
{
    doe_resource_buffer *buffer = (doe_resource_buffer *)handle;
    native_device *device = doe_resource_buffer_device(buffer);
    if (!device) return;
    native_lock(device);
    native_buffer *payload = doe_resource_buffer_native(buffer);
    native_failure failure = native_failure_status(NATIVE_OK);
    doe_resource_buffer_destroy(buffer);
    native_buffer_host_return(payload);
    free(payload->mapping);
    payload->mapping = NULL;
    /* Metal frees the allocation now, or when the recording that owns it
     * retires; later recording and host access are rejected. */
    if (device->backend.kind == WGPUBackendType_Metal && payload->handle.metal) {
        if (payload->shared_upload) native_shared_upload_leave(payload);
        native_progress_pending(device);
        /* The worker looks out for the end of submitted work only. */
        if (doe_mtl_buffer_owner(payload->handle.metal) && doe_mtl_buffer_size(payload->handle.metal) >= NATIVE_RELEASE_SOON_BYTES)
            native_hand_over_quietly(device);
        if (doe_mtl_buffer_evict(payload->handle.metal) != DOE_MTL_OK) abort();
        if (doe_mtl_buffer_owner(payload->handle.metal) && doe_mtl_buffer_size(payload->handle.metal) >= NATIVE_RELEASE_SOON_BYTES)
            native_metal_release_soon(device);
    } else if (device->backend.kind == WGPUBackendType_D3D12 && payload->handle.d3d12) {
        if (payload->shared_upload) native_shared_upload_leave(payload);
        failure = native_d3d12_buffer_evict(payload);
    } else if (device->backend.kind == WGPUBackendType_Vulkan && payload->handle.vulkan) {
        /* As on Metal. Only a buffer in use needs a look at what has finished. */
        if (doe_vk_buffer_busy(payload->handle.vulkan)) native_progress_pending(device);
        /* Submissions that share a recording would all keep it until the last is done. */
        if (doe_vk_buffer_busy(payload->handle.vulkan) && doe_vk_buffer_size(payload->handle.vulkan) >= NATIVE_RELEASE_SOON_BYTES)
            native_hand_over_quietly(device);
        if (doe_vk_buffer_evict(payload->handle.vulkan) != DOE_VK_OK) abort();
    }
    /* A map this ended has nothing to wait for. The worker would report it only
     * after the GPU's work, when a caller that is ending no longer listens. */
    for (native_pending *ended; (ended = native_async_take_cancelled(device, buffer));) {
        native_unlock(device);
        native_async_publish_ready(ended);
        native_lock(device);
    }
    native_unlock(device);
    if (failure.status != NATIVE_OK) {
        char message[NATIVE_FAILURE_MESSAGE_CAPACITY];
        native_failure_format(&failure, "buffer destruction retirement failed", message);
        native_error(device, native_result_error(failure.status), message);
    }
}

void wgpuBufferUnmap(WGPUBuffer handle)
{
    doe_resource_buffer *buffer = (doe_resource_buffer *)handle;
    native_device *device = doe_resource_buffer_device(buffer);
    if (!device) return;
    native_lock(device);
    native_buffer *payload = doe_resource_buffer_native(buffer);
    native_failure failure = native_failure_status(NATIVE_OK);
    uint64_t offset = 0, size = 0;
    if (payload->mapping && doe_resource_buffer_map_mode(buffer) == WGPUMapMode_Write &&
        doe_resource_buffer_map_span(buffer, &offset, &size) == DOE_RESOURCE_OK)
        failure = native_buffer_write(payload, offset, payload->mapping, (size_t)size);
    doe_resource_status resource_status = doe_resource_buffer_unmap(buffer);
    native_buffer_host_return(payload);
    free(payload->mapping);
    payload->mapping = NULL;
    native_unlock(device);
    if (failure.status != NATIVE_OK || resource_status != DOE_RESOURCE_OK) {
        WGPUErrorType type = failure.status != NATIVE_OK ? native_result_error(failure.status) :
            native_resource_error(resource_status);
        char message[NATIVE_FAILURE_MESSAGE_CAPACITY];
        if (failure.status == NATIVE_OK) failure = native_failure_status(NATIVE_INVALID_STATE);
        native_failure_format(&failure, "buffer unmap or writeback failed", message);
        native_error(device, type, message);
    }
}

static void *mapped_range(WGPUBuffer handle, size_t offset, size_t size, bool writable)
{
    doe_resource_buffer *buffer = (doe_resource_buffer *)handle;
    native_device *device = doe_resource_buffer_device(buffer);
    if (!device) return NULL;
    native_lock(device);
    unsigned char *bytes = NULL;
    doe_resource_status status = DOE_RESOURCE_STATE;
    if (writable)
        status = doe_resource_buffer_mapped_range(buffer, offset,
            size == WGPU_WHOLE_MAP_SIZE ? UINT64_MAX : size, &bytes);
    else {
        const unsigned char *read_bytes = NULL;
        status = doe_resource_buffer_mapped_range_const(buffer, offset,
            size == WGPU_WHOLE_MAP_SIZE ? UINT64_MAX : size, &read_bytes);
        bytes = (unsigned char *)read_bytes;
    }
    native_unlock(device);
    /* Pinned native BufferMapping: getter failures return NULL with logging,
     * not a device error. Consumers may probe an unmapped buffer before upload. */
    if (status != DOE_RESOURCE_OK)
        fprintf(stderr, "doe: %s failed (resource status %u)\n",
            writable ? "wgpuBufferGetMappedRange" : "wgpuBufferGetConstMappedRange",
            (unsigned)status);
    return status == DOE_RESOURCE_OK ? bytes : NULL;
}
void *wgpuBufferGetMappedRange(WGPUBuffer buffer, size_t offset, size_t size)
{
    return mapped_range(buffer, offset, size, true);
}
const void *wgpuBufferGetConstMappedRange(WGPUBuffer buffer, size_t offset, size_t size)
{
    return mapped_range(buffer, offset, size, false);
}

WGPUStatus wgpuBufferReadMappedRange(WGPUBuffer handle, size_t offset, void *data, size_t size)
{
    doe_resource_buffer *buffer = (doe_resource_buffer *)handle;
    native_device *device = doe_resource_buffer_device(buffer);
    if (!device || (!data && size) || size == WGPU_WHOLE_MAP_SIZE) return WGPUStatus_Error;
    native_lock(device);
    const unsigned char *source = NULL;
    doe_resource_status status = doe_resource_buffer_mapped_range_const(buffer, offset, size, &source);
    if (status == DOE_RESOURCE_OK && size) memmove(data, source, size);
    native_unlock(device);
    return status == DOE_RESOURCE_OK ? WGPUStatus_Success : WGPUStatus_Error;
}
WGPUStatus wgpuBufferWriteMappedRange(WGPUBuffer handle, size_t offset, const void *data, size_t size)
{
    doe_resource_buffer *buffer = (doe_resource_buffer *)handle;
    native_device *device = doe_resource_buffer_device(buffer);
    if (!device || (!data && size) || size == WGPU_WHOLE_MAP_SIZE) return WGPUStatus_Error;
    native_lock(device);
    unsigned char *destination = NULL;
    doe_resource_status status = doe_resource_buffer_mapped_range(buffer, offset, size, &destination);
    if (status == DOE_RESOURCE_OK && size) memmove(destination, data, size);
    native_unlock(device);
    return status == DOE_RESOURCE_OK ? WGPUStatus_Success : WGPUStatus_Error;
}

/* Queue-write staging uses the ordinary command and pending owners. Both
 * buffers are held by the recorded copy, including uncertain submissions. */
static native_failure staged_metal_write(native_buffer *destination, uint64_t offset,
    const void *bytes, size_t size)
{
    if (!size) return native_failure_status(NATIVE_OK);
    native_device *device = destination->device;
    doe_mtl_buffer *staging = NULL;
    native_command_handle commands = {0};
    doe_mtl_error error = {0};
    doe_mtl_status status = doe_mtl_buffer_create(device->backend.value.metal.context,
        size, DOE_MTL_SHARED, &staging, &error);
    if (status == DOE_MTL_OK) status = doe_mtl_buffer_write(staging, 0, bytes, size);
    native_failure failure = native_failure_metal(status, &error);
    if (failure.status == NATIVE_OK) failure = native_command_create(&device->backend, &commands);
    if (failure.status == NATIVE_OK) {
        status = doe_mtl_commands_copy(commands.value.metal, staging, 0,
            destination->handle.metal, offset, size, &error);
        failure = native_failure_metal(status, &error);
    }
    doe_mtl_buffer_release(staging);
    if (failure.status == NATIVE_OK) return native_submit_backend_commands(device, commands);
    if (commands.value.metal && native_command_release(&commands) != NATIVE_OK) abort();
    return failure;
}

/* The explicit STAGED_COPY policy: a synchronous copy. */
static native_failure staged_queue_write(native_buffer *destination, uint64_t offset,
    const void *bytes, size_t size)
{
    if (!size) return native_failure_status(NATIVE_OK);
    native_device *device = destination->device;
    doe_vk_context *context = device->backend.value.vulkan.context;
    doe_vk_buffer *staging = NULL;
    doe_vk_commands *commands = NULL;
    doe_vk_error error = {0};
    doe_vk_status status = doe_vk_buffer_create(context, size, DOE_VK_BUFFER_COPY_SRC,
        DOE_VK_MEMORY_HOST, &staging, &error);
    if (status == DOE_VK_OK) status = doe_vk_buffer_write(staging, 0, bytes, size);
    if (status == DOE_VK_OK) status = doe_vk_commands_create(context, &commands, &error);
    if (status == DOE_VK_OK) status = doe_vk_commands_copy(commands, staging, 0,
        destination->handle.vulkan, offset, size);
    doe_vk_buffer_release(staging);
    if (status != DOE_VK_OK) {
        if (commands && doe_vk_commands_release(commands) != DOE_VK_OK) abort();
        return native_failure_vulkan(status, &error);
    }
    return native_submit_commands(device, commands); /* Adopts, even on failure. */
}

/* A small write costs less than the failure records and leases of the general
 * path. With nothing pending and no failure to report, a Vulkan or Metal write
 * is only a validated copy under the mutex: no callback runs and the mutex is
 * never dropped, so the caller's own handles are lease enough. Anything else
 * returns false with nothing written: every error, a buffer that open Metal
 * writes own, and an upload that may be shared. */
static bool idle_queue_write(native_device *device, doe_resource_buffer *buffer,
    uint64_t offset, const void *bytes, size_t size)
{
    const WGPUBackendType kind = device->backend.kind;
    if ((kind != WGPUBackendType_Vulkan && kind != WGPUBackendType_Metal) ||
        device->backend.upload_policy != DOE_NATIVE_UPLOAD_DEFAULT || !bytes) return false;
    native_lock(device);
    bool written = !device->pending && device->retired_failure.status == NATIVE_OK && !device->snapshot &&
        doe_resource_buffer_write_validate(buffer, device, offset, size) == DOE_RESOURCE_OK;
    if (written) {
        const native_buffer *payload = doe_resource_buffer_native(buffer);
        written = kind == WGPUBackendType_Vulkan ?
            doe_vk_buffer_write(payload->handle.vulkan, offset, bytes, size) == DOE_VK_OK :
            !native_shared_upload_candidate(buffer, payload, offset, size) &&
                doe_mtl_buffer_write(payload->handle.metal, offset, bytes, size) == DOE_MTL_OK;
    }
    native_unlock(device);
    return written;
}

void wgpuQueueWriteBuffer(WGPUQueue handle, WGPUBuffer buffer_handle,
    uint64_t offset, const void *bytes, size_t size)
{
    native_device *device = (native_device *)handle;
    doe_resource_buffer *buffer = (doe_resource_buffer *)buffer_handle;
    if (!device || idle_queue_write(device, buffer, offset, bytes, size)) return;
    native_device_retain(device);
    doe_resource_buffer_retain(buffer);
    native_lock(device);
    doe_resource_status status = doe_resource_buffer_write_validate(buffer, device, offset, size);
    /* Stage 1 snapshots do not substitute queue writes: refuse, never leak. */
    if (status == DOE_RESOURCE_OK && native_snapshot_tracks_buffer(device, buffer)) status = DOE_RESOURCE_UNSUPPORTED;
    native_failure failure = native_failure_status(NATIVE_INVALID_ARGUMENT);
    if (status == DOE_RESOURCE_OK && (bytes || !size)) {
        native_buffer *payload = doe_resource_buffer_native(buffer);
        /* D3D12 snapshots writes into retained upload staging, then copies on
         * its ordered queue. It never CPU-writes the destination allocation.
         * CPU read/map below still waits for that buffer's accepted owner. */
        /* Metal: a write to a buffer that submitted work still uses becomes a
         * queue-ordered staged copy instead of a CPU wait for that work, so
         * per-token uniform writes never serialize the CPU behind the GPU.
         * An idle buffer keeps the direct CPU write. Vulkan does the same with
         * one queue-ordered staged copy submission per such write. */
        bool metal_in_flight = false, vulkan_in_flight = false;
        if (device->backend.kind == WGPUBackendType_D3D12) failure = native_observe_finished(device);
        else if (device->backend.kind == WGPUBackendType_Metal && device->backend.upload_policy == DOE_NATIVE_UPLOAD_DEFAULT) {
            failure = native_poll_metal_buffer_in_flight(device, payload, &metal_in_flight);
        } else if (device->backend.kind == WGPUBackendType_Vulkan && device->backend.upload_policy == DOE_NATIVE_UPLOAD_DEFAULT) {
            failure = native_poll_vulkan_buffer_in_flight(device, payload, &vulkan_in_flight);
        } else failure = native_settle_for_buffer(device, payload);
        /* A Metal resource wait drops the mutex. A concurrent map/destroy must
         * be admitted by the same resource owner before any CPU write. */
        if (failure.status == NATIVE_OK)
            status = doe_resource_buffer_write_validate(buffer, device, offset, size);
        uint8_t hash[32];
        bool listed = false;
        const bool sharable = failure.status == NATIVE_OK && status == DOE_RESOURCE_OK && bytes && !metal_in_flight &&
            device->backend.upload_policy == DOE_NATIVE_UPLOAD_DEFAULT &&
            native_shared_upload_candidate(buffer, payload, offset, size);
        if (sharable && native_shared_upload_adopt(buffer, payload, bytes, size, hash, &listed)) {
            /* The buffer now reads another upload of the same bytes. */
        } else if (failure.status == NATIVE_OK && status == DOE_RESOURCE_OK) {
            bool offer_submitted = false;
            native_failure offer_failure = native_failure_status(NATIVE_OK);
            if (listed && device->backend.kind == WGPUBackendType_D3D12 &&
                native_shared_upload_offer_d3d12(buffer, payload, bytes, size, hash,
                    &status, &offer_failure, &offer_submitted)) {
                /* Uploaded once into a settled D3D12 shared_readonly buffer, or re-validation ended the write. */
            } else if (offer_submitted || device->refusal.status != NATIVE_OK) {
                failure = offer_failure.status != NATIVE_OK ? offer_failure : device->refusal;
            } else {
                if (device->backend.upload_policy == DOE_NATIVE_UPLOAD_STAGED_COPY && device->backend.kind == WGPUBackendType_Vulkan)
                    failure = staged_queue_write(payload, offset, bytes, size);
                else if (vulkan_in_flight) failure = native_vulkan_write_record(device, payload, offset, bytes, size);
                else if (metal_in_flight) failure = native_metal_write_record(device, payload, offset, bytes, size);
                else if (device->backend.upload_policy == DOE_NATIVE_UPLOAD_STAGED_COPY && device->backend.kind == WGPUBackendType_Metal)
                    failure = staged_metal_write(payload, offset, bytes, size);
                else failure = native_buffer_write(payload, offset, bytes, size);
                if (listed && failure.status == NATIVE_OK) native_shared_upload_offer(buffer, payload, hash);
            }
        }
    }
    native_unlock(device);
    if (status != DOE_RESOURCE_OK || failure.status != NATIVE_OK) {
        char message[NATIVE_FAILURE_MESSAGE_CAPACITY];
        native_failure_format(&failure, "queue buffer write failed", message);
        native_error(device, status != DOE_RESOURCE_OK ? native_resource_error(status) : native_result_error(failure.status),
            message);
    }
    doe_resource_buffer_release(buffer);
    native_device_release(device);
}
