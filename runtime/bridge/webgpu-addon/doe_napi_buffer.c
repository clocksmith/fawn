/* SPDX-License-Identifier: MIT */
#include "doe_napi_internal.h"
#include "doe_napi_timeout.h"
#include <stdatomic.h>

/* ================================================================
 * Buffer
 * ================================================================ */

static int readback_breakdown_enabled(void) {
    static _Atomic int cached = -1;
    int v = atomic_load_explicit(&cached, memory_order_relaxed);
    if (v >= 0) return v;
    const char* value = getenv("DOE_WEBGPU_SUBMIT_BREAKDOWN");
    if (!value || value[0] == '\0' || strcmp(value, "0") == 0 ||
        strcmp(value, "false") == 0 || strcmp(value, "False") == 0 || strcmp(value, "FALSE") == 0) {
        v = 0;
    } else {
        v = 1;
    }
    atomic_store_explicit(&cached, v, memory_order_relaxed);
    return v;
}

napi_value doe_create_buffer(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 2);
    CHECK_LIB_LOADED(env);
    WGPUDevice device = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_DEVICE);
    if (!device) NAPI_THROW(env, "Invalid device");

    WGPUBufferDescriptor desc;
    memset(&desc, 0, sizeof(desc));
    desc.usage = (uint64_t)get_int64_prop(env, _args[1], "usage");
    desc.size = (uint64_t)get_int64_prop(env, _args[1], "size");
    desc.mappedAtCreation = get_bool_prop(env, _args[1], "mappedAtCreation") ? 1 : 0;

    char* label_str = NULL;
    size_t label_len = 0;
    if (has_prop(env, _args[1], "label")) {
        label_str = dup_string_value(env, get_prop(env, _args[1], "label"), &label_len);
    }
    desc.label.data = label_str;
    desc.label.length = label_str ? label_len : 0;

    WGPUBuffer buf = pfn_wgpuDeviceCreateBuffer(device, &desc);
    free(label_str);
    if (!buf) NAPI_RETURN_PROVIDER_REJECTED(env);
    return wrap_typed_ptr(env, buf, DOE_HANDLE_BUFFER);
}

napi_value doe_buffer_release(napi_env env, napi_callback_info info) {
    return release_handle_argument(env, info, DOE_HANDLE_BUFFER);
}

napi_value doe_buffer_destroy(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 1);
    if (!g_lib) return NULL;
    WGPUBuffer buffer = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_BUFFER);
    if (buffer && pfn_wgpuBufferDestroy) pfn_wgpuBufferDestroy(buffer);
    return NULL;
}

napi_value doe_buffer_unmap(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 1);
    if (!g_lib) return NULL;
    WGPUBuffer buf = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_BUFFER);
    if (buf && pfn_wgpuBufferUnmap) pfn_wgpuBufferUnmap(buf);
    set_buffer_lent(env, _args[0], false);
    return NULL;
}

/* bufferMapSync(instance, buffer, mode, offset, size) */
napi_value doe_buffer_map_sync(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 5);
    CHECK_LIB_LOADED(env);
    WGPUInstance inst = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_INSTANCE);
    WGPUBuffer buf = unwrap_typed_ptr(env, _args[1], DOE_HANDLE_BUFFER);
    if (!inst || !buf) NAPI_THROW(env, "bufferMapSync requires instance and buffer");
    uint32_t mode;
    napi_get_value_uint32(env, _args[2], &mode);
    int64_t offset_i, size_i;
    napi_get_value_int64(env, _args[3], &offset_i);
    napi_get_value_int64(env, _args[4], &size_i);

    if (!map_buffer_sync(env, inst, buf, (uint64_t)mode, (size_t)offset_i, (size_t)size_i)) return NULL;

    napi_value ok;
    napi_get_boolean(env, true, &ok);
    return ok;
}

static void buffer_map_finalize(napi_env env, void* data, void* hint) {
    (void)env;
    (void)hint;
    release_buffer_map(data);
}

/* bufferMapBegin(buffer, mode, offset, size) → handle for bufferMapEnd. The
 * provider refuses work that uses the buffer from here until it is unmapped.
 * It calls the function that queueWorkDoneWakes took when the map has ended. */
napi_value doe_buffer_map_begin(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 4);
    CHECK_LIB_LOADED(env);
    WGPUBuffer buffer = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_BUFFER);
    if (!buffer) NAPI_THROW(env, "bufferMapBegin requires buffer");
    uint32_t mode = 0;
    int64_t offset = 0, size = 0;
    napi_get_value_uint32(env, _args[1], &mode);
    napi_get_value_int64(env, _args[2], &offset);
    napi_get_value_int64(env, _args[3], &size);
    PendingBufferMap* pending = begin_buffer_map(env, buffer, mode, (size_t)offset, (size_t)size,
        doe_env_state(env)->work_done_waker);
    if (!pending) return NULL;
    napi_value handle;
    if (napi_create_external(env, pending, buffer_map_finalize, NULL, &handle) != napi_ok) {
        release_buffer_map(pending);
        NAPI_THROW(env, "bufferMapBegin: handle creation failed");
    }
    return handle;
}

/* bufferMapPoll(instance, handle) → whether the map has ended, well or not. */
napi_value doe_buffer_map_poll(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 2);
    CHECK_LIB_LOADED(env);
    WGPUInstance inst = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_INSTANCE);
    PendingBufferMap* pending = NULL;
    if (!inst || napi_get_value_external(env, _args[1], (void**)&pending) != napi_ok || !pending)
        NAPI_THROW(env, "bufferMapPoll requires an instance and a bufferMapBegin handle");
    napi_value result;
    napi_get_boolean(env, has_buffer_map_ended(inst, pending), &result);
    return result;
}

/* bufferMapEnd(instance, handle): wait until the buffer is mapped. */
napi_value doe_buffer_map_end(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 2);
    CHECK_LIB_LOADED(env);
    WGPUInstance inst = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_INSTANCE);
    PendingBufferMap* pending = NULL;
    if (!inst || napi_get_value_external(env, _args[1], (void**)&pending) != napi_ok || !pending)
        NAPI_THROW(env, "bufferMapEnd requires an instance and a bufferMapBegin handle");
    (void)wait_buffer_map(env, inst, pending);
    return NULL;
}

/* bufferGetMappedRange(buffer, offset, size) → ArrayBuffer */
napi_value doe_buffer_get_mapped_range(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 3);
    CHECK_LIB_LOADED(env);
    WGPUBuffer buf = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_BUFFER);
    int64_t offset_i = 0, size_i = 0;
    napi_get_value_int64(env, _args[1], &offset_i);
    napi_get_value_int64(env, _args[2], &size_i);
    if (!buf || offset_i < 0 || size_i < 0) NAPI_THROW(env, "getMappedRange requires buffer and non-negative offset/size");

    /* pfn_wgpuBufferGetMappedRange resolves to Dawn for Doe-native buffers (~50us, returns NULL).
     * Go directly to pfn_wgpuBufferGetConstMappedRange (routes to doeNativeBufferGetConstMappedRange, fast). */
    void* data = (void*)pfn_wgpuBufferGetConstMappedRange(buf, (size_t)offset_i, (size_t)size_i);
    if (!data) NAPI_THROW(env, "getMappedRange returned NULL");

    napi_value ab;
    napi_status status = napi_create_external_arraybuffer(
        env,
        data,
        (size_t)size_i,
        NULL,
        NULL,
        &ab
    );
    if (status == napi_ok) {
        set_buffer_lent(env, _args[0], true);
        return ab;
    }
    if (status != napi_no_external_buffers_allowed) {
        NAPI_THROW(env, "napi_create_external_arraybuffer failed");
    }

    /* Some hosts, including sandboxed Electron runtimes, disallow external
     * ArrayBuffers. Preserve the WebGPU ArrayBuffer contract with an owned
     * copy rather than returning an uninitialized napi_value. */
    void* copy = NULL;
    if (napi_create_arraybuffer(env, (size_t)size_i, &copy, &ab) != napi_ok) {
        NAPI_THROW(env, "napi_create_arraybuffer fallback failed");
    }
    if (copy && size_i > 0) memcpy(copy, data, (size_t)size_i);
    return ab;
}

napi_value doe_buffer_read_copy(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 3);
    CHECK_LIB_LOADED(env);
    WGPUBuffer buf = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_BUFFER);
    int64_t offset_i = 0, size_i = 0;
    napi_get_value_int64(env, _args[1], &offset_i);
    napi_get_value_int64(env, _args[2], &size_i);
    if (!buf || offset_i < 0 || size_i < 0) NAPI_THROW(env, "bufferReadCopy requires buffer and non-negative offset/size");

    void* data = (void*)pfn_wgpuBufferGetConstMappedRange(buf, (size_t)offset_i, (size_t)size_i);
    if (!data) NAPI_THROW(env, "bufferReadCopy getMappedRange returned NULL");

    void* copy = NULL;
    napi_value ab;
    if (napi_create_arraybuffer(env, (size_t)size_i, &copy, &ab) != napi_ok) {
        NAPI_THROW(env, "bufferReadCopy: napi_create_arraybuffer failed");
    }
    if (copy && size_i > 0) {
        memcpy(copy, data, (size_t)size_i);
    }
    return ab;
}

/* bufferMapReadCopyUnmap(instance, queueOrNull, buffer, mode, offset, size, shouldFlush) */
napi_value doe_buffer_map_read_copy_unmap(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 7);
    CHECK_LIB_LOADED(env);
    WGPUInstance inst = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_INSTANCE);
    WGPUBuffer buf = unwrap_typed_ptr(env, _args[2], DOE_HANDLE_BUFFER);
    uint32_t mode = 0;
    int64_t offset_i = 0;
    int64_t size_i = 0;
    bool should_flush = false;
    napi_get_value_uint32(env, _args[3], &mode);
    napi_get_value_int64(env, _args[4], &offset_i);
    napi_get_value_int64(env, _args[5], &size_i);
    napi_get_value_bool(env, _args[6], &should_flush);
    if (!inst || !buf) NAPI_THROW(env, "bufferMapReadCopyUnmap requires instance and buffer");
    if (mode != DOE_GPU_MAP_READ) NAPI_THROW(env, "bufferMapReadCopyUnmap only supports MAP_READ");
    if (offset_i < 0 || size_i < 0) NAPI_THROW(env, "bufferMapReadCopyUnmap requires non-negative offset and size");

    uint64_t wait_completed_ns = 0;
    uint64_t deferred_copy_ns = 0;
    uint64_t deferred_resolve_ns = 0;
    uint64_t map_ns = 0;
    uint64_t copy_ns = 0;
    uint64_t unmap_ns = 0;

    if (pfn_doeBufferMapReadCopyUnmapFlat) {
        WGPUQueue queue = NULL;
        if (should_flush) {
            queue = unwrap_typed_ptr(env, _args[1], DOE_HANDLE_QUEUE);
            if (!queue) NAPI_THROW(env, "bufferMapReadCopyUnmap requires queue when shouldFlush is true");
        }

        void* copy = NULL;
        napi_value bytes;
        if (napi_create_arraybuffer(env, (size_t)size_i, &copy, &bytes) != napi_ok) {
            NAPI_THROW(env, "bufferMapReadCopyUnmap: napi_create_arraybuffer failed");
        }
        const int wants_breakdown = readback_breakdown_enabled();
        uint64_t breakdown[DOE_READBACK_BREAKDOWN_FIELD_COUNT] = {0};
        const uint32_t status = pfn_doeBufferMapReadCopyUnmapFlat(
            queue,
            buf,
            (uint64_t)mode,
            (size_t)offset_i,
            (size_t)size_i,
            should_flush ? 1u : 0u,
            copy,
            wants_breakdown ? breakdown : NULL
        );
        if (status != WGPU_STATUS_SUCCESS) {
            NAPI_THROW(env, "bufferMapReadCopyUnmapFlat failed");
        }
        if (!wants_breakdown) {
            return bytes;
        }

        napi_value result_obj;
        napi_create_object(env, &result_obj);
        napi_set_named_property(env, result_obj, "bytes", bytes);
        napi_value value;
        napi_create_double(env, (double)breakdown[DOE_READBACK_BREAKDOWN_WAIT_COMPLETED], &value);
        napi_set_named_property(env, result_obj, "waitCompletedNs", value);
        napi_create_double(env, (double)breakdown[DOE_READBACK_BREAKDOWN_DEFERRED_COPY], &value);
        napi_set_named_property(env, result_obj, "deferredCopyNs", value);
        napi_create_double(env, (double)breakdown[DOE_READBACK_BREAKDOWN_DEFERRED_RESOLVE], &value);
        napi_set_named_property(env, result_obj, "deferredResolveNs", value);
        napi_create_double(env, (double)breakdown[DOE_READBACK_BREAKDOWN_MAP], &value);
        napi_set_named_property(env, result_obj, "mapNs", value);
        napi_create_double(env, (double)breakdown[DOE_READBACK_BREAKDOWN_COPY], &value);
        napi_set_named_property(env, result_obj, "copyNs", value);
        napi_create_double(env, (double)breakdown[DOE_READBACK_BREAKDOWN_UNMAP], &value);
        napi_set_named_property(env, result_obj, "unmapNs", value);
        return result_obj;
    }

    if (should_flush) {
        WGPUQueue queue = unwrap_typed_ptr(env, _args[1], DOE_HANDLE_QUEUE);
        if (!queue) NAPI_THROW(env, "bufferMapReadCopyUnmap requires queue when shouldFlush is true");
        if (pfn_doeNativeQueueFlushBreakdown) {
            pfn_doeNativeQueueFlushBreakdown(queue, &wait_completed_ns, &deferred_copy_ns, &deferred_resolve_ns);
        } else if (pfn_doeNativeQueueFlush) {
            const uint64_t flush_started_ns = monotonic_now_ns();
            pfn_doeNativeQueueFlush(queue);
            wait_completed_ns = monotonic_now_ns() - flush_started_ns;
        } else {
            QueueWorkDoneResult qresult = {0};
            if (!wait_queue_work_done_events(
                    env, inst, queue, &qresult, &wait_completed_ns,
                    "bufferMapReadCopyUnmap: queue work-done future unavailable",
                    NULL, "bufferMapReadCopyUnmap: queue wait timed out")) {
                return NULL;
            }
            if (qresult.status != WGPU_QUEUE_WORK_DONE_STATUS_SUCCESS) {
                return throw_status_error(env, "DOE_QUEUE_FLUSH_ERROR", "bufferMapReadCopyUnmap: queue work did not complete", qresult.status, qresult.message);
            }
        }
    }

    const uint64_t map_started_ns = monotonic_now_ns();
    if (!map_buffer_sync(env, inst, buf, (uint64_t)mode, (size_t)offset_i, (size_t)size_i)) return NULL;

    map_ns = monotonic_now_ns() - map_started_ns;

    const uint64_t copy_started_ns = monotonic_now_ns();
    void* data = (void*)pfn_wgpuBufferGetConstMappedRange(buf, (size_t)offset_i, (size_t)size_i);
    if (!data) data = pfn_wgpuBufferGetMappedRange(buf, (size_t)offset_i, (size_t)size_i);
    if (!data) {
        pfn_wgpuBufferUnmap(buf);
        NAPI_THROW(env, "bufferMapReadCopyUnmap: getMappedRange returned NULL");
    }
    void* copy = NULL;
    napi_value bytes;
    if (napi_create_arraybuffer(env, (size_t)size_i, &copy, &bytes) != napi_ok) {
        pfn_wgpuBufferUnmap(buf);
        NAPI_THROW(env, "bufferMapReadCopyUnmap: napi_create_arraybuffer failed");
    }
    if (copy && size_i > 0) {
        memcpy(copy, data, (size_t)size_i);
    }
    copy_ns = monotonic_now_ns() - copy_started_ns;

    const uint64_t unmap_started_ns = monotonic_now_ns();
    pfn_wgpuBufferUnmap(buf);
    unmap_ns = monotonic_now_ns() - unmap_started_ns;

    napi_value result_obj;
    napi_create_object(env, &result_obj);
    napi_set_named_property(env, result_obj, "bytes", bytes);
    napi_value value;
    napi_create_double(env, (double)wait_completed_ns, &value);
    napi_set_named_property(env, result_obj, "waitCompletedNs", value);
    napi_create_double(env, (double)deferred_copy_ns, &value);
    napi_set_named_property(env, result_obj, "deferredCopyNs", value);
    napi_create_double(env, (double)deferred_resolve_ns, &value);
    napi_set_named_property(env, result_obj, "deferredResolveNs", value);
    napi_create_double(env, (double)map_ns, &value);
    napi_set_named_property(env, result_obj, "mapNs", value);
    napi_create_double(env, (double)copy_ns, &value);
    napi_set_named_property(env, result_obj, "copyNs", value);
    napi_create_double(env, (double)unmap_ns, &value);
    napi_set_named_property(env, result_obj, "unmapNs", value);
    return result_obj;
}

/* bufferFlushStagedRange(buf, arraybuffer, offset, size) → memcpy staged V8 buffer → Metal. */
napi_value doe_buffer_flush_staged_range(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 4);
    CHECK_LIB_LOADED(env);
    WGPUBuffer buf = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_BUFFER);
    if (!buf) NAPI_THROW(env, "bufferFlushStagedRange requires buffer");
    void* staged = NULL;
    size_t staged_len = 0;
    if (napi_get_arraybuffer_info(env, _args[1], &staged, &staged_len) != napi_ok) {
        NAPI_THROW(env, "bufferFlushStagedRange requires a valid ArrayBuffer");
    }
    int64_t offset_i = 0, size_i = 0;
    napi_get_value_int64(env, _args[2], &offset_i);
    napi_get_value_int64(env, _args[3], &size_i);
    if (offset_i < 0 || size_i < 0 || (size_t)size_i > staged_len) {
        NAPI_THROW(env, "bufferFlushStagedRange: invalid offset or size");
    }
    if (!staged || size_i == 0) return NULL;
    /* For Doe-native buffers pfn_wgpuBufferGetMappedRange resolves to Dawn (returns NULL, ~50us).
     * pfn_wgpuBufferGetConstMappedRange routes to doeNativeBufferGetConstMappedRange (fast, writable). */
    void* mapped = (void*)pfn_wgpuBufferGetConstMappedRange(buf, (size_t)offset_i, (size_t)size_i);
    if (!mapped) NAPI_THROW(env, "bufferFlushStagedRange: mapped range unavailable");
    memcpy(mapped, staged, (size_t)size_i);
    return NULL;
}

napi_value doe_buffer_write_mapped_range(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 3);
    CHECK_LIB_LOADED(env);
    WGPUBuffer buf = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_BUFFER);
    int64_t offset_i = 0;
    napi_get_value_int64(env, _args[1], &offset_i);
    if (!buf || offset_i < 0) NAPI_THROW(env, "bufferWriteMappedRange requires buffer and non-negative offset");

    void* data = NULL;
    size_t byte_length = 0;
    bool is_typed_array = false;
    napi_is_typedarray(env, _args[2], &is_typed_array);
    if (is_typed_array) {
        napi_typedarray_type ta_type;
        size_t ta_length = 0;
        void* ta_data = NULL;
        napi_value ta_arraybuffer;
        size_t ta_byte_offset = 0;
        napi_get_typedarray_info(env, _args[2], &ta_type, &ta_length, &ta_data, &ta_arraybuffer, &ta_byte_offset);
        data = ta_data;
        switch (ta_type) {
            case napi_uint16_array: case napi_int16_array: byte_length = ta_length * 2; break;
            case napi_uint32_array: case napi_int32_array: case napi_float32_array: byte_length = ta_length * 4; break;
            case napi_float64_array: case napi_bigint64_array: case napi_biguint64_array: byte_length = ta_length * 8; break;
            default: byte_length = ta_length; break;
        }
    } else {
        bool is_ab = false;
        napi_is_arraybuffer(env, _args[2], &is_ab);
        if (is_ab) {
            napi_get_arraybuffer_info(env, _args[2], &data, &byte_length);
        } else {
            bool is_buffer = false;
            napi_is_buffer(env, _args[2], &is_buffer);
            if (is_buffer) {
                napi_get_buffer_info(env, _args[2], &data, &byte_length);
            } else {
                NAPI_THROW(env, "bufferWriteMappedRange: data must be TypedArray, ArrayBuffer, or Buffer");
            }
        }
    }

    void* mapped = pfn_wgpuBufferGetMappedRange(buf, (size_t)offset_i, byte_length);
    if (!mapped) NAPI_THROW(env, "bufferWriteMappedRange: mapped range unavailable");
    memcpy(mapped, data, byte_length);
    return NULL;
}

napi_value doe_buffer_read_indirect_counts(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 2);
    CHECK_LIB_LOADED(env);
    WGPUBuffer buf = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_BUFFER);
    int64_t offset_i = 0;
    napi_get_value_int64(env, _args[1], &offset_i);
    if (!buf) NAPI_THROW(env, "bufferReadIndirectCounts requires buffer");
    if (offset_i < 0) NAPI_THROW(env, "bufferReadIndirectCounts offset must be non-negative");

    const uint32_t* counts = (const uint32_t*)pfn_wgpuBufferGetConstMappedRange(buf, (size_t)offset_i, 3 * sizeof(uint32_t));
    if (!counts) NAPI_THROW(env, "bufferReadIndirectCounts: unable to read indirect data");

    napi_value result;
    napi_create_object(env, &result);
    napi_value x;
    napi_value y;
    napi_value z;
    napi_create_uint32(env, counts[0], &x);
    napi_create_uint32(env, counts[1], &y);
    napi_create_uint32(env, counts[2], &z);
    napi_set_named_property(env, result, "x", x);
    napi_set_named_property(env, result, "y", y);
    napi_set_named_property(env, result, "z", z);
    return result;
}

/* bufferGetMapState(buffer) → "unmapped" | "pending" | "mapped" */
napi_value doe_buffer_get_map_state(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 1);
    CHECK_LIB_LOADED(env);
    WGPUBuffer buf = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_BUFFER);
    if (!buf) NAPI_THROW(env, "bufferGetMapState requires buffer");
    if (!pfn_doeNativeBufferGetMapState) NAPI_THROW(env, "bufferGetMapState unavailable");

    const uint32_t state = pfn_doeNativeBufferGetMapState(buf);
    const char* text = "unmapped";
    if (state == 1) text = "pending";
    else if (state == 2) text = "mapped";

    napi_value result;
    napi_create_string_utf8(env, text, NAPI_AUTO_LENGTH, &result);
    return result;
}

/* bufferAssertMappedPrefixF32(buffer, expected, count) */
napi_value doe_buffer_assert_mapped_prefix_f32(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 3);
    CHECK_LIB_LOADED(env);
    WGPUBuffer buf = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_BUFFER);
    double expected = 0.0;
    uint32_t count = 0;
    napi_get_value_double(env, _args[1], &expected);
    napi_get_value_uint32(env, _args[2], &count);
    if (!buf) NAPI_THROW(env, "bufferAssertMappedPrefixF32 requires buffer");
    const float* mapped = (const float*)pfn_wgpuBufferGetConstMappedRange(buf, 0, count * sizeof(float));
    if (!mapped) NAPI_THROW(env, "bufferAssertMappedPrefixF32: mapped range unavailable");
    for (uint32_t i = 0; i < count; i++) {
        if ((double)mapped[i] != expected) {
            char msg[128];
            snprintf(msg, sizeof(msg), "expected readback[%u] === %.0f, got %.9g", i, expected, (double)mapped[i]);
            NAPI_THROW(env, msg);
        }
    }
    napi_value ok;
    napi_get_boolean(env, true, &ok);
    return ok;
}
