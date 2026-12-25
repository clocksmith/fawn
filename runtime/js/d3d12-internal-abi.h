// Shared by the D3D12 transport files, which build as one unit.
#ifndef DOE_JS_D3D12_INTERNAL_ABI_H
#define DOE_JS_D3D12_INTERNAL_ABI_H
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include <d3d12.h>
#include <d3d12sdklayers.h>
#include <dxgi1_6.h>
#include <wrl/client.h>
#include <atomic>
#include <cstdio>
#include <cstring>
#include <memory>
#include <vector>
#include "d3d12-transport-abi.h"
#include "node-workers-abi.h"

namespace doe {
using Microsoft::WRL::ComPtr;

enum class Kind : uint32_t {
    Free, Adapter, Device, Queue, Commands, Resource, DescriptorHeap, QueryHeap, Shader, RootSignature, CommandSignature, Pipeline,
};
constexpr uint32_t IndexBits = 20, IndexMask = (1u << IndexBits) - 1;
constexpr UINT ColorSlots = D3D12_SIMULTANEOUS_RENDER_TARGET_COUNT;

/** Memory that small buffers share, because a buffer with memory of its own takes 20 times as long to create. */
struct Block {
    ComPtr<ID3D12Heap> heap;
    ID3D12Device *device = nullptr;
    uint32_t type = 0;
    uint64_t used = 0; // one bit for each page
};
constexpr uint64_t PageBytes = D3D12_DEFAULT_RESOURCE_PLACEMENT_ALIGNMENT;
constexpr uint32_t BlockPages = 64, SharedPages = 16; // a larger buffer has its own memory

struct Slot {
    IUnknown *object = nullptr;
    IUnknown *second = nullptr; // the allocator of a command list
    Block *block = nullptr;     // of a small buffer
    uint64_t pages = 0;         // its bits in `used`
    uint8_t *mapped = nullptr;  // upload and readback buffers stay mapped
    uint64_t size = 0;          // bytes of a buffer, or entries of a descriptor heap
    uint32_t stride = 0;        // between descriptors of a heap
    uint32_t type = 0;          // of a descriptor heap
    uint32_t handle = 0;
    uint32_t next = 0;
    Kind kind = Kind::Free;
};
} // namespace doe

struct DoeD3D12 {
    std::vector<doe::Slot> slots{1};
    std::vector<std::unique_ptr<doe::Block>> blocks;
    uint32_t free_index = 0;
    char error[1024] = "";
    HRESULT code = S_OK;
    doe::ComPtr<IDXGIFactory4> factory;
    // The device that adapter_info() made for the last adapter. While it lives, device() gets the same one at once; to
    // make one takes a driver up to half a second.
    doe::ComPtr<ID3D12Device> tested;
    uint64_t memory = 0; // bytes that the adapter of the last device can use
    doe::ComPtr<ID3D12Device> device; // of the one queue
    doe::ComPtr<ID3D12Fence> fence;
    doe::ComPtr<ID3D12DescriptorHeap> targets, depth_target; // written and used at record time only
    UINT target_stride = 0;
    uint64_t submitted = 0;
    HANDLE event = nullptr, registration = nullptr;
    void (*wake)(void *) = nullptr;
    void *wake_data = nullptr;
    HMODULE compiler_library = nullptr;
    FARPROC create_compiler = nullptr; // DxcCreateInstance
    doe::WorkerPool workers;
    char failure[256] = "";
};

namespace doe {
inline int32_t fail(DoeD3D12 *dx, const char *operation, HRESULT code) {
    dx->code = code;
    snprintf(dx->error, sizeof(dx->error), "D3D12 %s failed: HRESULT 0x%08lx", operation, static_cast<unsigned long>(code));
    return -1;
}

/** Takes over the caller's reference. */
inline uint32_t save(DoeD3D12 *dx, Kind kind, IUnknown *object) {
    uint32_t index = dx->free_index;
    if (index) dx->free_index = dx->slots[index].next;
    else {
        index = static_cast<uint32_t>(dx->slots.size());
        if (index > IndexMask) {
            object->Release();
            fail(dx, "object table", E_OUTOFMEMORY);
            return 0;
        }
        dx->slots.emplace_back();
    }
    Slot &slot = dx->slots[index];
    const uint32_t generation = slot.handle >> IndexBits;
    slot = Slot{};
    slot.object = object;
    slot.kind = kind;
    slot.handle = (generation + 1) << IndexBits | index;
    return slot.handle;
}

inline Slot *find(DoeD3D12 *dx, uint32_t handle, Kind kind) {
    const uint32_t index = handle & IndexMask;
    if (index >= dx->slots.size()) return nullptr;
    Slot &slot = dx->slots[index];
    return slot.kind == kind && slot.handle == handle ? &slot : nullptr;
}

template <class T> T *get(DoeD3D12 *dx, uint32_t handle, Kind kind) {
    const Slot *slot = find(dx, handle, kind);
    if (!slot) fail(dx, "handle lookup", E_HANDLE);
    return slot ? static_cast<T *>(slot->object) : nullptr;
}
inline ID3D12Device *device_of(DoeD3D12 *dx, uint32_t handle) { return get<ID3D12Device>(dx, handle, Kind::Device); }

/** The buffer is gone: others can use its pages. One unused block of each heap type stays. */
void give_back(DoeD3D12 *dx, Block *block, uint64_t pages);

/** Writes the descriptors of d3d12-resource-abi.cpp. False when a record is invalid. */
bool describe(DoeD3D12 *dx, ID3D12Device *device, const uint32_t *words, uint32_t count);

/** Reads words. Once anything is missing or unknown it stays bad, and gives zeros. */
struct Reader {
    DoeD3D12 *dx;
    const uint32_t *words;
    uint32_t count, at = 0;
    bool bad = false;

    uint32_t word() {
        if (at >= count) { bad = true; return 0; }
        return words[at++];
    }
    uint64_t wide() {
        const uint64_t low = word();
        return low | static_cast<uint64_t>(word()) << 32;
    }
    float real() {
        const uint32_t bits = word();
        float value;
        memcpy(&value, &bits, sizeof(value));
        return value;
    }
    Slot *slot(Kind kind) {
        Slot *found = find(dx, word(), kind);
        if (!found) bad = true;
        return found;
    }
    template <class T> T *object(Kind kind) {
        const Slot *found = slot(kind);
        return found ? static_cast<T *>(found->object) : nullptr;
    }
    template <class T> T *optional(Kind kind) {
        if (at < count && words[at] == 0) { at++; return nullptr; }
        return object<T>(kind);
    }
    ID3D12Resource *resource() { return object<ID3D12Resource>(Kind::Resource); }
    /** The processor's address of a descriptor, given as heap and index. */
    D3D12_CPU_DESCRIPTOR_HANDLE descriptor(uint32_t type) {
        const Slot *heap = slot(Kind::DescriptorHeap);
        const uint32_t index = word();
        if (!heap || heap->type != type || index >= heap->size) { bad = true; return {}; }
        auto address = static_cast<ID3D12DescriptorHeap *>(heap->object)->GetCPUDescriptorHandleForHeapStart();
        address.ptr += static_cast<SIZE_T>(index) * heap->stride;
        return address;
    }
};
} // namespace doe

#endif
