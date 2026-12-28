/* SPDX-License-Identifier: MIT */
/* Replays a command stream from d3d12-stream.js into one command list. Each record is one native call. */
#include "d3d12-internal-abi.h"

/* Keep in the order of OPCODES in d3d12-stream.js. */
enum {
    OP_BARRIERS = 1u, OP_HEAPS, OP_COPY_DESCRIPTORS, OP_DESCRIBE,
    OP_COMPUTE_ROOT, OP_RENDER_ROOT, OP_PIPELINE, OP_COMPUTE_TABLE, OP_RENDER_TABLE, OP_COMPUTE_CONSTANTS, OP_RENDER_CONSTANTS,
    OP_DISPATCH, OP_INDIRECT,
    OP_COLOR_VIEW, OP_DEPTH_VIEW, OP_TARGETS, OP_CLEAR_COLOR, OP_CLEAR_DEPTH, OP_RESOLVE,
    OP_VIEWPORT, OP_SCISSOR, OP_BLEND_FACTOR, OP_STENCIL_REFERENCE, OP_TOPOLOGY, OP_VERTEX_BUFFER, OP_INDEX_BUFFER,
    OP_DRAW, OP_DRAW_INDEXED,
    OP_COPY_BUFFER, OP_COPY_TEXTURE, OP_BUFFER_TO_TEXTURE, OP_TEXTURE_TO_BUFFER,
    OP_BEGIN_QUERY, OP_END_QUERY, OP_RESOLVE_QUERIES
};

typedef struct DoeReplay {
    DoeD3D12Reader r;
    ID3D12GraphicsCommandList *list;
    D3D12_RESOURCE_BARRIER *barriers;
    size_t barrier_cap;
} DoeReplay;

static D3D12_CPU_DESCRIPTOR_HANDLE doe_replay_target(DoeReplay *s, uint32_t index)
{
    D3D12_CPU_DESCRIPTOR_HANDLE address = {0};
    s->r.dx->targets->lpVtbl->GetCPUDescriptorHandleForHeapStart(s->r.dx->targets, &address);
    if (index >= DOE_COLOR_SLOTS) s->r.bad = true;
    else address.ptr += (SIZE_T)index * s->r.dx->target_stride;
    return address;
}

static D3D12_CPU_DESCRIPTOR_HANDLE doe_replay_depth(DoeReplay *s)
{
    D3D12_CPU_DESCRIPTOR_HANDLE address = {0};
    s->r.dx->depth_target->lpVtbl->GetCPUDescriptorHandleForHeapStart(s->r.dx->depth_target, &address);
    return address;
}

static D3D12_TEXTURE_COPY_LOCATION doe_replay_subresource(DoeReplay *s)
{
    D3D12_TEXTURE_COPY_LOCATION place = {0};
    place.pResource = doe_read_resource(&s->r);
    place.Type = D3D12_TEXTURE_COPY_TYPE_SUBRESOURCE_INDEX;
    place.SubresourceIndex = doe_read_word(&s->r);
    return place;
}

/* buffer, offset (2), format, width, height, row pitch. */
static D3D12_TEXTURE_COPY_LOCATION doe_replay_footprint(DoeReplay *s)
{
    D3D12_TEXTURE_COPY_LOCATION place = {0};
    place.pResource = doe_read_resource(&s->r);
    place.Type = D3D12_TEXTURE_COPY_TYPE_PLACED_FOOTPRINT;
    place.PlacedFootprint.Offset = doe_read_wide(&s->r);
    place.PlacedFootprint.Footprint.Format = (DXGI_FORMAT)doe_read_word(&s->r);
    place.PlacedFootprint.Footprint.Width = doe_read_word(&s->r);
    place.PlacedFootprint.Footprint.Height = doe_read_word(&s->r);
    place.PlacedFootprint.Footprint.Depth = 1;
    place.PlacedFootprint.Footprint.RowPitch = doe_read_word(&s->r);
    return place;
}

static void doe_replay_copy(DoeReplay *s,
    const D3D12_TEXTURE_COPY_LOCATION *to,
    const D3D12_TEXTURE_COPY_LOCATION *from)
{
    const UINT x = doe_read_word(&s->r);
    const UINT y = doe_read_word(&s->r);
    const UINT z = doe_read_word(&s->r);
    const bool is_whole = doe_read_word(&s->r) != 0; /* depth, stencil and multisampled copies take no box */
    D3D12_BOX box = {0};
    box.left = doe_read_word(&s->r);
    box.top = doe_read_word(&s->r);
    box.front = doe_read_word(&s->r);
    box.right = box.left + doe_read_word(&s->r);
    box.bottom = box.top + doe_read_word(&s->r);
    box.back = box.front + doe_read_word(&s->r);
    if (!s->r.bad) {
        ID3D12GraphicsCommandList_CopyTextureRegion(s->list, to, x, y, z, from, is_whole ? NULL : &box);
    }
}

/* count, then per barrier: resource, subresource, before, after. Equal unordered-access states order two writes. */
static void doe_record_barriers(DoeReplay *s)
{
    const uint32_t count = doe_read_word(&s->r);
    if (s->r.bad || !count) return;
    if (count > (s->r.count - s->r.at) / 4u) {
        s->r.bad = true;
        return;
    }
    if (count > s->barrier_cap) {
        D3D12_RESOURCE_BARRIER *grown = (D3D12_RESOURCE_BARRIER *)realloc(
            s->barriers, (size_t)count * sizeof(*grown));
        if (!grown) {
            s->r.bad = true;
            return;
        }
        s->barriers = grown;
        s->barrier_cap = count;
    }
    uint32_t written = 0;
    for (uint32_t i = 0; i < count && !s->r.bad; i++) {
        D3D12_RESOURCE_BARRIER barrier = {0};
        ID3D12Resource *resource = doe_read_resource(&s->r);
        const uint32_t index = doe_read_word(&s->r);
        const D3D12_RESOURCE_STATES before = (D3D12_RESOURCE_STATES)doe_read_word(&s->r);
        const D3D12_RESOURCE_STATES after = (D3D12_RESOURCE_STATES)doe_read_word(&s->r);
        if (before == after) {
            barrier.Type = D3D12_RESOURCE_BARRIER_TYPE_UAV;
            barrier.UAV.pResource = resource;
        } else {
            barrier.Type = D3D12_RESOURCE_BARRIER_TYPE_TRANSITION;
            barrier.Transition.pResource = resource;
            barrier.Transition.Subresource = index;
            barrier.Transition.StateBefore = before;
            barrier.Transition.StateAfter = after;
        }
        s->barriers[written++] = barrier;
    }
    if (!s->r.bad && written) {
        ID3D12GraphicsCommandList_ResourceBarrier(s->list, written, s->barriers);
    }
}

/* slot, texture, format, dimension, mip, first slice, slices. A slice of a 3D texture is a depth slice. */
static void doe_record_color_view(DoeReplay *s)
{
    const D3D12_CPU_DESCRIPTOR_HANDLE target = doe_replay_target(s, doe_read_word(&s->r));
    ID3D12Resource *texture = (ID3D12Resource *)doe_read_optional(&s->r, DOE_KIND_RESOURCE);
    D3D12_RENDER_TARGET_VIEW_DESC view = {0};
    view.Format = (DXGI_FORMAT)doe_read_word(&s->r);
    view.ViewDimension = (D3D12_RTV_DIMENSION)doe_read_word(&s->r);
    const UINT mip = doe_read_word(&s->r);
    const UINT slice = doe_read_word(&s->r);
    const UINT slices = doe_read_word(&s->r);
    if (s->r.bad) return;
    switch (view.ViewDimension) {
    case D3D12_RTV_DIMENSION_TEXTURE2D:
        view.Texture2D.MipSlice = mip;
        view.Texture2D.PlaneSlice = 0;
        break;
    case D3D12_RTV_DIMENSION_TEXTURE2DARRAY:
        view.Texture2DArray.MipSlice = mip;
        view.Texture2DArray.FirstArraySlice = slice;
        view.Texture2DArray.ArraySize = slices;
        view.Texture2DArray.PlaneSlice = 0;
        break;
    case D3D12_RTV_DIMENSION_TEXTURE2DMS:
        break;
    case D3D12_RTV_DIMENSION_TEXTURE3D:
        view.Texture3D.MipSlice = mip;
        view.Texture3D.FirstWSlice = slice;
        view.Texture3D.WSize = slices;
        break;
    default:
        s->r.bad = true;
        return;
    }
    ID3D12Device_CreateRenderTargetView(s->r.dx->device, texture, &view, target);
}

/* texture, format, dimension, mip, first slice, slices, read-only flags. */
static void doe_record_depth_view(DoeReplay *s)
{
    ID3D12Resource *texture = doe_read_resource(&s->r);
    D3D12_DEPTH_STENCIL_VIEW_DESC view = {0};
    view.Format = (DXGI_FORMAT)doe_read_word(&s->r);
    view.ViewDimension = (D3D12_DSV_DIMENSION)doe_read_word(&s->r);
    const UINT mip = doe_read_word(&s->r);
    const UINT slice = doe_read_word(&s->r);
    const UINT slices = doe_read_word(&s->r);
    view.Flags = (D3D12_DSV_FLAGS)doe_read_word(&s->r);
    if (s->r.bad) return;
    switch (view.ViewDimension) {
    case D3D12_DSV_DIMENSION_TEXTURE2D:
        view.Texture2D.MipSlice = mip;
        break;
    case D3D12_DSV_DIMENSION_TEXTURE2DARRAY:
        view.Texture2DArray.MipSlice = mip;
        view.Texture2DArray.FirstArraySlice = slice;
        view.Texture2DArray.ArraySize = slices;
        break;
    case D3D12_DSV_DIMENSION_TEXTURE2DMS:
        break;
    default:
        s->r.bad = true;
        return;
    }
    ID3D12Device_CreateDepthStencilView(s->r.dx->device, texture, &view, doe_replay_depth(s));
}

static void doe_record_table(DoeReplay *s, bool is_render)
{
    const UINT parameter = doe_read_word(&s->r);
    const DoeD3D12Slot *heap = doe_read_slot(&s->r, DOE_KIND_DESCRIPTOR_HEAP);
    const uint32_t index = doe_read_word(&s->r);
    if (s->r.bad || index >= heap->size) {
        s->r.bad = true;
        return;
    }
    ID3D12DescriptorHeap *native = (ID3D12DescriptorHeap *)heap->object;
    D3D12_GPU_DESCRIPTOR_HANDLE address = {0};
    native->lpVtbl->GetGPUDescriptorHandleForHeapStart(native, &address);
    address.ptr += (UINT64)index * heap->stride;
    if (is_render) ID3D12GraphicsCommandList_SetGraphicsRootDescriptorTable(s->list, parameter, address);
    else ID3D12GraphicsCommandList_SetComputeRootDescriptorTable(s->list, parameter, address);
}

/* parameter, first, count, values. */
static void doe_record_constants(DoeReplay *s, bool is_render)
{
    const UINT parameter = doe_read_word(&s->r);
    const UINT first = doe_read_word(&s->r);
    const UINT count = doe_read_word(&s->r);
    if (s->r.bad || count > s->r.count - s->r.at) {
        s->r.bad = true;
        return;
    }
    if (is_render) {
        ID3D12GraphicsCommandList_SetGraphicsRoot32BitConstants(s->list, parameter, count, s->r.words + s->r.at, first);
    } else {
        ID3D12GraphicsCommandList_SetComputeRoot32BitConstants(s->list, parameter, count, s->r.words + s->r.at, first);
    }
    s->r.at += count;
}

static void doe_state_record(DoeReplay *s, uint32_t op)
{
    switch (op) {
    case OP_BARRIERS: doe_record_barriers(s); break;
    case OP_HEAPS: {
        ID3D12DescriptorHeap *heaps[2] = {NULL, NULL};
        UINT count = 0;
        for (int i = 0; i < 2; i++) {
            ID3D12DescriptorHeap *heap = (ID3D12DescriptorHeap *)doe_read_optional(&s->r, DOE_KIND_DESCRIPTOR_HEAP);
            if (heap) heaps[count++] = heap;
        }
        if (!s->r.bad) ID3D12GraphicsCommandList_SetDescriptorHeaps(s->list, count, heaps);
        break;
    }
    case OP_COPY_DESCRIPTORS: { /* type, target heap and index, source heap and index, count */
        const uint32_t type = doe_read_word(&s->r);
        const D3D12_CPU_DESCRIPTOR_HANDLE target = doe_read_descriptor(&s->r, type);
        const D3D12_CPU_DESCRIPTOR_HANDLE source = doe_read_descriptor(&s->r, type);
        const UINT count = doe_read_word(&s->r);
        if (!s->r.bad) {
            ID3D12Device_CopyDescriptorsSimple(s->r.dx->device, count, target, source,
                (D3D12_DESCRIPTOR_HEAP_TYPE)type);
        }
        break;
    }
    case OP_DESCRIBE: { /* count, then records of describe() */
        const uint32_t count = doe_read_word(&s->r);
        if (s->r.bad || count > s->r.count - s->r.at ||
            !doe_d3d12_describe(s->r.dx, s->r.dx->device, s->r.words + s->r.at, count)) {
            s->r.bad = true;
        } else {
            s->r.at += count;
        }
        break;
    }
    case OP_COMPUTE_ROOT: {
        ID3D12RootSignature *root = (ID3D12RootSignature *)doe_read_object(&s->r, DOE_KIND_ROOT_SIGNATURE);
        if (root) ID3D12GraphicsCommandList_SetComputeRootSignature(s->list, root);
        break;
    }
    case OP_RENDER_ROOT: {
        ID3D12RootSignature *root = (ID3D12RootSignature *)doe_read_object(&s->r, DOE_KIND_ROOT_SIGNATURE);
        if (root) ID3D12GraphicsCommandList_SetGraphicsRootSignature(s->list, root);
        break;
    }
    case OP_PIPELINE: {
        ID3D12PipelineState *pipeline = (ID3D12PipelineState *)doe_read_object(&s->r, DOE_KIND_PIPELINE);
        if (pipeline) ID3D12GraphicsCommandList_SetPipelineState(s->list, pipeline);
        break;
    }
    case OP_COMPUTE_TABLE: doe_record_table(s, false); break;
    case OP_RENDER_TABLE: doe_record_table(s, true); break;
    case OP_COMPUTE_CONSTANTS: doe_record_constants(s, false); break;
    default: doe_record_constants(s, true); break;
    }
}

static void doe_render_record(DoeReplay *s, uint32_t op)
{
    ID3D12GraphicsCommandList *list = s->list;
    switch (op) {
    case OP_COLOR_VIEW: doe_record_color_view(s); break;
    case OP_DEPTH_VIEW: doe_record_depth_view(s); break;
    case OP_TARGETS: { /* colors, has depth */
        const UINT count = doe_read_word(&s->r);
        const bool has_depth = doe_read_word(&s->r) != 0;
        const D3D12_CPU_DESCRIPTOR_HANDLE colors = doe_replay_target(s, 0);
        const D3D12_CPU_DESCRIPTOR_HANDLE depth = doe_replay_depth(s);
        if (count > DOE_COLOR_SLOTS) s->r.bad = true;
        if (!s->r.bad) {
            ID3D12GraphicsCommandList_OMSetRenderTargets(list, count, count ? &colors : NULL,
                TRUE, has_depth ? &depth : NULL);
        }
        break;
    }
    case OP_CLEAR_COLOR: {
        const D3D12_CPU_DESCRIPTOR_HANDLE target = doe_replay_target(s, doe_read_word(&s->r));
        float color[4];
        color[0] = doe_read_real(&s->r);
        color[1] = doe_read_real(&s->r);
        color[2] = doe_read_real(&s->r);
        color[3] = doe_read_real(&s->r);
        if (!s->r.bad) ID3D12GraphicsCommandList_ClearRenderTargetView(list, target, color, 0, NULL);
        break;
    }
    case OP_CLEAR_DEPTH: { /* flags, depth, stencil */
        const D3D12_CLEAR_FLAGS flags = (D3D12_CLEAR_FLAGS)doe_read_word(&s->r);
        const float depth = doe_read_real(&s->r);
        const UINT8 stencil = (UINT8)doe_read_word(&s->r);
        if (!s->r.bad) {
            ID3D12GraphicsCommandList_ClearDepthStencilView(list, doe_replay_depth(s), flags, depth, stencil, 0, NULL);
        }
        break;
    }
    case OP_RESOLVE: { /* target, subresource, source, subresource, format */
        ID3D12Resource *target = doe_read_resource(&s->r);
        const UINT to = doe_read_word(&s->r);
        ID3D12Resource *source = doe_read_resource(&s->r);
        const UINT from = doe_read_word(&s->r);
        const DXGI_FORMAT format = (DXGI_FORMAT)doe_read_word(&s->r);
        if (!s->r.bad) ID3D12GraphicsCommandList_ResolveSubresource(list, target, to, source, from, format);
        break;
    }
    case OP_VIEWPORT: {
        D3D12_VIEWPORT viewport = {0};
        viewport.TopLeftX = doe_read_real(&s->r);
        viewport.TopLeftY = doe_read_real(&s->r);
        viewport.Width = doe_read_real(&s->r);
        viewport.Height = doe_read_real(&s->r);
        viewport.MinDepth = doe_read_real(&s->r);
        viewport.MaxDepth = doe_read_real(&s->r);
        if (!s->r.bad) ID3D12GraphicsCommandList_RSSetViewports(list, 1, &viewport);
        break;
    }
    case OP_SCISSOR: { /* left, top, right, bottom */
        D3D12_RECT rectangle = {0};
        rectangle.left = (LONG)doe_read_word(&s->r);
        rectangle.top = (LONG)doe_read_word(&s->r);
        rectangle.right = (LONG)doe_read_word(&s->r);
        rectangle.bottom = (LONG)doe_read_word(&s->r);
        if (!s->r.bad) ID3D12GraphicsCommandList_RSSetScissorRects(list, 1, &rectangle);
        break;
    }
    case OP_BLEND_FACTOR: {
        float factor[4];
        factor[0] = doe_read_real(&s->r);
        factor[1] = doe_read_real(&s->r);
        factor[2] = doe_read_real(&s->r);
        factor[3] = doe_read_real(&s->r);
        if (!s->r.bad) ID3D12GraphicsCommandList_OMSetBlendFactor(list, factor);
        break;
    }
    case OP_STENCIL_REFERENCE: {
        const UINT ref = doe_read_word(&s->r);
        if (!s->r.bad) ID3D12GraphicsCommandList_OMSetStencilRef(list, ref);
        break;
    }
    case OP_TOPOLOGY: {
        const D3D12_PRIMITIVE_TOPOLOGY topology = (D3D12_PRIMITIVE_TOPOLOGY)doe_read_word(&s->r);
        if (!s->r.bad) ID3D12GraphicsCommandList_IASetPrimitiveTopology(list, topology);
        break;
    }
    case OP_VERTEX_BUFFER: { /* slot, buffer, offset (2), size, stride */
        const UINT slot = doe_read_word(&s->r);
        ID3D12Resource *buffer = doe_read_resource(&s->r);
        const uint64_t offset = doe_read_wide(&s->r);
        const UINT size = doe_read_word(&s->r);
        const UINT stride = doe_read_word(&s->r);
        if (s->r.bad) return;
        D3D12_VERTEX_BUFFER_VIEW view = {0};
        view.BufferLocation = ID3D12Resource_GetGPUVirtualAddress(buffer) + offset;
        view.SizeInBytes = size;
        view.StrideInBytes = stride;
        ID3D12GraphicsCommandList_IASetVertexBuffers(list, slot, 1, &view);
        break;
    }
    case OP_INDEX_BUFFER: { /* buffer, offset (2), size, format */
        ID3D12Resource *buffer = doe_read_resource(&s->r);
        const uint64_t offset = doe_read_wide(&s->r);
        const UINT size = doe_read_word(&s->r);
        const DXGI_FORMAT format = (DXGI_FORMAT)doe_read_word(&s->r);
        if (s->r.bad) return;
        D3D12_INDEX_BUFFER_VIEW view = {0};
        view.BufferLocation = ID3D12Resource_GetGPUVirtualAddress(buffer) + offset;
        view.SizeInBytes = size;
        view.Format = format;
        ID3D12GraphicsCommandList_IASetIndexBuffer(list, &view);
        break;
    }
    case OP_DRAW: {
        const UINT count = doe_read_word(&s->r);
        const UINT instances = doe_read_word(&s->r);
        const UINT first = doe_read_word(&s->r);
        const UINT first_instance = doe_read_word(&s->r);
        if (!s->r.bad) ID3D12GraphicsCommandList_DrawInstanced(list, count, instances, first, first_instance);
        break;
    }
    default: {
        const UINT count = doe_read_word(&s->r);
        const UINT instances = doe_read_word(&s->r);
        const UINT first = doe_read_word(&s->r);
        const INT base = (INT)doe_read_word(&s->r);
        const UINT first_instance = doe_read_word(&s->r);
        if (!s->r.bad) {
            ID3D12GraphicsCommandList_DrawIndexedInstanced(list, count, instances, first, base, first_instance);
        }
        break;
    }
    }
}

static void doe_work_record(DoeReplay *s, uint32_t op)
{
    ID3D12GraphicsCommandList *list = s->list;
    switch (op) {
    case OP_DISPATCH: {
        const UINT x = doe_read_word(&s->r);
        const UINT y = doe_read_word(&s->r);
        const UINT z = doe_read_word(&s->r);
        if (!s->r.bad) ID3D12GraphicsCommandList_Dispatch(list, x, y, z);
        break;
    }
    case OP_INDIRECT: { /* command signature, buffer, offset (2) */
        ID3D12CommandSignature *signature = (ID3D12CommandSignature *)doe_read_object(&s->r, DOE_KIND_COMMAND_SIGNATURE);
        ID3D12Resource *buffer = doe_read_resource(&s->r);
        const uint64_t offset = doe_read_wide(&s->r);
        if (!s->r.bad) ID3D12GraphicsCommandList_ExecuteIndirect(list, signature, 1, buffer, offset, NULL, 0);
        break;
    }
    case OP_COPY_BUFFER: { /* target, offset (2), source, offset (2), size (2) */
        ID3D12Resource *target = doe_read_resource(&s->r);
        const uint64_t to = doe_read_wide(&s->r);
        ID3D12Resource *source = doe_read_resource(&s->r);
        const uint64_t from = doe_read_wide(&s->r);
        const uint64_t size = doe_read_wide(&s->r);
        if (!s->r.bad) ID3D12GraphicsCommandList_CopyBufferRegion(list, target, to, source, from, size);
        break;
    }
    case OP_COPY_TEXTURE: {
        const D3D12_TEXTURE_COPY_LOCATION to = doe_replay_subresource(s);
        const D3D12_TEXTURE_COPY_LOCATION from = doe_replay_subresource(s);
        doe_replay_copy(s, &to, &from);
        break;
    }
    case OP_BUFFER_TO_TEXTURE: {
        const D3D12_TEXTURE_COPY_LOCATION to = doe_replay_subresource(s);
        const D3D12_TEXTURE_COPY_LOCATION from = doe_replay_footprint(s);
        doe_replay_copy(s, &to, &from);
        break;
    }
    case OP_TEXTURE_TO_BUFFER: {
        const D3D12_TEXTURE_COPY_LOCATION to = doe_replay_footprint(s);
        const D3D12_TEXTURE_COPY_LOCATION from = doe_replay_subresource(s);
        doe_replay_copy(s, &to, &from);
        break;
    }
    case OP_BEGIN_QUERY:
    case OP_END_QUERY: { /* heap, type, index */
        ID3D12QueryHeap *heap = (ID3D12QueryHeap *)doe_read_object(&s->r, DOE_KIND_QUERY_HEAP);
        const D3D12_QUERY_TYPE type = (D3D12_QUERY_TYPE)doe_read_word(&s->r);
        const UINT index = doe_read_word(&s->r);
        if (s->r.bad) return;
        if (op == OP_BEGIN_QUERY) ID3D12GraphicsCommandList_BeginQuery(list, heap, type, index);
        else ID3D12GraphicsCommandList_EndQuery(list, heap, type, index);
        break;
    }
    default: { /* heap, type, first, count, target, offset (2) */
        ID3D12QueryHeap *heap = (ID3D12QueryHeap *)doe_read_object(&s->r, DOE_KIND_QUERY_HEAP);
        const D3D12_QUERY_TYPE type = (D3D12_QUERY_TYPE)doe_read_word(&s->r);
        const UINT first = doe_read_word(&s->r);
        const UINT count = doe_read_word(&s->r);
        ID3D12Resource *target = doe_read_resource(&s->r);
        const uint64_t offset = doe_read_wide(&s->r);
        if (!s->r.bad) {
            ID3D12GraphicsCommandList_ResolveQueryData(list, heap, type, first, count, target, offset);
        }
        break;
    }
    }
}

int32_t doe_js_d3d12_submit(DoeD3D12 *dx, uint32_t queue_handle, uint32_t commands_handle,
    const uint32_t *words, uint32_t count, double serial)
{
    ID3D12CommandQueue *queue = (ID3D12CommandQueue *)doe_d3d12_get(dx, queue_handle, DOE_KIND_QUEUE);
    DoeD3D12Slot *commands = doe_d3d12_find(dx, commands_handle, DOE_KIND_COMMANDS);
    if (!queue || !commands) return doe_d3d12_fail(dx, "submit handles", E_HANDLE);
    ID3D12GraphicsCommandList *list = (ID3D12GraphicsCommandList *)commands->object;
    ID3D12CommandAllocator *allocator = (ID3D12CommandAllocator *)commands->second;
    HRESULT hr = ID3D12CommandAllocator_Reset(allocator);
    if (SUCCEEDED(hr)) hr = ID3D12GraphicsCommandList_Reset(list, allocator, NULL);
    if (FAILED(hr)) return doe_d3d12_fail(dx, "command list reset", hr);

    DoeReplay s = {{dx, words, count, 0, false}, list, NULL, 0};
    while (s.r.at < count && !s.r.bad) {
        const uint32_t op = doe_read_word(&s.r);
        if (op >= OP_BARRIERS && op <= OP_RENDER_CONSTANTS) doe_state_record(&s, op);
        else if (op >= OP_COLOR_VIEW && op <= OP_DRAW_INDEXED) doe_render_record(&s, op);
        else if (op <= OP_RESOLVE_QUERIES) doe_work_record(&s, op);
        else s.r.bad = true;
    }
    free(s.barriers);

    hr = ID3D12GraphicsCommandList_Close(list); /* also reports what the recorded calls got wrong */
    if (s.r.bad) {
        doe_d3d12_fail(dx, "command stream", E_INVALIDARG);
        const size_t used = strlen(dx->error);
        snprintf(dx->error + used, sizeof(dx->error) - used, ": invalid record ending at word %u of %u", s.r.at, count);
        return -1;
    }
    if (FAILED(hr)) return doe_d3d12_fail(dx, "command list", hr);
    ID3D12CommandList *lists[1] = {(ID3D12CommandList *)list};
    ID3D12CommandQueue_ExecuteCommandLists(queue, 1, lists);
    dx->submitted = (uint64_t)serial;
    hr = ID3D12CommandQueue_Signal(queue, dx->fence, dx->submitted);
    /* The work runs, but nothing can tell when it ends. Only device loss is safe to report. */
    if (FAILED(hr)) {
        snprintf(dx->failure, sizeof(dx->failure), "queue signal failed: HRESULT 0x%08lx", (unsigned long)hr);
    }
    return 0;
}
