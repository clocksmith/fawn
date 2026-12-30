/* SPDX-License-Identifier: MIT */
/* Resource, queue and command entry points and the public procedure table. */
#include "native-internal-abi.h"
#include <stdlib.h>
#include <string.h>

WGPUSampler wgpuDeviceCreateSampler(WGPUDevice device, const WGPUSamplerDescriptor *desc)
{
    if (!device || (desc && desc->nextInChain)) return NULL;
    WGPUSamplerDescriptor defaults = WGPU_SAMPLER_DESCRIPTOR_INIT;
    if (!desc) desc = &defaults;
    uint32_t values[10] = {desc->addressModeU, desc->addressModeV, desc->addressModeW, desc->magFilter,
        desc->minFilter, desc->mipmapFilter, desc->compare, desc->maxAnisotropy, 0, 0};
    memcpy(&values[8], &desc->lodMinClamp, sizeof(float));
    memcpy(&values[9], &desc->lodMaxClamp, sizeof(float));
    size_t label_size = doe_js_abi_string_view_len(desc->label);
    if (label_size > ABI_MAX_PAYLOAD - sizeof(values)) return NULL;
    unsigned char *bytes = malloc(sizeof(values) + label_size);
    if (!bytes) return NULL;
    memcpy(bytes, values, sizeof(values));
    if (label_size) memcpy(bytes + sizeof(values), desc->label.data, label_size);
    abi_reply r = doe_js_abi_rpc_call("sampler", doe_js_abi_obj_id(device), 0, 0, 0, 0, bytes, sizeof(values) + label_size);
    free(bytes);
    free(r.bytes);
    return (WGPUSampler)doe_js_abi_wrap_object(r.ok ? r.value : 0, 14);
}

void wgpuSamplerAddRef(WGPUSampler s) { doe_js_abi_add_ref(s); }
void wgpuSamplerRelease(WGPUSampler s) { doe_js_abi_release_obj(s); }
void wgpuSamplerSetLabel(WGPUSampler s, WGPUStringView label)
{
    doe_js_abi_label_call("set_label", s, label);
}

WGPUBuffer wgpuDeviceCreateBuffer(WGPUDevice d, const WGPUBufferDescriptor *desc)
{
    if (!d || !desc)
        return NULL;
    uint32_t id = doe_js_abi_rpc_simple("buffer", doe_js_abi_obj_id(d), 0, desc->size, desc->usage, !!desc->mappedAtCreation);
    abi_object *o = doe_js_abi_wrap_object(id, 5);
    if (o) {
        o->size = desc->size;
        o->usage = desc->usage;
        o->writable = !!desc->mappedAtCreation;
        o->length = desc->mappedAtCreation ? (size_t)desc->size : 0;
        o->map_state = desc->mappedAtCreation ? WGPUBufferMapState_Mapped : WGPUBufferMapState_Unmapped;
    }
    return (WGPUBuffer)o;
}

void wgpuBufferDestroy(WGPUBuffer b)
{
    if (!b)
        return;
    abi_object *o = (abi_object *)b;
    doe_js_abi_rpc_simple("buffer_destroy", o->id, 0, 0, 0, 0);
    free(o->range);
    o->range = NULL;
    o->dirty = false;
    o->map_request = 0;
    o->map_state = WGPUBufferMapState_Unmapped;
}
void wgpuBufferAddRef(WGPUBuffer b) { doe_js_abi_add_ref(b); }
void wgpuBufferRelease(WGPUBuffer b) { doe_js_abi_release_obj(b); }
uint64_t wgpuBufferGetSize(WGPUBuffer b) { return b ? ((const abi_object *)b)->size : 0; }
WGPUBufferUsage wgpuBufferGetUsage(WGPUBuffer b) { return b ? ((const abi_object *)b)->usage : 0; }
WGPUBufferMapState wgpuBufferGetMapState(WGPUBuffer b) { return b ? ((const abi_object *)b)->map_state : WGPUBufferMapState_Unmapped; }
void wgpuBufferSetLabel(WGPUBuffer b, WGPUStringView label) { doe_js_abi_label_call("set_label", b, label); }

WGPUFuture wgpuBufferMapAsync(WGPUBuffer b, WGPUMapMode mode, size_t off, size_t size,
                              WGPUBufferMapCallbackInfo cb)
{
    if (!b)
        return WGPU_FUTURE_INIT;
    abi_object *o = (abi_object *)b;
    abi_future *f = doe_js_abi_alloc_future(FUTURE_MAP, cb.mode, 0);
    if (!f) return WGPU_FUTURE_INIT;
    /* Omitted size is converted in JS so an out-of-bounds offset is reported
     * on the device validation timeline along with the rejected promise. */
    f->token = doe_js_abi_rpc_simple("map", o->id, (uint32_t)mode, off, size == WGPU_WHOLE_MAP_SIZE ? 0 : size,
                          size == WGPU_WHOLE_MAP_SIZE);
    f->cb.map = cb;
    if (!f->token) {
        f->completed = 1;
        f->status = WGPUMapAsyncStatus_CallbackCancelled;
    } else if (o->map_state == WGPUBufferMapState_Unmapped) {
        o->map_state = WGPUBufferMapState_Pending;
        o->map_request = f->id;
        o->writable = mode == WGPUMapMode_Write;
        o->begin = off;
        o->length = size == WGPU_WHOLE_MAP_SIZE && off <= o->size ? (size_t)(o->size - off) : size;
        f->target = o;
        doe_js_abi_add_ref(o);
    }
    return (WGPUFuture){f->id};
}

/* Native pointers remain stable until unmap. Keep one aligned mirror of the
 * active mapping and transfer it in bounded RPC frames. JS admits every
 * requested range using native WebGPU overlap and access rules. */
static bool load_mapped_bytes(abi_object *o)
{
    if (o->range) return true;
    void *storage = NULL;
    if (posix_memalign(&storage, 16, o->length ? o->length : 16) != 0) return false;
    unsigned char *bytes = storage;
    size_t pos = 0;
    do {
        size_t length = o->length - pos < ABI_MAX_PAYLOAD ? o->length - pos : ABI_MAX_PAYLOAD;
        abi_reply r = doe_js_abi_rpc_call("range_read", o->id, 0, pos, length, 0, NULL, 0);
        bool ok = r.ok && r.value == 1 && r.length == length;
        if (ok && length) memcpy(bytes + pos, r.bytes, length);
        free(r.bytes);
        if (!ok) { free(bytes); return false; }
        pos += length;
    } while (pos < o->length);
    o->range = bytes;
    return true;
}

static void *buffer_range(WGPUBuffer b, size_t off, size_t size, bool writable, bool persistent)
{
    abi_object *o = (abi_object *)b;
    if (!o || o->map_state != WGPUBufferMapState_Mapped || (writable && !o->writable) ||
        off < o->begin || off > o->size) return NULL;
    if (size == WGPU_WHOLE_MAP_SIZE) {
        if (!persistent || o->size - off > SIZE_MAX) return NULL;
        size = (size_t)(o->size - off);
    }
    size_t relative = off - o->begin;
    if (relative > o->length || size > o->length - relative || !load_mapped_bytes(o)) return NULL;
    uint32_t access = (writable ? 1u : 0u) | (persistent ? 2u : 0u);
    if (!doe_js_abi_rpc_simple("range_admit", o->id, access, off, size, 0)) return NULL;
    if (writable && size) o->dirty = true;
    return o->range + relative;
}

void *wgpuBufferGetMappedRange(WGPUBuffer b, size_t offset, size_t size)
{
    return buffer_range(b, offset, size, true, true);
}

const void *wgpuBufferGetConstMappedRange(WGPUBuffer b, size_t offset, size_t size)
{
    return buffer_range(b, offset, size, false, true);
}

WGPUStatus wgpuBufferReadMappedRange(WGPUBuffer b, size_t offset, void *data, size_t size)
{
    if (!data && size) return WGPUStatus_Error;
    const void *source = buffer_range(b, offset, size, false, false);
    if (!source) return WGPUStatus_Error;
    if (size) memmove(data, source, size);
    return WGPUStatus_Success;
}

WGPUStatus wgpuBufferWriteMappedRange(WGPUBuffer b, size_t offset, const void *data, size_t size)
{
    if (!data && size) return WGPUStatus_Error;
    void *dest = buffer_range(b, offset, size, true, false);
    if (!dest) return WGPUStatus_Error;
    if (size) memmove(dest, data, size);
    return WGPUStatus_Success;
}

void wgpuBufferUnmap(WGPUBuffer b)
{
    if (!b) return;
    abi_object *o = (abi_object *)b;
    bool commit = o->dirty;
    for (size_t pos = 0; commit && pos < o->length;) {
        size_t length = o->length - pos < ABI_MAX_PAYLOAD ? o->length - pos : ABI_MAX_PAYLOAD;
        abi_reply r = doe_js_abi_rpc_call("range_upload", o->id, 0, pos, 0, 0, o->range + pos, length);
        commit = r.ok && r.value == 1;
        free(r.bytes);
        pos += length;
    }
    doe_js_abi_rpc_simple("unmap", o->id, commit, 0, 0, 0);
    free(o->range);
    o->range = NULL;
    o->dirty = false;
    o->begin = 0;
    o->length = 0;
    o->writable = 0;
    o->map_request = 0;
    o->map_state = WGPUBufferMapState_Unmapped;
}

void wgpuQueueAddRef(WGPUQueue q) { doe_js_abi_add_ref(q); }
void wgpuQueueRelease(WGPUQueue q) { doe_js_abi_release_obj(q); }
void wgpuQueueSetLabel(WGPUQueue q, WGPUStringView label) { doe_js_abi_label_call("set_label", q, label); }

void wgpuQueueWriteBuffer(WGPUQueue q, WGPUBuffer b, uint64_t off, const void *data, size_t n)
{
    if (!q || !b)
        return;
    abi_reply r = doe_js_abi_rpc_call("write", doe_js_abi_obj_id(q), doe_js_abi_obj_id(b), off, 0, 0, data, n);
    free(r.bytes);
}

void wgpuQueueSubmit(WGPUQueue q, size_t count, const WGPUCommandBuffer *commands)
{
    if (!q || (count > 0 && !commands))
        return;
    uint32_t *ids = count ? (uint32_t *)malloc(count * sizeof(uint32_t)) : NULL;
    if (count && !ids)
        return;
    for (size_t i = 0; i < count; ++i)
        ids[i] = doe_js_abi_obj_id(commands[i]);
    abi_reply r = doe_js_abi_rpc_call("submit", doe_js_abi_obj_id(q), (uint32_t)count, 0, 0, 0, ids, count * sizeof(uint32_t));
    free(r.bytes);
    free(ids);
}

WGPUFuture wgpuQueueOnSubmittedWorkDone(WGPUQueue q, WGPUQueueWorkDoneCallbackInfo cb)
{
    if (!q)
        return WGPU_FUTURE_INIT;
    uint32_t token = doe_js_abi_rpc_simple("workdone", doe_js_abi_obj_id(q), 0, 0, 0, 0);
    abi_future *f = doe_js_abi_alloc_future(FUTURE_WORK_DONE, cb.mode, token);
    if (!f)
        return WGPU_FUTURE_INIT;
    f->cb.work_done = cb;
    return (WGPUFuture){f->id};
}

WGPUCommandEncoder wgpuDeviceCreateCommandEncoder(WGPUDevice d, const WGPUCommandEncoderDescriptor *desc)
{
    if (desc && desc->nextInChain) return NULL;
    WGPUStringView label = desc ? desc->label : (WGPUStringView)WGPU_STRING_VIEW_INIT;
    return (WGPUCommandEncoder)doe_js_abi_wrap_object(doe_js_abi_label_call("encoder", d, label), 6);
}
void wgpuCommandEncoderAddRef(WGPUCommandEncoder e) { doe_js_abi_add_ref(e); }
void wgpuCommandEncoderRelease(WGPUCommandEncoder e) { doe_js_abi_release_obj(e); }
void wgpuCommandEncoderSetLabel(WGPUCommandEncoder handle, WGPUStringView label) { doe_js_abi_label_call("set_label", handle, label); }

void wgpuCommandEncoderCopyBufferToBuffer(WGPUCommandEncoder e, WGPUBuffer src, uint64_t so, WGPUBuffer dst,
                                          uint64_t to, uint64_t size)
{
    if (!e || !src || !dst)
        return;
    abi_reply r = doe_js_abi_rpc_call("copy", doe_js_abi_obj_id(e), doe_js_abi_obj_id(src), doe_js_abi_obj_id(dst), so, to, &size, sizeof(size));
    free(r.bytes);
}

void wgpuCommandEncoderClearBuffer(WGPUCommandEncoder e, WGPUBuffer b, uint64_t offset, uint64_t size)
{
    if (!e || !b)
        return;
    uint64_t actual = (size == WGPU_WHOLE_SIZE) ? (((const abi_object *)b)->size - offset) : size;
    doe_js_abi_rpc_simple("clear", doe_js_abi_obj_id(e), doe_js_abi_obj_id(b), offset, actual, 0);
}

void wgpuCommandEncoderPushDebugGroup(WGPUCommandEncoder e, WGPUStringView groupLabel)
{
    if (!e)
        return;
    size_t len = doe_js_abi_string_view_len(groupLabel);
    abi_reply r = doe_js_abi_rpc_call("enc_dbg_push", doe_js_abi_obj_id(e), 0, 0, 0, 0, groupLabel.data, len);
    free(r.bytes);
}

void wgpuCommandEncoderPopDebugGroup(WGPUCommandEncoder e)
{
    if (e)
        doe_js_abi_rpc_simple("enc_dbg_pop", doe_js_abi_obj_id(e), 0, 0, 0, 0);
}

void wgpuCommandEncoderInsertDebugMarker(WGPUCommandEncoder e, WGPUStringView markerLabel)
{
    if (!e)
        return;
    size_t len = doe_js_abi_string_view_len(markerLabel);
    abi_reply r = doe_js_abi_rpc_call("enc_dbg_mark", doe_js_abi_obj_id(e), 0, 0, 0, 0, markerLabel.data, len);
    free(r.bytes);
}

WGPUCommandBuffer wgpuCommandEncoderFinish(WGPUCommandEncoder e, const WGPUCommandBufferDescriptor *desc)
{
    if (desc && desc->nextInChain) return NULL;
    WGPUStringView label = desc ? desc->label : (WGPUStringView)WGPU_STRING_VIEW_INIT;
    return (WGPUCommandBuffer)doe_js_abi_wrap_object(doe_js_abi_label_call("finish", e, label), 7);
}
void wgpuCommandBufferAddRef(WGPUCommandBuffer b) { doe_js_abi_add_ref(b); }
void wgpuCommandBufferRelease(WGPUCommandBuffer b) { doe_js_abi_release_obj(b); }
void wgpuCommandBufferSetLabel(WGPUCommandBuffer handle, WGPUStringView label) { doe_js_abi_label_call("set_label", handle, label); }

WGPUComputePassEncoder wgpuCommandEncoderBeginComputePass(WGPUCommandEncoder e, const WGPUComputePassDescriptor *desc)
{
    if (!e) return NULL;
    if (desc && (desc->nextInChain || desc->timestampWrites)) {
        doe_js_abi_set_last_error("unsupported_timestamp_writes");
        return NULL;
    }
    WGPUStringView label = desc ? desc->label : (WGPUStringView)WGPU_STRING_VIEW_INIT;
    abi_reply r = doe_js_abi_rpc_call("comp_begin", doe_js_abi_obj_id(e), 0, 0, 0, 0, label.data, doe_js_abi_string_view_len(label));
    uint32_t id = r.ok ? r.value : 0;
    free(r.bytes);
    return (WGPUComputePassEncoder)doe_js_abi_wrap_object(id, 8);
}
void wgpuComputePassEncoderAddRef(WGPUComputePassEncoder p) { doe_js_abi_add_ref(p); }
void wgpuComputePassEncoderRelease(WGPUComputePassEncoder p) { doe_js_abi_release_obj(p); }

void wgpuComputePassEncoderSetPipeline(WGPUComputePassEncoder p, WGPUComputePipeline pipeline)
{
    if (p && pipeline)
        doe_js_abi_rpc_simple("comp_pipeline", doe_js_abi_obj_id(p), doe_js_abi_obj_id(pipeline), 0, 0, 0);
}

void wgpuComputePassEncoderSetBindGroup(WGPUComputePassEncoder p, uint32_t groupIndex, WGPUBindGroup group,
                                       size_t dynamicOffsetCount, const uint32_t *dynamicOffsets)
{
    if (!p)
        return;
    abi_reply r = doe_js_abi_rpc_call("comp_bind", doe_js_abi_obj_id(p), doe_js_abi_obj_id(group), groupIndex, 0, 0,
                           dynamicOffsets, dynamicOffsetCount * sizeof(uint32_t));
    free(r.bytes);
}

void wgpuComputePassEncoderDispatchWorkgroups(WGPUComputePassEncoder p, uint32_t x, uint32_t y, uint32_t z)
{
    if (p)
        doe_js_abi_rpc_simple("comp_dispatch", doe_js_abi_obj_id(p), 0, x, y, z);
}

void wgpuComputePassEncoderPushDebugGroup(WGPUComputePassEncoder p, WGPUStringView groupLabel)
{
    if (!p)
        return;
    size_t len = doe_js_abi_string_view_len(groupLabel);
    abi_reply r = doe_js_abi_rpc_call("comp_dbg_push", doe_js_abi_obj_id(p), 0, 0, 0, 0, groupLabel.data, len);
    free(r.bytes);
}

void wgpuComputePassEncoderPopDebugGroup(WGPUComputePassEncoder p)
{
    if (p)
        doe_js_abi_rpc_simple("comp_dbg_pop", doe_js_abi_obj_id(p), 0, 0, 0, 0);
}

void wgpuComputePassEncoderInsertDebugMarker(WGPUComputePassEncoder p, WGPUStringView markerLabel)
{
    if (!p)
        return;
    size_t len = doe_js_abi_string_view_len(markerLabel);
    abi_reply r = doe_js_abi_rpc_call("comp_dbg_mark", doe_js_abi_obj_id(p), 0, 0, 0, 0, markerLabel.data, len);
    free(r.bytes);
}

void wgpuComputePassEncoderEnd(WGPUComputePassEncoder p)
{
    if (p)
        doe_js_abi_rpc_simple("comp_end", doe_js_abi_obj_id(p), 0, 0, 0, 0);
}

WGPUShaderModule wgpuDeviceCreateShaderModule(WGPUDevice d, const WGPUShaderModuleDescriptor *desc)
{
    if (!d || !desc)
        return NULL;
    const WGPUShaderSourceWGSL *wgsl = NULL;
    for (const WGPUChainedStruct *c = desc->nextInChain; c; c = c->next) {
        if (c->sType == WGPUSType_ShaderSourceWGSL) {
            wgsl = (const WGPUShaderSourceWGSL *)c;
            break;
        }
    }
    if (!wgsl)
        return NULL;
    size_t len = doe_js_abi_string_view_len(wgsl->code);
    abi_reply r = doe_js_abi_rpc_call("shader", doe_js_abi_obj_id(d), 0, 0, 0, 0, wgsl->code.data, len);
    uint32_t id = r.ok ? r.value : 0;
    free(r.bytes);
    return (WGPUShaderModule)doe_js_abi_wrap_object(id, 9);
}
void wgpuShaderModuleAddRef(WGPUShaderModule m) { doe_js_abi_add_ref(m); }
void wgpuShaderModuleRelease(WGPUShaderModule m) { doe_js_abi_release_obj(m); }

WGPUFuture wgpuShaderModuleGetCompilationInfo(WGPUShaderModule m, WGPUCompilationInfoCallbackInfo cb)
{
    if (!m)
        return WGPU_FUTURE_INIT;
    uint32_t token = doe_js_abi_rpc_simple("shader_info", doe_js_abi_obj_id(m), 0, 0, 0, 0);
    abi_future *f = doe_js_abi_alloc_future(FUTURE_COMPILATION_INFO, cb.mode, token);
    if (!f)
        return WGPU_FUTURE_INIT;
    f->cb.compilation_info = cb;
    return (WGPUFuture){f->id};
}

/* The bridge carries buffer bindings only. Anything else is refused here, never read as a buffer. */
static bool is_buffer_layout_entry(const WGPUBindGroupLayoutEntry *entry)
{
    return !entry->nextInChain && !entry->buffer.nextInChain && entry->bindingArraySize <= 1 &&
           entry->buffer.type != WGPUBufferBindingType_BindingNotUsed &&
           entry->sampler.type == WGPUSamplerBindingType_BindingNotUsed &&
           entry->texture.sampleType == WGPUTextureSampleType_BindingNotUsed &&
           entry->storageTexture.access == WGPUStorageTextureAccess_BindingNotUsed;
}

static bool is_buffer_entry(const WGPUBindGroupEntry *entry)
{
    return !entry->nextInChain && entry->buffer && !entry->sampler && !entry->textureView;
}

WGPUBindGroupLayout wgpuDeviceCreateBindGroupLayout(WGPUDevice d, const WGPUBindGroupLayoutDescriptor *desc)
{
    if (!d || !desc)
        return NULL;
    size_t count = desc->entryCount;
    size_t rec_size = 24;
    unsigned char *buf = count ? (unsigned char *)malloc(count * rec_size) : NULL;
    if (count && !buf)
        return NULL;
    for (size_t i = 0; i < count; ++i) {
        const WGPUBindGroupLayoutEntry *e = &desc->entries[i];
        if (!is_buffer_layout_entry(e)) {
            free(buf);
            doe_js_abi_set_last_error("unsupported_binding_kind");
            return NULL;
        }
        uint32_t binding = e->binding;
        uint32_t visibility = (uint32_t)e->visibility;
        uint32_t buf_type = (uint32_t)e->buffer.type;
        uint32_t dyn = !!e->buffer.hasDynamicOffset;
        uint64_t min_size = e->buffer.minBindingSize;
        unsigned char *p = buf + i * rec_size;
        memcpy(p, &binding, 4);
        memcpy(p + 4, &visibility, 4);
        memcpy(p + 8, &buf_type, 4);
        memcpy(p + 12, &dyn, 4);
        memcpy(p + 16, &min_size, 8);
    }
    abi_reply r = doe_js_abi_rpc_call("bgl", doe_js_abi_obj_id(d), (uint32_t)count, 0, 0, 0, buf, count * rec_size);
    free(buf);
    uint32_t id = r.ok ? r.value : 0;
    free(r.bytes);
    return (WGPUBindGroupLayout)doe_js_abi_wrap_object(id, 11);
}
void wgpuBindGroupLayoutAddRef(WGPUBindGroupLayout l) { doe_js_abi_add_ref(l); }
void wgpuBindGroupLayoutRelease(WGPUBindGroupLayout l) { doe_js_abi_release_obj(l); }

WGPUPipelineLayout wgpuDeviceCreatePipelineLayout(WGPUDevice d, const WGPUPipelineLayoutDescriptor *desc)
{
    if (!d || !desc)
        return NULL;
    size_t count = desc->bindGroupLayoutCount;
    uint32_t *ids = count ? (uint32_t *)malloc(count * sizeof(uint32_t)) : NULL;
    if (count && !ids)
        return NULL;
    for (size_t i = 0; i < count; ++i)
        ids[i] = doe_js_abi_obj_id(desc->bindGroupLayouts[i]);
    abi_reply r = doe_js_abi_rpc_call("pl", doe_js_abi_obj_id(d), (uint32_t)count, 0, 0, 0, ids, count * sizeof(uint32_t));
    free(ids);
    uint32_t id = r.ok ? r.value : 0;
    free(r.bytes);
    return (WGPUPipelineLayout)doe_js_abi_wrap_object(id, 12);
}
void wgpuPipelineLayoutAddRef(WGPUPipelineLayout l) { doe_js_abi_add_ref(l); }
void wgpuPipelineLayoutRelease(WGPUPipelineLayout l) { doe_js_abi_release_obj(l); }

static abi_reply request_compute_pipeline(const char *operation, WGPUDevice device,
                                         const WGPUComputePipelineDescriptor *desc)
{
    abi_reply invalid = {0};
    const WGPUComputeState *stage = &desc->compute;
    if (desc->nextInChain || stage->nextInChain || (stage->constantCount && !stage->constants)) return invalid;
    size_t name_size = doe_js_abi_string_view_len(stage->entryPoint);
    size_t size = name_size;
    if (size > ABI_MAX_PAYLOAD || stage->constantCount > (ABI_MAX_PAYLOAD - size) / 12) return invalid;
    for (size_t i = 0; i < stage->constantCount; ++i) {
        const WGPUConstantEntry *entry = &stage->constants[i];
        size_t key_size = doe_js_abi_string_view_len(entry->key);
        if (entry->nextInChain || !entry->key.data || ABI_MAX_PAYLOAD - size < 12 ||
            key_size > ABI_MAX_PAYLOAD - size - 12) return invalid;
        size += 12 + key_size;
    }
    unsigned char *payload = size ? malloc(size) : NULL;
    if (size && !payload) return invalid;
    if (name_size) memcpy(payload, stage->entryPoint.data, name_size);
    size_t offset = name_size;
    for (size_t i = 0; i < stage->constantCount; ++i) {
        const WGPUConstantEntry *entry = &stage->constants[i];
        uint32_t key_size = (uint32_t)doe_js_abi_string_view_len(entry->key);
        memcpy(payload + offset, &key_size, 4);
        memcpy(payload + offset + 4, &entry->value, 8);
        memcpy(payload + offset + 12, entry->key.data, key_size);
        offset += 12 + key_size;
    }
    abi_reply reply = doe_js_abi_rpc_call(operation, doe_js_abi_obj_id(device), doe_js_abi_obj_id(stage->module), doe_js_abi_obj_id(desc->layout),
                               name_size, stage->entryPoint.data != NULL, payload, size);
    free(payload);
    return reply;
}

WGPUComputePipeline wgpuDeviceCreateComputePipeline(WGPUDevice d, const WGPUComputePipelineDescriptor *desc)
{
    if (!d || !desc || !desc->compute.module)
        return NULL;
    abi_reply r = request_compute_pipeline("cpipeline", d, desc);
    uint32_t id = r.ok ? r.value : 0;
    free(r.bytes);
    return (WGPUComputePipeline)doe_js_abi_wrap_object(id, 10);
}

WGPUFuture wgpuDeviceCreateComputePipelineAsync(WGPUDevice d, const WGPUComputePipelineDescriptor *desc,
                                              WGPUCreateComputePipelineAsyncCallbackInfo cb)
{
    if (!d || !desc || !desc->compute.module)
        return WGPU_FUTURE_INIT;
    abi_reply r = request_compute_pipeline("cpipeline_async", d, desc);
    uint32_t token = r.ok ? r.value : 0;
    free(r.bytes);
    abi_future *f = doe_js_abi_alloc_future(FUTURE_PIPELINE_ASYNC, cb.mode, token);
    if (!f)
        return WGPU_FUTURE_INIT;
    f->cb.pipeline = cb;
    return (WGPUFuture){f->id};
}

WGPUBindGroupLayout wgpuComputePipelineGetBindGroupLayout(WGPUComputePipeline p, uint32_t groupIndex)
{
    return p ? (WGPUBindGroupLayout)doe_js_abi_wrap_object(doe_js_abi_rpc_simple("cpipeline_bgl", doe_js_abi_obj_id(p), groupIndex, 0, 0, 0), 11) : NULL;
}
void wgpuComputePipelineAddRef(WGPUComputePipeline p) { doe_js_abi_add_ref(p); }
void wgpuComputePipelineRelease(WGPUComputePipeline p) { doe_js_abi_release_obj(p); }

WGPUBindGroup wgpuDeviceCreateBindGroup(WGPUDevice d, const WGPUBindGroupDescriptor *desc)
{
    if (!d || !desc || !desc->layout)
        return NULL;
    size_t count = desc->entryCount;
    size_t rec_size = 24;
    unsigned char *buf = count ? (unsigned char *)malloc(count * rec_size) : NULL;
    if (count && !buf)
        return NULL;
    for (size_t i = 0; i < count; ++i) {
        const WGPUBindGroupEntry *e = &desc->entries[i];
        if (!is_buffer_entry(e)) {
            free(buf);
            doe_js_abi_set_last_error("unsupported_binding_kind");
            return NULL;
        }
        uint32_t binding = e->binding;
        uint32_t buf_id = doe_js_abi_obj_id(e->buffer);
        uint64_t off = e->offset;
        uint64_t sz = e->size;
        unsigned char *p = buf + i * rec_size;
        memcpy(p, &binding, 4);
        memcpy(p + 4, &buf_id, 4);
        memcpy(p + 8, &off, 8);
        memcpy(p + 16, &sz, 8);
    }
    abi_reply r = doe_js_abi_rpc_call("bindgroup", doe_js_abi_obj_id(d), doe_js_abi_obj_id(desc->layout), count, 0, 0, buf, count * rec_size);
    free(buf);
    uint32_t id = r.ok ? r.value : 0;
    free(r.bytes);
    return (WGPUBindGroup)doe_js_abi_wrap_object(id, 13);
}
void wgpuBindGroupAddRef(WGPUBindGroup g) { doe_js_abi_add_ref(g); }
void wgpuBindGroupRelease(WGPUBindGroup g) { doe_js_abi_release_obj(g); }

/* === Dynamic proc lookup === */

typedef struct abi_proc_entry {
    const char *name;
    WGPUProc proc;
} abi_proc_entry;

static const abi_proc_entry ABI_PROCEDURES[] = {
    {"wgpuAdapterAddRef", (WGPUProc)wgpuAdapterAddRef},
    {"wgpuAdapterGetFeatures", (WGPUProc)wgpuAdapterGetFeatures},
    {"wgpuAdapterGetInfo", (WGPUProc)wgpuAdapterGetInfo},
    {"wgpuAdapterGetLimits", (WGPUProc)wgpuAdapterGetLimits},
    {"wgpuAdapterHasFeature", (WGPUProc)wgpuAdapterHasFeature},
    {"wgpuAdapterInfoFreeMembers", (WGPUProc)wgpuAdapterInfoFreeMembers},
    {"wgpuAdapterRelease", (WGPUProc)wgpuAdapterRelease},
    {"wgpuAdapterRequestDevice", (WGPUProc)wgpuAdapterRequestDevice},
    {"wgpuBindGroupAddRef", (WGPUProc)wgpuBindGroupAddRef},
    {"wgpuBindGroupLayoutAddRef", (WGPUProc)wgpuBindGroupLayoutAddRef},
    {"wgpuBindGroupLayoutRelease", (WGPUProc)wgpuBindGroupLayoutRelease},
    {"wgpuBindGroupRelease", (WGPUProc)wgpuBindGroupRelease},
    {"wgpuBufferAddRef", (WGPUProc)wgpuBufferAddRef},
    {"wgpuBufferDestroy", (WGPUProc)wgpuBufferDestroy},
    {"wgpuBufferGetConstMappedRange", (WGPUProc)wgpuBufferGetConstMappedRange},
    {"wgpuBufferGetMapState", (WGPUProc)wgpuBufferGetMapState},
    {"wgpuBufferGetMappedRange", (WGPUProc)wgpuBufferGetMappedRange},
    {"wgpuBufferGetSize", (WGPUProc)wgpuBufferGetSize},
    {"wgpuBufferGetUsage", (WGPUProc)wgpuBufferGetUsage},
    {"wgpuBufferMapAsync", (WGPUProc)wgpuBufferMapAsync},
    {"wgpuBufferReadMappedRange", (WGPUProc)wgpuBufferReadMappedRange},
    {"wgpuBufferWriteMappedRange", (WGPUProc)wgpuBufferWriteMappedRange},
    {"wgpuBufferRelease", (WGPUProc)wgpuBufferRelease},
    {"wgpuBufferSetLabel", (WGPUProc)wgpuBufferSetLabel},
    {"wgpuBufferUnmap", (WGPUProc)wgpuBufferUnmap},
    {"wgpuCommandBufferAddRef", (WGPUProc)wgpuCommandBufferAddRef},
    {"wgpuCommandBufferRelease", (WGPUProc)wgpuCommandBufferRelease},
    {"wgpuCommandBufferSetLabel", (WGPUProc)wgpuCommandBufferSetLabel},
    {"wgpuCommandEncoderAddRef", (WGPUProc)wgpuCommandEncoderAddRef},
    {"wgpuCommandEncoderBeginComputePass", (WGPUProc)wgpuCommandEncoderBeginComputePass},
    {"wgpuCommandEncoderClearBuffer", (WGPUProc)wgpuCommandEncoderClearBuffer},
    {"wgpuCommandEncoderCopyBufferToBuffer", (WGPUProc)wgpuCommandEncoderCopyBufferToBuffer},
    {"wgpuCommandEncoderFinish", (WGPUProc)wgpuCommandEncoderFinish},
    {"wgpuCommandEncoderInsertDebugMarker", (WGPUProc)wgpuCommandEncoderInsertDebugMarker},
    {"wgpuCommandEncoderPopDebugGroup", (WGPUProc)wgpuCommandEncoderPopDebugGroup},
    {"wgpuCommandEncoderPushDebugGroup", (WGPUProc)wgpuCommandEncoderPushDebugGroup},
    {"wgpuCommandEncoderRelease", (WGPUProc)wgpuCommandEncoderRelease},
    {"wgpuCommandEncoderSetLabel", (WGPUProc)wgpuCommandEncoderSetLabel},
    {"wgpuComputePassEncoderAddRef", (WGPUProc)wgpuComputePassEncoderAddRef},
    {"wgpuComputePassEncoderDispatchWorkgroups", (WGPUProc)wgpuComputePassEncoderDispatchWorkgroups},
    {"wgpuComputePassEncoderEnd", (WGPUProc)wgpuComputePassEncoderEnd},
    {"wgpuComputePassEncoderInsertDebugMarker", (WGPUProc)wgpuComputePassEncoderInsertDebugMarker},
    {"wgpuComputePassEncoderPopDebugGroup", (WGPUProc)wgpuComputePassEncoderPopDebugGroup},
    {"wgpuComputePassEncoderPushDebugGroup", (WGPUProc)wgpuComputePassEncoderPushDebugGroup},
    {"wgpuComputePassEncoderRelease", (WGPUProc)wgpuComputePassEncoderRelease},
    {"wgpuComputePassEncoderSetBindGroup", (WGPUProc)wgpuComputePassEncoderSetBindGroup},
    {"wgpuComputePassEncoderSetPipeline", (WGPUProc)wgpuComputePassEncoderSetPipeline},
    {"wgpuComputePipelineAddRef", (WGPUProc)wgpuComputePipelineAddRef},
    {"wgpuComputePipelineGetBindGroupLayout", (WGPUProc)wgpuComputePipelineGetBindGroupLayout},
    {"wgpuComputePipelineRelease", (WGPUProc)wgpuComputePipelineRelease},
    {"wgpuCreateInstance", (WGPUProc)wgpuCreateInstance},
    {"wgpuDeviceAddRef", (WGPUProc)wgpuDeviceAddRef},
    {"wgpuDeviceCreateBindGroup", (WGPUProc)wgpuDeviceCreateBindGroup},
    {"wgpuDeviceCreateBindGroupLayout", (WGPUProc)wgpuDeviceCreateBindGroupLayout},
    {"wgpuDeviceCreateBuffer", (WGPUProc)wgpuDeviceCreateBuffer},
    {"wgpuDeviceCreateCommandEncoder", (WGPUProc)wgpuDeviceCreateCommandEncoder},
    {"wgpuDeviceCreateComputePipeline", (WGPUProc)wgpuDeviceCreateComputePipeline},
    {"wgpuDeviceCreateComputePipelineAsync", (WGPUProc)wgpuDeviceCreateComputePipelineAsync},
    {"wgpuDeviceCreatePipelineLayout", (WGPUProc)wgpuDeviceCreatePipelineLayout},
    {"wgpuDeviceCreateSampler", (WGPUProc)wgpuDeviceCreateSampler},
    {"wgpuDeviceCreateShaderModule", (WGPUProc)wgpuDeviceCreateShaderModule},
    {"wgpuDeviceDestroy", (WGPUProc)wgpuDeviceDestroy},
    {"wgpuDeviceGetFeatures", (WGPUProc)wgpuDeviceGetFeatures},
    {"wgpuDeviceGetLimits", (WGPUProc)wgpuDeviceGetLimits},
    {"wgpuDeviceGetQueue", (WGPUProc)wgpuDeviceGetQueue},
    {"wgpuDeviceHasFeature", (WGPUProc)wgpuDeviceHasFeature},
    {"wgpuDevicePopErrorScope", (WGPUProc)wgpuDevicePopErrorScope},
    {"wgpuDevicePushErrorScope", (WGPUProc)wgpuDevicePushErrorScope},
    {"wgpuDeviceRelease", (WGPUProc)wgpuDeviceRelease},
    {"wgpuDeviceSetDeviceLostCallback", (WGPUProc)wgpuDeviceSetDeviceLostCallback},
    {"wgpuDeviceSetLabel", (WGPUProc)wgpuDeviceSetLabel},
    {"wgpuDeviceSetUncapturedErrorCallback", (WGPUProc)wgpuDeviceSetUncapturedErrorCallback},
    {"wgpuDeviceTick", (WGPUProc)wgpuDeviceTick},
    {"wgpuGetProcAddress", (WGPUProc)wgpuGetProcAddress},
    {"wgpuInstanceAddRef", (WGPUProc)wgpuInstanceAddRef},
    {"wgpuInstanceProcessEvents", (WGPUProc)wgpuInstanceProcessEvents},
    {"wgpuInstanceRelease", (WGPUProc)wgpuInstanceRelease},
    {"wgpuInstanceRequestAdapter", (WGPUProc)wgpuInstanceRequestAdapter},
    {"wgpuInstanceWaitAny", (WGPUProc)wgpuInstanceWaitAny},
    {"wgpuPipelineLayoutAddRef", (WGPUProc)wgpuPipelineLayoutAddRef},
    {"wgpuPipelineLayoutRelease", (WGPUProc)wgpuPipelineLayoutRelease},
    {"wgpuQueueAddRef", (WGPUProc)wgpuQueueAddRef},
    {"wgpuQueueOnSubmittedWorkDone", (WGPUProc)wgpuQueueOnSubmittedWorkDone},
    {"wgpuQueueRelease", (WGPUProc)wgpuQueueRelease},
    {"wgpuQueueSetLabel", (WGPUProc)wgpuQueueSetLabel},
    {"wgpuQueueSubmit", (WGPUProc)wgpuQueueSubmit},
    {"wgpuQueueWriteBuffer", (WGPUProc)wgpuQueueWriteBuffer},
    {"wgpuSamplerAddRef", (WGPUProc)wgpuSamplerAddRef},
    {"wgpuSamplerRelease", (WGPUProc)wgpuSamplerRelease},
    {"wgpuSamplerSetLabel", (WGPUProc)wgpuSamplerSetLabel},
    {"wgpuShaderModuleAddRef", (WGPUProc)wgpuShaderModuleAddRef},
    {"wgpuShaderModuleGetCompilationInfo", (WGPUProc)wgpuShaderModuleGetCompilationInfo},
    {"wgpuShaderModuleRelease", (WGPUProc)wgpuShaderModuleRelease},
    {"wgpuSupportedFeaturesFreeMembers", (WGPUProc)wgpuSupportedFeaturesFreeMembers},
    {"wgpuSupportedWGSLLanguageFeaturesFreeMembers", (WGPUProc)wgpuSupportedWGSLLanguageFeaturesFreeMembers},
};

WGPUProc wgpuGetProcAddress(WGPUStringView procName)
{
    size_t len = doe_js_abi_string_view_len(procName);
    if (!procName.data || len == 0)
        return NULL;
    for (size_t i = 0; i < sizeof(ABI_PROCEDURES) / sizeof(ABI_PROCEDURES[0]); ++i) {
        if (strlen(ABI_PROCEDURES[i].name) == len && memcmp(ABI_PROCEDURES[i].name, procName.data, len) == 0)
            return ABI_PROCEDURES[i].proc;
    }
    return NULL;
}
