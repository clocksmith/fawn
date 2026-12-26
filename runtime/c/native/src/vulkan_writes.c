/* SPDX-License-Identifier: MIT
 * Vulkan queue writes to a buffer that submitted work still uses wait on the
 * device, and the next submission records them in front of its own commands.
 * Everything else that settles or submits first submits them on their own, so
 * queue order and every owner wait are preserved. A submission that fails
 * before the queue takes it leaves them waiting. Caller holds the device mutex. */
#include "pending.h"
#include "vulkan_writes.h"
#include <stdlib.h>

/* Dawn also submits pending uploads once 16 MiB are outstanding. */
#define VULKAN_WRITE_BYTES_LIMIT (UINT64_C(16) << 20)
enum { VULKAN_WRITE_LIMIT = 4096 }; /* A chosen bound on how many may wait. */

native_failure native_vulkan_write_record(native_device *device, native_buffer *destination,
    uint64_t offset, const void *bytes, size_t size)
{
    if (!size) return native_failure_status(NATIVE_OK);
    doe_vk_error error = {0};
    doe_vk_status status = DOE_VK_OK;
    if (!device->vulkan_writes)
        status = doe_vk_writes_create(device->backend.value.vulkan.context, &device->vulkan_writes, &error);
    if (status == DOE_VK_OK)
        status = doe_vk_writes_add(device->vulkan_writes, destination->handle.vulkan, offset, bytes, size, &error);
    if (status != DOE_VK_OK) return native_failure_vulkan(status, &error);
    if (doe_vk_writes_count(device->vulkan_writes) >= VULKAN_WRITE_LIMIT ||
        doe_vk_writes_bytes(device->vulkan_writes) >= VULKAN_WRITE_BYTES_LIMIT)
        return native_flush_vulkan_writes(device);
    return native_failure_status(NATIVE_OK);
}

native_failure native_adopt_vulkan_writes(native_device *device, native_pending *pending)
{
    if (!doe_vk_writes_count(device->vulkan_writes)) return native_failure_status(NATIVE_OK);
    doe_vk_error error = {0};
    doe_vk_status status = doe_vk_writes_record(device->vulkan_writes, pending->native.value.vulkan, &error);
    if (status == DOE_VK_OK) pending->open_writes = NATIVE_OPEN_WRITES_ADOPTED;
    return native_failure_vulkan(status, &error);
}

void native_vulkan_writes_submitted(native_device *device, const native_pending *pending)
{
    if (pending->open_writes == NATIVE_OPEN_WRITES_ADOPTED && doe_vk_commands_attempted(pending->native.value.vulkan))
        doe_vk_writes_clear(device->vulkan_writes);
}

native_failure native_flush_vulkan_writes(native_device *device)
{
    if (!doe_vk_writes_count(device->vulkan_writes)) return native_failure_status(NATIVE_OK);
    native_failure handed = native_hand_over(device); /* The writes came after it. */
    if (handed.status != NATIVE_OK) return handed;
    if (native_device_lost(device)) {
        doe_vk_writes_clear(device->vulkan_writes); /* Lost with the device. */
        return native_failure_status(NATIVE_OK);
    }
    native_pending *pending = calloc(1, sizeof(*pending));
    if (!pending) return native_failure_status(NATIVE_OUT_OF_MEMORY);
    native_failure failure = native_command_create(&device->backend, &pending->native);
    if (failure.status == NATIVE_OK) failure = native_adopt_vulkan_writes(device, pending);
    if (failure.status != NATIVE_OK) {
        if (native_command_release(&pending->native) != NATIVE_OK) abort();
        free(pending);
        return failure;
    }
    pending->device = device;
    native_device_retain(device);
    return native_submit_pending_async(device, pending);
}
