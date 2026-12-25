/* SPDX-License-Identifier: MIT
 * A submission of nothing but small buffer copies between idle shared Metal
 * buffers runs on the CPU, like an idle queue write: a command buffer's round
 * trip costs far more than the bytes. Every earlier submission, open queue
 * write and shared-memory wait that touches either buffer still owns it, so an
 * unowned pair has no earlier work left to order after, and later work is
 * recorded after this returns. Anything else keeps the GPU path, which also
 * reports every copy error. Caller holds the device mutex. */
#include "internal.h"
#include <stdlib.h>

/* A larger copy would hold up the caller too long, although it still ends sooner.
 * On an Apple M3 4 MiB take 65 us here and 320 us with a command buffer, 32 MiB
 * 770 against 1,020. */
#define METAL_HOST_COPY_BYTES_LIMIT (UINT64_C(4) << 20)

static bool copies_ready(doe_resource_commands *const *resources, size_t count)
{
    uint64_t bytes = 0;
    for (size_t i = 0; i < count; ++i) {
        size_t records = 0;
        const doe_resource_command *record = doe_resource_commands_borrow(resources[i], &records);
        if (doe_resource_commands_have_pass_timestamps(resources[i])) return false;
        for (size_t j = 0; j < records; ++j) {
            if (record[j].kind != DOE_COMMAND_COPY_BUFFER) return false;
            const uint64_t size = record[j].value.copy.size;
            if (size > METAL_HOST_COPY_BYTES_LIMIT - bytes) return false;
            bytes += size;
            const native_buffer *source = doe_resource_buffer_native(record[j].value.copy.source);
            const native_buffer *destination = doe_resource_buffer_native(record[j].value.copy.destination);
            if (!source || !destination || !doe_mtl_buffer_host_copy_ready(source->handle.metal,
                    record[j].value.copy.source_offset, destination->handle.metal,
                    record[j].value.copy.destination_offset, size)) return false;
        }
    }
    return bytes != 0;
}

bool native_metal_host_copies(native_device *device, doe_resource_commands *const *resources, size_t count)
{
    if (device->backend.kind != WGPUBackendType_Metal || device->backend.upload_policy != DOE_NATIVE_UPLOAD_DEFAULT ||
        device->access_batch.kind || device->snapshot || !copies_ready(resources, count)) return false;
    /* Nothing below can fail once every copy is ready: the mutex is held, and
     * a copy changes neither ownership nor readiness of a later one. */
    for (size_t i = 0; i < count; ++i) {
        size_t records = 0;
        const doe_resource_command *record = doe_resource_commands_borrow(resources[i], &records);
        for (size_t j = 0; j < records; ++j) {
            native_buffer *source = doe_resource_buffer_native(record[j].value.copy.source);
            native_buffer *destination = doe_resource_buffer_native(record[j].value.copy.destination);
            if (doe_mtl_buffer_host_copy(source->handle.metal, record[j].value.copy.source_offset,
                    destination->handle.metal, record[j].value.copy.destination_offset,
                    record[j].value.copy.size) != DOE_MTL_OK) abort();
        }
    }
    return true;
}
