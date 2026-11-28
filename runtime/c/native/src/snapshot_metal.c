/* SPDX-License-Identifier: MIT */
#include "doe_native_snapshot.h"
#include "internal.h"
#include <stdlib.h>
#include <string.h>

/* Copy distinct allocations on the same Metal queue. Unlike the tracked
 * Vulkan slot, the returned objects never redirect the source handles. */
uint32_t doeNativeSnapshotCloneMetalBuffers(WGPUDevice handle, size_t count,
    const WGPUBuffer *sources, WGPUBuffer *out)
{
    native_device *device = (native_device *)handle;
    if (!device || !sources || !out || !count || count > SIZE_MAX / sizeof(*out)) return 0;

    WGPUBuffer *clones = calloc(count, sizeof(*clones));
    if (!clones) return 0;
    native_device_retain(device);
    native_lock(device);
    bool ready = device->backend.kind == WGPUBackendType_Metal &&
        native_device_result(device) == NATIVE_OK && !device->access_batch.kind && !device->metal_writes.kind;
    if (ready) {
        native_queue_settlement settled = native_poll_pending(device);
        ready = settled.failure.status == NATIVE_OK && settled.complete && !device->queue_failed;
    }

    for (size_t i = 0; ready && i < count; ++i) {
        doe_resource_buffer *source = (doe_resource_buffer *)sources[i];
        if (doe_resource_buffer_device(source) != device ||
            doe_resource_buffer_map_state(source) != WGPUBufferMapState_Unmapped ||
            wgpuBufferGetSize(sources[i]) % 4 != 0) ready = false;
    }

    native_command_handle commands = {0};
    if (ready) ready = native_command_create(&device->backend, &commands).status == NATIVE_OK;
    for (size_t i = 0; ready && i < count; ++i) {
        WGPUBufferDescriptor descriptor = WGPU_BUFFER_DESCRIPTOR_INIT;
        descriptor.size = wgpuBufferGetSize(sources[i]);
        descriptor.usage = wgpuBufferGetUsage(sources[i]);
        native_buffer_creation created = native_device_create_buffer_result(device,
            &descriptor, device->backend.limits.maxBufferSize);
        if (!created.buffer) {
            ready = false;
            break;
        }
        clones[i] = created.buffer;
        native_buffer *source = doe_resource_buffer_native((doe_resource_buffer *)sources[i]);
        native_buffer *destination = doe_resource_buffer_native((doe_resource_buffer *)clones[i]);
        /* Metal checks ownership and liveness here and retains both
         * allocations with the recording, even if the caller drops a handle. */
        ready = doe_mtl_commands_copy(commands.value.metal, source->handle.metal, 0,
            destination->handle.metal, 0, descriptor.size, NULL) == DOE_MTL_OK;
    }

    if (ready) ready = native_submit_backend_commands_async(device, commands).status == NATIVE_OK;
    else if (native_command_release(&commands) != NATIVE_OK) abort();
    native_unlock(device);

    if (ready) {
        memcpy(out, clones, count * sizeof(*out));
    } else {
        for (size_t i = 0; i < count; ++i) wgpuBufferRelease(clones[i]);
    }
    free(clones);
    native_device_release(device);
    return ready ? 1u : 0u;
}
