/* SPDX-License-Identifier: MIT */
#include "d3d12_binding_internal.h"
#include "d3d12_texture_desc.h"
#include "shared_memory_internal.h"
#include "snapshot.h"
#include <string.h>

native_failure native_d3d12_binding_values(const native_pipeline *pipeline,
    const native_d3d12_compute *map,const doe_resource_binding *resolved,native_d3d12_snapshot *out)
{
#if defined(_WIN32)
    if (!pipeline || !map || !resolved || !out) return native_failure_status(NATIVE_INVALID_ARGUMENT);
    out->values = (doe_dx_dynamic_resources){.texture_views=out->texture_views,.resources={.buffers=out->buffers,.buffer_count=map->buffer_count,
        .textures=out->textures,.texture_count=map->texture_count},.samplers=out->samplers,.sampler_count=map->sampler_count};
    for (size_t i = 0; i < map->buffer_count; ++i) {
        if (map->has_mark_buffer && i == map->mark_buffer_slot) continue;
        size_t index = map->buffer_indices[i];
        if (index >= pipeline->binding_count || resolved[index].kind != DOE_BIND_BUFFER)
            return native_failure_status(NATIVE_INVALID_STATE);
        native_buffer *buffer = doe_resource_buffer_native(resolved[index].resource.buffer.buffer);
        uint64_t offset = resolved[index].resource.buffer.offset, size = resolved[index].resource.buffer.size;
        if (map->uniform[i]) {
            if (size > UINT64_MAX - 255) return native_failure_status(NATIVE_INVALID_ARGUMENT);
            size = (size + 255) & ~UINT64_C(255);
        }
        native_d3d12_buffer *native = buffer->handle.d3d12;
        if (!native || offset > native->allocation_size || size > native->allocation_size - offset)
            return native_failure_status(NATIVE_INVALID_ARGUMENT);
        out->buffers[i] = (doe_dx_buffer_binding){native->allocation,offset,size};
    }
    for (size_t i = 0; i < map->texture_count; ++i) {
        size_t index = map->texture_indices[i];
        if (index >= pipeline->binding_count ||
            (resolved[index].kind != DOE_BIND_TEXTURE && resolved[index].kind != DOE_BIND_STORAGE_TEXTURE &&
            resolved[index].kind != DOE_BIND_EXTERNAL_TEXTURE))
            return native_failure_status(NATIVE_INVALID_STATE);
        doe_resource_view *view = resolved[index].kind == DOE_BIND_EXTERNAL_TEXTURE ?
            doe_resource_external_texture_plane(resolved[index].resource.external_texture, 0) : resolved[index].resource.view;
        const doe_resource_view_desc *span = doe_resource_view_description(view);
        doe_resource_texture *texture = doe_resource_view_texture(view);
        const doe_resource_texture_desc *desc = doe_resource_texture_description(texture);
        if (!native_d3d12_view_descriptor(span,desc,&out->texture_views[i]))
            return native_failure_status(NATIVE_UNSUPPORTED);
        const native_view *view_payload=doe_resource_view_native(view);
        if (!view_payload) return native_failure_status(NATIVE_INVALID_STATE);
        for (uint32_t channel=0;channel<4;++channel) out->texture_views[i].swizzle[channel]=view_payload->d3d12_swizzle[channel];
        native_texture *native = doe_resource_texture_native(texture);
        if (!native || !native->d3d12 || !native_shared_texture_accessible(texture)) return native_failure_status(NATIVE_INVALID_STATE);
        out->textures[i] = native->d3d12;
    }
    for (size_t i = 0; i < map->sampler_count; ++i) {
        size_t index = map->sampler_indices[i];
        if (index >= pipeline->binding_count || resolved[index].kind != DOE_BIND_SAMPLER ||
            !native_d3d12_sampler_descriptor(doe_resource_sampler_description(resolved[index].resource.sampler),&out->samplers[i]))
            return native_failure_status(NATIVE_INVALID_ARGUMENT);
    }
    return native_failure_status(NATIVE_OK);
#else
    (void)pipeline;
    (void)map;
    (void)resolved;
    (void)out;
    return native_failure_status(NATIVE_UNAVAILABLE);
#endif
}

native_failure native_d3d12_binding_snapshot(const doe_resource_command *record,native_d3d12_snapshot *out)
{
#if defined(_WIN32)
    native_pipeline *pipeline=doe_resource_pipeline_native(record->value.dispatch.pipeline);
    if (!pipeline || !pipeline->d3d12_compute) return native_failure_status(NATIVE_INVALID_STATE);
    doe_resource_binding resolved[NATIVE_MAX_PIPELINE_BINDINGS];
    doe_resource_status resource=native_resolve_resources(pipeline,
        doe_resource_pipeline_get_layout(record->value.dispatch.pipeline),record->value.dispatch.groups,
        record->value.dispatch.dynamic_offsets,resolved);
    if (resource!=DOE_RESOURCE_OK) return native_failure_status(NATIVE_INVALID_ARGUMENT);
    native_failure failure=native_d3d12_binding_values(pipeline,pipeline->d3d12_compute,resolved,out);
    if (failure.status==NATIVE_OK) {
        memset(out->values.immediate_words,0,sizeof(out->values.immediate_words));
        if (pipeline->marked) {
            if (!pipeline->d3d12_compute->has_mark_buffer) return native_failure_status(NATIVE_INVALID_STATE);
            failure=native_marks_dispatch_d3d12(pipeline->device,pipeline,resolved,
                &out->buffers[pipeline->d3d12_compute->mark_buffer_slot],out->values.immediate_words);
            out->values.immediate_initialized_bytes=0;
        } else {
            memcpy(out->values.immediate_words,record->value.dispatch.immediates.words,
                sizeof(record->value.dispatch.immediates.words));
            out->values.immediate_initialized_bytes=record->value.dispatch.immediates.initialized_bytes;
        }
    }
    return failure;
#else
    (void)record;
    (void)out;
    return native_failure_status(NATIVE_UNAVAILABLE);
#endif
}
