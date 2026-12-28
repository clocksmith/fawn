/* SPDX-License-Identifier: MIT */
/* Shared internal definitions for the C11 D3D12 JS transport. */
#ifndef DOE_JS_D3D12_INTERNAL_ABI_H
#define DOE_JS_D3D12_INTERNAL_ABI_H
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef COBJMACROS
#define COBJMACROS
#endif
#include <windows.h>
#include <d3d12.h>
#include <d3d12sdklayers.h>
#include <dxgi1_6.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "d3d12-transport-abi.h"
#include "d3d12-workers-abi.h"

typedef enum DoeD3D12Kind {
    DOE_KIND_FREE = 0,
    DOE_KIND_ADAPTER,
    DOE_KIND_DEVICE,
    DOE_KIND_QUEUE,
    DOE_KIND_COMMANDS,
    DOE_KIND_RESOURCE,
    DOE_KIND_DESCRIPTOR_HEAP,
    DOE_KIND_QUERY_HEAP,
    DOE_KIND_SHADER,
    DOE_KIND_ROOT_SIGNATURE,
    DOE_KIND_COMMAND_SIGNATURE,
    DOE_KIND_PIPELINE
} DoeD3D12Kind;

enum {
    DOE_INDEX_BITS = 20u,
    DOE_INDEX_MASK = (1u << DOE_INDEX_BITS) - 1u,
    DOE_COLOR_SLOTS = D3D12_SIMULTANEOUS_RENDER_TARGET_COUNT,
    DOE_BLOCK_PAGES = 64u,
    DOE_SHARED_PAGES = 16u
};

#define DOE_PAGE_BYTES ((uint64_t)D3D12_DEFAULT_RESOURCE_PLACEMENT_ALIGNMENT)

/* Memory that small buffers share, because a buffer with memory of its own takes 20 times as long to create. */
typedef struct DoeD3D12Block {
    ID3D12Heap *heap;
    ID3D12Device *device;
    uint32_t type;
    uint64_t used; /* one bit for each page */
} DoeD3D12Block;

typedef struct DoeD3D12Slot {
    IUnknown *object;
    IUnknown *second;          /* the allocator of a command list */
    uint8_t *shader_bytes;     /* owned DXIL bytecode for DOE_KIND_SHADER */
    DoeD3D12Block *block;      /* of a small buffer */
    uint64_t pages;            /* its bits in block->used */
    uint8_t *mapped;           /* upload and readback buffers stay mapped */
    uint64_t size;             /* bytes of a buffer or shader, or entries of a descriptor heap */
    uint32_t stride;           /* between descriptors of a heap */
    uint32_t type;             /* of a descriptor heap */
    uint32_t handle;
    uint32_t next;
    DoeD3D12Kind kind;
} DoeD3D12Slot;

struct DoeD3D12 {
    DoeD3D12Slot *slots;
    size_t slot_count;
    size_t slot_cap;
    DoeD3D12Block **blocks;
    size_t block_count;
    size_t block_cap;
    uint32_t free_index;
    char error[1024];
    HRESULT code;
    IDXGIFactory4 *factory;
    /* The device that adapter_info() made for the last adapter. While it lives, device() gets the same one at once;
     * to make one takes a driver up to half a second. */
    ID3D12Device *tested;
    uint64_t memory; /* bytes that the adapter of the last device can use */
    ID3D12Device *device; /* of the one queue */
    ID3D12Fence *fence;
    ID3D12DescriptorHeap *targets;
    ID3D12DescriptorHeap *depth_target; /* written and used at record time only */
    UINT target_stride;
    uint64_t submitted;
    HANDLE event;
    HANDLE registration;
    void (*wake)(void *);
    void *wake_data;
    HMODULE compiler_library;
    FARPROC create_compiler; /* DxcCreateInstance */
    DoeWorkerPool workers;
    char failure[256];
};

static inline int32_t doe_d3d12_fail(DoeD3D12 *dx, const char *operation, HRESULT code)
{
    dx->code = code;
    snprintf(dx->error, sizeof(dx->error), "D3D12 %s failed: HRESULT 0x%08lx",
        operation, (unsigned long)code);
    return -1;
}

static inline DoeD3D12Slot *doe_d3d12_find(DoeD3D12 *dx, uint32_t handle, DoeD3D12Kind kind)
{
    const uint32_t index = handle & DOE_INDEX_MASK;
    if (index >= dx->slot_count) return NULL;
    DoeD3D12Slot *slot = &dx->slots[index];
    return (slot->kind == kind && slot->handle == handle) ? slot : NULL;
}

static inline void *doe_d3d12_get(DoeD3D12 *dx, uint32_t handle, DoeD3D12Kind kind)
{
    DoeD3D12Slot *slot = doe_d3d12_find(dx, handle, kind);
    if (!slot) {
        doe_d3d12_fail(dx, "handle lookup", E_HANDLE);
        return NULL;
    }
    return slot->object;
}

static inline ID3D12Device *doe_d3d12_device_of(DoeD3D12 *dx, uint32_t handle)
{
    return (ID3D12Device *)doe_d3d12_get(dx, handle, DOE_KIND_DEVICE);
}

/* Takes over the caller's COM reference on success and failure. */
uint32_t doe_d3d12_save(DoeD3D12 *dx, DoeD3D12Kind kind, IUnknown *object);
/* Takes over a malloc'd shader byte buffer on success and failure. */
uint32_t doe_d3d12_save_shader_bytes(DoeD3D12 *dx, uint8_t *bytes, size_t size);

/* The buffer is gone: others can use its pages. One unused block of each heap type stays. */
void doe_d3d12_give_back(DoeD3D12 *dx, DoeD3D12Block *block, uint64_t pages);

/* Writes the descriptors of d3d12-resource-abi.c. False when a record is invalid. */
bool doe_d3d12_describe(DoeD3D12 *dx, ID3D12Device *device, const uint32_t *words, uint32_t count);

/* Reads words. Once anything is missing or unknown it stays bad, and gives zeros. */
typedef struct DoeD3D12Reader {
    DoeD3D12 *dx;
    const uint32_t *words;
    uint32_t count;
    uint32_t at;
    bool bad;
} DoeD3D12Reader;

static inline uint32_t doe_read_word(DoeD3D12Reader *r)
{
    if (r->at >= r->count) {
        r->bad = true;
        return 0;
    }
    return r->words[r->at++];
}

static inline uint64_t doe_read_wide(DoeD3D12Reader *r)
{
    const uint64_t low = doe_read_word(r);
    const uint64_t high = doe_read_word(r);
    return low | (high << 32);
}

static inline float doe_read_real(DoeD3D12Reader *r)
{
    const uint32_t bits = doe_read_word(r);
    float value = 0.0f;
    memcpy(&value, &bits, sizeof(value));
    return value;
}

static inline DoeD3D12Slot *doe_read_slot(DoeD3D12Reader *r, DoeD3D12Kind kind)
{
    DoeD3D12Slot *found = doe_d3d12_find(r->dx, doe_read_word(r), kind);
    if (!found) r->bad = true;
    return found;
}

static inline DoeD3D12Slot *doe_read_optional_slot(DoeD3D12Reader *r, DoeD3D12Kind kind)
{
    if (r->at < r->count && r->words[r->at] == 0) {
        r->at++;
        return NULL;
    }
    return doe_read_slot(r, kind);
}

static inline void *doe_read_object(DoeD3D12Reader *r, DoeD3D12Kind kind)
{
    DoeD3D12Slot *found = doe_read_slot(r, kind);
    return found ? found->object : NULL;
}

static inline void *doe_read_optional(DoeD3D12Reader *r, DoeD3D12Kind kind)
{
    DoeD3D12Slot *found = doe_read_optional_slot(r, kind);
    return found ? found->object : NULL;
}

static inline ID3D12Resource *doe_read_resource(DoeD3D12Reader *r)
{
    return (ID3D12Resource *)doe_read_object(r, DOE_KIND_RESOURCE);
}

static inline D3D12_CPU_DESCRIPTOR_HANDLE doe_read_descriptor(DoeD3D12Reader *r, uint32_t type)
{
    D3D12_CPU_DESCRIPTOR_HANDLE address = {0};
    DoeD3D12Slot *heap = doe_read_slot(r, DOE_KIND_DESCRIPTOR_HEAP);
    const uint32_t index = doe_read_word(r);
    if (!heap || heap->type != type || index >= heap->size) {
        r->bad = true;
        return address;
    }
    ID3D12DescriptorHeap *native = (ID3D12DescriptorHeap *)heap->object;
    native->lpVtbl->GetCPUDescriptorHandleForHeapStart(native, &address);
    address.ptr += (SIZE_T)index * heap->stride;
    return address;
}

#endif
