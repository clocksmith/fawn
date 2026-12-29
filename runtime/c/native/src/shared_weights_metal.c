/* SPDX-License-Identifier: MIT
 * Read-only sharing of settled Metal buffer contents between two devices. */
#include "doe_native_snapshot.h"
#include "metal_frontend.h"
#include "d3d12_frontend.h"
#include <stdlib.h>
#include <string.h>

static bool device_settled(native_device *device)
{
    if (native_device_result(device) != NATIVE_OK || device->access_batch.kind || device->metal_writes.kind)
        return false;
    native_queue_settlement settled = native_poll_pending(device);
    return settled.failure.status == NATIVE_OK && settled.complete && !device->queue_failed;
}

/* A write reached a shared buffer: give the writer its own allocation with the
 * same bytes and drop its hold on the shared one. Bind groups resolve the
 * payload's allocation when a pass is encoded, so they follow. Commands
 * already encoded keep reading the shared allocation, whose bytes equal the
 * copy's until the write that caused this runs. */
static doe_resource_status private_copy(doe_resource_buffer *buffer)
{
    native_buffer *payload = doe_resource_buffer_native(buffer);
    if (!payload || !payload->device) return DOE_RESOURCE_USAGE;
#if defined(_WIN32)
    if (payload->device->backend.kind == WGPUBackendType_D3D12)
        return native_d3d12_buffer_private_copy(payload);
#endif
    doe_mtl_buffer *copy = NULL;
    if (payload->device->backend.kind != WGPUBackendType_Metal ||
        !payload->handle.metal) return DOE_RESOURCE_USAGE;
    const doe_mtl_status mtl = doe_mtl_buffer_private_copy(payload->handle.metal, &copy, NULL);
    if (mtl != DOE_MTL_OK)
        return mtl == DOE_MTL_OUT_OF_MEMORY ? DOE_RESOURCE_OUT_OF_MEMORY : DOE_RESOURCE_USAGE;
    /* A shared upload's writer is copied even when it is the only holder, so
     * the time its first write takes does not tell it whether another device
     * holds the same bytes; leave the registry only once copying succeeds. */
    if (payload->shared_upload) native_shared_upload_leave(payload);
    doe_mtl_buffer *shared = payload->handle.metal;
    payload->handle.metal = copy;
    doe_mtl_buffer_release(shared);
    return DOE_RESOURCE_OK;
}

void native_shared_weights_install_private_copy(void)
{
    doe_resource_set_private_copy(private_copy);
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

    doe_resource_set_private_copy(private_copy);
    bool ready = device_settled(source) && native_device_result(destination) == NATIVE_OK;
    /* Validate every source before creating or sealing anything, so a refusal
     * changes neither device. */
    for (size_t i = 0; ready && i < count; i++) {
        doe_resource_buffer *buffer = (doe_resource_buffer *)sources[i];
        ready = buffer && doe_resource_buffer_device(buffer) == source &&
            doe_resource_buffer_sealable(buffer) && doe_resource_buffer_native(buffer) &&
            ((native_buffer *)doe_resource_buffer_native(buffer))->handle.metal &&
            !((native_buffer *)doe_resource_buffer_native(buffer))->shared_upload;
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
        /* Sealing drops CopyDst and remembers it for a later private copy. */
        doe_resource_buffer_desc desc = {source_desc->size, source_desc->usage, false};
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

static native_buffer *metal_payload(native_device *device, WGPUBuffer handle)
{
    doe_resource_buffer *buffer = (doe_resource_buffer *)handle;
    if (!buffer || doe_resource_buffer_device(buffer) != device || !doe_resource_buffer_sealable(buffer))
        return NULL;
    native_buffer *payload = doe_resource_buffer_native(buffer);
    return payload && payload->handle.metal && !payload->shared_upload ? payload : NULL;
}

uint32_t doeNativeAdoptSharedMetalBuffers(WGPUDevice source_handle, WGPUDevice destination_handle,
    size_t count, const WGPUBuffer *sources, const WGPUBuffer *destinations)
{
    native_device *source = (native_device *)source_handle;
    native_device *destination = (native_device *)destination_handle;
    if (!source || !destination || source == destination || !count ||
        count > SIZE_MAX / sizeof(doe_mtl_buffer *) || !sources || !destinations ||
        source->backend.kind != WGPUBackendType_Metal ||
        destination->backend.kind != WGPUBackendType_Metal) return 0;

    doe_mtl_buffer **aliases = calloc(count, sizeof(*aliases));
    if (!aliases) return 0;
    native_device_retain(source);
    native_device_retain(destination);
    native_device *first = (uintptr_t)source < (uintptr_t)destination ? source : destination;
    native_device *second = first == source ? destination : source;
    native_lock(first);
    native_lock(second);

    /* Both queues are settled, so no recorded or running command still names
     * the allocation a destination is about to give up. */
    doe_resource_set_private_copy(private_copy);
    bool ready = device_settled(source) && device_settled(destination);
    /* Validate every pair, contents included, before changing anything. */
    for (size_t i = 0; ready && i < count; i++) {
        native_buffer *from = metal_payload(source, sources[i]);
        native_buffer *to = metal_payload(destination, destinations[i]);
        const uint64_t size = from ? doe_mtl_buffer_size(from->handle.metal) : 0;
        const void *from_bytes = NULL, *to_bytes = NULL;
        ready = from && to && size && size <= SIZE_MAX &&
            !doe_resource_buffer_sealed((doe_resource_buffer *)destinations[i]) &&
            doe_resource_buffer_description((doe_resource_buffer *)sources[i])->size ==
                doe_resource_buffer_description((doe_resource_buffer *)destinations[i])->size &&
            doe_mtl_buffer_size(to->handle.metal) == size &&
            doe_mtl_buffer_native(from->handle.metal) != doe_mtl_buffer_native(to->handle.metal) &&
            doe_mtl_buffer_host_range(from->handle.metal, 0, (size_t)size, &from_bytes) == DOE_MTL_OK &&
            doe_mtl_buffer_host_range(to->handle.metal, 0, (size_t)size, &to_bytes) == DOE_MTL_OK &&
            !memcmp(from_bytes, to_bytes, (size_t)size);
        for (size_t j = 0; ready && j < i; j++)
            ready = sources[j] != sources[i] && destinations[j] != destinations[i];
    }
    for (size_t i = 0; ready && i < count; i++) {
        native_buffer *from = doe_resource_buffer_native((doe_resource_buffer *)sources[i]);
        ready = doe_mtl_buffer_alias(destination->backend.value.metal.context, from->handle.metal,
            &aliases[i], NULL) == DOE_MTL_OK;
    }
    for (size_t i = 0; i < count; i++) {
        if (!ready) {
            if (aliases[i]) doe_mtl_buffer_release(aliases[i]);
            continue;
        }
        /* Bind groups resolve the payload's allocation when a pass is encoded,
         * so existing groups follow the swap. Sealing a validated buffer cannot fail. */
        native_buffer *to = doe_resource_buffer_native((doe_resource_buffer *)destinations[i]);
        doe_mtl_buffer *own = to->handle.metal;
        to->handle.metal = aliases[i];
        doe_mtl_buffer_release(own);
        if (doe_resource_buffer_seal((doe_resource_buffer *)destinations[i]) != DOE_RESOURCE_OK ||
            doe_resource_buffer_seal((doe_resource_buffer *)sources[i]) != DOE_RESOURCE_OK) abort();
    }
    native_unlock(second);
    native_unlock(first);
    free(aliases);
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
