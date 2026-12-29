/* SPDX-License-Identifier: MIT */
#include "pending.h"
#include "d3d12_frontend.h"
#include "snapshot.h"
#include <stdlib.h>

#if defined(_WIN32)
static native_pending *accepted_owner(native_device *device, doe_dx_commands *owner)
{
    for (native_pending *pending = device->pending; pending; pending = pending->next)
        if (pending->kind == NATIVE_PENDING_COMMANDS && pending->native.kind == WGPUBackendType_D3D12 &&
            pending->native.value.d3d12.commands == owner) return pending;
    return NULL;
}

static native_failure wait_owner(native_device *device, doe_dx_commands *owner,
    const struct timespec *deadline, bool require_alive)
{
    native_pending *pending = accepted_owner(device, owner);
    if (!pending) return native_failure_status(NATIVE_BUSY);
    if (!native_command_in_flight(&pending->native)) {
        /* One backend poll retires every command its completed fence covers,
         * so a later record's poll can make an earlier, already-walked record
         * terminal while it stays linked. That is completion awaiting ordinary
         * observation, not a conflict: observe it here. A record that remains
         * linked without being in flight still has no wait to authorize. */
        native_failure observed = native_poll_pending(device).failure;
        if (observed.status != NATIVE_OK) return observed;
        pending = accepted_owner(device, owner);
        return native_failure_status(pending && !native_command_in_flight(&pending->native) ?
            NATIVE_BUSY : NATIVE_OK);
    }
    doe_dx_wait_lease lease = {0};
    doe_dx_error detail = {0};
    doe_dx_status status = doe_dx_commands_hold(owner, &lease, &detail);
    if (status != DOE_DX_OK) return native_failure_d3d12(status, &detail);
    native_failure failure = native_failure_status(NATIVE_OK);
    for (;;) {
        native_queue_settlement settled = native_poll_pending(device);
        if (settled.failure.status != NATIVE_OK) { failure = settled.failure; break; }
        if (require_alive) {
            failure = native_failure_status(native_device_result(device));
            if (failure.status != NATIVE_OK) break;
        }
        /* The shell can retire while unlocked. Its address is compared only;
         * the held context/event lease never dereferences that old command. */
        if (!accepted_owner(device, owner)) break;
        struct timespec now;
        if (doe_monotonic_now(&now).status != DOE_HOST_OK) {
            failure = native_failure_status(NATIVE_FAILURE); break;
        }
        if (doe_time_reached(&now, deadline)) {
            failure = native_failure_status(NATIVE_TIMEOUT); break;
        }
        uint64_t remaining = (uint64_t)(deadline->tv_sec - now.tv_sec) * UINT64_C(1000000000);
        if (deadline->tv_nsec >= now.tv_nsec) remaining += (uint64_t)(deadline->tv_nsec - now.tv_nsec);
        else remaining -= (uint64_t)(now.tv_nsec - deadline->tv_nsec);
        uint32_t milliseconds = remaining < UINT64_C(100000000) ?
            (uint32_t)((remaining + UINT64_C(999999)) / UINT64_C(1000000)) : 100;
        native_unlock(device);
        status = doe_dx_commands_block(&lease, milliseconds, &detail);
        native_lock(device);
        if (status != DOE_DX_OK && status != DOE_DX_PENDING) {
            failure = native_poll_pending(device).failure;
            if (failure.status == NATIVE_OK) failure = native_failure_d3d12(status, &detail);
            break;
        }
    }
    status = doe_dx_commands_unhold(&lease, &detail);
    if (failure.status == NATIVE_OK && status != DOE_DX_OK)
        failure = native_failure_d3d12(status, &detail);
    return failure;
}

static bool deadline_from_now(struct timespec *deadline)
{
    struct timespec now;
    return doe_monotonic_now(&now).status == DOE_HOST_OK &&
        doe_time_add(&now, UINT64_C(30000000000), deadline).status == DOE_HOST_OK;
}
#endif

native_failure native_d3d12_wait_owner(native_device *device, doe_dx_commands *owner,
    const struct timespec *deadline)
{
#if defined(_WIN32)
    return wait_owner(device, owner, deadline, true);
#else
    (void)device; (void)owner; (void)deadline;
    return native_failure_status(NATIVE_UNAVAILABLE);
#endif
}

native_queue_settlement native_d3d12_drain_pending(native_device *device)
{
#if defined(_WIN32)
    struct timespec deadline;
    if (!deadline_from_now(&deadline))
        return (native_queue_settlement){.failure={.status=NATIVE_FAILURE}};
    /* Work done and draining include every earlier queue write. */
    native_failure flushed = native_d3d12_flush_writes(device);
    if (flushed.status != NATIVE_OK) return (native_queue_settlement){.failure=flushed};
    for (;;) {
        native_queue_settlement result = native_poll_pending(device);
        if (result.complete || result.failure.status != NATIVE_OK) return result;
        native_pending *pending = device->pending;
        while (pending && (pending->kind != NATIVE_PENDING_COMMANDS ||
                pending->native.kind != WGPUBackendType_D3D12)) pending = pending->next;
        if (!pending) return result;
        native_failure failure = wait_owner(device, pending->native.value.d3d12.commands,
            &deadline, false);
        if (failure.status != NATIVE_OK)
            return (native_queue_settlement){.failure=failure};
    }
#else
    (void)device;
    return (native_queue_settlement){.failure={.status=NATIVE_UNAVAILABLE}};
#endif
}

native_failure native_d3d12_record_batch(native_device *device, native_command_handle *native,
    doe_resource_commands **resources, size_t count, bool *adopted_writes)
{
#if defined(_WIN32)
    struct timespec deadline;
    if (!deadline_from_now(&deadline)) return native_failure_status(NATIVE_FAILURE);
    /* Deferred zero fills precede any recording that may read those buffers. */
    native_failure materialized = native_d3d12_materialize_zero(device);
    if (materialized.status != NATIVE_OK) return materialized;
    for (;;) {
        for (size_t i = 0; i < count; ++i)
            if (doe_resource_commands_validate_submission(resources[i]) != DOE_RESOURCE_OK)
                return native_failure_status(NATIVE_INVALID_ARGUMENT);
        /* Open queue writes are already recorded: this work appends after them
         * in the same command, so one execution and one fence carry both. */
        bool adopted = false;
        native_failure failure = native_d3d12_adopt_writes(device, native, &adopted);
        if (failure.status == NATIVE_OK && !adopted) failure = native_command_create(&device->backend, native);
        else if (failure.status != NATIVE_OK) return failure;
        bool lowered = false;
        if (failure.status == NATIVE_OK) {
            failure = native_snapshot_lower_begin(device, resources, count);
            lowered = failure.status == NATIVE_OK;
        }
        for (size_t i = 0; failure.status == NATIVE_OK && i < count; ++i)
            failure = native_record_resource_commands(native, resources[i]);
        native_snapshot_lower_end(device);
        if (lowered && failure.status != NATIVE_OK) native_snapshot_lower_retry(device);
        *adopted_writes = adopted && failure.status == NATIVE_OK;
        if (failure.status != NATIVE_BUSY && !(adopted && failure.status != NATIVE_OK)) return failure;
        doe_dx_commands *conflict = failure.status == NATIVE_BUSY ?
            doe_dx_commands_conflict(native->value.d3d12.commands) : NULL;
        if (adopted) {
            /* Discard the partial records with the writes; the log rebuilds the
             * writes, which then execute alone before any wait or retry. */
            native_d3d12_writes_rejected(device, native);
            const bool accepted = conflict && accepted_owner(device, conflict);
            native_failure flushed = native_d3d12_flush_writes(device);
            if (failure.status != NATIVE_BUSY) return failure;
            if (flushed.status != NATIVE_OK) return flushed;
            /* That submission polled: an accepted conflict may have retired. */
            if (accepted && !accepted_owner(device, conflict)) continue;
            failure = wait_owner(device, conflict, &deadline, true);
            if (failure.status != NATIVE_OK) return failure;
            continue;
        }
        /* Discard every unsubmitted native record before waiting. Retrying the
         * immutable resource records cannot replay GPU work or preserve a new
         * speculative lease across an accepted predecessor's retirement. */
        if (native_command_release(native) != NATIVE_OK) abort();
        failure = wait_owner(device, conflict, &deadline, true);
        if (failure.status != NATIVE_OK) return failure;
    }
#else
    (void)device; (void)native; (void)resources; (void)count; (void)adopted_writes;
    return native_failure_status(NATIVE_UNAVAILABLE);
#endif
}

#if defined(_WIN32)
/* The buffer or the texture that a command copies to, if it does. */
static const native_buffer *copied_buffer(const doe_resource_command *record)
{
    switch (record->kind) {
    case DOE_COMMAND_COPY_BUFFER: return doe_resource_buffer_native(record->value.copy.destination);
    case DOE_COMMAND_CLEAR_BUFFER: return doe_resource_buffer_native(record->value.clear.buffer);
    case DOE_COMMAND_RESOLVE_QUERY: return doe_resource_buffer_native(record->value.resolve.destination);
    case DOE_COMMAND_BUFFER_TEXTURE:
        return record->value.texture.direction == DOE_RESOURCE_BUFFER_TO_TEXTURE ? NULL :
            doe_resource_buffer_native(record->value.texture.buffer);
    default: return NULL;
    }
}

static const native_texture *copied_texture(const doe_resource_command *record)
{
    if (record->kind == DOE_COMMAND_COPY_TEXTURE) return doe_resource_texture_native(record->value.blit.destination.texture);
    return record->kind == DOE_COMMAND_BUFFER_TEXTURE && record->value.texture.direction == DOE_RESOURCE_BUFFER_TO_TEXTURE ?
        doe_resource_texture_native(record->value.texture.texture) : NULL;
}
#endif

/* D3D12 does not say that two copies to one place keep their order in one
 * recording. Between submissions they have to: a transition orders those to a
 * buffer in default memory (continue_batch). Readback memory has one fixed state,
 * and for textures it is not worth it: those end the recording. */
bool native_d3d12_continues(const native_pending *open, const native_pending *next)
{
#if defined(_WIN32)
    const doe_dx_commands *shared = open->native.value.d3d12.commands;
    for (size_t i = 0; i < next->count; ++i) {
        size_t count = 0;
        const doe_resource_command *record = doe_resource_commands_borrow(next->resources[i], &count);
        for (; count; --count, ++record) {
            const native_buffer *buffer = copied_buffer(record);
            if (buffer && buffer->handle.d3d12->memory == DOE_DX_READBACK &&
                doe_dx_buffer_owner(buffer->handle.d3d12->allocation) == shared) return false;
            const native_texture *texture = copied_texture(record);
            if (texture && doe_dx_texture_owner(texture->d3d12) == shared) return false;
        }
    }
    return true;
#else
    (void)open; (void)next;
    return false;
#endif
}

native_failure native_d3d12_continue_batch(native_device *device, native_command_handle *native,
    doe_resource_commands **resources, size_t count)
{
#if defined(_WIN32)
    doe_dx_commands *shared = native->value.d3d12.commands;
    native_failure failure = native_d3d12_materialize_zero(device);
    const native_buffer *last = NULL;
    for (size_t i = 0; failure.status == NATIVE_OK && i < count; ++i) {
        size_t records = 0;
        const doe_resource_command *record = doe_resource_commands_borrow(resources[i], &records);
        for (; failure.status == NATIVE_OK && records; --records, ++record) {
            const native_buffer *buffer = copied_buffer(record);
            if (!buffer || buffer == last || doe_dx_buffer_owner(buffer->handle.d3d12->allocation) != shared) continue;
            doe_dx_error error = {0};
            failure = native_failure_d3d12(doe_dx_commands_order_buffer(shared, buffer->handle.d3d12->allocation, &error), &error);
            last = buffer;
        }
    }
    if (failure.status == NATIVE_OK) failure = native_snapshot_lower_begin(device, resources, count);
    for (size_t i = 0; failure.status == NATIVE_OK && i < count; ++i)
        failure = native_record_resource_commands(native, resources[i]);
    native_snapshot_lower_end(device);
    return failure;
#else
    (void)device; (void)native; (void)resources; (void)count;
    return native_failure_status(NATIVE_UNAVAILABLE);
#endif
}
