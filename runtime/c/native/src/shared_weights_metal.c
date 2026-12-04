/* SPDX-License-Identifier: MIT
 * Read-only sharing of settled Metal buffer contents between two devices. */
#include "doe_native_snapshot.h"
#include "metal_frontend.h"
#include <stdlib.h>

static bool device_settled(native_device *device)
{
    if (native_device_result(device) != NATIVE_OK || device->access_batch.kind || device->metal_writes.kind)
        return false;
    native_queue_settlement settled = native_poll_pending(device);
    return settled.failure.status == NATIVE_OK && settled.complete && !device->queue_failed;
}

uint32_t doeNativeShareMetalBuffers(WGPUDevice source_handle, WGPUDevice destination_handle,
    size_t count, const WGPUBuffer *sources, WGPUBuffer *shared)
{
    native_device *source = (native_device *)source_handle;
    native_device *destination = (native_device *)destination_handle;
    if (!source || !destination || source == destination || !count ||
        count > SIZE_MAX / sizeof(*shared) || !sources || !shared ||
        source->backend.kind != WGPUBackendType_Metal ||
        destination->backend.kind != WGPUBackendType_Metal) return 0;

    WGPUBuffer *created = calloc(count, sizeof(*created));
    if (!created) return 0;
    native_device_retain(source);
    native_device_retain(destination);
    /* One lock order for every pair of devices. */
    native_device *first = (uintptr_t)source < (uintptr_t)destination ? source : destination;
    native_device *second = first == source ? destination : source;
    native_lock(first);
    native_lock(second);

    bool ready = device_settled(source) && native_device_result(destination) == NATIVE_OK;
    /* Validate every source before creating or sealing anything, so a refusal
     * changes neither device. */
    for (size_t i = 0; ready && i < count; i++) {
        doe_resource_buffer *buffer = (doe_resource_buffer *)sources[i];
        ready = buffer && doe_resource_buffer_device(buffer) == source &&
            doe_resource_buffer_sealable(buffer) && doe_resource_buffer_native(buffer) &&
            ((native_buffer *)doe_resource_buffer_native(buffer))->handle.metal;
        for (size_t j = 0; ready && j < i; j++) ready = sources[j] != sources[i];
    }
    for (size_t i = 0; ready && i < count; i++) {
        doe_resource_buffer *source_buffer = (doe_resource_buffer *)sources[i];
        const doe_resource_buffer_desc *source_desc = doe_resource_buffer_description(source_buffer);
        native_buffer *source_payload = doe_resource_buffer_native(source_buffer);
        native_buffer *payload = calloc(1, sizeof(*payload));
        if (!payload) { ready = false; break; }
        payload->device = destination;
        if (doe_mtl_buffer_alias(destination->backend.value.metal.context, source_payload->handle.metal,
            &payload->handle.metal, NULL) != DOE_MTL_OK) {
            free(payload);
            ready = false;
            break;
        }
        doe_resource_buffer_desc desc = {source_desc->size,
            source_desc->usage & ~(WGPUBufferUsage)WGPUBufferUsage_CopyDst, false};
        doe_resource_buffer *alias = NULL;
        if (doe_resource_buffer_create(&destination->resources, &desc,
            (doe_resource_native){payload, NULL, native_buffer_release}, &alias) != DOE_RESOURCE_OK ||
            doe_resource_buffer_seal(alias) != DOE_RESOURCE_OK) {
            if (alias) created[i] = (WGPUBuffer)alias; /* Released with the rest below. */
            else { doe_mtl_buffer_release(payload->handle.metal); free(payload); }
            ready = false;
            break;
        }
        created[i] = (WGPUBuffer)alias;
    }
    /* Sealing a validated source cannot fail. */
    for (size_t i = 0; ready && i < count; i++)
        if (doe_resource_buffer_seal((doe_resource_buffer *)sources[i]) != DOE_RESOURCE_OK) abort();
    native_unlock(second);
    native_unlock(first);

    /* Buffer release takes the destination lock, so it runs after unlocking. */
    for (size_t i = 0; i < count; i++) {
        if (ready) shared[i] = created[i];
        else if (created[i]) wgpuBufferRelease(created[i]);
    }
    free(created);
    native_device_release(destination);
    native_device_release(source);
    return ready ? 1u : 0u;
}

uintptr_t doeNativeMetalBufferAllocation(WGPUBuffer handle)
{
    doe_resource_buffer *buffer = (doe_resource_buffer *)handle;
    native_buffer *payload = buffer ? doe_resource_buffer_native(buffer) : NULL;
    if (!payload || !payload->device || payload->device->backend.kind != WGPUBackendType_Metal ||
        !payload->handle.metal) return 0;
    return (uintptr_t)doe_mtl_buffer_native(payload->handle.metal);
}
