// Buffers, textures, descriptor heaps and descriptors.
#include "d3d12-internal-abi.h"

namespace {
using namespace doe;

D3D12_RESOURCE_STATES first_state(uint32_t heap) {
    return heap == D3D12_HEAP_TYPE_UPLOAD ? D3D12_RESOURCE_STATE_GENERIC_READ
         : heap == D3D12_HEAP_TYPE_READBACK ? D3D12_RESOURCE_STATE_COPY_DEST : D3D12_RESOURCE_STATE_COMMON;
}

/** Finds `count` free pages, in a new block when no block has them. */
HRESULT take_pages(DoeD3D12 *dx, ID3D12Device *device, const D3D12_HEAP_PROPERTIES &properties, uint32_t count, Block **found, uint32_t *first) {
    const uint64_t run = (uint64_t{1} << count) - 1;
    for (size_t i = dx->blocks.size(); i-- > 0;) {
        Block *block = dx->blocks[i].get();
        if (block->device != device || block->type != static_cast<uint32_t>(properties.Type) || !~block->used) continue;
        for (uint32_t page = 0; page + count <= BlockPages; page++) {
            if (block->used & run << page) continue;
            *found = block;
            *first = page;
            return S_OK;
        }
    }
    auto block = std::make_unique<Block>();
    const D3D12_HEAP_DESC desc = {BlockPages * PageBytes, properties, PageBytes, D3D12_HEAP_FLAG_ALLOW_ONLY_BUFFERS};
    const HRESULT hr = device->CreateHeap(&desc, IID_PPV_ARGS(&block->heap));
    if (FAILED(hr)) return hr;
    block->device = device;
    block->type = properties.Type;
    *found = block.get();
    *first = 0;
    dx->blocks.push_back(std::move(block));
    return S_OK;
}

bool in_range(const Slot *slot, double offset, uint32_t count) {
    return slot && slot->mapped && offset >= 0 && offset + count <= static_cast<double>(slot->size);
}

enum : uint32_t { CONSTANTS = 1, READ_BUFFER, WRITE_BUFFER, READ_TEXTURE, WRITE_TEXTURE, SAMPLER };

// heap, index, buffer, offset (2), size.
void constants_view(Reader &r, ID3D12Device *device) {
    const auto target = r.descriptor(D3D12_DESCRIPTOR_HEAP_TYPE_CBV_SRV_UAV);
    ID3D12Resource *buffer = r.resource();
    const uint64_t offset = r.wide();
    const uint32_t size = r.word();
    if (r.bad) return;
    const D3D12_CONSTANT_BUFFER_VIEW_DESC view = {buffer->GetGPUVirtualAddress() + offset, size};
    device->CreateConstantBufferView(&view, target);
}

// heap, index, buffer, offset (2), size, then the structure stride or 0 for a raw view.
void buffer_view(Reader &r, ID3D12Device *device, bool is_written) {
    const auto target = r.descriptor(D3D12_DESCRIPTOR_HEAP_TYPE_CBV_SRV_UAV);
    ID3D12Resource *buffer = r.resource();
    const uint64_t offset = r.wide();
    const uint32_t size = r.word(), stride = r.word(), unit = stride ? stride : 4;
    if (r.bad) return;
    const DXGI_FORMAT format = stride ? DXGI_FORMAT_UNKNOWN : DXGI_FORMAT_R32_TYPELESS;
    if (is_written) {
        D3D12_UNORDERED_ACCESS_VIEW_DESC view = {};
        view.Format = format;
        view.ViewDimension = D3D12_UAV_DIMENSION_BUFFER;
        view.Buffer = {offset / unit, size / unit, stride, 0, stride ? D3D12_BUFFER_UAV_FLAG_NONE : D3D12_BUFFER_UAV_FLAG_RAW};
        device->CreateUnorderedAccessView(buffer, nullptr, &view, target);
    } else {
        D3D12_SHADER_RESOURCE_VIEW_DESC view = {};
        view.Format = format;
        view.ViewDimension = D3D12_SRV_DIMENSION_BUFFER;
        view.Shader4ComponentMapping = D3D12_DEFAULT_SHADER_4_COMPONENT_MAPPING;
        view.Buffer = {offset / unit, size / unit, stride, stride ? D3D12_BUFFER_SRV_FLAG_NONE : D3D12_BUFFER_SRV_FLAG_RAW};
        device->CreateShaderResourceView(buffer, &view, target);
    }
}

// heap, index, texture, format, dimension, first mip, mips, first slice, slices, plane, component mapping.
void read_texture(Reader &r, ID3D12Device *device) {
    const auto target = r.descriptor(D3D12_DESCRIPTOR_HEAP_TYPE_CBV_SRV_UAV);
    ID3D12Resource *texture = r.resource();
    D3D12_SHADER_RESOURCE_VIEW_DESC view = {};
    view.Format = static_cast<DXGI_FORMAT>(r.word());
    view.ViewDimension = static_cast<D3D12_SRV_DIMENSION>(r.word());
    const UINT mip = r.word(), mips = r.word(), slice = r.word(), slices = r.word(), plane = r.word();
    view.Shader4ComponentMapping = r.word();
    if (r.bad) return;
    switch (view.ViewDimension) {
    case D3D12_SRV_DIMENSION_TEXTURE1D: view.Texture1D = {mip, mips, 0}; break;
    case D3D12_SRV_DIMENSION_TEXTURE2D: view.Texture2D = {mip, mips, plane, 0}; break;
    case D3D12_SRV_DIMENSION_TEXTURE2DARRAY: view.Texture2DArray = {mip, mips, slice, slices, plane, 0}; break;
    case D3D12_SRV_DIMENSION_TEXTURE2DMS: break;
    case D3D12_SRV_DIMENSION_TEXTURE3D: view.Texture3D = {mip, mips, 0}; break;
    case D3D12_SRV_DIMENSION_TEXTURECUBE: view.TextureCube = {mip, mips, 0}; break;
    case D3D12_SRV_DIMENSION_TEXTURECUBEARRAY: view.TextureCubeArray = {mip, mips, slice, slices / 6, 0}; break;
    default: r.bad = true; return;
    }
    device->CreateShaderResourceView(texture, &view, target);
}

// heap, index, texture, format, dimension, mip, first slice, slices. A 3D view always covers every depth slice.
void write_texture(Reader &r, ID3D12Device *device) {
    const auto target = r.descriptor(D3D12_DESCRIPTOR_HEAP_TYPE_CBV_SRV_UAV);
    ID3D12Resource *texture = r.resource();
    D3D12_UNORDERED_ACCESS_VIEW_DESC view = {};
    view.Format = static_cast<DXGI_FORMAT>(r.word());
    view.ViewDimension = static_cast<D3D12_UAV_DIMENSION>(r.word());
    const UINT mip = r.word(), slice = r.word(), slices = r.word();
    if (r.bad) return;
    switch (view.ViewDimension) {
    case D3D12_UAV_DIMENSION_TEXTURE1D: view.Texture1D = {mip}; break;
    case D3D12_UAV_DIMENSION_TEXTURE2D: view.Texture2D = {mip, 0}; break;
    case D3D12_UAV_DIMENSION_TEXTURE2DARRAY: view.Texture2DArray = {mip, slice, slices, 0}; break;
    case D3D12_UAV_DIMENSION_TEXTURE3D: view.Texture3D = {mip, 0, static_cast<UINT>(-1)}; break;
    default: r.bad = true; return;
    }
    device->CreateUnorderedAccessView(texture, nullptr, &view, target);
}

// heap, index, filter, address modes (3), anisotropy, comparison, lowest and highest mip as floats.
void sampler(Reader &r, ID3D12Device *device) {
    const auto target = r.descriptor(D3D12_DESCRIPTOR_HEAP_TYPE_SAMPLER);
    D3D12_SAMPLER_DESC desc = {};
    desc.Filter = static_cast<D3D12_FILTER>(r.word());
    desc.AddressU = static_cast<D3D12_TEXTURE_ADDRESS_MODE>(r.word());
    desc.AddressV = static_cast<D3D12_TEXTURE_ADDRESS_MODE>(r.word());
    desc.AddressW = static_cast<D3D12_TEXTURE_ADDRESS_MODE>(r.word());
    desc.MaxAnisotropy = r.word();
    desc.ComparisonFunc = static_cast<D3D12_COMPARISON_FUNC>(r.word());
    desc.MinLOD = r.real();
    desc.MaxLOD = r.real();
    if (!r.bad) device->CreateSampler(&desc, target);
}
} // namespace

void doe::give_back(DoeD3D12 *dx, Block *block, uint64_t pages) {
    block->used &= ~pages;
    if (block->used) return;
    size_t self = 0;
    bool has_spare = false;
    for (size_t i = 0; i < dx->blocks.size(); i++) {
        const Block &other = *dx->blocks[i];
        if (&other == block) self = i;
        else if (!other.used && other.type == block->type && other.device == block->device) has_spare = true;
    }
    if (has_spare) dx->blocks.erase(dx->blocks.begin() + self);
}

uint32_t doe_js_d3d12_buffer(DoeD3D12 *dx, uint32_t handle, double size, uint32_t heap, uint32_t flags) {
    ID3D12Device *device = device_of(dx, handle);
    if (!device) return 0;
    D3D12_HEAP_PROPERTIES properties = {};
    properties.Type = static_cast<D3D12_HEAP_TYPE>(heap);
    D3D12_RESOURCE_DESC desc = {};
    desc.Dimension = D3D12_RESOURCE_DIMENSION_BUFFER;
    desc.Width = static_cast<UINT64>(size);
    desc.Height = desc.DepthOrArraySize = desc.MipLevels = 1;
    desc.SampleDesc.Count = 1;
    desc.Layout = D3D12_TEXTURE_LAYOUT_ROW_MAJOR;
    desc.Flags = static_cast<D3D12_RESOURCE_FLAGS>(flags);
    ComPtr<ID3D12Resource> buffer;
    Block *block = nullptr;
    uint64_t pages = 0;
    HRESULT hr;
    if (desc.Width <= SharedPages * PageBytes) {
        const auto count = static_cast<uint32_t>((desc.Width + PageBytes - 1) / PageBytes);
        uint32_t first = 0;
        hr = take_pages(dx, device, properties, count, &block, &first);
        if (SUCCEEDED(hr)) hr = device->CreatePlacedResource(block->heap.Get(), first * PageBytes, &desc, first_state(heap), nullptr, IID_PPV_ARGS(&buffer));
        pages = ((uint64_t{1} << count) - 1) << first;
    } else hr = device->CreateCommittedResource(&properties, D3D12_HEAP_FLAG_NONE, &desc, first_state(heap), nullptr, IID_PPV_ARGS(&buffer));
    void *mapped = nullptr;
    if (SUCCEEDED(hr) && heap != D3D12_HEAP_TYPE_DEFAULT) hr = buffer->Map(0, nullptr, &mapped);
    if (FAILED(hr)) { fail(dx, "buffer", hr); return 0; }
    const uint32_t result = save(dx, Kind::Resource, buffer.Detach());
    if (Slot *slot = find(dx, result, Kind::Resource)) {
        slot->mapped = static_cast<uint8_t *>(mapped);
        slot->size = desc.Width;
        slot->block = block;
        slot->pages = pages;
        if (block) block->used |= pages;
    }
    return result;
}

int32_t doe_js_d3d12_write(DoeD3D12 *dx, uint32_t handle, double offset, const uint8_t *bytes, uint32_t count) {
    const Slot *slot = find(dx, handle, Kind::Resource);
    if (!in_range(slot, offset, count)) return fail(dx, "buffer write", E_INVALIDARG);
    memcpy(slot->mapped + static_cast<size_t>(offset), bytes, count);
    return 0;
}

int32_t doe_js_d3d12_read(DoeD3D12 *dx, uint32_t handle, double offset, uint8_t *bytes, uint32_t count) {
    const Slot *slot = find(dx, handle, Kind::Resource);
    if (!in_range(slot, offset, count)) return fail(dx, "buffer read", E_INVALIDARG);
    memcpy(bytes, slot->mapped + static_cast<size_t>(offset), count);
    return 0;
}

uint32_t doe_js_d3d12_texture(DoeD3D12 *dx, uint32_t handle, const uint32_t *words) {
    ID3D12Device *device = device_of(dx, handle);
    if (!device) return 0;
    D3D12_HEAP_PROPERTIES properties = {};
    properties.Type = D3D12_HEAP_TYPE_DEFAULT;
    D3D12_RESOURCE_DESC desc = {};
    desc.Dimension = static_cast<D3D12_RESOURCE_DIMENSION>(words[0]);
    desc.Format = static_cast<DXGI_FORMAT>(words[1]);
    desc.Width = words[2];
    desc.Height = words[3];
    desc.DepthOrArraySize = static_cast<UINT16>(words[4]);
    desc.MipLevels = static_cast<UINT16>(words[5]);
    desc.SampleDesc.Count = words[6];
    desc.Flags = static_cast<D3D12_RESOURCE_FLAGS>(words[7]);
    // A driver can remove the device instead of refusing a texture that does not fit.
    if (dx->memory && device->GetResourceAllocationInfo(0, 1, &desc).SizeInBytes > dx->memory) {
        fail(dx, "texture", E_OUTOFMEMORY);
        return 0;
    }
    ComPtr<ID3D12Resource> texture;
    const HRESULT hr = device->CreateCommittedResource(&properties, D3D12_HEAP_FLAG_NONE, &desc,
                                                       static_cast<D3D12_RESOURCE_STATES>(words[8]), nullptr, IID_PPV_ARGS(&texture));
    if (FAILED(hr)) { fail(dx, "texture", hr); return 0; }
    return save(dx, Kind::Resource, texture.Detach());
}

uint32_t doe_js_d3d12_heap(DoeD3D12 *dx, uint32_t handle, uint32_t type, uint32_t count, uint32_t is_visible) {
    ID3D12Device *device = device_of(dx, handle);
    if (!device) return 0;
    const D3D12_DESCRIPTOR_HEAP_DESC desc = {static_cast<D3D12_DESCRIPTOR_HEAP_TYPE>(type), count,
                                             is_visible ? D3D12_DESCRIPTOR_HEAP_FLAG_SHADER_VISIBLE : D3D12_DESCRIPTOR_HEAP_FLAG_NONE, 0};
    ComPtr<ID3D12DescriptorHeap> heap;
    const HRESULT hr = device->CreateDescriptorHeap(&desc, IID_PPV_ARGS(&heap));
    if (FAILED(hr)) { fail(dx, "descriptor heap", hr); return 0; }
    const uint32_t result = save(dx, Kind::DescriptorHeap, heap.Detach());
    if (Slot *slot = find(dx, result, Kind::DescriptorHeap)) {
        slot->size = count;
        slot->type = type;
        slot->stride = device->GetDescriptorHandleIncrementSize(desc.Type);
    }
    return result;
}

bool doe::describe(DoeD3D12 *dx, ID3D12Device *device, const uint32_t *words, uint32_t count) {
    Reader r{dx, words, count};
    while (r.at < count && !r.bad) {
        switch (r.word()) {
        case CONSTANTS: constants_view(r, device); break;
        case READ_BUFFER: buffer_view(r, device, false); break;
        case WRITE_BUFFER: buffer_view(r, device, true); break;
        case READ_TEXTURE: read_texture(r, device); break;
        case WRITE_TEXTURE: write_texture(r, device); break;
        case SAMPLER: sampler(r, device); break;
        default: r.bad = true;
        }
    }
    return !r.bad;
}

int32_t doe_js_d3d12_describe(DoeD3D12 *dx, uint32_t handle, const uint32_t *words, uint32_t count) {
    ID3D12Device *device = device_of(dx, handle);
    if (!device) return -1;
    return describe(dx, device, words, count) ? 0 : fail(dx, "descriptor record", E_INVALIDARG);
}

uint32_t doe_js_d3d12_query_heap(DoeD3D12 *dx, uint32_t handle, uint32_t type, uint32_t count) {
    ID3D12Device *device = device_of(dx, handle);
    if (!device) return 0;
    const D3D12_QUERY_HEAP_DESC desc = {static_cast<D3D12_QUERY_HEAP_TYPE>(type), count, 0};
    ComPtr<ID3D12QueryHeap> heap;
    const HRESULT hr = device->CreateQueryHeap(&desc, IID_PPV_ARGS(&heap));
    if (FAILED(hr)) { fail(dx, "query heap", hr); return 0; }
    return save(dx, Kind::QueryHeap, heap.Detach());
}
