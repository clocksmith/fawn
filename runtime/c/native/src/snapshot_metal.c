/* SPDX-License-Identifier: MIT */
#include "doe_native_snapshot.h"
#include "metal_frontend.h"
#include <stdlib.h>
#include <string.h>

static bool clone_buffers(native_device *device, const DoeNativeMetalBufferGraph *graph,
    native_command_handle commands, WGPUBuffer *clones, bool preserve_aliases)
{
    for (size_t i = 0; i < graph->bufferCount; i++) {
        WGPUBuffer source_handle = graph->buffers[i];
        size_t earlier = preserve_aliases ? 0 : i;
        while (earlier < i && graph->buffers[earlier] != source_handle) earlier++;
        if (earlier < i) {
            clones[i] = clones[earlier];
            wgpuBufferAddRef(clones[i]);
            continue;
        }

        WGPUBufferDescriptor descriptor = WGPU_BUFFER_DESCRIPTOR_INIT;
        descriptor.size = wgpuBufferGetSize(source_handle);
        descriptor.usage = wgpuBufferGetUsage(source_handle);
        native_buffer_creation created = native_device_create_buffer_result(device,
            &descriptor, device->backend.limits.maxBufferSize);
        if (!created.buffer) return false;
        clones[i] = created.buffer;
        native_buffer *source = doe_resource_buffer_native((doe_resource_buffer *)source_handle);
        native_buffer *destination = doe_resource_buffer_native((doe_resource_buffer *)clones[i]);
        /* Metal verifies ownership and liveness and takes the recording leases. */
        if (doe_mtl_commands_copy(commands.value.metal, source->handle.metal, 0,
            destination->handle.metal, 0, descriptor.size, NULL) != DOE_MTL_OK) return false;
    }
    return true;
}

static bool clone_texture_objects(WGPUDevice handle, const DoeNativeMetalGraph *graph,
    WGPUTexture *textures, WGPUTextureView *views)
{
    native_device *device = (native_device *)handle;
    for (size_t i = 0; i < graph->textureCount; i++) {
        WGPUTexture source_handle = graph->textures[i];
        doe_resource_texture *source = (doe_resource_texture *)source_handle;
        if (doe_resource_texture_device(source) != device || !doe_resource_texture_available(source))
            return false;
        native_texture *payload = doe_resource_texture_native(source);
        const doe_resource_texture_desc *desc = doe_resource_texture_description(source);
        if (!payload || payload->surface || payload->shared_memory ||
            desc->dimension != WGPUTextureDimension_2D || desc->samples != 1 ||
            (desc->usage & WGPUTextureUsage_TransientAttachment)) return false;

        size_t earlier = 0;
        while (earlier < i && graph->textures[earlier] != source_handle) earlier++;
        if (earlier < i) {
            textures[i] = textures[earlier];
            wgpuTextureAddRef(textures[i]);
        } else {
            const WGPUTextureDescriptor descriptor = {.dimension=desc->dimension,.format=desc->format,
                .size={desc->width,desc->height,desc->depth_or_layers},.mipLevelCount=desc->mip_levels,
                .sampleCount=desc->samples,.usage=desc->usage,.viewFormatCount=desc->view_format_count,
                .viewFormats=desc->view_formats};
            textures[i] = native_metal_create_snapshot_texture(device, &descriptor);
            if (!textures[i]) return false;
        }
    }
    for (size_t i = 0; i < graph->viewCount; i++) {
        doe_resource_view *source = (doe_resource_view *)graph->views[i];
        const doe_resource_view_desc *desc = doe_resource_view_description(source);
        if (!desc || desc->swizzled) return false;
        WGPUTexture parent = (WGPUTexture)doe_resource_view_texture(source);
        size_t parent_index = 0;
        while (parent_index < graph->textureCount && graph->textures[parent_index] != parent) parent_index++;
        if (parent_index == graph->textureCount) return false;

        size_t earlier = 0;
        while (earlier < i && graph->views[earlier] != graph->views[i]) earlier++;
        if (earlier < i) {
            views[i] = views[earlier];
            wgpuTextureViewAddRef(views[i]);
        } else {
            const WGPUTextureViewDescriptor descriptor = {.format=desc->format,.dimension=desc->dimension,
                .baseMipLevel=desc->base_mip,.mipLevelCount=desc->mip_count,.baseArrayLayer=desc->base_layer,
                .arrayLayerCount=desc->layer_count,.aspect=desc->aspect,.usage=desc->usage};
            views[i] = native_metal_create_snapshot_view((doe_resource_texture *)textures[parent_index], &descriptor);
            if (!views[i]) return false;
        }
    }
    return true;
}

static bool record_texture_copies(native_command_handle commands, const DoeNativeMetalGraph *graph,
    const WGPUTexture *textures)
{
    for (size_t i = 0; i < graph->textureCount; i++) {
        size_t earlier = 0;
        while (earlier < i && graph->textures[earlier] != graph->textures[i]) earlier++;
        if (earlier < i) continue;
        native_texture *source = doe_resource_texture_native((doe_resource_texture *)graph->textures[i]);
        native_texture *destination = doe_resource_texture_native((doe_resource_texture *)textures[i]);
        if (!source || !destination ||
            doe_mtl_commands_clone_texture(commands.value.metal, source->metal, destination->metal, NULL) != DOE_MTL_OK)
            return false;
    }
    return true;
}

static uint32_t clone_metal_graph(WGPUDevice handle, const DoeNativeMetalGraph *resources,
    const DoeNativeMetalGraphOutput *child, bool preserve_aliases)
{
    native_device *device = (native_device *)handle;
    if (!device || !resources || !child || device->backend.kind != WGPUBackendType_Metal) return 0;
    const DoeNativeMetalBufferGraph *graph = &resources->bufferGraph;
    if ((!graph->bufferCount && !resources->textureCount) ||
        graph->bufferCount > SIZE_MAX / sizeof(*child->buffers) ||
        graph->groupCount > SIZE_MAX / sizeof(*child->groups) ||
        resources->textureCount > SIZE_MAX / sizeof(*child->textures) ||
        resources->viewCount > SIZE_MAX / sizeof(*child->views) ||
        (graph->bufferCount && (!graph->buffers || !child->buffers)) ||
        (graph->groupCount && (!graph->groups || !child->groups)) ||
        (resources->textureCount && (!resources->textures || !child->textures)) ||
        (resources->viewCount && (!resources->views || !child->views || !resources->textureCount))) return 0;

    WGPUBuffer *buffers = graph->bufferCount ? calloc(graph->bufferCount, sizeof(*buffers)) : NULL;
    WGPUBindGroup *groups = graph->groupCount ? calloc(graph->groupCount, sizeof(*groups)) : NULL;
    WGPUTexture *textures = resources->textureCount ? calloc(resources->textureCount, sizeof(*textures)) : NULL;
    WGPUTextureView *views = resources->viewCount ? calloc(resources->viewCount, sizeof(*views)) : NULL;
    bool ready = (!graph->bufferCount || buffers) && (!graph->groupCount || groups) &&
        (!resources->textureCount || textures) && (!resources->viewCount || views);

    native_device_retain(device);
    /* The caller holds the source and keeps its objects live. The private
     * constructors neither submit nor settle queued work or report WebGPU
     * errors on the parent device. */
    if (ready) ready = clone_texture_objects(handle, resources, textures, views);
    native_lock(device);
    ready = ready && native_device_result(device) == NATIVE_OK &&
        !device->access_batch.kind && !device->metal_writes.kind;
    if (ready) {
        native_queue_settlement settled = native_poll_pending(device);
        ready = settled.failure.status == NATIVE_OK && settled.complete && !device->queue_failed;
    }

    for (size_t i = 0; ready && i < graph->bufferCount; i++) {
        doe_resource_buffer *source = (doe_resource_buffer *)graph->buffers[i];
        ready = doe_resource_buffer_device(source) == device &&
            doe_resource_buffer_map_state(source) == WGPUBufferMapState_Unmapped &&
            wgpuBufferGetSize(graph->buffers[i]) % 4 == 0;
    }
    for (size_t i = 0; ready && i < graph->groupCount; i++)
        ready = doe_resource_bind_group_device((doe_resource_bind_group *)graph->groups[i]) == device;

    native_command_handle commands = {0};
    if (ready) ready = native_command_create(&device->backend, &commands).status == NATIVE_OK;
    if (ready) ready = clone_buffers(device, graph, commands, buffers, preserve_aliases);
    if (ready) ready = record_texture_copies(commands, resources, textures);
    const doe_resource_binding_remap remap = {.buffer_count=graph->bufferCount,.sources=graph->buffers,
        .clones=buffers,.view_count=resources->viewCount,.views=resources->views,.cloned_views=views};
    for (size_t i = 0; ready && i < graph->groupCount; i++) {
        doe_resource_bind_group *group = NULL;
        ready = doe_resource_bind_group_clone((doe_resource_bind_group *)graph->groups[i],
            &remap, &group) == DOE_RESOURCE_OK;
        groups[i] = (WGPUBindGroup)group;
    }
    if (ready) ready = native_submit_backend_commands_async(device, commands).status == NATIVE_OK;
    else if (native_command_release(&commands) != NATIVE_OK) abort();
    native_unlock(device);

    if (ready) {
        if (graph->bufferCount) memcpy(child->buffers, buffers, graph->bufferCount * sizeof(*buffers));
        if (graph->groupCount) memcpy(child->groups, groups, graph->groupCount * sizeof(*groups));
        if (resources->textureCount) memcpy(child->textures, textures, resources->textureCount * sizeof(*textures));
        if (resources->viewCount) memcpy(child->views, views, resources->viewCount * sizeof(*views));
    } else {
        if (groups) for (size_t i = 0; i < graph->groupCount; i++) wgpuBindGroupRelease(groups[i]);
        if (views) for (size_t i = 0; i < resources->viewCount; i++) wgpuTextureViewRelease(views[i]);
        if (textures) for (size_t i = 0; i < resources->textureCount; i++) wgpuTextureRelease(textures[i]);
        if (buffers) for (size_t i = 0; i < graph->bufferCount; i++) wgpuBufferRelease(buffers[i]);
    }
    free(views);
    free(textures);
    free(groups);
    free(buffers);
    native_device_release(device);
    return ready ? 1u : 0u;
}

uint32_t doeNativeSnapshotCloneMetalGraph(WGPUDevice device, const DoeNativeMetalGraph *graph,
    const DoeNativeMetalGraphOutput *child)
{
    return clone_metal_graph(device, graph, child, true);
}

uint32_t doeNativeSnapshotCloneMetalBufferGraph(WGPUDevice device, const DoeNativeMetalBufferGraph *graph,
    WGPUBuffer *child_buffers, WGPUBindGroup *child_groups)
{
    if (!graph || !graph->bufferCount) return 0;
    const DoeNativeMetalGraph resources = {.bufferGraph=*graph};
    const DoeNativeMetalGraphOutput child = {.buffers=child_buffers,.groups=child_groups};
    return clone_metal_graph(device, &resources, &child, true);
}

uint32_t doeNativeSnapshotCloneMetalBuffers(WGPUDevice device, size_t count,
    const WGPUBuffer *sources, WGPUBuffer *out)
{
    const DoeNativeMetalGraph resources = {.bufferGraph={.bufferCount=count,.buffers=sources}};
    const DoeNativeMetalGraphOutput child = {.buffers=out};
    return clone_metal_graph(device, &resources, &child, false);
}

static bool valid_restore_texture(native_device *device, WGPUTexture handle,
    native_texture **out_payload, const doe_resource_texture_desc **out_desc)
{
    if (!handle) return false;
    doe_resource_texture *tex = (doe_resource_texture *)handle;
    if (doe_resource_texture_device(tex) != device || !doe_resource_texture_available(tex))
        return false;
    native_texture *payload = doe_resource_texture_native(tex);
    const doe_resource_texture_desc *desc = doe_resource_texture_description(tex);
    if (!payload || !desc || payload->surface || payload->shared_memory ||
        desc->dimension != WGPUTextureDimension_2D || desc->samples != 1 ||
        (desc->usage & WGPUTextureUsage_TransientAttachment))
        return false;
    *out_payload = payload;
    *out_desc = desc;
    return true;
}

uint32_t doeNativeSnapshotRestoreMetalTextures(WGPUDevice handle, size_t count,
    const WGPUTexture *sources, const WGPUTexture *destinations)
{
    native_device *device = (native_device *)handle;
    if (!device || !count || !sources || !destinations || device->backend.kind != WGPUBackendType_Metal)
        return 0;

    native_device_retain(device);
    native_lock(device);
    bool ready = native_device_result(device) == NATIVE_OK &&
        !device->access_batch.kind && !device->metal_writes.kind;
    if (ready) {
        native_queue_settlement settled = native_poll_pending(device);
        ready = settled.failure.status == NATIVE_OK && settled.complete && !device->queue_failed;
    }

    /* Validate all pairs before encoding or submitting so any refusal leaves
     * every destination texture untouched. */
    for (size_t i = 0; ready && i < count; i++) {
        native_texture *src_payload = NULL;
        native_texture *dst_payload = NULL;
        const doe_resource_texture_desc *src_desc = NULL;
        const doe_resource_texture_desc *dst_desc = NULL;
        if (sources[i] == destinations[i] ||
            !valid_restore_texture(device, sources[i], &src_payload, &src_desc) ||
            !valid_restore_texture(device, destinations[i], &dst_payload, &dst_desc)) {
            ready = false;
            break;
        }
        if (src_desc->format != dst_desc->format ||
            src_desc->width != dst_desc->width ||
            src_desc->height != dst_desc->height ||
            src_desc->depth_or_layers != dst_desc->depth_or_layers ||
            src_desc->mip_levels != dst_desc->mip_levels ||
            src_desc->samples != dst_desc->samples) {
            ready = false;
            break;
        }
        for (size_t j = 0; j < count; j++) {
            if (destinations[i] == sources[j] || (j < i && destinations[i] == destinations[j])) {
                ready = false;
                break;
            }
        }
    }

    native_command_handle commands = {0};
    if (ready) ready = native_command_create(&device->backend, &commands).status == NATIVE_OK;
    for (size_t i = 0; ready && i < count; i++) {
        native_texture *src = doe_resource_texture_native((doe_resource_texture *)sources[i]);
        native_texture *dst = doe_resource_texture_native((doe_resource_texture *)destinations[i]);
        if (doe_mtl_commands_clone_texture(commands.value.metal, src->metal, dst->metal, NULL) != DOE_MTL_OK)
            ready = false;
    }
    if (ready) ready = native_submit_backend_commands_async(device, commands).status == NATIVE_OK;
    else if (commands.value.metal && native_command_release(&commands) != NATIVE_OK) abort();
    native_unlock(device);
    native_device_release(device);
    return ready ? 1u : 0u;
}

static bool valid_restore_buffer(native_device *device, WGPUBuffer handle,
    native_buffer **out_payload, const doe_resource_buffer_desc **out_desc)
{
    if (!handle) return false;
    doe_resource_buffer *buf = (doe_resource_buffer *)handle;
    if (doe_resource_buffer_device(buf) != device ||
        !doe_resource_buffer_available(buf) ||
        doe_resource_buffer_map_state(buf) != WGPUBufferMapState_Unmapped)
        return false;
    native_buffer *payload = doe_resource_buffer_native(buf);
    const doe_resource_buffer_desc *desc = doe_resource_buffer_description(buf);
    if (!payload || !payload->handle.metal || !desc ||
        desc->size == 0 || desc->size % 4 != 0)
        return false;
    *out_payload = payload;
    *out_desc = desc;
    return true;
}

uint32_t doeNativeSnapshotRestoreMetalBuffers(WGPUDevice handle, size_t count,
    const WGPUBuffer *sources, const WGPUBuffer *destinations)
{
    native_device *device = (native_device *)handle;
    if (!device || !count || count > SIZE_MAX / sizeof(*sources) ||
        !sources || !destinations || device->backend.kind != WGPUBackendType_Metal)
        return 0;

    native_device_retain(device);
    native_lock(device);
    bool ready = native_device_result(device) == NATIVE_OK &&
        !device->access_batch.kind && !device->metal_writes.kind;
    if (ready) {
        native_queue_settlement settled = native_poll_pending(device);
        ready = settled.failure.status == NATIVE_OK && settled.complete && !device->queue_failed;
    }

    /* Validate all pairs before encoding or submitting so any refusal leaves
     * every destination buffer untouched. */
    for (size_t i = 0; ready && i < count; i++) {
        native_buffer *src_payload = NULL;
        native_buffer *dst_payload = NULL;
        const doe_resource_buffer_desc *src_desc = NULL;
        const doe_resource_buffer_desc *dst_desc = NULL;
        if (sources[i] == destinations[i] ||
            !valid_restore_buffer(device, sources[i], &src_payload, &src_desc) ||
            !valid_restore_buffer(device, destinations[i], &dst_payload, &dst_desc) ||
            doe_resource_buffer_sealed((doe_resource_buffer *)destinations[i]) ||
            src_desc->size != dst_desc->size) {
            ready = false;
            break;
        }
        for (size_t j = 0; j < count; j++) {
            if (destinations[i] == sources[j] || (j < i && destinations[i] == destinations[j])) {
                ready = false;
                break;
            }
        }
    }

    native_command_handle commands = {0};
    if (ready) ready = native_command_create(&device->backend, &commands).status == NATIVE_OK;
    for (size_t i = 0; ready && i < count; i++) {
        doe_resource_buffer *src_buf = (doe_resource_buffer *)sources[i];
        doe_resource_buffer *dst_buf = (doe_resource_buffer *)destinations[i];
        native_buffer *src = doe_resource_buffer_native(src_buf);
        native_buffer *dst = doe_resource_buffer_native(dst_buf);
        const doe_resource_buffer_desc *desc = doe_resource_buffer_description(src_buf);
        if (doe_mtl_commands_copy(commands.value.metal, src->handle.metal, 0,
            dst->handle.metal, 0, desc->size, NULL) != DOE_MTL_OK)
            ready = false;
    }
    if (ready) ready = native_submit_backend_commands_async(device, commands).status == NATIVE_OK;
    else if (commands.value.metal && native_command_release(&commands) != NATIVE_OK) abort();
    native_unlock(device);
    native_device_release(device);
    return ready ? 1u : 0u;
}
