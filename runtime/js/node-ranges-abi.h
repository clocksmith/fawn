// Memory for very large mapped ranges: ArrayBuffers with pages of their own.
//
// Allocators keep large blocks that were freed, so an app that uploads its data once would go on holding that much.
// These pages go back to the system as soon as the range is released, or when its memory is collected.
#ifndef DOE_NODE_RANGES_ABI_H
#define DOE_NODE_RANGES_ABI_H
#include <node_api.h>
#include <cstdint>
#include <new>
#if defined(_WIN32)
#include <windows.h>
#else
#include <sys/mman.h>
#endif

namespace {
#if defined(_WIN32)
void *map_pages(size_t size) { return VirtualAlloc(nullptr, size, MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE); }
void unmap_pages(void *pages, size_t) { VirtualFree(pages, 0, MEM_RELEASE); }
#else
void *map_pages(size_t size) {
    void *pages = mmap(nullptr, size, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    return pages == MAP_FAILED ? nullptr : pages;
}
void unmap_pages(void *pages, size_t size) { munmap(pages, size); }
#endif

struct Range {
    void *pages; // null once released
    size_t size;
};
constexpr napi_type_tag RangeTag{0x3f0c57d29a1be846ULL, 0xb27e64c10d958f3aULL};

// Whether scripts can still run: not in an environment that is ending.
bool is_running(napi_env env) {
    napi_value global;
    bool has = false;
    return napi_get_global(env, &global) == napi_ok && napi_has_named_property(env, global, "Object", &has) == napi_ok;
}

// While the environment runs, this means that nobody holds the memory any more. When it ends, the host finalizes every
// range it made, before any cleanup hook and also when a worker has moved the memory to another thread. Nothing tells
// the two apart, so the pages of a range that was never released then stay.
void finalize_range(napi_env env, void *, void *hint) {
    auto *range = static_cast<Range *>(hint);
    if (range->pages && is_running(env)) unmap_pages(range->pages, range->size);
    delete range;
}

// create_range(size) -> an ArrayBuffer of zeros, or null where the host allows no external memory or there is none.
napi_value create_range(napi_env env, napi_callback_info info) {
    size_t count = 1;
    napi_value argument, buffer, none;
    double size = 0;
    napi_get_null(env, &none);
    napi_get_cb_info(env, info, &count, &argument, nullptr, nullptr);
    if (count < 1 || napi_get_value_double(env, argument, &size) != napi_ok || !(size >= 1 && size <= PTRDIFF_MAX / 2)) return none;
    auto *range = new (std::nothrow) Range{nullptr, static_cast<size_t>(size)};
    if (!range) return none;
    range->pages = map_pages(range->size);
    if (!range->pages ||
        napi_create_external_arraybuffer(env, range->pages, range->size, finalize_range, range, &buffer) != napi_ok) {
        if (range->pages) unmap_pages(range->pages, range->size);
        delete range;
        return none;
    }
    // Without the tag the range is still valid, and its pages go back when it is collected.
    if (napi_wrap(env, buffer, range, nullptr, nullptr, nullptr) == napi_ok) napi_type_tag_object(env, buffer, &RangeTag);
    return buffer;
}

// release_range(arrayBuffer) -> true when it was such a range. It is detached then, and its pages are gone.
napi_value release_range(napi_env env, napi_callback_info info) {
    size_t count = 1, size = 0;
    napi_value argument, answer;
    void *pages = nullptr;
    bool is_range = false;
    Range *range = nullptr;
    napi_get_boolean(env, false, &answer);
    napi_get_cb_info(env, info, &count, &argument, nullptr, nullptr);
    // A range whose memory was moved may already be finalized: do not look at it.
    if (count < 1 || napi_get_arraybuffer_info(env, argument, &pages, &size) != napi_ok || !size ||
        napi_check_object_type_tag(env, argument, &RangeTag, &is_range) != napi_ok || !is_range ||
        napi_unwrap(env, argument, reinterpret_cast<void **>(&range)) != napi_ok || range->pages != pages) return answer;
    // The host may finalize while it detaches, so nothing here reads the range afterwards.
    size = range->size;
    range->pages = nullptr;
    if (napi_detach_arraybuffer(env, argument) != napi_ok) {
        range->pages = pages;
        return answer;
    }
    unmap_pages(pages, size);
    napi_get_boolean(env, true, &answer);
    return answer;
}

// They need no transport: an app may unmap after its device is gone.
void add_range_functions(napi_env env, napi_value object) {
    napi_value function;
    napi_create_function(env, "create_range", NAPI_AUTO_LENGTH, create_range, nullptr, &function);
    napi_set_named_property(env, object, "create_range", function);
    napi_create_function(env, "release_range", NAPI_AUTO_LENGTH, release_range, nullptr, &function);
    napi_set_named_property(env, object, "release_range", function);
}
} // namespace
#endif
