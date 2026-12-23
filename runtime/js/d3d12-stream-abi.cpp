// Replays a command stream from d3d12-stream.js into one command list. Each record is one native call.
#include "d3d12-internal-abi.h"

namespace {
using namespace doe;

// Keep in the order of OPCODES in d3d12-stream.js.
enum Op : uint32_t {
    OP_BARRIERS = 1, OP_HEAPS, OP_COPY_DESCRIPTORS, OP_DESCRIBE,
    OP_COMPUTE_ROOT, OP_RENDER_ROOT, OP_PIPELINE, OP_COMPUTE_TABLE, OP_RENDER_TABLE, OP_COMPUTE_CONSTANTS, OP_RENDER_CONSTANTS,
    OP_DISPATCH, OP_INDIRECT,
    OP_COLOR_VIEW, OP_DEPTH_VIEW, OP_TARGETS, OP_CLEAR_COLOR, OP_CLEAR_DEPTH, OP_RESOLVE,
    OP_VIEWPORT, OP_SCISSOR, OP_BLEND_FACTOR, OP_STENCIL_REFERENCE, OP_TOPOLOGY, OP_VERTEX_BUFFER, OP_INDEX_BUFFER,
    OP_DRAW, OP_DRAW_INDEXED,
    OP_COPY_BUFFER, OP_COPY_TEXTURE, OP_BUFFER_TO_TEXTURE, OP_TEXTURE_TO_BUFFER,
    OP_BEGIN_QUERY, OP_END_QUERY, OP_RESOLVE_QUERIES,
};

struct Replay : Reader {
    ID3D12GraphicsCommandList *list;
    std::vector<D3D12_RESOURCE_BARRIER> barriers;

    D3D12_CPU_DESCRIPTOR_HANDLE target(uint32_t index) {
        auto address = dx->targets->GetCPUDescriptorHandleForHeapStart();
        if (index >= ColorSlots) bad = true;
        else address.ptr += static_cast<SIZE_T>(index) * dx->target_stride;
        return address;
    }
    D3D12_CPU_DESCRIPTOR_HANDLE depth() { return dx->depth_target->GetCPUDescriptorHandleForHeapStart(); }
    D3D12_TEXTURE_COPY_LOCATION subresource() {
        D3D12_TEXTURE_COPY_LOCATION place = {};
        place.pResource = resource();
        place.Type = D3D12_TEXTURE_COPY_TYPE_SUBRESOURCE_INDEX;
        place.SubresourceIndex = word();
        return place;
    }
    // buffer, offset (2), format, width, height, row pitch.
    D3D12_TEXTURE_COPY_LOCATION footprint() {
        D3D12_TEXTURE_COPY_LOCATION place = {};
        place.pResource = resource();
        place.Type = D3D12_TEXTURE_COPY_TYPE_PLACED_FOOTPRINT;
        place.PlacedFootprint.Offset = wide();
        D3D12_SUBRESOURCE_FOOTPRINT &shape = place.PlacedFootprint.Footprint;
        shape.Format = static_cast<DXGI_FORMAT>(word());
        shape.Width = word();
        shape.Height = word();
        shape.Depth = 1;
        shape.RowPitch = word();
        return place;
    }
    void copy(const D3D12_TEXTURE_COPY_LOCATION &to, const D3D12_TEXTURE_COPY_LOCATION &from) {
        const UINT x = word(), y = word(), z = word();
        const bool is_whole = word() != 0; // depth, stencil and multisampled copies take no box
        D3D12_BOX box;
        box.left = word(), box.top = word(), box.front = word();
        box.right = box.left + word(), box.bottom = box.top + word(), box.back = box.front + word();
        if (!bad) list->CopyTextureRegion(&to, x, y, z, &from, is_whole ? nullptr : &box);
    }
};

// count, then per barrier: resource, subresource, before, after. Equal unordered-access states order two writes.
void barriers(Replay &s) {
    s.barriers.clear();
    for (uint32_t left = s.word(); left && !s.bad; left--) {
        D3D12_RESOURCE_BARRIER barrier = {};
        ID3D12Resource *resource = s.resource();
        const uint32_t index = s.word();
        const auto before = static_cast<D3D12_RESOURCE_STATES>(s.word()), after = static_cast<D3D12_RESOURCE_STATES>(s.word());
        if (before == after) {
            barrier.Type = D3D12_RESOURCE_BARRIER_TYPE_UAV;
            barrier.UAV.pResource = resource;
        } else {
            barrier.Type = D3D12_RESOURCE_BARRIER_TYPE_TRANSITION;
            barrier.Transition = {resource, index, before, after};
        }
        s.barriers.push_back(barrier);
    }
    if (!s.bad && !s.barriers.empty()) s.list->ResourceBarrier(static_cast<UINT>(s.barriers.size()), s.barriers.data());
}

// slot, texture, format, dimension, mip, first slice, slices. A slice of a 3D texture is a depth slice.
void color_view(Replay &s) {
    const auto target = s.target(s.word());
    ID3D12Resource *texture = s.optional<ID3D12Resource>(Kind::Resource);
    D3D12_RENDER_TARGET_VIEW_DESC view = {};
    view.Format = static_cast<DXGI_FORMAT>(s.word());
    view.ViewDimension = static_cast<D3D12_RTV_DIMENSION>(s.word());
    const UINT mip = s.word(), slice = s.word(), slices = s.word();
    if (s.bad) return;
    switch (view.ViewDimension) {
    case D3D12_RTV_DIMENSION_TEXTURE2D: view.Texture2D = {mip, 0}; break;
    case D3D12_RTV_DIMENSION_TEXTURE2DARRAY: view.Texture2DArray = {mip, slice, slices, 0}; break;
    case D3D12_RTV_DIMENSION_TEXTURE2DMS: break;
    case D3D12_RTV_DIMENSION_TEXTURE3D: view.Texture3D = {mip, slice, slices}; break;
    default: s.bad = true; return;
    }
    s.dx->device->CreateRenderTargetView(texture, &view, target);
}

// texture, format, dimension, mip, first slice, slices, read-only flags.
void depth_view(Replay &s) {
    ID3D12Resource *texture = s.resource();
    D3D12_DEPTH_STENCIL_VIEW_DESC view = {};
    view.Format = static_cast<DXGI_FORMAT>(s.word());
    view.ViewDimension = static_cast<D3D12_DSV_DIMENSION>(s.word());
    const UINT mip = s.word(), slice = s.word(), slices = s.word();
    view.Flags = static_cast<D3D12_DSV_FLAGS>(s.word());
    if (s.bad) return;
    switch (view.ViewDimension) {
    case D3D12_DSV_DIMENSION_TEXTURE2D: view.Texture2D = {mip}; break;
    case D3D12_DSV_DIMENSION_TEXTURE2DARRAY: view.Texture2DArray = {mip, slice, slices}; break;
    case D3D12_DSV_DIMENSION_TEXTURE2DMS: break;
    default: s.bad = true; return;
    }
    s.dx->device->CreateDepthStencilView(texture, &view, s.depth());
}

void table(Replay &s, bool is_render) {
    const UINT parameter = s.word();
    const Slot *heap = s.slot(Kind::DescriptorHeap);
    const uint32_t index = s.word();
    if (s.bad || index >= heap->size) { s.bad = true; return; }
    auto address = static_cast<ID3D12DescriptorHeap *>(heap->object)->GetGPUDescriptorHandleForHeapStart();
    address.ptr += static_cast<UINT64>(index) * heap->stride;
    if (is_render) s.list->SetGraphicsRootDescriptorTable(parameter, address);
    else s.list->SetComputeRootDescriptorTable(parameter, address);
}

// parameter, first, count, values.
void constants(Replay &s, bool is_render) {
    const UINT parameter = s.word(), first = s.word(), count = s.word();
    if (s.bad || count > s.count - s.at) { s.bad = true; return; }
    if (is_render) s.list->SetGraphicsRoot32BitConstants(parameter, count, s.words + s.at, first);
    else s.list->SetComputeRoot32BitConstants(parameter, count, s.words + s.at, first);
    s.at += count;
}

void state_record(Replay &s, uint32_t op) {
    switch (op) {
    case OP_BARRIERS: barriers(s); break;
    case OP_HEAPS: {
        ID3D12DescriptorHeap *heaps[2];
        UINT count = 0;
        for (int i = 0; i < 2; i++)
            if (auto *heap = s.optional<ID3D12DescriptorHeap>(Kind::DescriptorHeap)) heaps[count++] = heap;
        if (!s.bad) s.list->SetDescriptorHeaps(count, heaps);
        break;
    }
    case OP_COPY_DESCRIPTORS: { // type, target heap and index, source heap and index, count
        const auto type = s.word();
        const auto target = s.descriptor(type), source = s.descriptor(type);
        const UINT count = s.word();
        if (!s.bad) s.dx->device->CopyDescriptorsSimple(count, target, source, static_cast<D3D12_DESCRIPTOR_HEAP_TYPE>(type));
        break;
    }
    case OP_DESCRIBE: { // count, then records of describe()
        const uint32_t count = s.word();
        if (s.bad || count > s.count - s.at || !describe(s.dx, s.dx->device.Get(), s.words + s.at, count)) s.bad = true;
        else s.at += count;
        break;
    }
    case OP_COMPUTE_ROOT:
        if (auto *root = s.object<ID3D12RootSignature>(Kind::RootSignature)) s.list->SetComputeRootSignature(root);
        break;
    case OP_RENDER_ROOT:
        if (auto *root = s.object<ID3D12RootSignature>(Kind::RootSignature)) s.list->SetGraphicsRootSignature(root);
        break;
    case OP_PIPELINE:
        if (auto *pipeline = s.object<ID3D12PipelineState>(Kind::Pipeline)) s.list->SetPipelineState(pipeline);
        break;
    case OP_COMPUTE_TABLE: table(s, false); break;
    case OP_RENDER_TABLE: table(s, true); break;
    case OP_COMPUTE_CONSTANTS: constants(s, false); break;
    default: constants(s, true);
    }
}

void render_record(Replay &s, uint32_t op) {
    ID3D12GraphicsCommandList *list = s.list;
    switch (op) {
    case OP_COLOR_VIEW: color_view(s); break;
    case OP_DEPTH_VIEW: depth_view(s); break;
    case OP_TARGETS: { // colors, has depth
        const UINT count = s.word();
        const bool has_depth = s.word() != 0;
        const auto colors = s.target(0), depth = s.depth();
        if (count > ColorSlots) s.bad = true;
        if (!s.bad) list->OMSetRenderTargets(count, count ? &colors : nullptr, TRUE, has_depth ? &depth : nullptr);
        break;
    }
    case OP_CLEAR_COLOR: {
        const auto target = s.target(s.word());
        const float color[4] = {s.real(), s.real(), s.real(), s.real()};
        if (!s.bad) list->ClearRenderTargetView(target, color, 0, nullptr);
        break;
    }
    case OP_CLEAR_DEPTH: { // flags, depth, stencil
        const auto flags = static_cast<D3D12_CLEAR_FLAGS>(s.word());
        const float depth = s.real();
        const auto stencil = static_cast<UINT8>(s.word());
        if (!s.bad) list->ClearDepthStencilView(s.depth(), flags, depth, stencil, 0, nullptr);
        break;
    }
    case OP_RESOLVE: { // target, subresource, source, subresource, format
        ID3D12Resource *target = s.resource();
        const UINT to = s.word();
        ID3D12Resource *source = s.resource();
        const UINT from = s.word();
        const auto format = static_cast<DXGI_FORMAT>(s.word());
        if (!s.bad) list->ResolveSubresource(target, to, source, from, format);
        break;
    }
    case OP_VIEWPORT: {
        const D3D12_VIEWPORT viewport = {s.real(), s.real(), s.real(), s.real(), s.real(), s.real()};
        list->RSSetViewports(1, &viewport);
        break;
    }
    case OP_SCISSOR: { // left, top, right, bottom
        const D3D12_RECT rectangle = {static_cast<LONG>(s.word()), static_cast<LONG>(s.word()), static_cast<LONG>(s.word()), static_cast<LONG>(s.word())};
        list->RSSetScissorRects(1, &rectangle);
        break;
    }
    case OP_BLEND_FACTOR: {
        const float factor[4] = {s.real(), s.real(), s.real(), s.real()};
        list->OMSetBlendFactor(factor);
        break;
    }
    case OP_STENCIL_REFERENCE: list->OMSetStencilRef(s.word()); break;
    case OP_TOPOLOGY: list->IASetPrimitiveTopology(static_cast<D3D12_PRIMITIVE_TOPOLOGY>(s.word())); break;
    case OP_VERTEX_BUFFER: { // slot, buffer, offset (2), size, stride
        const UINT slot = s.word();
        ID3D12Resource *buffer = s.resource();
        const uint64_t offset = s.wide();
        const UINT size = s.word(), stride = s.word();
        if (s.bad) return;
        const D3D12_VERTEX_BUFFER_VIEW view = {buffer->GetGPUVirtualAddress() + offset, size, stride};
        list->IASetVertexBuffers(slot, 1, &view);
        break;
    }
    case OP_INDEX_BUFFER: { // buffer, offset (2), size, format
        ID3D12Resource *buffer = s.resource();
        const uint64_t offset = s.wide();
        const UINT size = s.word();
        const auto format = static_cast<DXGI_FORMAT>(s.word());
        if (s.bad) return;
        const D3D12_INDEX_BUFFER_VIEW view = {buffer->GetGPUVirtualAddress() + offset, size, format};
        list->IASetIndexBuffer(&view);
        break;
    }
    case OP_DRAW: {
        const UINT count = s.word(), instances = s.word(), first = s.word(), first_instance = s.word();
        if (!s.bad) list->DrawInstanced(count, instances, first, first_instance);
        break;
    }
    default: {
        const UINT count = s.word(), instances = s.word(), first = s.word();
        const auto base = static_cast<INT>(s.word());
        const UINT first_instance = s.word();
        if (!s.bad) list->DrawIndexedInstanced(count, instances, first, base, first_instance);
    }
    }
}

void work_record(Replay &s, uint32_t op) {
    ID3D12GraphicsCommandList *list = s.list;
    switch (op) {
    case OP_DISPATCH: {
        const UINT x = s.word(), y = s.word(), z = s.word();
        if (!s.bad) list->Dispatch(x, y, z);
        break;
    }
    case OP_INDIRECT: { // command signature, buffer, offset (2)
        auto *signature = s.object<ID3D12CommandSignature>(Kind::CommandSignature);
        ID3D12Resource *buffer = s.resource();
        const uint64_t offset = s.wide();
        if (!s.bad) list->ExecuteIndirect(signature, 1, buffer, offset, nullptr, 0);
        break;
    }
    case OP_COPY_BUFFER: { // target, offset (2), source, offset (2), size (2)
        ID3D12Resource *target = s.resource();
        const uint64_t to = s.wide();
        ID3D12Resource *source = s.resource();
        const uint64_t from = s.wide(), size = s.wide();
        if (!s.bad) list->CopyBufferRegion(target, to, source, from, size);
        break;
    }
    case OP_COPY_TEXTURE: { const auto to = s.subresource(), from = s.subresource(); s.copy(to, from); break; }
    case OP_BUFFER_TO_TEXTURE: { const auto to = s.subresource(), from = s.footprint(); s.copy(to, from); break; }
    case OP_TEXTURE_TO_BUFFER: { const auto to = s.footprint(), from = s.subresource(); s.copy(to, from); break; }
    case OP_BEGIN_QUERY:
    case OP_END_QUERY: { // heap, type, index
        auto *heap = s.object<ID3D12QueryHeap>(Kind::QueryHeap);
        const auto type = static_cast<D3D12_QUERY_TYPE>(s.word());
        const UINT index = s.word();
        if (s.bad) return;
        if (op == OP_BEGIN_QUERY) list->BeginQuery(heap, type, index);
        else list->EndQuery(heap, type, index);
        break;
    }
    default: { // heap, type, first, count, target, offset (2)
        auto *heap = s.object<ID3D12QueryHeap>(Kind::QueryHeap);
        const auto type = static_cast<D3D12_QUERY_TYPE>(s.word());
        const UINT first = s.word(), count = s.word();
        ID3D12Resource *target = s.resource();
        const uint64_t offset = s.wide();
        if (!s.bad) list->ResolveQueryData(heap, type, first, count, target, offset);
    }
    }
}
} // namespace

int32_t doe_js_d3d12_submit(DoeD3D12 *dx, uint32_t queue_handle, uint32_t commands_handle, const uint32_t *words, uint32_t count, double serial) {
    auto *queue = get<ID3D12CommandQueue>(dx, queue_handle, Kind::Queue);
    Slot *commands = find(dx, commands_handle, Kind::Commands);
    if (!queue || !commands) return fail(dx, "submit handles", E_HANDLE);
    auto *list = static_cast<ID3D12GraphicsCommandList *>(commands->object);
    auto *allocator = static_cast<ID3D12CommandAllocator *>(commands->second);
    HRESULT hr = allocator->Reset();
    if (SUCCEEDED(hr)) hr = list->Reset(allocator, nullptr);
    if (FAILED(hr)) return fail(dx, "command list reset", hr);
    Replay s{{dx, words, count}, list, {}};
    while (s.at < count && !s.bad) {
        const uint32_t op = s.word();
        if (op >= OP_BARRIERS && op <= OP_RENDER_CONSTANTS) state_record(s, op);
        else if (op >= OP_COLOR_VIEW && op <= OP_DRAW_INDEXED) render_record(s, op);
        else if (op <= OP_RESOLVE_QUERIES) work_record(s, op);
        else s.bad = true;
    }
    hr = list->Close(); // also reports what the recorded calls got wrong
    if (s.bad) {
        fail(dx, "command stream", E_INVALIDARG);
        const size_t used = strlen(dx->error);
        snprintf(dx->error + used, sizeof(dx->error) - used, ": invalid record ending at word %u of %u", s.at, count);
        return -1;
    }
    if (FAILED(hr)) return fail(dx, "command list", hr);
    ID3D12CommandList *const lists[] = {list};
    queue->ExecuteCommandLists(1, lists);
    dx->submitted = static_cast<uint64_t>(serial);
    hr = queue->Signal(dx->fence.Get(), dx->submitted);
    // The work runs, but nothing can tell when it ends. Only device loss is safe to report.
    if (FAILED(hr)) snprintf(dx->failure, sizeof(dx->failure), "queue signal failed: HRESULT 0x%08lx", static_cast<unsigned long>(hr));
    return 0;
}
