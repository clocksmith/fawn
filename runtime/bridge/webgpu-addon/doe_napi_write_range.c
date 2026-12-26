/* SPDX-License-Identifier: MIT
 * The memory that a large write mapping gives to JS. Allocators keep big freed
 * blocks for reuse, so a program that maps its uploads once would go on paying
 * for all of them. These ranges have their own pages, which go back to the
 * system as soon as unmap detaches the range. */
#if !defined(_WIN32)
#define _DEFAULT_SOURCE   /* MAP_ANONYMOUS on Linux */
#define _DARWIN_C_SOURCE  /* and on macOS */
#endif
#include "doe_napi_internal.h"

#if defined(_WIN32)
static void* pages_map(size_t size) {
    return VirtualAlloc(NULL, size, MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE);
}
static void pages_unmap(void* pages, size_t size) {
    (void)size;
    VirtualFree(pages, 0, MEM_RELEASE);
}
#else
#include <sys/mman.h>
static void* pages_map(size_t size) {
    void* pages = mmap(NULL, size, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    return pages == MAP_FAILED ? NULL : pages;
}
static void pages_unmap(void* pages, size_t size) { munmap(pages, size); }
#endif

typedef struct {
    void* pages; /* NULL once released */
    size_t size;
} WriteRange;

static const napi_type_tag WRITE_RANGE_TAG = { 0x7c1f0a5de28b4c36ULL, 0x9b34d1706efa2c58ULL };

/* Runs when nothing refers to the memory any more, wherever JS moved it. Node also
 * calls it for every range of a thread that ends, before any cleanup hook. JS may
 * have sent that memory to another thread, and nothing here can tell, so the pages
 * then stay until the process ends. */
static void write_range_finalize(napi_env env, void* data, void* hint) {
    (void)data;
    WriteRange* range = hint;
    if (range->pages && can_run_scripts(env)) pages_unmap(range->pages, range->size);
    free(range);
}

/* createWriteRange(size) -> a zeroed ArrayBuffer, or null where the host does
 * not allow external memory or the system has none. */
napi_value doe_create_write_range(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 1);
    int64_t size = 0;
    if (napi_get_value_int64(env, _args[0], &size) != napi_ok || size <= 0 || (uint64_t)size > SIZE_MAX) {
        NAPI_THROW(env, "createWriteRange requires a positive size");
    }
    napi_value result;
    napi_get_null(env, &result);
    WriteRange* range = malloc(sizeof(*range));
    if (!range) return result;
    *range = (WriteRange){ pages_map((size_t)size), (size_t)size };
    napi_value buffer;
    if (!range->pages ||
        napi_create_external_arraybuffer(env, range->pages, range->size, write_range_finalize, range, &buffer) != napi_ok) {
        if (range->pages) pages_unmap(range->pages, range->size);
        free(range);
        return result;
    }
    /* Without the tag the range is still valid; its pages then go back when it is collected. */
    if (napi_wrap(env, buffer, range, NULL, NULL, NULL) == napi_ok) napi_type_tag_object(env, buffer, &WRITE_RANGE_TAG);
    return buffer;
}

/* releaseWriteRange(arraybuffer) -> true when it was an attached write range.
 * Detaches it and gives its pages back. */
napi_value doe_release_write_range(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 1);
    void* data = NULL;
    size_t size = 0;
    bool tagged = false;
    WriteRange* range = NULL;
    napi_value released;
    napi_get_boolean(env, false, &released);
    /* A range that JS transferred away may already be finalized: do not look at it. */
    if (napi_get_arraybuffer_info(env, _args[0], &data, &size) != napi_ok || size == 0 ||
        napi_check_object_type_tag(env, _args[0], &WRITE_RANGE_TAG, &tagged) != napi_ok || !tagged ||
        napi_unwrap(env, _args[0], (void**)&range) != napi_ok || range->pages != data) {
        return released;
    }
    /* A host may finalize during the detach, so nothing here reads the range after it. */
    size = range->size;
    range->pages = NULL;
    if (napi_detach_arraybuffer(env, _args[0]) != napi_ok) {
        range->pages = data;
        NAPI_THROW(env, "releaseWriteRange: the ArrayBuffer cannot be detached");
    }
    pages_unmap(data, size);
    napi_get_boolean(env, true, &released);
    return released;
}

/* detachRange(arraybuffer) -> true. JavaScript cannot detach a range that lends mapped memory on a host without
 * ArrayBuffer.prototype.transfer: structuredClone copies such a range and leaves it attached. The caller keeps out
 * a buffer marked as untransferable, for which Node 24 ends the process here. */
napi_value doe_detach_range(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 1);
    napi_value detached;
    if (napi_detach_arraybuffer(env, _args[0]) != napi_ok) NAPI_THROW(env, "detachRange requires a detachable ArrayBuffer");
    napi_get_boolean(env, true, &detached);
    return detached;
}
