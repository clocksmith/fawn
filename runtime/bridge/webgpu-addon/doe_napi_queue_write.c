/* SPDX-License-Identifier: MIT */
#include "doe_napi_internal.h"

#define QUEUE_WRITE_BATCH_STACK_MAX 64u

static bool extract_buffer_data_checked(napi_env env, napi_value val, void** out_ptr, size_t* out_len) {
    bool is_ta = false, is_ab = false, is_buf = false;
    napi_is_typedarray(env, val, &is_ta);
    if (!is_ta) napi_is_arraybuffer(env, val, &is_ab);
    if (!is_ta && !is_ab) napi_is_buffer(env, val, &is_buf);
    if (!is_ta && !is_ab && !is_buf) return false;
    extract_buffer_data(env, val, out_ptr, out_len);
    return true;
}

static inline void write_queue_buffer_single(
    WGPUQueue queue, WGPUBuffer buf, uint64_t offset, const void* data, size_t byte_length
) {
    if (pfn_doeNativeQueueWriteBuffer)
        pfn_doeNativeQueueWriteBuffer(queue, buf, offset, data, byte_length);
    else
        pfn_wgpuQueueWriteBuffer(queue, buf, offset, data, byte_length);
}

napi_value doe_queue_write_buffer(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 4);
    CHECK_LIB_LOADED(env);
    WGPUQueue queue = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_QUEUE);
    WGPUBuffer buf = unwrap_typed_ptr(env, _args[1], DOE_HANDLE_BUFFER);
    if (!queue || !buf) NAPI_THROW(env, "queueWriteBuffer requires queue and buffer");
    int64_t offset;
    napi_get_value_int64(env, _args[2], &offset);
    void* data = NULL;
    size_t byte_length = 0;
    if (!extract_buffer_data_checked(env, _args[3], &data, &byte_length)) {
        NAPI_THROW(env, "queueWriteBuffer: data must be TypedArray, ArrayBuffer, or Buffer");
    }
    write_queue_buffer_single(queue, buf, (uint64_t)offset, data, byte_length);
    return NULL;
}

typedef struct {
    bool heap_allocated;
    WGPUBuffer stack_buffers[QUEUE_WRITE_BATCH_STACK_MAX];
    uint64_t stack_offsets[QUEUE_WRITE_BATCH_STACK_MAX];
    uint32_t stack_sizes[QUEUE_WRITE_BATCH_STACK_MAX];
    const void* stack_data_ptrs[QUEUE_WRITE_BATCH_STACK_MAX];
    WGPUBuffer* buffers;
    uint64_t* offsets;
    uint32_t* sizes;
    const void** data_ptrs;
} QueueWriteBatchScratch;

static void free_queue_write_batch_scratch(QueueWriteBatchScratch* s) {
    if (!s->heap_allocated) return;
    free(s->buffers);
    free(s->offsets);
    free(s->sizes);
    free((void*)s->data_ptrs);
}

static bool init_queue_write_batch_scratch(QueueWriteBatchScratch* s, uint32_t count, bool need_data_ptrs) {
    s->heap_allocated = count > QUEUE_WRITE_BATCH_STACK_MAX;
    if (!s->heap_allocated) {
        s->buffers = s->stack_buffers;
        s->offsets = s->stack_offsets;
        s->sizes = s->stack_sizes;
        s->data_ptrs = need_data_ptrs ? s->stack_data_ptrs : NULL;
        return true;
    }
    s->buffers = (WGPUBuffer*)malloc((size_t)count * sizeof(*s->buffers));
    s->offsets = (uint64_t*)malloc((size_t)count * sizeof(*s->offsets));
    s->sizes = (uint32_t*)malloc((size_t)count * sizeof(*s->sizes));
    s->data_ptrs = need_data_ptrs ? (const void**)malloc((size_t)count * sizeof(*s->data_ptrs)) : NULL;
    if (!s->buffers || !s->offsets || !s->sizes || (need_data_ptrs && !s->data_ptrs)) {
        free_queue_write_batch_scratch(s);
        return false;
    }
    return true;
}

static void unpack_write_batch_meta(
    const void* offset_bytes, const void* size_bytes, uint32_t i, uint64_t* offset_out, uint32_t* size_out
) {
    memcpy(offset_out, ((const uint8_t*)offset_bytes) + ((size_t)i * sizeof(uint64_t)), sizeof(uint64_t));
    memcpy(size_out, ((const uint8_t*)size_bytes) + ((size_t)i * sizeof(uint32_t)), sizeof(uint32_t));
}

napi_value doe_queue_write_buffer_batch(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 5);
    CHECK_LIB_LOADED(env);
    WGPUQueue queue = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_QUEUE);
    if (!queue) NAPI_THROW(env, "queueWriteBufferBatch requires queue");

    bool is_array = false;
    napi_is_array(env, _args[1], &is_array);
    if (!is_array) NAPI_THROW(env, "queueWriteBufferBatch buffers must be an array");
    uint32_t entry_count = 0;
    napi_get_array_length(env, _args[1], &entry_count);
    if (entry_count == 0) return NULL;

    void *offset_bytes = NULL, *size_bytes = NULL, *data_bytes = NULL;
    size_t offset_byte_length = 0, size_byte_length = 0, data_byte_length = 0;
    extract_buffer_data(env, _args[2], &offset_bytes, &offset_byte_length);
    extract_buffer_data(env, _args[3], &size_bytes, &size_byte_length);
    extract_buffer_data(env, _args[4], &data_bytes, &data_byte_length);
    if (!offset_bytes || offset_byte_length < ((size_t)entry_count * sizeof(uint64_t)))
        NAPI_THROW(env, "queueWriteBufferBatch offsets must be a BigUint64Array");
    if (!size_bytes || size_byte_length < ((size_t)entry_count * sizeof(uint32_t)))
        NAPI_THROW(env, "queueWriteBufferBatch sizes must be a Uint32Array");
    if (!data_bytes && data_byte_length > 0)
        NAPI_THROW(env, "queueWriteBufferBatch data must be buffer-backed");

    size_t declared_data_byte_length = 0;
    for (uint32_t i = 0; i < entry_count; i++) {
        uint32_t byte_length = 0;
        memcpy(&byte_length, ((const uint8_t*)size_bytes) + ((size_t)i * sizeof(uint32_t)), sizeof(uint32_t));
        if (declared_data_byte_length > SIZE_MAX - (size_t)byte_length)
            NAPI_THROW(env, "queueWriteBufferBatch data length overflows size_t");
        declared_data_byte_length += (size_t)byte_length;
    }
    if (declared_data_byte_length != data_byte_length)
        NAPI_THROW(env, "queueWriteBufferBatch data length must equal declared sizes");

    QueueWriteBatchScratch batch;
    if (!init_queue_write_batch_scratch(&batch, entry_count, false))
        NAPI_THROW(env, "queueWriteBufferBatch out of memory");

    for (uint32_t i = 0; i < entry_count; i++) {
        napi_value buffer_value;
        napi_get_element(env, _args[1], i, &buffer_value);
        WGPUBuffer buffer = unwrap_typed_ptr(env, buffer_value, DOE_HANDLE_BUFFER);
        if (!buffer) {
            free_queue_write_batch_scratch(&batch);
            NAPI_THROW(env, "queueWriteBufferBatch entry requires buffer");
        }
        batch.buffers[i] = buffer;
        unpack_write_batch_meta(offset_bytes, size_bytes, i, &batch.offsets[i], &batch.sizes[i]);
    }

    const uint8_t empty_batch_data = 0;
    const uint8_t* batch_data = data_bytes ? (const uint8_t*)data_bytes : &empty_batch_data;
    if (pfn_doeNativeQueueWriteBufferBatch) {
        pfn_doeNativeQueueWriteBufferBatch(
            queue, (size_t)entry_count, batch.buffers, batch.offsets, batch.sizes, batch_data);
    } else {
        size_t data_offset = 0;
        for (uint32_t i = 0; i < entry_count; i++) {
            const size_t byte_length = (size_t)batch.sizes[i];
            write_queue_buffer_single(queue, batch.buffers[i], batch.offsets[i], batch_data + data_offset, byte_length);
            data_offset += byte_length;
        }
    }
    free_queue_write_batch_scratch(&batch);
    return NULL;
}

napi_value doe_queue_write_buffer_batch_data_ptrs(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 5);
    CHECK_LIB_LOADED(env);
    WGPUQueue queue = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_QUEUE);
    if (!queue) NAPI_THROW(env, "queueWriteBufferBatchDataPtrs requires queue");

    bool buffers_is_array = false, data_is_array = false;
    napi_is_array(env, _args[1], &buffers_is_array);
    if (!buffers_is_array) NAPI_THROW(env, "queueWriteBufferBatchDataPtrs buffers must be an array");
    napi_is_array(env, _args[4], &data_is_array);
    if (!data_is_array) NAPI_THROW(env, "queueWriteBufferBatchDataPtrs data must be an array");

    uint32_t entry_count = 0, data_count = 0;
    napi_get_array_length(env, _args[1], &entry_count);
    napi_get_array_length(env, _args[4], &data_count);
    if (data_count != entry_count)
        NAPI_THROW(env, "queueWriteBufferBatchDataPtrs data length must match buffers length");
    if (entry_count == 0) return NULL;

    void *offset_bytes = NULL, *size_bytes = NULL;
    size_t offset_byte_length = 0, size_byte_length = 0;
    extract_buffer_data(env, _args[2], &offset_bytes, &offset_byte_length);
    extract_buffer_data(env, _args[3], &size_bytes, &size_byte_length);
    if (!offset_bytes || offset_byte_length < ((size_t)entry_count * sizeof(uint64_t)))
        NAPI_THROW(env, "queueWriteBufferBatchDataPtrs offsets must be a BigUint64Array");
    if (!size_bytes || size_byte_length < ((size_t)entry_count * sizeof(uint32_t)))
        NAPI_THROW(env, "queueWriteBufferBatchDataPtrs sizes must be a Uint32Array");

    QueueWriteBatchScratch batch;
    if (!init_queue_write_batch_scratch(&batch, entry_count, true))
        NAPI_THROW(env, "queueWriteBufferBatchDataPtrs out of memory");

    const uint8_t empty_batch_data = 0;
    for (uint32_t i = 0; i < entry_count; i++) {
        napi_value buffer_value;
        napi_get_element(env, _args[1], i, &buffer_value);
        WGPUBuffer buffer = unwrap_typed_ptr(env, buffer_value, DOE_HANDLE_BUFFER);
        if (!buffer) {
            free_queue_write_batch_scratch(&batch);
            NAPI_THROW(env, "queueWriteBufferBatchDataPtrs entry requires buffer");
        }
        napi_value data_value;
        napi_get_element(env, _args[4], i, &data_value);
        void* data_ptr = NULL;
        size_t data_byte_length = 0;
        extract_buffer_data(env, data_value, &data_ptr, &data_byte_length);

        uint64_t offset = 0;
        uint32_t byte_length = 0;
        unpack_write_batch_meta(offset_bytes, size_bytes, i, &offset, &byte_length);
        if ((size_t)byte_length != data_byte_length) {
            free_queue_write_batch_scratch(&batch);
            NAPI_THROW(env, "queueWriteBufferBatchDataPtrs data length must equal declared size");
        }
        if (!data_ptr && byte_length > 0) {
            free_queue_write_batch_scratch(&batch);
            NAPI_THROW(env, "queueWriteBufferBatchDataPtrs data must be buffer-backed");
        }
        batch.buffers[i] = buffer;
        batch.offsets[i] = offset;
        batch.sizes[i] = byte_length;
        batch.data_ptrs[i] = data_ptr ? data_ptr : &empty_batch_data;
    }

    if (pfn_doeNativeQueueWriteBufferBatchDataPtrs) {
        pfn_doeNativeQueueWriteBufferBatchDataPtrs(
            queue, (size_t)entry_count, batch.buffers, batch.offsets, batch.sizes, batch.data_ptrs);
    } else {
        for (uint32_t i = 0; i < entry_count; i++) {
            write_queue_buffer_single(
                queue, batch.buffers[i], batch.offsets[i], batch.data_ptrs[i], (size_t)batch.sizes[i]);
        }
    }
    free_queue_write_batch_scratch(&batch);
    return NULL;
}
