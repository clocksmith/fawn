/* SPDX-License-Identifier: MIT */
#include "d3d12_frontend.h"
#include "pending.h"
#include "queue_bundle.h"
#include <stdlib.h>

bool native_d3d12_buffer_write_lendable(const native_buffer *buffer)
{
    return buffer->handle.d3d12 && buffer->handle.d3d12->memory==DOE_DX_UPLOAD;
}

#if defined(_WIN32)
/* Every temporary native buffer is retained by the existing private command
 * before submission. The same pending owner keeps the device alive if a wait
 * cannot prove completion; releasing the call's staging lease never frees it. */
static native_failure copy_now(native_device *device, doe_dx_buffer *source, uint64_t from,
    doe_dx_buffer *destination, uint64_t to, uint64_t size)
{
    native_command_handle command = {0};
    native_failure failure = native_d3d12_prepare_recording(device);
    if (failure.status != NATIVE_OK) return failure;
    failure = native_command_create(&device->backend, &command);
    if (failure.status != NATIVE_OK) return failure;
    doe_dx_error detail = {0};
    doe_dx_status status = doe_dx_commands_copy(command.value.d3d12.commands,
        source, from, destination, to, size, &detail);
    if (status != DOE_DX_OK) {
        failure = native_failure_d3d12(status, &detail);
        if (native_command_release(&command) != NATIVE_OK) abort();
        return failure;
    }
    return native_submit_backend_commands(device, command);
}

static void unlink_deferred(native_device *device, native_d3d12_buffer *payload)
{
    native_d3d12_buffer **cursor = &device->backend.value.d3d12.deferred_zero;
    while (*cursor != payload) cursor = &(*cursor)->next_deferred;
    *cursor = payload->next_deferred;
    payload->next_deferred = NULL;
    payload->zero_deferred = false;
}

static native_failure upload(native_buffer *buffer, uint64_t offset,
    const void *bytes, size_t size)
{
    native_device *device = buffer->device;
    native_d3d12_buffer *payload = buffer->handle.d3d12;
    bool replaces_zero = payload->zero_deferred && !offset && size == payload->allocation_size;
    doe_dx_upload_slice slice = {0};
    doe_dx_error error = {0};
    doe_dx_status status = doe_dx_upload_slice_write(device->backend.value.d3d12.context,
        bytes, size, 4, &slice, &error);
    if (status != DOE_DX_OK) return native_failure_d3d12(status, &error);

    native_failure failure = native_failure_status(NATIVE_OK);
    if (!replaces_zero) failure = native_d3d12_materialize_zero(device);
    if (failure.status == NATIVE_OK) {
        bool recorded = false;
        failure = native_d3d12_write_record(device, slice.buffer, slice.offset, payload->allocation,
            payload->memory, offset, size, &recorded);
        /* The retained write log or a submitted copy now owns this initialization. */
        if (replaces_zero && recorded) unlink_deferred(device, payload);
    }
    doe_dx_buffer_release(slice.buffer);
    return failure;
}

static native_failure fill(native_device *device, doe_dx_commands *commands, const native_d3d12_buffer *payload)
{
    doe_dx_buffer *zero = NULL;
    doe_dx_error error = {0};
    doe_dx_status status = doe_dx_zero_upload_acquire(device->backend.value.d3d12.context,
        (size_t)payload->allocation_size, &zero, &error);
    if (status == DOE_DX_OK)
        status = doe_dx_commands_copy(commands, zero, 0, payload->allocation, 0, payload->allocation_size, &error);
    doe_dx_buffer_release(zero);
    return native_failure_d3d12(status, &error);
}

native_failure native_d3d12_materialize_zero(native_device *device)
{
    if (device->backend.kind != WGPUBackendType_D3D12 || !device->backend.value.d3d12.deferred_zero)
        return native_failure_status(NATIVE_OK);
    /* No recording has used these buffers yet, so the open one can fill them at any point. */
    const native_pending *shared = native_bundle_open(device);
    while (shared && device->backend.value.d3d12.deferred_zero) {
        native_d3d12_buffer *payload = device->backend.value.d3d12.deferred_zero;
        native_failure filled = fill(device, shared->native.value.d3d12.commands, payload);
        if (filled.status != NATIVE_OK) return filled;
        unlink_deferred(device, payload);
    }
    if (shared) return native_failure_status(NATIVE_OK);
    native_command_handle command = {0};
    native_failure failure = native_command_create(&device->backend, &command);
    if (failure.status != NATIVE_OK) return failure;
    /* Record every fill before unlinking any: a failure discards the whole
     * command and leaves every buffer deferred, never half-published. */
    for (native_d3d12_buffer *payload = device->backend.value.d3d12.deferred_zero;
         payload && failure.status == NATIVE_OK; payload = payload->next_deferred)
        failure = fill(device, command.value.d3d12.commands, payload);
    if (failure.status != NATIVE_OK) {
        if (native_command_release(&command) != NATIVE_OK) abort();
        return failure;
    }
    bool submitted = false;
    failure = native_submit_d3d12_copies(device, command, &submitted);
    if (submitted) {
        while (device->backend.value.d3d12.deferred_zero)
            unlink_deferred(device, device->backend.value.d3d12.deferred_zero);
    }
    return failure;
}

native_failure native_d3d12_buffer_create(native_buffer *buffer, uint64_t size, WGPUBufferUsage usage,
    native_buffer_memory_intent intent)
{
    bool direct_readback = intent == NATIVE_BUFFER_MAP_READ;
    bool direct_upload = intent == NATIVE_BUFFER_MAP_WRITE;
    if (intent < NATIVE_BUFFER_GENERAL || intent > NATIVE_BUFFER_MAP_WRITE ||
        (direct_upload && (!(usage & WGPUBufferUsage_MapWrite) ||
            (usage & ~(WGPUBufferUsage_MapWrite | WGPUBufferUsage_CopySrc)))) ||
        (direct_readback && (!(usage & WGPUBufferUsage_MapRead) ||
            (usage & ~(WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst)))))
        return native_failure_status(NATIVE_INVALID_ARGUMENT);
    uint64_t alignment = usage & WGPUBufferUsage_Uniform ?
        buffer->device->backend.value.d3d12.caps.limits.uniform_offset_alignment : 4;
    uint64_t bound = native_allocation_bound(buffer->device);
    if (!alignment || (alignment & (alignment - 1)) || size > UINT64_MAX - (alignment - 1))
        return native_failure_status(NATIVE_INVALID_ARGUMENT);
    uint64_t physical = (size + alignment - 1) & ~(alignment - 1);
    if (!physical || physical > bound || physical > SIZE_MAX)
        return native_failure_status(NATIVE_OUT_OF_MEMORY);
    if ((usage & WGPUBufferUsage_Vertex) && bound - physical >= DOE_DX_VERTEX_MARGIN)
        physical += DOE_DX_VERTEX_MARGIN;
    native_d3d12_buffer *payload = calloc(1, sizeof(*payload));
    if (!payload) return native_failure_status(NATIVE_OUT_OF_MEMORY);
    doe_dx_error error = {0};
    bool known_zero = false;
    doe_dx_context *context = buffer->device->backend.value.d3d12.context;
    doe_dx_status status = direct_readback ?
        doe_dx_buffer_create_readback_zeroed(context,physical,&payload->allocation,&error) :
        direct_upload ? doe_dx_buffer_create(context,physical,DOE_DX_UPLOAD,&payload->allocation,&error) :
        doe_dx_buffer_create_default_known_zero(context,physical,&payload->allocation,&known_zero,&error);
    if (status != DOE_DX_OK) {
        free(payload);
        return native_failure_d3d12(status, &error);
    }
    payload->allocation_size = physical;
    payload->memory = direct_readback ? DOE_DX_READBACK : direct_upload ? DOE_DX_UPLOAD : DOE_DX_DEFAULT;
    buffer->handle.d3d12 = payload;
    /* READBACK construction completed its full zero (CPU, or D3D12 at creation).
     * DEFAULT memory above 1 MiB that D3D12 zeroed at creation (a new
     * committed resource) is already initialized: a fill would copy zeros
     * over zeros (646 MB for Gemma 1B weights, before their own whole writes).
     * Other DEFAULT defers its complete zero copy (native width, CBV padding
     * included) until the device's next recording, transfer or CPU read, unless
     * a whole-allocation write initializes it first. Known-fenced acceptance of
     * either copy protects later GPU uses, never CPU access. */
    if (!direct_readback && !direct_upload && !known_zero) {
        payload->zero_deferred = true;
        payload->next_deferred = buffer->device->backend.value.d3d12.deferred_zero;
        buffer->device->backend.value.d3d12.deferred_zero = payload;
    }
    return native_failure_status(NATIVE_OK);
}

void native_d3d12_buffer_close(native_buffer *buffer)
{
    native_d3d12_buffer *payload = buffer->handle.d3d12;
    if (!payload) return;
    /* Never observed: nothing can read the bytes it no longer needs zeroed. */
    if (payload->zero_deferred) unlink_deferred(buffer->device, payload);
    doe_dx_buffer_release(payload->allocation);
    free(payload);
    buffer->handle.d3d12 = NULL;
}

void native_d3d12_release_soon(native_device *device, const doe_dx_commands *user, uint64_t bytes)
{
    const native_pending *shared = native_bundle_open(device);
    if (shared && user == shared->native.value.d3d12.commands && bytes >= NATIVE_RELEASE_SOON_BYTES)
        native_hand_over_quietly(device);
}

native_failure native_d3d12_buffer_evict(native_buffer *buffer)
{
    native_d3d12_buffer *payload = buffer->handle.d3d12;
    if (!payload) return native_failure_status(NATIVE_OK);
    if (payload->zero_deferred) unlink_deferred(buffer->device, payload);
    native_d3d12_release_soon(buffer->device, doe_dx_buffer_owner(payload->allocation), payload->allocation_size);
    /* Publish open copies to their existing pending owner before rejecting new
     * recordings. Even a failed signal keeps the command's allocation leases. */
    native_failure failure = native_d3d12_flush_writes(buffer->device);
    native_progress_pending(buffer->device);
    doe_dx_status evicted = doe_dx_buffer_evict(payload->allocation);
    return failure.status != NATIVE_OK ? failure : native_failure_d3d12(evicted, NULL);
}

void native_d3d12_buffer_swap_shared(native_buffer *buffer, doe_dx_buffer *shared_alloc)
{
    native_d3d12_buffer *payload = buffer->handle.d3d12;
    if (payload->zero_deferred) unlink_deferred(buffer->device, payload);
    doe_dx_buffer *own = payload->allocation;
    payload->allocation = shared_alloc;
    doe_dx_buffer_release(own);
}

native_failure native_d3d12_buffer_create_shared_upload(native_device *device,
    const void *bytes, size_t size, doe_dx_buffer **out_buffer, bool *submitted)
{
    *out_buffer = NULL;
    *submitted = false;
    native_failure failure = native_d3d12_prepare_recording(device);
    if (failure.status != NATIVE_OK) return failure;
    doe_dx_context *context = device->backend.value.d3d12.context;
    doe_dx_error error = {0};
    doe_dx_buffer *shared_buf = NULL;
    doe_dx_status status = doe_dx_buffer_create_shared_uninitialized(context, size, &shared_buf, &error);
    if (status != DOE_DX_OK) return native_failure_d3d12(status, &error);
    doe_dx_buffer *staging = NULL;
    status = doe_dx_upload_acquire(context, size, &staging, &error);
    if (status == DOE_DX_OK) status = doe_dx_buffer_write(staging, 0, bytes, size, &error);
    native_command_handle command = {0};
    if (status == DOE_DX_OK) failure = native_command_create(&device->backend, &command);
    else failure = native_failure_d3d12(status, &error);
    if (failure.status == NATIVE_OK) {
        status = doe_dx_commands_copy_bytes(command.value.d3d12.commands,
            staging, 0, shared_buf, 0, size, &error);
        failure = native_failure_d3d12(status, &error);
    }
    doe_dx_buffer_release(staging);
    if (failure.status != NATIVE_OK) {
        if (command.value.d3d12.commands && native_command_release(&command) != NATIVE_OK) abort();
        doe_dx_buffer_release(shared_buf);
        return failure;
    }
    /* Submitted through the canonical frontend pending owner so Signal,
     * SetEventOnCompletion, or wait failures retain device & resource leases
     * on device->pending for pending_progress retirement before final close. */
    *submitted = true;
    failure = native_submit_backend_commands(device, command);
    if (failure.status != NATIVE_OK) {
        doe_dx_buffer_release(shared_buf);
        return failure;
    }
    *out_buffer = shared_buf;
    return native_failure_status(NATIVE_OK);
}

doe_resource_status native_d3d12_buffer_private_copy(native_buffer *payload)
{
    if (!payload || !payload->device || payload->device->backend.kind != WGPUBackendType_D3D12 ||
        !payload->handle.d3d12 || !payload->handle.d3d12->allocation) return DOE_RESOURCE_USAGE;
    native_device *device = payload->device;
    native_d3d12_buffer *d3d = payload->handle.d3d12;
    native_failure failure = native_d3d12_prepare_recording(device);
    if (failure.status != NATIVE_OK)
        return failure.status == NATIVE_OUT_OF_MEMORY ? DOE_RESOURCE_OUT_OF_MEMORY : DOE_RESOURCE_USAGE;
    doe_dx_context *context = device->backend.value.d3d12.context;
    doe_dx_buffer *copy = NULL;
    doe_dx_error error = {0};
    doe_dx_status status = doe_dx_buffer_create(context, d3d->allocation_size, DOE_DX_DEFAULT, &copy, &error);
    if (status != DOE_DX_OK)
        return status == DOE_DX_OUT_OF_MEMORY ? DOE_RESOURCE_OUT_OF_MEMORY : DOE_RESOURCE_USAGE;
    native_command_handle command = {0};
    failure = native_command_create(&device->backend, &command);
    if (failure.status == NATIVE_OK) {
        status = doe_dx_commands_copy_bytes(command.value.d3d12.commands,
            d3d->allocation, 0, copy, 0, d3d->allocation_size, &error);
        failure = native_failure_d3d12(status, &error);
    }
    if (failure.status != NATIVE_OK) {
        if (command.value.d3d12.commands && native_command_release(&command) != NATIVE_OK) abort();
        doe_dx_buffer_release(copy);
        return failure.status == NATIVE_OUT_OF_MEMORY ? DOE_RESOURCE_OUT_OF_MEMORY : DOE_RESOURCE_USAGE;
    }
    /* Asynchronous submission keeps device->mutex held (zero re-entrancy inside
     * resource_sealed_write), stays FIFO-ordered on the direct queue ahead of
     * the triggering write, and registers full device->pending retirement. */
    failure = native_submit_backend_commands_async(device, command);
    if (failure.status != NATIVE_OK) {
        doe_dx_buffer_release(copy);
        return failure.status == NATIVE_OUT_OF_MEMORY ? DOE_RESOURCE_OUT_OF_MEMORY : DOE_RESOURCE_USAGE;
    }
    /* Leave the shared registry only after the private copy is accepted; even a
     * sole holder copies so first-write timing never leaks sharing state. The
     * submitted CoW command retains `shared` until GPU retirement. */
    if (payload->shared_upload) native_shared_upload_leave(payload);
    doe_dx_buffer *shared = d3d->allocation;
    d3d->allocation = copy;
    doe_dx_buffer_release(shared);
    return DOE_RESOURCE_OK;
}

native_failure native_d3d12_buffer_read(native_buffer *buffer, uint64_t offset, void *bytes, size_t size)
{
    if (!size) return native_failure_status(NATIVE_OK);
    if (!bytes || !buffer->handle.d3d12) return native_failure_status(NATIVE_INVALID_ARGUMENT);
    native_d3d12_buffer *payload = buffer->handle.d3d12;
    if (payload->memory == DOE_DX_READBACK) {
        /* The resource/map owner has already established completion. The
         * backend still rejects unknown ownership or uninitialized bytes; a
         * READBACK allocation needs no second GPU copy before its CPU map. */
        doe_dx_error error = {0};
        doe_dx_status status = doe_dx_buffer_read(payload->allocation, offset, bytes, size, &error);
        return native_failure_d3d12(status, &error);
    }
    doe_dx_buffer *staging = NULL;
    doe_dx_error error = {0};
    doe_dx_status status = doe_dx_buffer_create(buffer->device->backend.value.d3d12.context,
        size, DOE_DX_READBACK, &staging, &error);
    native_failure failure = native_failure_d3d12(status, &error);
    if (failure.status == NATIVE_OK)
        failure = copy_now(buffer->device, buffer->handle.d3d12->allocation, offset, staging, 0, size);
    if (failure.status == NATIVE_OK) {
        status = doe_dx_buffer_read(staging, 0, bytes, size, &error);
        failure = native_failure_d3d12(status, &error);
    }
    doe_dx_buffer_release(staging);
    return failure;
}

native_failure native_d3d12_buffer_write(native_buffer *buffer, uint64_t offset, const void *bytes, size_t size)
{
    if (!size) return native_failure_status(NATIVE_OK);
    if (!bytes || !buffer->handle.d3d12) return native_failure_status(NATIVE_INVALID_ARGUMENT);
    if (buffer->handle.d3d12->memory==DOE_DX_UPLOAD) {
        doe_dx_error error={0};
        doe_dx_status status=doe_dx_buffer_write(buffer->handle.d3d12->allocation,offset,bytes,size,&error);
        return native_failure_d3d12(status,&error);
    }
    return upload(buffer, offset, bytes, size);
}

native_failure native_d3d12_buffer_lend(native_buffer *buffer, uint64_t offset, size_t size,
    const unsigned char **out)
{
    native_d3d12_buffer *payload = buffer->handle.d3d12;
    if (!payload || payload->memory != DOE_DX_READBACK || !out) return native_failure_status(NATIVE_UNSUPPORTED);
    const void *bytes = NULL;
    doe_dx_error error = {0};
    doe_dx_status status = doe_dx_buffer_lend_read(payload->allocation, offset, size, &bytes, &error);
    if (status == DOE_DX_OK) *out = bytes;
    return native_failure_d3d12(status, &error);
}

void native_d3d12_buffer_return(native_buffer *buffer)
{
    if (buffer->handle.d3d12) doe_dx_buffer_return_read(buffer->handle.d3d12->allocation);
}

native_failure native_d3d12_buffer_lend_write(native_buffer *buffer,uint64_t offset,size_t size,unsigned char **out)
{
    if (!native_d3d12_buffer_write_lendable(buffer) || !out) return native_failure_status(NATIVE_UNSUPPORTED);
    void *bytes=NULL; doe_dx_error error={0};
    doe_dx_status status=doe_dx_buffer_lend_write(buffer->handle.d3d12->allocation,offset,size,&bytes,&error);
    if (status==DOE_DX_OK) *out=bytes;
    return native_failure_d3d12(status,&error);
}
#else
/* Keep the portable frontend linkable without a D3D12 provider. */
native_failure native_d3d12_materialize_zero(native_device *device)
{
    (void)device;
    return native_failure_status(NATIVE_OK);
}

native_failure native_d3d12_buffer_create(native_buffer *buffer, uint64_t size, WGPUBufferUsage usage,
    native_buffer_memory_intent intent)
{
    (void)buffer;
    (void)size;
    (void)usage;
    (void)intent;
    return native_failure_status(NATIVE_UNAVAILABLE);
}

void native_d3d12_buffer_close(native_buffer *buffer)
{
    native_d3d12_buffer *payload = buffer->handle.d3d12;
    if (!payload) return;
    free(payload);
    buffer->handle.d3d12 = NULL;
}

native_failure native_d3d12_buffer_evict(native_buffer *buffer)
{
    (void)buffer;
    return native_failure_status(NATIVE_UNAVAILABLE);
}

void native_d3d12_buffer_swap_shared(native_buffer *buffer, doe_dx_buffer *shared_alloc)
{
    (void)buffer;
    (void)shared_alloc;
}

native_failure native_d3d12_buffer_create_shared_upload(native_device *device,
    const void *bytes, size_t size, doe_dx_buffer **out_buffer, bool *submitted)
{
    (void)device; (void)bytes; (void)size; (void)out_buffer; (void)submitted;
    return native_failure_status(NATIVE_UNAVAILABLE);
}

doe_resource_status native_d3d12_buffer_private_copy(native_buffer *payload)
{
    (void)payload;
    return DOE_RESOURCE_USAGE;
}

native_failure native_d3d12_buffer_read(native_buffer *buffer, uint64_t offset, void *bytes, size_t size)
{
    (void)buffer;
    (void)offset;
    (void)bytes;
    (void)size;
    return native_failure_status(NATIVE_UNAVAILABLE);
}

native_failure native_d3d12_buffer_write(native_buffer *buffer, uint64_t offset, const void *bytes, size_t size)
{
    (void)buffer;
    (void)offset;
    (void)bytes;
    (void)size;
    return native_failure_status(NATIVE_UNAVAILABLE);
}

native_failure native_d3d12_buffer_lend(native_buffer *buffer, uint64_t offset, size_t size,
    const unsigned char **out)
{
    (void)buffer; (void)offset; (void)size; (void)out;
    return native_failure_status(NATIVE_UNAVAILABLE);
}

void native_d3d12_buffer_return(native_buffer *buffer)
{
    (void)buffer;
}

native_failure native_d3d12_buffer_lend_write(native_buffer *buffer,uint64_t offset,size_t size,unsigned char **out)
{
    (void)buffer; (void)offset; (void)size; (void)out;
    return native_failure_status(NATIVE_UNAVAILABLE);
}
#endif
