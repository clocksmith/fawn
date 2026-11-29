/* SPDX-License-Identifier: MIT */
#include "doe_native_snapshot.h"
#include "internal.h"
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

static uint32_t clone_metal_graph(WGPUDevice handle, const DoeNativeMetalBufferGraph *graph,
    WGPUBuffer *child_buffers, WGPUBindGroup *child_groups, bool preserve_aliases)
{
    native_device *device = (native_device *)handle;
    if (!device || !graph || !graph->buffers || !child_buffers || !graph->bufferCount ||
        graph->bufferCount > SIZE_MAX / sizeof(*child_buffers) ||
        graph->groupCount > SIZE_MAX / sizeof(*child_groups) ||
        (graph->groupCount && (!graph->groups || !child_groups))) return 0;

    WGPUBuffer *buffers = calloc(graph->bufferCount, sizeof(*buffers));
    WGPUBindGroup *groups = graph->groupCount ? calloc(graph->groupCount, sizeof(*groups)) : NULL;
    if (!buffers || (graph->groupCount && !groups)) {
        free(buffers);
        free(groups);
        return 0;
    }
    native_device_retain(device);
    native_lock(device);
    bool ready = device->backend.kind == WGPUBackendType_Metal &&
        native_device_result(device) == NATIVE_OK && !device->access_batch.kind && !device->metal_writes.kind;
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
    for (size_t i = 0; ready && i < graph->groupCount; i++) {
        doe_resource_bind_group *child = NULL;
        ready = doe_resource_bind_group_clone_buffers((doe_resource_bind_group *)graph->groups[i],
            graph->bufferCount, graph->buffers, buffers, &child) == DOE_RESOURCE_OK;
        groups[i] = (WGPUBindGroup)child;
    }
    if (ready) ready = native_submit_backend_commands_async(device, commands).status == NATIVE_OK;
    else if (native_command_release(&commands) != NATIVE_OK) abort();
    native_unlock(device);

    if (ready) {
        memcpy(child_buffers, buffers, graph->bufferCount * sizeof(*buffers));
        if (graph->groupCount) memcpy(child_groups, groups, graph->groupCount * sizeof(*groups));
    } else {
        if (groups) for (size_t i = 0; i < graph->groupCount; i++) wgpuBindGroupRelease(groups[i]);
        for (size_t i = 0; i < graph->bufferCount; i++) wgpuBufferRelease(buffers[i]);
    }
    free(groups);
    free(buffers);
    native_device_release(device);
    return ready ? 1u : 0u;
}

uint32_t doeNativeSnapshotCloneMetalBufferGraph(WGPUDevice device, const DoeNativeMetalBufferGraph *graph,
    WGPUBuffer *child_buffers, WGPUBindGroup *child_groups)
{
    return clone_metal_graph(device, graph, child_buffers, child_groups, true);
}

uint32_t doeNativeSnapshotCloneMetalBuffers(WGPUDevice device, size_t count,
    const WGPUBuffer *sources, WGPUBuffer *out)
{
    const DoeNativeMetalBufferGraph graph = {.bufferCount=count,.buffers=sources};
    return clone_metal_graph(device, &graph, out, NULL, false);
}
