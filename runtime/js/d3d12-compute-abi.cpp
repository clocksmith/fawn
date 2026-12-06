// Windows ABI adapters for the DXC COM finalizer and D3D12 compute methods.
#include <windows.h>
#include <d3d12.h>
#include <dxcapi.h>
#include <stdint.h>
#include <string.h>
#include <fenv.h>
#include <xmmintrin.h>
#ifndef ABI
#define ABI extern "C" __declspec(dllexport)
#endif

ABI HMODULE doe_js_dx_load_dxc(const wchar_t* path) {
    return LoadLibraryExW(path, nullptr, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
}
ABI void doe_js_dx_unload_dxc(HMODULE dll) { FreeLibrary(dll); }
ABI HRESULT doe_js_dx_compiler(HMODULE dll, IDxcCompiler3** out) {
    FARPROC proc = GetProcAddress(dll, "DxcCreateInstance");
    if (!proc) return HRESULT_FROM_WIN32(GetLastError());
    DxcCreateInstanceProc create;
    static_assert(sizeof(create) == sizeof(proc), "Windows function pointer sizes differ");
    memcpy(&create, &proc, sizeof(create));
    return create(CLSID_DxcCompiler, IID_PPV_ARGS(out));
}
ABI HRESULT doe_js_dx_compile(IDxcCompiler3* c, const char* bytes, size_t size, LPCWSTR entry, LPCWSTR profile, IDxcResult** out) {
    const DxcBuffer source = {bytes, size, DXC_CP_UTF8};
    LPCWSTR args[] = {L"-E", entry, L"-T", profile, L"-HV", L"2021", L"-O3", L"-Ges"};
    // Preserve the event-loop thread's FP state across the external compiler.
    fenv_t saved;
    const unsigned mxcsr = _mm_getcsr();
    if (fegetenv(&saved)) return E_FAIL;
    HRESULT hr = c->Compile(&source, args, sizeof(args)/sizeof(args[0]), nullptr, IID_PPV_ARGS(out));
    const int restore = fesetenv(&saved);
    _mm_setcsr(mxcsr);
    if (restore) {
        if (*out) { (*out)->Release(); *out = nullptr; }
        return E_FAIL;
    }
    return hr;
}
ABI HRESULT doe_js_dx_compile_status(IDxcResult* result) {
    HRESULT status = E_FAIL;
    HRESULT hr = result->GetStatus(&status);
    return FAILED(hr) ? hr : status;
}
ABI IDxcBlobEncoding* doe_js_dx_compile_errors(IDxcResult* result) {
    IDxcBlobEncoding* out = nullptr;
    result->GetErrorBuffer(&out);
    return out;
}
ABI HRESULT doe_js_dx_compile_output(IDxcResult* result, IDxcBlob** out) { return result->GetResult(out); }
ABI void* doe_js_dx_blob_data(IDxcBlob* blob) { return blob->GetBufferPointer(); }
ABI uint64_t doe_js_dx_blob_size(IDxcBlob* blob) { return blob->GetBufferSize(); }

ABI HRESULT doe_js_dx_sm6(ID3D12Device* d) {
    D3D12_FEATURE_DATA_SHADER_MODEL sm = { D3D_SHADER_MODEL_6_0 };
    const HRESULT hr = d->CheckFeatureSupport(D3D12_FEATURE_SHADER_MODEL, &sm, sizeof(sm));
    return FAILED(hr) ? hr : sm.HighestShaderModel >= D3D_SHADER_MODEL_6_0 ? S_OK : E_NOTIMPL;
}
ABI HRESULT doe_js_dx_serialize_root(const UINT* bindings, UINT count, ID3DBlob** root) {
    if (count > 20) return E_INVALIDARG;
    D3D12_DESCRIPTOR_RANGE ranges[20] = {};
    for (UINT i = 0; i < count; i++) {
        ranges[i].RegisterSpace = bindings[3*i];
        ranges[i].BaseShaderRegister = bindings[3*i+1];
        const UINT kind = bindings[3*i+2];
        if (kind > 2) return E_INVALIDARG;
        static const D3D12_DESCRIPTOR_RANGE_TYPE types[] = {
            D3D12_DESCRIPTOR_RANGE_TYPE_SRV, D3D12_DESCRIPTOR_RANGE_TYPE_UAV, D3D12_DESCRIPTOR_RANGE_TYPE_CBV
        };
        ranges[i].RangeType = types[kind];
        ranges[i].NumDescriptors = 1;
        ranges[i].OffsetInDescriptorsFromTableStart = i;
    }
    D3D12_ROOT_PARAMETER table = {};
    table.ParameterType = D3D12_ROOT_PARAMETER_TYPE_DESCRIPTOR_TABLE;
    table.DescriptorTable = {count, ranges};
    table.ShaderVisibility = D3D12_SHADER_VISIBILITY_ALL;
    D3D12_ROOT_SIGNATURE_DESC desc = {};
    desc.NumParameters = count ? 1u : 0u;
    desc.pParameters = count ? &table : nullptr;
    return D3D12SerializeRootSignature(&desc,D3D_ROOT_SIGNATURE_VERSION_1,root,nullptr);
}
ABI HRESULT doe_js_dx_root(ID3D12Device* d, ID3DBlob* blob, ID3D12RootSignature** out) {
    return d->CreateRootSignature(0, blob->GetBufferPointer(), blob->GetBufferSize(), IID_PPV_ARGS(out));
}
ABI HRESULT doe_js_dx_compute_pso(ID3D12Device* d, ID3D12RootSignature* root, const void* code, size_t length,
                                  ID3D12PipelineState** out) {
    D3D12_COMPUTE_PIPELINE_STATE_DESC desc = {};
    desc.pRootSignature = root;
    desc.CS = {code, length};
    return d->CreateComputePipelineState(&desc, IID_PPV_ARGS(out));
}
ABI HRESULT doe_js_dx_view_heap(ID3D12Device* d, UINT count, ID3D12DescriptorHeap** out) {
    const D3D12_DESCRIPTOR_HEAP_DESC desc = {D3D12_DESCRIPTOR_HEAP_TYPE_CBV_SRV_UAV, count, D3D12_DESCRIPTOR_HEAP_FLAG_SHADER_VISIBLE, 0};
    return d->CreateDescriptorHeap(&desc, IID_PPV_ARGS(out));
}
ABI UINT doe_js_dx_view_stride(ID3D12Device* d) { return d->GetDescriptorHandleIncrementSize(D3D12_DESCRIPTOR_HEAP_TYPE_CBV_SRV_UAV); }
ABI uint64_t doe_js_dx_cpu_base(ID3D12DescriptorHeap* heap) { return heap->GetCPUDescriptorHandleForHeapStart().ptr; }
ABI uint64_t doe_js_dx_gpu_base(ID3D12DescriptorHeap* heap) { return heap->GetGPUDescriptorHandleForHeapStart().ptr; }
static HRESULT buffer_view(ID3D12Device* d, ID3D12Resource* buffer, UINT kind, uint64_t offset,
                           UINT bytes, D3D12_CPU_DESCRIPTOR_HANDLE dest) {
    const auto resource = buffer->GetDesc();
    if (resource.Dimension != D3D12_RESOURCE_DIMENSION_BUFFER || !bytes || offset > resource.Width ||
        bytes > resource.Width - offset) return E_INVALIDARG;
    if (kind == 2) {
        if (offset % D3D12_CONSTANT_BUFFER_DATA_PLACEMENT_ALIGNMENT ||
            bytes % D3D12_CONSTANT_BUFFER_DATA_PLACEMENT_ALIGNMENT ||
            bytes > D3D12_REQ_CONSTANT_BUFFER_ELEMENT_COUNT * 16) return E_INVALIDARG;
        const D3D12_CONSTANT_BUFFER_VIEW_DESC desc = {buffer->GetGPUVirtualAddress() + offset, bytes};
        d->CreateConstantBufferView(&desc, dest);
    } else {
        if (offset % 4 || bytes % 4) return E_INVALIDARG;
        if (kind == 0) {
            D3D12_SHADER_RESOURCE_VIEW_DESC desc = {};
            desc.ViewDimension = D3D12_SRV_DIMENSION_BUFFER;
            desc.Shader4ComponentMapping = D3D12_DEFAULT_SHADER_4_COMPONENT_MAPPING;
            desc.Buffer.FirstElement = offset / 4;
            desc.Buffer.NumElements = bytes / 4;
            desc.Buffer.StructureByteStride = 4;
            d->CreateShaderResourceView(buffer, &desc, dest);
        } else if (kind == 1) {
            D3D12_UNORDERED_ACCESS_VIEW_DESC desc = {};
            desc.ViewDimension = D3D12_UAV_DIMENSION_BUFFER;
            desc.Buffer.FirstElement = offset / 4;
            desc.Buffer.NumElements = bytes / 4;
            desc.Buffer.StructureByteStride = 4;
            d->CreateUnorderedAccessView(buffer, nullptr, &desc, dest);
        } else return E_INVALIDARG;
    }
    return S_OK;
}
// Convert the JS-selected byte range and heap slot to their native descriptors.
ABI HRESULT doe_js_dx_buffer_view(ID3D12Device* d, ID3D12Resource* buffer, UINT kind, uint64_t offset,
                                  UINT bytes, ID3D12DescriptorHeap* heap, UINT slot) {
    const auto desc = heap->GetDesc();
    if (desc.Type != D3D12_DESCRIPTOR_HEAP_TYPE_CBV_SRV_UAV || slot >= desc.NumDescriptors) return E_INVALIDARG;
    auto dest = heap->GetCPUDescriptorHandleForHeapStart();
    dest.ptr += static_cast<SIZE_T>(slot) * d->GetDescriptorHandleIncrementSize(desc.Type);
    return buffer_view(d, buffer, kind, offset, bytes, dest);
}
ABI HRESULT doe_js_dx_cbv(ID3D12Device* d, ID3D12Resource* buffer, UINT bytes, uint64_t dest) {
    return buffer_view(d, buffer, 2, 0, bytes, {static_cast<SIZE_T>(dest)});
}
ABI void doe_js_dx_srv(ID3D12Device* d, ID3D12Resource* buffer, UINT words, uint64_t dest) {
    if (words <= UINT32_MAX / 4) buffer_view(d, buffer, 0, 0, words * 4, {static_cast<SIZE_T>(dest)});
}
ABI void doe_js_dx_uav(ID3D12Device* d, ID3D12Resource* buffer, UINT words, uint64_t dest) {
    if (words <= UINT32_MAX / 4) buffer_view(d, buffer, 1, 0, words * 4, {static_cast<SIZE_T>(dest)});
}
ABI void doe_js_dx_set_root(ID3D12GraphicsCommandList* l, ID3D12RootSignature* r) { l->SetComputeRootSignature(r); }
ABI void doe_js_dx_set_pso(ID3D12GraphicsCommandList* l, ID3D12PipelineState* p) { l->SetPipelineState(p); }
ABI void doe_js_dx_set_heap(ID3D12GraphicsCommandList* l, ID3D12DescriptorHeap* h) { l->SetDescriptorHeaps(1,&h); }
ABI void doe_js_dx_set_table(ID3D12GraphicsCommandList* l, uint64_t base) { l->SetComputeRootDescriptorTable(0,{base}); }
ABI void doe_js_dx_dispatch(ID3D12GraphicsCommandList* l, UINT x, UINT y, UINT z) { l->Dispatch(x,y,z); }
ABI void doe_js_dx_uav_barrier(ID3D12GraphicsCommandList* l, ID3D12Resource* resource) {
    D3D12_RESOURCE_BARRIER b = {};
    b.Type = D3D12_RESOURCE_BARRIER_TYPE_UAV;
    b.UAV.pResource = resource;
    l->ResourceBarrier(1, &b);
}
