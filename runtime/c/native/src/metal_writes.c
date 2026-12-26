/* SPDX-License-Identifier: MIT
 * Metal queue writes to a buffer that submitted or recorded work still uses
 * become staged copies. One open per-device command owns their buffers exactly
 * as a committed one does, so queue order and every owner wait are preserved.
 * The next submission takes that command over: the writes run in one pass at
 * its head and cost no command buffer of their own, as Dawn does it. Every
 * settlement (poll, wait, map, work done, drain) commits them first instead.
 * While submissions share an open recording (queue_bundle.c), that recording
 * owns the buffers: no second command may, because neither could wait for the
 * other. The writes follow what it holds, before the next submission joins it
 * or at its end. Caller holds the device mutex. */
#include "pending.h"
#include "queue_bundle.h"
#include <stdlib.h>

/* On an Apple M3 a write and a dispatch per submit take 23 us this way and 58 with a
 * command buffer for each write (commit 07f3b03dca). The sizes are chosen. */
enum { METAL_WRITE_CAPACITY = 256, METAL_STAGING_BYTES = 64 << 10, METAL_STAGED_WRITE_LIMIT = 8 << 10 };
#define METAL_WRITE_BYTES_LIMIT (UINT64_C(16) << 20)

native_failure native_metal_encode_writes(native_device *device, const native_command_handle *owner)
{
    const uint32_t count = device->metal_write_count;
    if (!count) return native_failure_status(NATIVE_OK);
    device->metal_write_count = 0;
    device->metal_write_bytes = 0;
    doe_mtl_error error = {0};
    return native_failure_metal(doe_mtl_commands_encode_copies(owner->value.metal,
        device->metal_write_copies, count, &error), &error);
}

/* Takes the open command, with its writes encoded. */
static native_failure take_writes(native_device *device, native_command_handle *commands, uint32_t *count)
{
    *commands = device->metal_writes;
    *count = device->metal_write_count;
    device->metal_writes = (native_command_handle){0};
    return native_metal_encode_writes(device, commands);
}

native_failure native_flush_metal_writes(native_device *device)
{
    if (!device->metal_writes.kind) return native_failure_status(NATIVE_OK);
    native_command_handle commands = {0};
    uint32_t count = 0;
    native_failure failure = take_writes(device, &commands, &count);
    if (failure.status != NATIVE_OK) {
        if (native_command_release(&commands) != NATIVE_OK) abort();
        return failure;
    }
    /* The pending owner adopts it on every result, including unknown completion. */
    return native_submit_backend_commands_async(device, commands);
}

native_failure native_metal_begin_recording(native_device *device, native_command_handle *commands, uint32_t *writes)
{
    *writes = 0;
    if (!device->metal_writes.kind) return native_command_create(&device->backend, commands);
    return take_writes(device, commands, writes);
}

native_failure native_metal_abandon_recording(native_device *device, native_command_handle *commands, uint32_t writes)
{
    doe_mtl_buffer_copy *copies = device->metal_write_copies;
    /* The recording's leases go with it; these keep the buffers until the
     * command that replaces it has its own. */
    for (uint32_t i = 0; i < writes; ++i)
        if (doe_mtl_buffer_retain(copies[i].source) != DOE_MTL_OK ||
            doe_mtl_buffer_retain(copies[i].destination) != DOE_MTL_OK) abort();
    if (native_command_release(commands) != NATIVE_OK) abort();
    if (!writes) return native_failure_status(NATIVE_OK);
    native_failure failure = native_command_create(&device->backend, &device->metal_writes);
    for (uint32_t i = 0; failure.status == NATIVE_OK && i < writes; ++i) {
        doe_mtl_error error = {0};
        failure = native_failure_metal(doe_mtl_commands_admit_copy(device->metal_writes.value.metal,
            &copies[i], &error), &error);
    }
    device->metal_write_count = failure.status == NATIVE_OK ? writes : 0;
    if (failure.status == NATIVE_OK) failure = native_flush_metal_writes(device);
    else if (native_command_release(&device->metal_writes) != NATIVE_OK) abort();
    for (uint32_t i = 0; i < writes; ++i) {
        doe_mtl_buffer_release(copies[i].source);
        doe_mtl_buffer_release(copies[i].destination);
    }
    return failure;
}

void native_release_metal_writes(native_device *device)
{
    native_command_handle commands = device->metal_writes;
    device->metal_writes = (native_command_handle){0};
    device->metal_write_count = 0;
    /* Never submitted: the release undoes its acquire. */
    if (native_command_release(&commands) != NATIVE_OK) abort();
    if (device->metal_staging) doe_mtl_buffer_release(device->metal_staging);
    device->metal_staging = NULL;
    free(device->metal_write_copies);
    device->metal_write_copies = NULL;
}

/* Puts the bytes where the GPU can copy them from. The caller releases
 * `copy->source`. Small writes follow each other in one buffer, whose ranges
 * are never used twice; each command that reads it keeps it alive. */
static native_failure stage(native_device *device, const void *bytes, size_t size, doe_mtl_buffer_copy *copy)
{
    const bool shared = size <= METAL_STAGED_WRITE_LIMIT;
    doe_mtl_error error = {0};
    doe_mtl_status status = DOE_MTL_OK;
    if (!shared || !device->metal_staging || size > METAL_STAGING_BYTES - device->metal_staging_used) {
        doe_mtl_buffer *created = NULL;
        status = doe_mtl_buffer_create(device->backend.value.metal.context,
            shared ? METAL_STAGING_BYTES : size, DOE_MTL_SHARED, &created, &error);
        if (status != DOE_MTL_OK) return native_failure_metal(status, &error);
        copy->source = created;
        copy->source_offset = 0;
        if (shared) {
            if (device->metal_staging) doe_mtl_buffer_release(device->metal_staging);
            device->metal_staging = created;
            device->metal_staging_used = 0;
        }
    }
    if (shared) {
        copy->source = device->metal_staging;
        copy->source_offset = device->metal_staging_used;
        device->metal_staging_used += size;
        status = doe_mtl_buffer_retain(copy->source);
        if (status != DOE_MTL_OK) copy->source = NULL;
    }
    if (status == DOE_MTL_OK) status = doe_mtl_buffer_write_unused(copy->source, copy->source_offset, bytes, size);
    return native_failure_metal(status, &error);
}

native_failure native_metal_write_record(native_device *device, native_buffer *destination,
    uint64_t offset, const void *bytes, size_t size)
{
    if (!size) return native_failure_status(NATIVE_OK);
    if (!device->metal_write_copies)
        device->metal_write_copies = calloc(METAL_WRITE_CAPACITY, sizeof(*device->metal_write_copies));
    if (!device->metal_write_copies) return native_failure_status(NATIVE_OUT_OF_MEMORY);
    doe_mtl_buffer_copy copy = {.destination = destination->handle.metal, .destination_offset = offset, .size = size};
    native_failure failure = native_failure_status(NATIVE_OK);
    if (native_bundle_open(device) && !native_metal_order_known(device)) failure = native_hand_over(device);
    if (failure.status == NATIVE_OK) failure = stage(device, bytes, size, &copy);
    native_pending *const open = native_bundle_open(device);
    if (failure.status == NATIVE_OK && !open && !device->metal_writes.kind)
        failure = native_command_create(&device->backend, &device->metal_writes);
    if (failure.status == NATIVE_OK) {
        doe_mtl_error error = {0};
        failure = native_failure_metal(doe_mtl_commands_admit_copy(
            open ? open->native.value.metal : device->metal_writes.value.metal, &copy, &error), &error);
        if (failure.status != NATIVE_OK && open) native_bundle_abandon(device, failure);
        /* A refused write ends the open command, but not the writes before it. */
        else if (failure.status != NATIVE_OK) {
            native_command_handle refused = device->metal_writes;
            const uint32_t writes = device->metal_write_count;
            device->metal_writes = (native_command_handle){0};
            device->metal_write_count = 0;
            device->metal_write_bytes = 0;
            (void)native_metal_abandon_recording(device, &refused, writes);
        }
    }
    if (copy.source) doe_mtl_buffer_release(copy.source); /* The command holds its own lease. */
    if (failure.status != NATIVE_OK) return failure;
    device->metal_write_copies[device->metal_write_count++] = copy;
    device->metal_write_bytes += size;
    if (device->metal_write_count >= METAL_WRITE_CAPACITY || device->metal_write_bytes >= METAL_WRITE_BYTES_LIMIT)
        return open ? native_hand_over(device) : native_flush_metal_writes(device);
    return failure;
}
