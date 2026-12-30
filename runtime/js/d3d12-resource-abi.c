/* SPDX-License-Identifier: MIT */
/* Buffers, textures, descriptor heaps and descriptors. */
#include "d3d12-internal-abi.h"

enum {
    DOE_DESC_CONSTANTS = 1u,
    DOE_DESC_READ_BUFFER,
    DOE_DESC_WRITE_BUFFER,
    DOE_DESC_READ_TEXTURE,
    DOE_DESC_WRITE_TEXTURE,
    DOE_DESC_SAMPLER
};

static D3D12_RESOURCE_STATES doe_first_state(uint32_t heap)
{
    if (heap == D3D12_HEAP_TYPE_UPLOAD) return D3D12_RESOURCE_STATE_GENERIC_READ;
    if (heap == D3D12_HEAP_TYPE_READBACK) return D3D12_RESOURCE_STATE_COPY_DEST;
    return D3D12_RESOURCE_STATE_COMMON;
}

/* Finds `count` free pages, in a new block when no block has them. */
static HRESULT doe_take_pages(DoeD3D12 *dx, ID3D12Device *device,
    const D3D12_HEAP_PROPERTIES *properties, uint32_t count,
    DoeD3D12Block **found, uint32_t *first)
{
    const uint64_t run = (1ULL << count) - 1ULL;
    for (size_t i = dx->block_count; i-- > 0;) {
        DoeD3D12Block *block = dx->blocks[i];
        if (block->device != device || block->type != (uint32_t)properties->Type || !~block->used) continue;
        for (uint32_t page = 0; page + count <= DOE_BLOCK_PAGES; page++) {
            if (block->used & (run << page)) continue;
            *found = block;
            *first = page;
            return S_OK;
        }
    }
    if (dx->block_count == dx->block_cap) {
        const size_t next_cap = dx->block_cap ? dx->block_cap * 2u : 8u;
        DoeD3D12Block **grown = (DoeD3D12Block **)realloc(dx->blocks, next_cap * sizeof(*grown));
        if (!grown) return E_OUTOFMEMORY;
        dx->blocks = grown;
        dx->block_cap = next_cap;
    }
    DoeD3D12Block *block = (DoeD3D12Block *)calloc(1, sizeof(*block));
    if (!block) return E_OUTOFMEMORY;
    D3D12_HEAP_DESC desc = {0};
    desc.SizeInBytes = DOE_BLOCK_PAGES * DOE_PAGE_BYTES;
    desc.Properties = *properties;
    desc.Alignment = DOE_PAGE_BYTES;
    desc.Flags = D3D12_HEAP_FLAG_ALLOW_ONLY_BUFFERS;
    const HRESULT hr = ID3D12Device_CreateHeap(device, &desc, &IID_ID3D12Heap, (void **)&block->heap);
    if (FAILED(hr)) {
        free(block);
        return hr;
    }
    block->device = device;
    block->type = (uint32_t)properties->Type;
    dx->blocks[dx->block_count++] = block;
    *found = block;
    *first = 0;
    return S_OK;
}

static bool doe_in_range(const DoeD3D12Slot *slot, double offset, uint32_t count)
{
    return slot && slot->mapped && offset >= 0.0 && offset + (double)count <= (double)slot->size;
}

/* heap, index, buffer, offset (2), size. */
static void doe_constants_view(DoeD3D12Reader *r, ID3D12Device *device)
{
    const D3D12_CPU_DESCRIPTOR_HANDLE target = doe_read_descriptor(r, D3D12_DESCRIPTOR_HEAP_TYPE_CBV_SRV_UAV);
    ID3D12Resource *buffer = doe_read_resource(r);
    const uint64_t offset = doe_read_wide(r);
    const uint32_t size = doe_read_word(r);
    if (r->bad) return;
    D3D12_CONSTANT_BUFFER_VIEW_DESC view = {0};
    view.BufferLocation = ID3D12Resource_GetGPUVirtualAddress(buffer) + offset;
    view.SizeInBytes = size;
    ID3D12Device_CreateConstantBufferView(device, &view, target);
}

/* heap, index, buffer, offset (2), size, then the structure stride or 0 for a raw view. */
static void doe_buffer_view(DoeD3D12Reader *r, ID3D12Device *device, bool is_written)
{
    const D3D12_CPU_DESCRIPTOR_HANDLE target = doe_read_descriptor(r, D3D12_DESCRIPTOR_HEAP_TYPE_CBV_SRV_UAV);
    ID3D12Resource *buffer = doe_read_resource(r);
    const uint64_t offset = doe_read_wide(r);
    const uint32_t size = doe_read_word(r);
    const uint32_t stride = doe_read_word(r);
    const uint32_t unit = stride ? stride : 4u;
    if (r->bad) return;
    const DXGI_FORMAT format = stride ? DXGI_FORMAT_UNKNOWN : DXGI_FORMAT_R32_TYPELESS;
    if (is_written) {
        D3D12_UNORDERED_ACCESS_VIEW_DESC view = {0};
        view.Format = format;
        view.ViewDimension = D3D12_UAV_DIMENSION_BUFFER;
        view.Buffer.FirstElement = offset / unit;
        view.Buffer.NumElements = size / unit;
        view.Buffer.StructureByteStride = stride;
        view.Buffer.CounterOffsetInBytes = 0;
        view.Buffer.Flags = stride ? D3D12_BUFFER_UAV_FLAG_NONE : D3D12_BUFFER_UAV_FLAG_RAW;
        ID3D12Device_CreateUnorderedAccessView(device, buffer, NULL, &view, target);
    } else {
        D3D12_SHADER_RESOURCE_VIEW_DESC view = {0};
        view.Format = format;
        view.ViewDimension = D3D12_SRV_DIMENSION_BUFFER;
        view.Shader4ComponentMapping = D3D12_DEFAULT_SHADER_4_COMPONENT_MAPPING;
        view.Buffer.FirstElement = offset / unit;
        view.Buffer.NumElements = size / unit;
        view.Buffer.StructureByteStride = stride;
        view.Buffer.Flags = stride ? D3D12_BUFFER_SRV_FLAG_NONE : D3D12_BUFFER_SRV_FLAG_RAW;
        ID3D12Device_CreateShaderResourceView(device, buffer, &view, target);
    }
}

/* heap, index, texture, format, dimension, first mip, mips, first slice, slices, plane, component mapping. */
static void doe_read_texture(DoeD3D12Reader *r, ID3D12Device *device)
{
    const D3D12_CPU_DESCRIPTOR_HANDLE target = doe_read_descriptor(r, D3D12_DESCRIPTOR_HEAP_TYPE_CBV_SRV_UAV);
    ID3D12Resource *texture = doe_read_resource(r);
    D3D12_SHADER_RESOURCE_VIEW_DESC view = {0};
    view.Format = (DXGI_FORMAT)doe_read_word(r);
    view.ViewDimension = (D3D12_SRV_DIMENSION)doe_read_word(r);
    const UINT mip = doe_read_word(r);
    const UINT mips = doe_read_word(r);
    const UINT slice = doe_read_word(r);
    const UINT slices = doe_read_word(r);
    const UINT plane = doe_read_word(r);
    view.Shader4ComponentMapping = doe_read_word(r);
    if (r->bad) return;
    switch (view.ViewDimension) {
    case D3D12_SRV_DIMENSION_TEXTURE1D:
        view.Texture1D.MostDetailedMip = mip;
        view.Texture1D.MipLevels = mips;
        view.Texture1D.ResourceMinLODClamp = 0.0f;
        break;
    case D3D12_SRV_DIMENSION_TEXTURE2D:
        view.Texture2D.MostDetailedMip = mip;
        view.Texture2D.MipLevels = mips;
        view.Texture2D.PlaneSlice = plane;
        view.Texture2D.ResourceMinLODClamp = 0.0f;
        break;
    case D3D12_SRV_DIMENSION_TEXTURE2DARRAY:
        view.Texture2DArray.MostDetailedMip = mip;
        view.Texture2DArray.MipLevels = mips;
        view.Texture2DArray.FirstArraySlice = slice;
        view.Texture2DArray.ArraySize = slices;
        view.Texture2DArray.PlaneSlice = plane;
        view.Texture2DArray.ResourceMinLODClamp = 0.0f;
        break;
    case D3D12_SRV_DIMENSION_TEXTURE2DMS:
        break;
    case D3D12_SRV_DIMENSION_TEXTURE3D:
        view.Texture3D.MostDetailedMip = mip;
        view.Texture3D.MipLevels = mips;
        view.Texture3D.ResourceMinLODClamp = 0.0f;
        break;
    case D3D12_SRV_DIMENSION_TEXTURECUBE:
        view.TextureCube.MostDetailedMip = mip;
        view.TextureCube.MipLevels = mips;
        view.TextureCube.ResourceMinLODClamp = 0.0f;
        break;
    case D3D12_SRV_DIMENSION_TEXTURECUBEARRAY:
        view.TextureCubeArray.MostDetailedMip = mip;
        view.TextureCubeArray.MipLevels = mips;
        view.TextureCubeArray.First2DArrayFace = slice;
        view.TextureCubeArray.NumCubes = slices / 6u;
        view.TextureCubeArray.ResourceMinLODClamp = 0.0f;
        break;
    default:
        r->bad = true;
        return;
    }
    ID3D12Device_CreateShaderResourceView(device, texture, &view, target);
}

/* heap, index, texture, format, dimension, mip, first slice, slices. A 3D view always covers every depth slice. */
static void doe_write_texture(DoeD3D12Reader *r, ID3D12Device *device)
{
    const D3D12_CPU_DESCRIPTOR_HANDLE target = doe_read_descriptor(r, D3D12_DESCRIPTOR_HEAP_TYPE_CBV_SRV_UAV);
    ID3D12Resource *texture = doe_read_resource(r);
    D3D12_UNORDERED_ACCESS_VIEW_DESC view = {0};
    view.Format = (DXGI_FORMAT)doe_read_word(r);
    view.ViewDimension = (D3D12_UAV_DIMENSION)doe_read_word(r);
    const UINT mip = doe_read_word(r);
    const UINT slice = doe_read_word(r);
    const UINT slices = doe_read_word(r);
    if (r->bad) return;
    switch (view.ViewDimension) {
    case D3D12_UAV_DIMENSION_TEXTURE1D:
        view.Texture1D.MipSlice = mip;
        break;
    case D3D12_UAV_DIMENSION_TEXTURE2D:
        view.Texture2D.MipSlice = mip;
        view.Texture2D.PlaneSlice = 0;
        break;
    case D3D12_UAV_DIMENSION_TEXTURE2DARRAY:
        view.Texture2DArray.MipSlice = mip;
        view.Texture2DArray.FirstArraySlice = slice;
        view.Texture2DArray.ArraySize = slices;
        view.Texture2DArray.PlaneSlice = 0;
        break;
    case D3D12_UAV_DIMENSION_TEXTURE3D:
        view.Texture3D.MipSlice = mip;
        view.Texture3D.FirstWSlice = 0;
        view.Texture3D.WSize = (UINT)-1;
        break;
    default:
        r->bad = true;
        return;
    }
    ID3D12Device_CreateUnorderedAccessView(device, texture, NULL, &view, target);
}

/* heap, index, filter, address modes (3), anisotropy, comparison, lowest and highest mip as floats. */
static void doe_sampler_view(DoeD3D12Reader *r, ID3D12Device *device)
{
    const D3D12_CPU_DESCRIPTOR_HANDLE target = doe_read_descriptor(r, D3D12_DESCRIPTOR_HEAP_TYPE_SAMPLER);
    D3D12_SAMPLER_DESC desc = {0};
    desc.Filter = (D3D12_FILTER)doe_read_word(r);
    desc.AddressU = (D3D12_TEXTURE_ADDRESS_MODE)doe_read_word(r);
    desc.AddressV = (D3D12_TEXTURE_ADDRESS_MODE)doe_read_word(r);
    desc.AddressW = (D3D12_TEXTURE_ADDRESS_MODE)doe_read_word(r);
    desc.MaxAnisotropy = doe_read_word(r);
    desc.ComparisonFunc = (D3D12_COMPARISON_FUNC)doe_read_word(r);
    desc.MinLOD = doe_read_real(r);
    desc.MaxLOD = doe_read_real(r);
    if (!r->bad) ID3D12Device_CreateSampler(device, &desc, target);
}

void doe_d3d12_give_back(DoeD3D12 *dx, DoeD3D12Block *block, uint64_t pages)
{
    block->used &= ~pages;
    if (block->used) return;
    size_t self = 0;
    bool found_self = false;
    bool has_spare = false;
    for (size_t i = 0; i < dx->block_count; i++) {
        const DoeD3D12Block *other = dx->blocks[i];
        if (other == block) {
            self = i;
            found_self = true;
        } else if (!other->used && other->type == block->type && other->device == block->device) {
            has_spare = true;
        }
    }
    if (found_self && has_spare) {
        if (block->heap) ID3D12Heap_Release(block->heap);
        free(block);
        if (self + 1u < dx->block_count) {
            memmove(&dx->blocks[self], &dx->blocks[self + 1], (dx->block_count - self - 1u) * sizeof(dx->blocks[0]));
        }
        dx->block_count--;
    }
}

uint32_t doe_js_d3d12_buffer(DoeD3D12 *dx, uint32_t handle, double size, uint32_t heap, uint32_t flags)
{
    ID3D12Device *device = doe_d3d12_device_of(dx, handle);
    if (!device) return 0;
    D3D12_HEAP_PROPERTIES properties = {0};
    properties.Type = (D3D12_HEAP_TYPE)heap;
    if (heap == D3D12_HEAP_TYPE_CUSTOM) {
        /* Upload memory is often not cached by the processor, which then reads it back very slowly. */
        properties.CPUPageProperty = D3D12_CPU_PAGE_PROPERTY_WRITE_BACK;
        properties.MemoryPoolPreference = D3D12_MEMORY_POOL_L0;
    }
    D3D12_RESOURCE_DESC desc = {0};
    desc.Dimension = D3D12_RESOURCE_DIMENSION_BUFFER;
    desc.Width = (UINT64)size;
    desc.Height = 1;
    desc.DepthOrArraySize = 1;
    desc.MipLevels = 1;
    desc.SampleDesc.Count = 1;
    desc.Layout = D3D12_TEXTURE_LAYOUT_ROW_MAJOR;
    desc.Flags = (D3D12_RESOURCE_FLAGS)flags;
    ID3D12Resource *buffer = NULL;
    DoeD3D12Block *block = NULL;
    uint64_t pages = 0;
    HRESULT hr = E_FAIL;
    if (desc.Width <= DOE_SHARED_PAGES * DOE_PAGE_BYTES) {
        const uint32_t count = (uint32_t)((desc.Width + DOE_PAGE_BYTES - 1u) / DOE_PAGE_BYTES);
        uint32_t first = 0;
        hr = doe_take_pages(dx, device, &properties, count, &block, &first);
        if (SUCCEEDED(hr)) {
            hr = ID3D12Device_CreatePlacedResource(device, block->heap, first * DOE_PAGE_BYTES,
                &desc, doe_first_state(heap), NULL, &IID_ID3D12Resource, (void **)&buffer);
        }
        pages = ((1ULL << count) - 1ULL) << first;
    } else {
        hr = ID3D12Device_CreateCommittedResource(device, &properties, D3D12_HEAP_FLAG_NONE,
            &desc, doe_first_state(heap), NULL, &IID_ID3D12Resource, (void **)&buffer);
    }
    if (FAILED(hr)) {
        if (buffer) ID3D12Resource_Release(buffer);
        doe_d3d12_fail(dx, "buffer", hr);
        return 0;
    }
    const uint32_t result = doe_d3d12_save(dx, DOE_KIND_RESOURCE, (IUnknown *)buffer);
    DoeD3D12Slot *slot = result ? doe_d3d12_find(dx, result, DOE_KIND_RESOURCE) : NULL;
    if (!slot) return 0;
    void *mapped = NULL;
    if (heap != D3D12_HEAP_TYPE_DEFAULT) {
        hr = ID3D12Resource_Map(buffer, 0, NULL, &mapped);
        if (FAILED(hr)) {
            doe_js_d3d12_release(dx, result);
            doe_d3d12_fail(dx, "buffer", hr);
            return 0;
        }
    }
    slot->mapped = (uint8_t *)mapped;
    slot->size = desc.Width;
    slot->block = block;
    slot->pages = pages;
    if (block) block->used |= pages;
    return result;
}

int32_t doe_js_d3d12_write(DoeD3D12 *dx, uint32_t handle, double offset, const uint8_t *bytes, uint32_t count)
{
    const DoeD3D12Slot *slot = doe_d3d12_find(dx, handle, DOE_KIND_RESOURCE);
    if (!doe_in_range(slot, offset, count)) return doe_d3d12_fail(dx, "buffer write", E_INVALIDARG);
    memcpy(slot->mapped + (size_t)offset, bytes, count);
    return 0;
}

int32_t doe_js_d3d12_read(DoeD3D12 *dx, uint32_t handle, double offset, uint8_t *bytes, uint32_t count)
{
    const DoeD3D12Slot *slot = doe_d3d12_find(dx, handle, DOE_KIND_RESOURCE);
    if (!doe_in_range(slot, offset, count)) return doe_d3d12_fail(dx, "buffer read", E_INVALIDARG);
    memcpy(bytes, slot->mapped + (size_t)offset, count);
    return 0;
}

uint32_t doe_js_d3d12_texture(DoeD3D12 *dx, uint32_t handle, const uint32_t *words)
{
    ID3D12Device *device = doe_d3d12_device_of(dx, handle);
    if (!device) return 0;
    D3D12_HEAP_PROPERTIES properties = {0};
    properties.Type = D3D12_HEAP_TYPE_DEFAULT;
    D3D12_RESOURCE_DESC desc = {0};
    desc.Dimension = (D3D12_RESOURCE_DIMENSION)words[0];
    desc.Format = (DXGI_FORMAT)words[1];
    desc.Width = words[2];
    desc.Height = words[3];
    desc.DepthOrArraySize = (UINT16)words[4];
    desc.MipLevels = (UINT16)words[5];
    desc.SampleDesc.Count = words[6];
    desc.Flags = (D3D12_RESOURCE_FLAGS)words[7];
    /* A driver can remove the device instead of refusing a texture that does not fit. */
    if (dx->memory) {
        D3D12_RESOURCE_ALLOCATION_INFO info = {0};
        device->lpVtbl->GetResourceAllocationInfo(device, &info, 0, 1, &desc);
        if (info.SizeInBytes > dx->memory) {
            doe_d3d12_fail(dx, "texture", E_OUTOFMEMORY);
            return 0;
        }
    }
    ID3D12Resource *texture = NULL;
    const HRESULT hr = ID3D12Device_CreateCommittedResource(device, &properties, D3D12_HEAP_FLAG_NONE,
        &desc, (D3D12_RESOURCE_STATES)words[8], NULL, &IID_ID3D12Resource, (void **)&texture);
    if (FAILED(hr)) {
        doe_d3d12_fail(dx, "texture", hr);
        return 0;
    }
    return doe_d3d12_save(dx, DOE_KIND_RESOURCE, (IUnknown *)texture);
}

uint32_t doe_js_d3d12_heap(DoeD3D12 *dx, uint32_t handle, uint32_t type, uint32_t count, uint32_t is_visible)
{
    ID3D12Device *device = doe_d3d12_device_of(dx, handle);
    if (!device) return 0;
    D3D12_DESCRIPTOR_HEAP_DESC desc = {0};
    desc.Type = (D3D12_DESCRIPTOR_HEAP_TYPE)type;
    desc.NumDescriptors = count;
    desc.Flags = is_visible ? D3D12_DESCRIPTOR_HEAP_FLAG_SHADER_VISIBLE : D3D12_DESCRIPTOR_HEAP_FLAG_NONE;
    ID3D12DescriptorHeap *heap = NULL;
    const HRESULT hr = ID3D12Device_CreateDescriptorHeap(device, &desc, &IID_ID3D12DescriptorHeap, (void **)&heap);
    if (FAILED(hr)) {
        doe_d3d12_fail(dx, "descriptor heap", hr);
        return 0;
    }
    const uint32_t result = doe_d3d12_save(dx, DOE_KIND_DESCRIPTOR_HEAP, (IUnknown *)heap);
    DoeD3D12Slot *slot = result ? doe_d3d12_find(dx, result, DOE_KIND_DESCRIPTOR_HEAP) : NULL;
    if (slot) {
        slot->size = count;
        slot->type = type;
        slot->stride = ID3D12Device_GetDescriptorHandleIncrementSize(device, desc.Type);
    }
    return result;
}

bool doe_d3d12_describe(DoeD3D12 *dx, ID3D12Device *device, const uint32_t *words, uint32_t count)
{
    DoeD3D12Reader r = {dx, words, count, 0, false};
    while (r.at < count && !r.bad) {
        switch (doe_read_word(&r)) {
        case DOE_DESC_CONSTANTS: doe_constants_view(&r, device); break;
        case DOE_DESC_READ_BUFFER: doe_buffer_view(&r, device, false); break;
        case DOE_DESC_WRITE_BUFFER: doe_buffer_view(&r, device, true); break;
        case DOE_DESC_READ_TEXTURE: doe_read_texture(&r, device); break;
        case DOE_DESC_WRITE_TEXTURE: doe_write_texture(&r, device); break;
        case DOE_DESC_SAMPLER: doe_sampler_view(&r, device); break;
        default: r.bad = true; break;
        }
    }
    return !r.bad;
}

int32_t doe_js_d3d12_describe(DoeD3D12 *dx, uint32_t handle, const uint32_t *words, uint32_t count)
{
    ID3D12Device *device = doe_d3d12_device_of(dx, handle);
    if (!device) return -1;
    return doe_d3d12_describe(dx, device, words, count) ? 0 : doe_d3d12_fail(dx, "descriptor record", E_INVALIDARG);
}

uint32_t doe_js_d3d12_query_heap(DoeD3D12 *dx, uint32_t handle, uint32_t type, uint32_t count)
{
    ID3D12Device *device = doe_d3d12_device_of(dx, handle);
    if (!device) return 0;
    D3D12_QUERY_HEAP_DESC desc = {0};
    desc.Type = (D3D12_QUERY_HEAP_TYPE)type;
    desc.Count = count;
    ID3D12QueryHeap *heap = NULL;
    const HRESULT hr = ID3D12Device_CreateQueryHeap(device, &desc, &IID_ID3D12QueryHeap, (void **)&heap);
    if (FAILED(hr)) {
        doe_d3d12_fail(dx, "query heap", hr);
        return 0;
    }
    return doe_d3d12_save(dx, DOE_KIND_QUERY_HEAP, (IUnknown *)heap);
}
