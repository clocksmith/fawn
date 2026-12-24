/* SPDX-License-Identifier: MIT */
#include "internal.h"

/* Host writes that wait for the next recording. Each one is a copy from
 * staging memory, so a recording that fails can be replaced by another one that
 * records the same list. */
enum { STAGING_CHUNKS = 4, COPY_REGIONS = 64 };
#define STAGING_CHUNK_BYTES (UINT64_C(256) << 10)
/* A larger write gets staging of its own, so that chunks stay well filled. */
#define STAGING_SHARED_LIMIT (UINT64_C(64) << 10)

typedef struct waiting_write {
    doe_vk_buffer *staging, *destination;
    VkBufferCopy copy;
} waiting_write;

struct doe_vk_writes {
    doe_vk_context *context;
    waiting_write *list;
    size_t count, capacity;
    uint64_t bytes;
    struct { doe_vk_buffer *buffer; uint64_t used; } chunks[STAGING_CHUNKS];
    uint32_t chunk;
};

doe_vk_status doe_vk_writes_create(doe_vk_context *context, doe_vk_writes **out, doe_vk_error *error) {
    if (context == NULL || out == NULL) return doe_vk_fail(DOE_VK_INVALID_ARGUMENT, "waiting writes", error);
    doe_vk_writes *writes = calloc(1, sizeof(*writes));
    if (writes == NULL) return doe_vk_fail(DOE_VK_OUT_OF_MEMORY, "waiting writes owner", error);
    doe_vk_status status = doe_vk_context_retain(context);
    if (status != DOE_VK_OK) {
        free(writes);
        return doe_vk_fail(status, "waiting writes context retain", error);
    }
    writes->context = context;
    *out = writes;
    return doe_vk_fail(DOE_VK_OK, "waiting writes ready", error);
}

void doe_vk_writes_clear(doe_vk_writes *writes) {
    if (writes == NULL) return;
    for (size_t i = 0; i < writes->count; ++i) {
        const waiting_write *write = &writes->list[i];
        doe_vk_buffer_use_ended(write->staging);
        doe_vk_buffer_use_ended(write->destination);
        doe_vk_buffer_release(write->staging);
        doe_vk_buffer_release(write->destination);
    }
    writes->count = 0;
    writes->bytes = 0;
}

void doe_vk_writes_release(doe_vk_writes *writes) {
    if (writes == NULL) return;
    doe_vk_writes_clear(writes);
    for (uint32_t i = 0; i < STAGING_CHUNKS; ++i) doe_vk_buffer_release(writes->chunks[i].buffer);
    doe_vk_context_release(writes->context);
    free(writes->list);
    free(writes);
}

size_t doe_vk_writes_count(const doe_vk_writes *writes) { return writes != NULL ? writes->count : 0; }
uint64_t doe_vk_writes_bytes(const doe_vk_writes *writes) { return writes != NULL ? writes->bytes : 0; }

static doe_vk_status create_staging(doe_vk_writes *writes, uint64_t size, doe_vk_buffer **out, doe_vk_error *error) {
    doe_vk_status status = doe_vk_buffer_create(writes->context, size, DOE_VK_BUFFER_COPY_SRC,
        DOE_VK_MEMORY_HOST, out, error);
    if (status == DOE_VK_OK) (*out)->staging = true;
    return status;
}

/* Room for one write in a chunk. Submitted work may still read other ranges of
 * it; a range is handed out again only when no use of the chunk is left. */
static doe_vk_status take_shared(doe_vk_writes *writes, uint64_t size, doe_vk_buffer **out,
    uint64_t *offset, doe_vk_error *error) {
    uint32_t chosen = writes->chunk;
    if (writes->chunks[chosen].buffer == NULL || writes->chunks[chosen].used + size > STAGING_CHUNK_BYTES) {
        uint32_t next = (chosen + 1) % STAGING_CHUNKS;
        for (uint32_t i = 0; i < STAGING_CHUNKS; ++i) {
            if (writes->chunks[i].buffer != NULL && doe_vk_buffer_busy(writes->chunks[i].buffer)) continue;
            next = i;
            break;
        }
        chosen = next;
        doe_vk_buffer *buffer = writes->chunks[chosen].buffer;
        if (buffer == NULL || doe_vk_buffer_busy(buffer)) {
            doe_vk_buffer *created = NULL;
            doe_vk_status status = create_staging(writes, STAGING_CHUNK_BYTES, &created, error);
            if (status != DOE_VK_OK) return status;
            doe_vk_buffer_release(buffer); /* Its users keep it until they finish. */
            writes->chunks[chosen].buffer = created;
        }
        writes->chunks[chosen].used = 0;
        writes->chunk = chosen;
    }
    *out = writes->chunks[chosen].buffer;
    *offset = writes->chunks[chosen].used;
    writes->chunks[chosen].used += size;
    return doe_vk_buffer_retain(*out);
}

static doe_vk_status reserve_write(doe_vk_writes *writes) {
    if (writes->count < writes->capacity) return DOE_VK_OK;
    const size_t capacity = writes->capacity != 0 ? writes->capacity * 2 : 64;
    if (capacity > SIZE_MAX / sizeof(*writes->list)) return DOE_VK_OUT_OF_MEMORY;
    waiting_write *list = realloc(writes->list, capacity * sizeof(*list));
    if (list == NULL) return DOE_VK_OUT_OF_MEMORY;
    writes->list = list;
    writes->capacity = capacity;
    return DOE_VK_OK;
}

doe_vk_status doe_vk_writes_add(doe_vk_writes *writes, doe_vk_buffer *destination,
    uint64_t offset, const void *bytes, size_t size, doe_vk_error *error) {
    if (writes == NULL || destination == NULL || destination->context != writes->context || bytes == NULL ||
        size == 0 || ((offset | size) & 3) != 0 || !(destination->usage & DOE_VK_BUFFER_COPY_DST) ||
        !doe_vk_range(destination->size, offset, size))
        return doe_vk_fail(DOE_VK_INVALID_ARGUMENT, "waiting write", error);
    if (writes->context->lost) return doe_vk_fail(DOE_VK_DEVICE_LOST, "waiting write context", error);
    if (destination->evict_requested) return doe_vk_fail(DOE_VK_INVALID_STATE, "waiting write destination", error);
    if (destination->content_status != DOE_VK_OK)
        return doe_vk_fail(destination->content_status, "resource content from failed submission", error);
    doe_vk_status status = reserve_write(writes);
    if (status != DOE_VK_OK) return doe_vk_fail(status, "waiting write list", error);
    waiting_write write = {.destination = destination, .copy = {.dstOffset = offset, .size = size}};
    status = size > STAGING_SHARED_LIMIT ? create_staging(writes, size, &write.staging, error) :
        take_shared(writes, size, &write.staging, &write.copy.srcOffset, error);
    if (status != DOE_VK_OK) return status;
    if (size > STAGING_SHARED_LIMIT) status = doe_vk_buffer_write(write.staging, 0, bytes, size);
    else memcpy((uint8_t *)write.staging->mapped + (size_t)write.copy.srcOffset, bytes, size);
    if (status == DOE_VK_OK && (write.staging->recorded_uses == UINT32_MAX ||
            destination->recorded_uses == UINT32_MAX)) status = DOE_VK_OUT_OF_MEMORY;
    if (status == DOE_VK_OK) status = doe_vk_buffer_retain(destination);
    if (status != DOE_VK_OK) {
        doe_vk_buffer_release(write.staging);
        return doe_vk_fail(status, "waiting write lease", error);
    }
    /* Both count as used from now on, so host access to the destination waits
     * for this write and the staging range is not handed out again. */
    ++write.staging->recorded_uses;
    ++destination->recorded_uses;
    writes->list[writes->count++] = write;
    writes->bytes += size;
    return doe_vk_fail(DOE_VK_OK, "waiting write", error);
}

/* A write whose destination was poisoned or destroyed after it was added is lost with it. */
static bool is_live(const waiting_write *write) {
    return write->destination->content_status == DOE_VK_OK && !write->destination->evict_requested;
}

static doe_vk_status use_once(doe_vk_commands *commands, doe_vk_buffer *buffer, bool full_write, uint64_t mark) {
    if (buffer->write_mark == mark) return DOE_VK_OK;
    doe_vk_status status = doe_vk_use_written_buffer(commands, buffer, full_write);
    if (status == DOE_VK_OK) buffer->write_mark = mark;
    return status;
}

/* Whether the copy touches bytes that a copy since the last barrier wrote. The
 * range per buffer is one span, so gaps inside it count as written. */
static bool overlaps(doe_vk_buffer *destination, const VkBufferCopy *copy, uint64_t mark) {
    const uint64_t end = copy->dstOffset + copy->size;
    if (destination->write_mark != mark) {
        destination->write_mark = mark;
        destination->write_low = copy->dstOffset;
        destination->write_high = end;
        return false;
    }
    if (copy->dstOffset < destination->write_high && end > destination->write_low) return true;
    if (copy->dstOffset < destination->write_low) destination->write_low = copy->dstOffset;
    if (end > destination->write_high) destination->write_high = end;
    return false;
}

doe_vk_status doe_vk_writes_record(const doe_vk_writes *writes, doe_vk_commands *commands, doe_vk_error *error) {
    doe_vk_status status = doe_vk_recording(commands);
    if (status == DOE_VK_OK && (writes == NULL || writes->context != commands->context)) status = DOE_VK_INVALID_ARGUMENT;
    if (status != DOE_VK_OK) return doe_vk_fail(status, "waiting writes recording", error);
    doe_vk_context *context = commands->context;
    /* Every use first: one may record a zero fill, which the barrier covers. */
    uint64_t mark = ++context->write_mark;
    for (size_t i = 0; status == DOE_VK_OK && i < writes->count; ++i) {
        const waiting_write *write = &writes->list[i];
        if (!is_live(write)) continue;
        status = use_once(commands, write->staging, false, mark);
        if (status == DOE_VK_OK) status = use_once(commands, write->destination,
            write->copy.dstOffset == 0 && write->copy.size == write->destination->size, mark);
    }
    if (status != DOE_VK_OK) return doe_vk_fail(doe_vk_poison(commands, status), "waiting writes use", error);
    VkBufferCopy regions[COPY_REGIONS];
    uint32_t count = 0;
    const waiting_write *first = NULL;
    mark = ++context->write_mark;
    for (size_t i = 0; i < writes->count; ++i) {
        const waiting_write *write = &writes->list[i];
        if (!is_live(write)) continue;
        const bool ordered = overlaps(write->destination, &write->copy, mark);
        if (count != 0 && (ordered || count == COPY_REGIONS || write->staging != first->staging ||
                write->destination != first->destination)) {
            context->vk.vkCmdCopyBuffer(commands->command, first->staging->buffer, first->destination->buffer, count, regions);
            count = 0;
        }
        if (first == NULL || ordered) doe_vk_barrier(commands);
        if (ordered) {
            mark = ++context->write_mark;
            (void)overlaps(write->destination, &write->copy, mark);
        }
        if (count == 0) first = write;
        regions[count++] = write->copy;
    }
    if (count != 0)
        context->vk.vkCmdCopyBuffer(commands->command, first->staging->buffer, first->destination->buffer, count, regions);
    return doe_vk_fail(DOE_VK_OK, "waiting writes recorded", error);
}
