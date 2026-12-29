/* SPDX-License-Identifier: MIT */
#include "internal.h"
#include "d3d12_frontend.h"

static uint32_t vulkan_buffer_usage(WGPUBufferUsage usage)
{
    uint32_t flags = 0;
    if (usage & (WGPUBufferUsage_CopySrc | WGPUBufferUsage_MapWrite)) flags |= DOE_VK_BUFFER_COPY_SRC;
    if (usage & (WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead | WGPUBufferUsage_QueryResolve)) flags |= DOE_VK_BUFFER_COPY_DST;
    if (usage & WGPUBufferUsage_Uniform) flags |= DOE_VK_BUFFER_UNIFORM;
    if (usage & WGPUBufferUsage_Storage) flags |= DOE_VK_BUFFER_STORAGE;
    if (usage & WGPUBufferUsage_Vertex) flags |= DOE_VK_BUFFER_VERTEX;
    if (usage & WGPUBufferUsage_Index) flags |= DOE_VK_BUFFER_INDEX;
    if (usage & WGPUBufferUsage_Indirect) flags |= DOE_VK_BUFFER_INDIRECT | DOE_VK_BUFFER_COPY_SRC;
    return flags;
}

native_failure native_buffer_create(native_buffer *buffer, uint64_t size, WGPUBufferUsage usage,
    native_buffer_memory_intent intent, bool host_mapped)
{
    native_backend *backend = &buffer->device->backend;
    if (backend->kind == WGPUBackendType_Vulkan) {
        /* Mappable buffers keep host-cached memory for host reads. The host only
         * writes the others (queue writes, mapped-at-creation); the Vulkan owner
         * places them by the adapter's resource profile (doe_vk.h). */
        doe_vk_error error = {0};
        doe_vk_status status = doe_vk_buffer_create(backend->value.vulkan.context, size, vulkan_buffer_usage(usage),
            host_mapped ? DOE_VK_MEMORY_HOST : DOE_VK_MEMORY_HOST_DEVICE_LOCAL, &buffer->handle.vulkan, &error);
        return native_failure_vulkan(status, &error);
    }
    if (backend->kind == WGPUBackendType_Metal) {
        /* GPU index validation loads packed words, including an odd final
         * uint16. Only the private allocation is padded; resource bindings,
         * public size and mapped ranges retain their original logical extent.
         * Shared Metal creation initializes this padding before publication. */
        if (usage & WGPUBufferUsage_Index) {
            if (size > UINT64_MAX - 3 || ((size + 3) & ~UINT64_C(3)) > backend->value.metal.caps.max_buffer_length)
                return native_failure_status(NATIVE_OUT_OF_MEMORY);
            size = (size + 3) & ~UINT64_C(3);
        }
        doe_mtl_error error = {0};
        doe_mtl_status status = doe_mtl_buffer_create(backend->value.metal.context,
            size, DOE_MTL_SHARED, &buffer->handle.metal, &error);
        return native_failure_metal(status, &error);
    }
    if (backend->kind == WGPUBackendType_D3D12) return native_d3d12_buffer_create(buffer, size, usage, intent);
    return native_failure_status(NATIVE_UNSUPPORTED);
}

void native_buffer_close(native_buffer *buffer)
{
    if (buffer->device->backend.kind == WGPUBackendType_Vulkan) doe_vk_buffer_release(buffer->handle.vulkan);
    else if (buffer->device->backend.kind == WGPUBackendType_Metal) {
        if (buffer->shared_upload) native_shared_upload_leave(buffer);
        doe_mtl_buffer_release(buffer->handle.metal);
    }
    else if (buffer->device->backend.kind == WGPUBackendType_D3D12) {
        if (buffer->shared_upload) native_shared_upload_leave(buffer);
        native_d3d12_buffer_close(buffer);
    }
    buffer->handle = (native_buffer_handle){0};
}

native_failure native_buffer_read(native_buffer *buffer, uint64_t offset, void *bytes, size_t size)
{
    if (buffer->device->backend.kind == WGPUBackendType_Vulkan)
        return native_failure_vulkan(doe_vk_buffer_read(buffer->handle.vulkan, offset, bytes, size), NULL);
    if (buffer->device->backend.kind == WGPUBackendType_Metal)
        return native_failure_metal(doe_mtl_buffer_read(buffer->handle.metal, offset, bytes, size), NULL);
    if (buffer->device->backend.kind == WGPUBackendType_D3D12)
        return native_d3d12_buffer_read(buffer, offset, bytes, size);
    return native_failure_status(NATIVE_UNSUPPORTED);
}

bool native_buffer_host_lendable(const native_buffer *buffer)
{
    /* Every public Vulkan buffer is persistently mapped coherent host memory
     * and every public Metal buffer is a shared allocation (native_buffer_create). */
    if (buffer->device->backend.kind == WGPUBackendType_Vulkan ||
        buffer->device->backend.kind == WGPUBackendType_Metal) return true;
    return buffer->device->backend.kind == WGPUBackendType_D3D12 && buffer->handle.d3d12 &&
        buffer->handle.d3d12->memory == DOE_DX_READBACK;
}

bool native_buffer_host_writable(const native_buffer *buffer)
{
    /* A Vulkan buffer in write-combined memory keeps a separate mapping, because
     * an application may also read what it maps for writing. */
    if (buffer->device->backend.kind == WGPUBackendType_Metal) return true;
    if (buffer->device->backend.kind == WGPUBackendType_Vulkan)
        return doe_vk_buffer_host_write_lendable(buffer->handle.vulkan);
    return buffer->device->backend.kind == WGPUBackendType_D3D12 &&
        native_d3d12_buffer_write_lendable(buffer);
}

native_failure native_buffer_host_write_range(native_buffer *buffer, uint64_t offset,
    size_t size, unsigned char **out)
{
    if (buffer->device->backend.kind == WGPUBackendType_Metal) {
        void *range = NULL;
        doe_mtl_status status = doe_mtl_buffer_host_write_range(buffer->handle.metal, offset, size, &range);
        if (status == DOE_MTL_OK) *out = range;
        return native_failure_metal(status, NULL);
    }
    if (buffer->device->backend.kind == WGPUBackendType_Vulkan) {
        void *range = NULL;
        doe_vk_status status = doe_vk_buffer_host_write_range(buffer->handle.vulkan, offset, size, &range);
        if (status == DOE_VK_OK) *out = range;
        return native_failure_vulkan(status, NULL);
    }
    if (buffer->device->backend.kind == WGPUBackendType_D3D12)
        return native_d3d12_buffer_lend_write(buffer, offset, size, out);
    return native_failure_status(NATIVE_UNSUPPORTED);
}

void native_buffer_host_return(native_buffer *buffer)
{
    if (buffer->device->backend.kind == WGPUBackendType_D3D12) native_d3d12_buffer_return(buffer);
}

native_failure native_buffer_host_range(native_buffer *buffer, uint64_t offset, size_t size,
    const unsigned char **out)
{
    if (buffer->device->backend.kind == WGPUBackendType_D3D12)
        return native_d3d12_buffer_lend(buffer, offset, size, out);
    const void *range = NULL;
    if (buffer->device->backend.kind == WGPUBackendType_Metal) {
        doe_mtl_status status = doe_mtl_buffer_host_range(buffer->handle.metal, offset, size, &range);
        if (status == DOE_MTL_OK) *out = range;
        return native_failure_metal(status, NULL);
    }
    if (buffer->device->backend.kind != WGPUBackendType_Vulkan) return native_failure_status(NATIVE_UNSUPPORTED);
    doe_vk_status status = doe_vk_buffer_host_range(buffer->handle.vulkan, offset, size, &range);
    if (status == DOE_VK_OK) *out = range;
    return native_failure_vulkan(status, NULL);
}

native_failure native_buffer_write(native_buffer *buffer, uint64_t offset, const void *bytes, size_t size)
{
    if (buffer->device->backend.kind == WGPUBackendType_Vulkan)
        return native_failure_vulkan(doe_vk_buffer_write(buffer->handle.vulkan, offset, bytes, size), NULL);
    if (buffer->device->backend.kind == WGPUBackendType_Metal)
        return native_failure_metal(doe_mtl_buffer_write(buffer->handle.metal, offset, bytes, size), NULL);
    if (buffer->device->backend.kind == WGPUBackendType_D3D12)
        return native_d3d12_buffer_write(buffer, offset, bytes, size);
    return native_failure_status(NATIVE_UNSUPPORTED);
}
