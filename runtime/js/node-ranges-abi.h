/* SPDX-License-Identifier: MIT */
/* Memory for very large mapped ranges: ArrayBuffers with pages of their own.
 *
 * Allocators keep large blocks that were freed, so an app that uploads its data once would go on holding that much.
 * These pages go back to the system as soon as the range is released, or when its memory is collected. */
#ifndef DOE_NODE_RANGES_ABI_H
#define DOE_NODE_RANGES_ABI_H
#include <node_api.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#if defined(_WIN32)
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#else
#include <sys/mman.h>
#endif

#if defined(_WIN32)
static void *doe_map_pages(size_t size)
{
    return VirtualAlloc(NULL, size, MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE);
}

static void doe_unmap_pages(void *pages, size_t size)
{
    (void)size;
    VirtualFree(pages, 0, MEM_RELEASE);
}
#else
static void *doe_map_pages(size_t size)
{
    void *pages = mmap(NULL, size, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    return pages == MAP_FAILED ? NULL : pages;
}

static void doe_unmap_pages(void *pages, size_t size)
{
    munmap(pages, size);
}
#endif

typedef struct DoeRange {
    void *pages; /* NULL once released */
    size_t size;
} DoeRange;

static const napi_type_tag DOE_RANGE_TAG = {0x3f0c57d29a1be846ULL, 0xb27e64c10d958f3aULL};

/* Whether scripts can still run: not in an environment that is ending. */
static bool doe_is_running(napi_env env)
{
    napi_value global = NULL;
    bool has = false;
    return napi_get_global(env, &global) == napi_ok &&
           napi_has_named_property(env, global, "Object", &has) == napi_ok;
}

/* While the environment runs, this means that nobody holds the memory any more. When it ends, the host finalizes every
 * range it made, before any cleanup hook and also when a worker has moved the memory to another thread. Nothing tells
 * the two apart, so the pages of a range that was never released then stay. */
static void doe_finalize_range(napi_env env, void *data, void *hint)
{
    DoeRange *range = (DoeRange *)hint;
    (void)data;
    if (range->pages && doe_is_running(env)) doe_unmap_pages(range->pages, range->size);
    free(range);
}

/* create_range(size) -> an ArrayBuffer of zeros, or null where the host allows no external memory or there is none. */
static napi_value doe_create_range(napi_env env, napi_callback_info info)
{
    size_t count = 1;
    napi_value argument = NULL;
    napi_value buffer = NULL;
    napi_value none = NULL;
    double size = 0.0;
    napi_get_null(env, &none);
    napi_get_cb_info(env, info, &count, &argument, NULL, NULL);
    if (count < 1 || napi_get_value_double(env, argument, &size) != napi_ok ||
        !(size >= 1.0 && size <= (double)(PTRDIFF_MAX / 2))) {
        return none;
    }
    DoeRange *range = (DoeRange *)calloc(1, sizeof(*range));
    if (!range) return none;
    range->size = (size_t)size;
    range->pages = doe_map_pages(range->size);
    if (!range->pages ||
        napi_create_external_arraybuffer(env, range->pages, range->size, doe_finalize_range, range, &buffer) != napi_ok) {
        if (range->pages) doe_unmap_pages(range->pages, range->size);
        free(range);
        return none;
    }
    /* Without the tag the range is still valid, and its pages go back when it is collected. */
    if (napi_wrap(env, buffer, range, NULL, NULL, NULL) == napi_ok) {
        napi_type_tag_object(env, buffer, &DOE_RANGE_TAG);
    }
    return buffer;
}

static void doe_clear_pending_exception(napi_env env)
{
    bool pending = false;
    if (napi_is_exception_pending(env, &pending) == napi_ok && pending) {
        napi_value err = NULL;
        napi_get_and_clear_last_exception(env, &err);
    }
}

/* Detach via ArrayBuffer.prototype.transfer(0) when available so untransferable buffers fail with a catchable
 * TypeError instead of leaving an unhandled error or calling napi_detach_arraybuffer on an undetachable buffer. */
static bool doe_detach_range_buffer(napi_env env, napi_value buffer)
{
    napi_value global = NULL;
    napi_value ctor = NULL;
    napi_value proto = NULL;
    napi_value transfer_fn = NULL;
    napi_valuetype fn_type = napi_undefined;
    if (napi_get_global(env, &global) == napi_ok &&
        napi_get_named_property(env, global, "ArrayBuffer", &ctor) == napi_ok &&
        napi_get_named_property(env, ctor, "prototype", &proto) == napi_ok &&
        napi_get_named_property(env, proto, "transfer", &transfer_fn) == napi_ok &&
        napi_typeof(env, transfer_fn, &fn_type) == napi_ok && fn_type == napi_function) {
        napi_value zero = NULL;
        napi_value ignored = NULL;
        napi_create_uint32(env, 0, &zero);
        if (napi_call_function(env, buffer, transfer_fn, 1, &zero, &ignored) != napi_ok) {
            doe_clear_pending_exception(env);
            return false;
        }
        bool detached = false;
        void *after = NULL;
        size_t remaining = 1;
        void *moved_data = NULL;
        size_t moved_size = 1;
        if (napi_is_detached_arraybuffer(env, buffer, &detached) != napi_ok || !detached ||
            napi_get_arraybuffer_info(env, buffer, &after, &remaining) != napi_ok || remaining != 0 ||
            napi_get_arraybuffer_info(env, ignored, &moved_data, &moved_size) != napi_ok || moved_size != 0) {
            doe_clear_pending_exception(env);
            return false;
        }
        return true;
    }
    if (napi_detach_arraybuffer(env, buffer) != napi_ok) {
        doe_clear_pending_exception(env);
        return false;
    }
    return true;
}

/* release_range(arrayBuffer) -> true when it was such a range. It is detached then, and its pages are gone. */
static napi_value doe_release_range(napi_env env, napi_callback_info info)
{
    size_t count = 1;
    size_t size = 0;
    napi_value argument = NULL;
    napi_value answer = NULL;
    void *pages = NULL;
    bool is_range = false;
    void *raw_range = NULL;
    napi_get_boolean(env, false, &answer);
    napi_get_cb_info(env, info, &count, &argument, NULL, NULL);
    /* A range whose memory was moved may already be finalized: do not look at it. */
    if (count < 1 || napi_get_arraybuffer_info(env, argument, &pages, &size) != napi_ok || !size ||
        napi_check_object_type_tag(env, argument, &DOE_RANGE_TAG, &is_range) != napi_ok || !is_range ||
        napi_unwrap(env, argument, &raw_range) != napi_ok) {
        return answer;
    }
    DoeRange *range = (DoeRange *)raw_range;
    if (!range || range->pages != pages) return answer;
    /* The host may finalize while it detaches, so nothing here reads the range afterwards if detach succeeds. */
    size = range->size;
    range->pages = NULL;
    if (!doe_detach_range_buffer(env, argument)) {
        range->pages = pages;
        return answer;
    }
    doe_unmap_pages(pages, size);
    napi_get_boolean(env, true, &answer);
    return answer;
}

/* They need no transport: an app may unmap after its device is gone. */
static void doe_add_range_functions(napi_env env, napi_value object)
{
    napi_value function = NULL;
    napi_create_function(env, "create_range", NAPI_AUTO_LENGTH, doe_create_range, NULL, &function);
    napi_set_named_property(env, object, "create_range", function);
    napi_create_function(env, "release_range", NAPI_AUTO_LENGTH, doe_release_range, NULL, &function);
    napi_set_named_property(env, object, "release_range", function);
}

#endif
