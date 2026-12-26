/* SPDX-License-Identifier: MIT
 * D3D12 queue writes record into one open per-device command instead of one
 * command list and submission each. The next queue submission adopts that
 * command and records its own work after the writes, so both execute in one
 * ExecuteCommandLists call under one fence. Every other recording, CPU read,
 * map or work-done wait first submits it on its own. A copy log (staging and
 * destination leases) rebuilds the writes if an adopted recording fails, so a
 * rejected submission never loses earlier writes. While submissions share an
 * open recording (queue_bundle.c), writes go straight into that and the log is
 * empty. Caller holds the device mutex. */
#include "d3d12_frontend.h"
#include "pending.h"
#include "queue_bundle.h"
#include <stdlib.h>

#if defined(_WIN32)
enum { WRITE_CAPACITY = 64 }; /* A chosen bound; the log is part of the device. */
/* Dawn submits pending uploads once 16 MiB are outstanding (DynamicUploader.cpp:138-158). */
#define WRITE_BYTES_LIMIT (UINT64_C(16) << 20)

typedef struct native_d3d12_write {
    doe_dx_buffer *staging, *destination;
    uint64_t source_offset, offset, size;
} native_d3d12_write;
struct native_d3d12_writes {
    doe_dx_commands *open; /* Records every logged copy; NULL after an adopted discard. */
    size_t count;
    uint64_t bytes;
    native_d3d12_write log[WRITE_CAPACITY];
};

static native_command_handle handle(native_device *device, doe_dx_commands *commands)
{
    return (native_command_handle){.kind=WGPUBackendType_D3D12,
        .value.d3d12={device->backend.value.d3d12.context, commands}};
}

static native_failure record(doe_dx_commands *commands, const native_d3d12_write *write)
{
    doe_dx_error error = {0};
    doe_dx_status status = doe_dx_commands_copy(commands, write->staging, write->source_offset,
        write->destination, write->offset, write->size, &error);
    return native_failure_d3d12(status, &error);
}

/* Re-records the whole log into a fresh command when none is open. Failure
 * leaves the log, and so every accepted write, intact for the next attempt. */
static native_failure ensure_open(native_device *device, native_d3d12_writes *writes)
{
    if (writes->open) return native_failure_status(NATIVE_OK);
    native_command_handle command = {0};
    native_failure failure = native_command_create(&device->backend, &command);
    for (size_t i = 0; failure.status == NATIVE_OK && i < writes->count; ++i)
        failure = record(command.value.d3d12.commands, &writes->log[i]);
    if (failure.status != NATIVE_OK) {
        if (native_command_release(&command) != NATIVE_OK) abort();
        return failure;
    }
    writes->open = command.value.d3d12.commands;
    return failure;
}

static void drop_log(native_d3d12_writes *writes)
{
    for (size_t i = 0; i < writes->count; ++i) {
        doe_dx_buffer_release(writes->log[i].staging);
        doe_dx_buffer_release(writes->log[i].destination);
    }
    writes->count = 0;
    writes->bytes = 0;
}
#endif

native_failure native_d3d12_flush_writes(native_device *device)
{
#if defined(_WIN32)
    if (device->backend.kind != WGPUBackendType_D3D12) return native_failure_status(NATIVE_OK);
    native_d3d12_writes *writes = device->backend.value.d3d12.writes;
    if (!writes || !writes->count) return native_failure_status(NATIVE_OK);
    native_failure failure = ensure_open(device, writes);
    if (failure.status != NATIVE_OK) return failure;
    native_command_handle command = handle(device, writes->open);
    writes->open = NULL;
    bool submitted = false;
    failure = native_submit_d3d12_copies(device, command, &submitted);
    if (submitted) drop_log(writes);
    return failure;
#else
    (void)device;
    return native_failure_status(NATIVE_OK);
#endif
}

native_failure native_d3d12_prepare_recording(native_device *device)
{
    native_failure failure = native_hand_over(device);
    if (failure.status == NATIVE_OK) failure = native_d3d12_materialize_zero(device);
    return failure.status == NATIVE_OK ? native_d3d12_flush_writes(device) : failure;
}

#if defined(_WIN32)
/* A refused copy leaves the open recording as it was. */
static native_failure write_shared(native_device *device, doe_dx_commands *shared,
    const native_d3d12_write *write, bool *recorded)
{
    doe_dx_error error = {0};
    if (doe_dx_buffer_owner(write->destination) == shared) {
        native_failure ordered = native_failure_d3d12(doe_dx_commands_order_buffer(shared, write->destination, &error), &error);
        if (ordered.status != NATIVE_OK) return ordered;
    }
    native_failure failure = record(shared, write);
    if (failure.status != NATIVE_OK) return failure;
    *recorded = true;
    return native_bundle_wrote(device, write->size);
}

native_failure native_d3d12_write_record(native_device *device, doe_dx_buffer *staging, uint64_t source_offset,
    doe_dx_buffer *destination, doe_dx_memory destination_memory, uint64_t offset, uint64_t size, bool *recorded)
{
    *recorded = false;
    const native_d3d12_write write = {staging, destination, source_offset, offset, size};
    const native_pending *shared = native_bundle_open(device);
    if (shared) {
        /* READBACK memory has one fixed state, so nothing orders two writes to it in one recording. */
        const bool separate = destination_memory == DOE_DX_READBACK &&
            doe_dx_buffer_owner(destination) == shared->native.value.d3d12.commands;
        if (!separate) return write_shared(device, shared->native.value.d3d12.commands, &write, recorded);
        native_failure handed = native_hand_over(device);
        if (handed.status != NATIVE_OK) return handed;
    }
    native_d3d12_writes *writes = device->backend.value.d3d12.writes;
    if (!writes) {
        writes = calloc(1, sizeof(*writes));
        if (!writes) return native_failure_status(NATIVE_OUT_OF_MEMORY);
        device->backend.value.d3d12.writes = writes;
    }
    /* Order repeated DEFAULT destinations in the same command. Fixed-state
     * READBACK still requires a separate execution; no overlap is guessed safe. */
    for (size_t i = 0; i < writes->count; ++i) {
        if (writes->log[i].destination != destination) continue;
        native_failure ready=ensure_open(device,writes);
        if (ready.status!=NATIVE_OK) return ready;
        doe_dx_error error={0};
        doe_dx_status ordered=doe_dx_commands_order_buffer_writes(writes->open,&error);
        if (ordered==DOE_DX_UNSUPPORTED) ready=native_d3d12_flush_writes(device);
        else ready=native_failure_d3d12(ordered,&error);
        if (ready.status!=NATIVE_OK) return ready;
        break;
    }
    native_failure failure = ensure_open(device, writes);
    if (failure.status != NATIVE_OK) return failure;
    if (doe_dx_buffer_retain(staging) != DOE_DX_OK) return native_failure_status(NATIVE_FAILURE);
    if (doe_dx_buffer_retain(destination) != DOE_DX_OK) {
        doe_dx_buffer_release(staging);
        return native_failure_status(NATIVE_FAILURE);
    }
    /* Copy admission precedes native recording: a rejected copy leaves the
     * command and every earlier write unchanged. */
    failure = record(writes->open, &write);
    if (failure.status != NATIVE_OK) {
        doe_dx_buffer_release(staging);
        doe_dx_buffer_release(destination);
        return failure;
    }
    writes->log[writes->count++] = write;
    writes->bytes += size;
    if (writes->count == WRITE_CAPACITY || writes->bytes >= WRITE_BYTES_LIMIT) {
        failure = native_d3d12_flush_writes(device);
        if (writes->count) {
            /* The batch never reached execution. Keep earlier accepted writes for
             * replay and retract only this call's copy and its two log leases. */
            --writes->count;
            writes->bytes -= size;
            doe_dx_buffer_release(staging);
            doe_dx_buffer_release(destination);
            return failure;
        }
    }
    *recorded = true;
    return failure;
}

native_failure native_d3d12_adopt_writes(native_device *device, native_command_handle *out,
    bool *adopted)
{
    *adopted = false;
    native_d3d12_writes *writes = device->backend.value.d3d12.writes;
    if (!writes || !writes->count) return native_failure_status(NATIVE_OK);
    native_failure failure = ensure_open(device, writes);
    if (failure.status != NATIVE_OK) return failure;
    /* The submission's own copies into a written buffer must follow the writes. */
    doe_dx_error error = {0};
    doe_dx_status status = doe_dx_commands_order_buffer_writes(writes->open, &error);
    /* A READBACK destination cannot transition: keep a separate execution. */
    if (status == DOE_DX_UNSUPPORTED) return native_d3d12_flush_writes(device);
    if (status != DOE_DX_OK) return native_failure_d3d12(status, &error);
    *out = handle(device, writes->open);
    writes->open = NULL;
    *adopted = true;
    return native_failure_status(NATIVE_OK);
}

uint64_t native_d3d12_writes_submitted(native_device *device)
{
    native_d3d12_writes *writes = device->backend.value.d3d12.writes;
    const uint64_t bytes = writes->bytes;
    drop_log(writes);
    return bytes;
}

void native_d3d12_writes_rejected(native_device *device, native_command_handle *adopted)
{
    (void)device;
    /* Partial native records cannot be removed from a list: discard it whole.
     * The retained log re-records the writes before any later use. */
    if (native_command_release(adopted) != NATIVE_OK) abort();
}
#endif

void native_d3d12_writes_close(native_backend *backend)
{
#if defined(_WIN32)
    native_d3d12_writes *writes = backend->value.d3d12.writes;
    if (!writes) return;
    /* Final device release: no remaining owner can observe these writes. */
    if (writes->open) doe_dx_commands_release(writes->open);
    drop_log(writes);
    free(writes);
    backend->value.d3d12.writes = NULL;
#else
    (void)backend;
#endif
}
