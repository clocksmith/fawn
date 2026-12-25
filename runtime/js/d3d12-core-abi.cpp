// Handles, adapters, the device, and completion.
#include "d3d12-internal-abi.h"

namespace {
using namespace doe;
constexpr uint32_t WarpPreference = 3;

void CALLBACK completed(void *data, BOOLEAN) {
    const auto *dx = static_cast<DoeD3D12 *>(data);
    dx->wake(dx->wake_data);
}

void free_slot(DoeD3D12 *dx, Slot &slot) {
    if (slot.mapped) static_cast<ID3D12Resource *>(slot.object)->Unmap(0, nullptr);
    slot.object->Release();
    if (slot.second) slot.second->Release();
    if (slot.block) give_back(dx, slot.block, slot.pages);
}
} // namespace

DoeD3D12 *doe_js_d3d12_open(void) {
    auto *dx = new (std::nothrow) DoeD3D12;
    if (!dx) return nullptr;
    dx->event = CreateEventW(nullptr, FALSE, FALSE, nullptr);
    if (dx->event) return dx;
    delete dx;
    return nullptr;
}

void doe_js_d3d12_drain(DoeD3D12 *dx) {
    // Without an event the call itself waits. A removed device has completed everything.
    if (dx->fence && dx->fence->GetCompletedValue() < dx->submitted) dx->fence->SetEventOnCompletion(dx->submitted, nullptr);
}

void doe_js_d3d12_close(DoeD3D12 *dx) {
    if (!dx) return;
    doe_js_d3d12_drain(dx);
    doe_js_d3d12_set_wake(dx, nullptr, nullptr);
    CloseHandle(dx->event);
    for (Slot &slot : dx->slots)
        if (slot.kind != Kind::Free) free_slot(dx, slot);
    if (dx->compiler) static_cast<IUnknown *>(dx->compiler)->Release();
    if (dx->compiler_library) FreeLibrary(dx->compiler_library);
    delete dx;
}

const char *doe_js_d3d12_error(DoeD3D12 *dx) { return dx->error; }
uint32_t doe_js_d3d12_error_code(DoeD3D12 *dx) { return static_cast<uint32_t>(dx->code); }

int32_t doe_js_d3d12_release(DoeD3D12 *dx, uint32_t handle) {
    const uint32_t index = handle & IndexMask;
    if (!index || index >= dx->slots.size()) return -1;
    Slot &slot = dx->slots[index];
    if (slot.kind == Kind::Free || slot.handle != handle) return -1;
    free_slot(dx, slot);
    slot = Slot{};
    slot.handle = handle; // keeps the generation
    slot.next = dx->free_index;
    dx->free_index = index;
    return 0;
}

int32_t doe_js_d3d12_debug(DoeD3D12 *dx) {
    ComPtr<ID3D12Debug> debug;
    const HRESULT hr = D3D12GetDebugInterface(IID_PPV_ARGS(&debug));
    if (FAILED(hr)) return fail(dx, "debug layer", hr);
    debug->EnableDebugLayer();
    ComPtr<ID3D12Debug1> validation;
    if (SUCCEEDED(debug.As(&validation))) validation->SetEnableGPUBasedValidation(TRUE);
    return 0;
}

uint32_t doe_js_d3d12_message(DoeD3D12 *dx, uint32_t handle, uint8_t *text, uint32_t capacity) {
    ID3D12Device *device = device_of(dx, handle);
    ComPtr<ID3D12InfoQueue> queue;
    if (!device || !capacity || FAILED(device->QueryInterface(IID_PPV_ARGS(&queue)))) return 0;
    if (!queue->GetNumStoredMessagesAllowedByRetrievalFilter()) return 0;
    SIZE_T size = 0;
    queue->GetMessage(0, nullptr, &size);
    std::vector<uint8_t> storage(size);
    auto *message = reinterpret_cast<D3D12_MESSAGE *>(storage.data());
    int length = 0;
    if (size && SUCCEEDED(queue->GetMessage(0, message, &size)))
        length = snprintf(reinterpret_cast<char *>(text), capacity, "%d/%d: %s", static_cast<int>(message->Severity),
                          static_cast<int>(message->ID), message->pDescription);
    // The queue has no call that removes one message, so the rest is stored again without it.
    std::vector<std::vector<uint8_t>> rest;
    const UINT64 count = queue->GetNumStoredMessagesAllowedByRetrievalFilter();
    for (UINT64 i = 1; i < count; i++) {
        SIZE_T bytes = 0;
        queue->GetMessage(i, nullptr, &bytes);
        rest.emplace_back(bytes);
        queue->GetMessage(i, reinterpret_cast<D3D12_MESSAGE *>(rest.back().data()), &bytes);
    }
    queue->ClearStoredMessages();
    for (auto &bytes : rest) {
        const auto *kept = reinterpret_cast<const D3D12_MESSAGE *>(bytes.data());
        queue->AddMessage(kept->Category, kept->Severity, kept->ID, kept->pDescription);
    }
    return length > 0 ? static_cast<uint32_t>(length) : 0;
}

uint32_t doe_js_d3d12_adapter(DoeD3D12 *dx, uint32_t index, uint32_t preference) {
    if (!dx->factory) {
        const HRESULT hr = CreateDXGIFactory2(0, IID_PPV_ARGS(&dx->factory));
        if (FAILED(hr)) { fail(dx, "DXGI factory", hr); return 0; }
    }
    ComPtr<IDXGIAdapter1> adapter;
    HRESULT hr;
    ComPtr<IDXGIFactory6> ordered;
    if (preference == WarpPreference) hr = index ? DXGI_ERROR_NOT_FOUND : dx->factory->EnumWarpAdapter(IID_PPV_ARGS(&adapter));
    else if (SUCCEEDED(dx->factory.As(&ordered)))
        hr = ordered->EnumAdapterByGpuPreference(index, static_cast<DXGI_GPU_PREFERENCE>(preference), IID_PPV_ARGS(&adapter));
    else hr = dx->factory->EnumAdapters1(index, &adapter);
    if (FAILED(hr)) { fail(dx, "adapter", hr); return 0; }
    return save(dx, Kind::Adapter, adapter.Detach());
}

int32_t doe_js_d3d12_adapter_info(DoeD3D12 *dx, uint32_t handle, uint32_t *words, uint8_t *name, uint32_t capacity) {
    auto *adapter = get<IDXGIAdapter1>(dx, handle, Kind::Adapter);
    if (!adapter) return -1;
    DXGI_ADAPTER_DESC1 desc;
    HRESULT hr = adapter->GetDesc1(&desc);
    if (FAILED(hr)) return fail(dx, "adapter description", hr);
    LARGE_INTEGER driver = {};
    adapter->CheckInterfaceSupport(__uuidof(IDXGIDevice), &driver); // zeros where there is no version
    dx->tested.Reset();
    uint32_t level = 0;
    if (SUCCEEDED(D3D12CreateDevice(adapter, D3D_FEATURE_LEVEL_11_0, IID_PPV_ARGS(&dx->tested)))) {
        const D3D_FEATURE_LEVEL levels[] = {D3D_FEATURE_LEVEL_11_0, D3D_FEATURE_LEVEL_11_1, D3D_FEATURE_LEVEL_12_0, D3D_FEATURE_LEVEL_12_1,
                                            D3D_FEATURE_LEVEL_12_2};
        D3D12_FEATURE_DATA_FEATURE_LEVELS query = {ARRAYSIZE(levels), levels, D3D_FEATURE_LEVEL_11_0};
        // A runtime that does not know the newest level rejects the whole list.
        while (FAILED(dx->tested->CheckFeatureSupport(D3D12_FEATURE_FEATURE_LEVELS, &query, sizeof(query))) && --query.NumFeatureLevels) {}
        level = query.MaxSupportedFeatureLevel;
    }
    const uint32_t values[] = {desc.VendorId, desc.DeviceId, desc.SubSysId, desc.Revision, desc.Flags, desc.AdapterLuid.LowPart,
                               static_cast<uint32_t>(desc.AdapterLuid.HighPart), HIWORD(driver.HighPart), LOWORD(driver.HighPart),
                               HIWORD(driver.LowPart), LOWORD(driver.LowPart), level};
    memcpy(words, values, sizeof(values));
    if (!WideCharToMultiByte(CP_UTF8, 0, desc.Description, -1, reinterpret_cast<char *>(name), static_cast<int>(capacity), nullptr, nullptr))
        return fail(dx, "adapter name", HRESULT_FROM_WIN32(GetLastError()));
    return 0;
}

uint32_t doe_js_d3d12_device(DoeD3D12 *dx, uint32_t handle) {
    auto *adapter = get<IDXGIAdapter1>(dx, handle, Kind::Adapter);
    if (!adapter) return 0;
    ComPtr<ID3D12Device> device;
    const HRESULT hr = D3D12CreateDevice(adapter, D3D_FEATURE_LEVEL_11_0, IID_PPV_ARGS(&device));
    dx->tested.Reset();
    if (FAILED(hr)) { fail(dx, "device", hr); return 0; }
    DXGI_ADAPTER_DESC1 desc = {};
    if (SUCCEEDED(adapter->GetDesc1(&desc)))
        dx->memory = uint64_t{desc.DedicatedVideoMemory} + desc.DedicatedSystemMemory + desc.SharedSystemMemory;
    return save(dx, Kind::Device, device.Detach());
}

int32_t doe_js_d3d12_feature(DoeD3D12 *dx, uint32_t handle, uint32_t feature, uint32_t *words, uint32_t count) {
    ID3D12Device *device = device_of(dx, handle);
    if (!device) return -1;
    const HRESULT hr = device->CheckFeatureSupport(static_cast<D3D12_FEATURE>(feature), words, count * sizeof(uint32_t));
    return FAILED(hr) ? fail(dx, "feature support", hr) : 0;
}

uint32_t doe_js_d3d12_queue(DoeD3D12 *dx, uint32_t handle) {
    ID3D12Device *device = device_of(dx, handle);
    if (!device) return 0;
    if (dx->device) { fail(dx, "second queue", E_NOTIMPL); return 0; }
    D3D12_COMMAND_QUEUE_DESC desc = {};
    desc.Type = D3D12_COMMAND_LIST_TYPE_DIRECT;
    ComPtr<ID3D12CommandQueue> queue;
    HRESULT hr = device->CreateCommandQueue(&desc, IID_PPV_ARGS(&queue));
    if (SUCCEEDED(hr)) hr = device->CreateFence(0, D3D12_FENCE_FLAG_NONE, IID_PPV_ARGS(&dx->fence));
    D3D12_DESCRIPTOR_HEAP_DESC heap = {D3D12_DESCRIPTOR_HEAP_TYPE_RTV, ColorSlots, D3D12_DESCRIPTOR_HEAP_FLAG_NONE, 0};
    if (SUCCEEDED(hr)) hr = device->CreateDescriptorHeap(&heap, IID_PPV_ARGS(&dx->targets));
    heap = {D3D12_DESCRIPTOR_HEAP_TYPE_DSV, 1, D3D12_DESCRIPTOR_HEAP_FLAG_NONE, 0};
    if (SUCCEEDED(hr)) hr = device->CreateDescriptorHeap(&heap, IID_PPV_ARGS(&dx->depth_target));
    if (FAILED(hr)) { fail(dx, "queue", hr); return 0; }
    dx->device = device;
    dx->target_stride = device->GetDescriptorHandleIncrementSize(D3D12_DESCRIPTOR_HEAP_TYPE_RTV);
    return save(dx, Kind::Queue, queue.Detach());
}

double doe_js_d3d12_timestamp_frequency(DoeD3D12 *dx, uint32_t handle) {
    auto *queue = get<ID3D12CommandQueue>(dx, handle, Kind::Queue);
    UINT64 frequency = 0;
    if (!queue) return 0;
    const HRESULT hr = queue->GetTimestampFrequency(&frequency);
    if (FAILED(hr)) { fail(dx, "timestamp frequency", hr); return 0; }
    return static_cast<double>(frequency);
}

uint32_t doe_js_d3d12_commands(DoeD3D12 *dx, uint32_t handle) {
    ID3D12Device *device = device_of(dx, handle);
    if (!device) return 0;
    ComPtr<ID3D12CommandAllocator> allocator;
    ComPtr<ID3D12GraphicsCommandList> list;
    HRESULT hr = device->CreateCommandAllocator(D3D12_COMMAND_LIST_TYPE_DIRECT, IID_PPV_ARGS(&allocator));
    if (SUCCEEDED(hr)) hr = device->CreateCommandList(0, D3D12_COMMAND_LIST_TYPE_DIRECT, allocator.Get(), nullptr, IID_PPV_ARGS(&list));
    if (SUCCEEDED(hr)) hr = list->Close();
    if (FAILED(hr)) { fail(dx, "command list", hr); return 0; }
    const uint32_t result = save(dx, Kind::Commands, list.Detach());
    if (result) find(dx, result, Kind::Commands)->second = allocator.Detach();
    return result;
}

double doe_js_d3d12_completed(DoeD3D12 *dx) {
    if (!dx->fence) return 0;
    const uint64_t value = dx->fence->GetCompletedValue();
    return static_cast<double>(value > dx->submitted ? dx->submitted : value); // removal reports the largest number
}

int32_t doe_js_d3d12_failed(DoeD3D12 *dx, uint8_t *reason, uint32_t capacity) {
    const HRESULT hr = dx->device ? dx->device->GetDeviceRemovedReason() : S_OK;
    if (SUCCEEDED(hr) && !dx->failure[0]) return 0;
    if (dx->failure[0]) snprintf(reinterpret_cast<char *>(reason), capacity, "%s", dx->failure);
    else snprintf(reinterpret_cast<char *>(reason), capacity, "device removed: HRESULT 0x%08lx", static_cast<unsigned long>(hr));
    return 1;
}

int32_t doe_js_d3d12_arm(DoeD3D12 *dx, double serial) {
    const auto value = static_cast<uint64_t>(serial);
    if (!dx->fence || dx->fence->GetCompletedValue() >= value) return 1;
    // The event is signaled at once when the fence got there in between.
    return FAILED(dx->fence->SetEventOnCompletion(value, dx->event)) ? 1 : 0;
}

void doe_js_d3d12_set_wake(DoeD3D12 *dx, void (*wake)(void *), void *data) {
    // Waits for a callback that is running, so that afterwards nothing uses the old function or its data.
    if (dx->registration) UnregisterWaitEx(dx->registration, INVALID_HANDLE_VALUE);
    dx->registration = nullptr;
    dx->wake = wake;
    dx->wake_data = data;
    if (wake) RegisterWaitForSingleObject(&dx->registration, dx->event, completed, dx, INFINITE, WT_EXECUTEINWAITTHREAD);
}
