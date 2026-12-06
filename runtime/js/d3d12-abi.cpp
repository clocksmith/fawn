// One-call COM adapters for Bun FFI. Resource policy and command ordering live in JS.
#include <windows.h>
#include <d3d12.h>
#include <dxgi1_4.h>
#include <stdint.h>
#ifndef ABI
#define ABI extern "C" __declspec(dllexport)
#endif

ABI IDXGIFactory4* doe_js_dx_factory() {
    IDXGIFactory4* p = nullptr;
    CreateDXGIFactory1(IID_PPV_ARGS(&p));
    return p;
}
ABI IDXGIAdapter1* doe_js_dx_adapter(IDXGIFactory4* f, UINT index) {
    IDXGIAdapter1* p = nullptr;
    f->EnumAdapters1(index, &p);
    return p;
}
ABI IDXGIAdapter1* doe_js_dx_warp(IDXGIFactory4* f) {
    IDXGIAdapter1* p = nullptr;
    f->EnumWarpAdapter(IID_PPV_ARGS(&p));
    return p;
}
ABI HRESULT doe_js_dx_info(IDXGIAdapter1* a, UINT* out, char* name, UINT capacity) {
    DXGI_ADAPTER_DESC1 desc = {};
    HRESULT hr = a->GetDesc1(&desc);
    if (FAILED(hr)) return hr;
    out[0] = desc.VendorId;
    out[1] = desc.DeviceId;
    out[2] = desc.Flags;
    out[3] = desc.AdapterLuid.LowPart;
    out[4] = static_cast<UINT>(desc.AdapterLuid.HighPart);
    if (!WideCharToMultiByte(CP_UTF8, 0, desc.Description, -1, name, capacity, nullptr, nullptr))
        return HRESULT_FROM_WIN32(GetLastError());
    return S_OK;
}
ABI ID3D12Device* doe_js_dx_device(IDXGIAdapter1* a) {
    ID3D12Device* p = nullptr;
    D3D12CreateDevice(a, D3D_FEATURE_LEVEL_11_0, IID_PPV_ARGS(&p));
    return p;
}
ABI HRESULT doe_js_dx_removed(ID3D12Device* d) { return d->GetDeviceRemovedReason(); }
ABI ID3D12CommandQueue* doe_js_dx_queue(ID3D12Device* d) {
    const D3D12_COMMAND_QUEUE_DESC desc = { D3D12_COMMAND_LIST_TYPE_DIRECT, 0, D3D12_COMMAND_QUEUE_FLAG_NONE, 0 };
    ID3D12CommandQueue* p = nullptr;
    d->CreateCommandQueue(&desc, IID_PPV_ARGS(&p));
    return p;
}
ABI ID3D12Fence* doe_js_dx_fence(ID3D12Device* d) {
    ID3D12Fence* p = nullptr;
    d->CreateFence(0, D3D12_FENCE_FLAG_NONE, IID_PPV_ARGS(&p));
    return p;
}
ABI uint64_t doe_js_dx_completed(ID3D12Fence* f) { return f->GetCompletedValue(); }
ABI HRESULT doe_js_dx_signal(ID3D12CommandQueue* q, ID3D12Fence* f, uint64_t value) { return q->Signal(f, value); }
ABI HRESULT doe_js_dx_buffer(ID3D12Device* d, uint64_t size, UINT heap, UINT state, UINT flags, ID3D12Resource** out) {
    const D3D12_HEAP_PROPERTIES props = { static_cast<D3D12_HEAP_TYPE>(heap),
        D3D12_CPU_PAGE_PROPERTY_UNKNOWN, D3D12_MEMORY_POOL_UNKNOWN, 1, 1 };
    D3D12_RESOURCE_DESC desc = {};
    desc.Dimension = D3D12_RESOURCE_DIMENSION_BUFFER;
    desc.Flags = static_cast<D3D12_RESOURCE_FLAGS>(flags);
    desc.Width = size;
    desc.Height = desc.DepthOrArraySize = desc.MipLevels = desc.SampleDesc.Count = 1;
    desc.Layout = D3D12_TEXTURE_LAYOUT_ROW_MAJOR;
    return d->CreateCommittedResource(&props, D3D12_HEAP_FLAG_NONE, &desc, static_cast<D3D12_RESOURCE_STATES>(state),
                               nullptr, IID_PPV_ARGS(out));
}
ABI void* doe_js_dx_map(ID3D12Resource* r, size_t first, size_t end) {
    const D3D12_RANGE range = {first, end};
    void* p = nullptr;
    r->Map(0, &range, &p);
    return p;
}
ABI void doe_js_dx_unmap(ID3D12Resource* r, size_t first, size_t end) {
    const D3D12_RANGE range = {first, end};
    r->Unmap(0, &range);
}
ABI ID3D12CommandAllocator* doe_js_dx_allocator(ID3D12Device* d) {
    ID3D12CommandAllocator* p = nullptr;
    d->CreateCommandAllocator(D3D12_COMMAND_LIST_TYPE_DIRECT, IID_PPV_ARGS(&p));
    return p;
}
ABI ID3D12GraphicsCommandList* doe_js_dx_list(ID3D12Device* d, ID3D12CommandAllocator* a) {
    ID3D12GraphicsCommandList* p = nullptr;
    d->CreateCommandList(0, D3D12_COMMAND_LIST_TYPE_DIRECT, a, nullptr, IID_PPV_ARGS(&p));
    return p;
}
ABI void doe_js_dx_barrier(ID3D12GraphicsCommandList* l, ID3D12Resource* r, UINT before, UINT after) {
    D3D12_RESOURCE_BARRIER b = {};
    b.Type = D3D12_RESOURCE_BARRIER_TYPE_TRANSITION;
    b.Transition.pResource = r;
    b.Transition.Subresource = D3D12_RESOURCE_BARRIER_ALL_SUBRESOURCES;
    b.Transition.StateBefore = static_cast<D3D12_RESOURCE_STATES>(before);
    b.Transition.StateAfter = static_cast<D3D12_RESOURCE_STATES>(after);
    l->ResourceBarrier(1, &b);
}
ABI void doe_js_dx_copy(ID3D12GraphicsCommandList* l, ID3D12Resource* src, uint64_t srcOff,
                        ID3D12Resource* dst, uint64_t dstOff, uint64_t size) {
    l->CopyBufferRegion(dst, dstOff, src, srcOff, size);
}
ABI HRESULT doe_js_dx_end(ID3D12GraphicsCommandList* l) { return l->Close(); }
ABI void doe_js_dx_execute(ID3D12CommandQueue* q, ID3D12GraphicsCommandList* l) {
    ID3D12CommandList* commands[] = {l};
    q->ExecuteCommandLists(1, commands);
}
ABI void doe_js_dx_release(IUnknown* p) { p->Release(); }

#include "d3d12-compute-abi.cpp"
