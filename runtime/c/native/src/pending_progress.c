/* SPDX-License-Identifier: MIT */
#include "surface.h"
#include "queue_bundle.h"
#include "provider_pin.h"
#include "d3d12_frontend.h"
#include "../../backends/metal/src/progress.h"
#include <stdlib.h>

/* The device mutex owns the pending list. This thread neither copies that list
 * nor creates resource references: it owns one existing device lease, allowing
 * the recorded submissions to retire even after every public handle is gone. */
/* The oldest command record the queue accepted and nobody has yet observed
 * terminal, or NULL. A refused submission (uncertain, its fence never
 * signals) is skipped: only recovery resolves it, and waiting for it would
 * strand later work. Caller holds the device mutex. */
static native_pending *oldest_in_flight(native_device *device)
{
    for (native_pending *pending = device->pending; pending; pending = pending->next) {
        if (pending->kind != NATIVE_PENDING_COMMANDS) continue;
        if (native_command_in_flight(&pending->native)) return pending;
    }
    return NULL;
}

/* Recovers the oldest refused Vulkan submission, which no public call has to
 * do. Recovery waits for queue idle, so the caller first makes sure that no
 * accepted submission runs. False leaves the record for a later attempt.
 * Caller holds the device mutex. */
static bool recover_refused(native_device *device)
{
    if (device->backend.kind != WGPUBackendType_Vulkan) return false;
    for (native_pending *pending = device->pending; pending; pending = pending->next) {
        if (pending->kind != NATIVE_PENDING_COMMANDS || native_command_poll(&pending->native).status != NATIVE_PENDING) continue;
        (void)native_command_recover(&pending->native);
        return native_command_poll(&pending->native).status != NATIVE_PENDING;
    }
    return false;
}

/* Bounds one unlocked fence wait so join requests and new records are seen. */
#define PROGRESS_FENCE_WAIT_NS UINT64_C(100000000)

/* Live Metal devices observe completed handlers only for an admitted async
 * callback obligation or a large destroyed buffer; ordinary submissions retain
 * public-call retirement. */
static bool progress_needed(const native_device *device)
{
    if (device->bundle.open) return true;
    return device->pending && (device->backend.kind != WGPUBackendType_Metal ||
        native_metal_completion_armed(device) || native_async_pending(device) ||
        native_metal_release_wanted(device));
}

static void pending_progress(void *identity)
{
    native_device *device = identity;
    /* A fence that signalled while its record still reports running (a
     * backend boundary that obscures completion) falls back to timed polls. */
    uint64_t signalled_serial = 0;
    native_lock(device);
    for (;;) {
        native_metal_completion_observe(device);
        while (!progress_needed(device) && !device->pending_progress_join &&
                atomic_load_explicit(&device->references, memory_order_acquire) > 1) {
            doe_host_result waited = device->metal_completion ?
                native_metal_completion_wait(device, native_metal_completion_count(device), NULL) :
                doe_condition_wait(&device->pending_changed, &device->mutex);
            if (waited.status != DOE_HOST_OK) abort();
        }
        if (!device->pending && !device->bundle.open) {
            device->pending_progress_ready = false;
            bool join = device->pending_progress_join;
            native_unlock(device);
            /* The worker's ordinary lease protects the actual stored host
             * handle through self-detach; no pseudo-handle is substituted. */
            if (!join && doe_thread_detach(&device->pending_thread).status != DOE_HOST_OK) abort();
            native_device_release(device);
            return;
        }
        const uint64_t completions = native_metal_completion_count(device);
        native_progress_pending(device);
        if (device->work_failed && !device->lost) {
            native_unlock(device);
            (void)native_loss_report(device);
            native_lock(device);
            continue;
        }
        native_pending *completion = native_async_take_ready(device);
        if (completion) {
            native_unlock(device);
            native_async_publish_ready(completion);
            native_lock(device);
            continue;
        }
        native_surface *surface = native_surface_retirement_peek(device);
        if (surface) {
            /* A temporary existing surface lease permits lock-order reversal.
             * The record stays linked until surface->mutex is held, so a public
             * reconfigure can complete it synchronously instead of racing an
             * already-transferred cleanup. Neither path owns a copied record. */
            native_unlock(device);
            if (doe_mutex_lock(&surface->mutex).status != DOE_HOST_OK) abort();
            native_lock(device);
            native_pending *retired = NULL;
            for (native_pending *candidate = device->pending; candidate; candidate = candidate->next) {
                if (candidate->kind == NATIVE_PENDING_SURFACE && candidate->ready && candidate->surface == surface) {
                    retired = native_surface_retirement_take(device, candidate);
                    break;
                }
            }
            if (retired) native_surface_retirement_finish_locked(retired);
            native_unlock(device);
            if (doe_mutex_unlock(&surface->mutex).status != DOE_HOST_OK) abort();
            native_surface_retirement_release(retired);
            native_surface_release_lease(surface);
            native_lock(device);
            continue;
        }
        /* Wait for the oldest accepted submission's fence outside the device
         * mutex. The hold keeps its fence alive
         * through a concurrent settle; completion is observed under the
         * mutex on the next iteration. Metal no longer waits here (owner
         * decision 2026-10-31): its completed handler signals pending_changed. */
        native_pending *oldest_record = oldest_in_flight(device);
        struct timespec due, bundle_now;
        const bool open = native_bundle_due(device, &due);
        /* No thread sees Metal work end, so there it goes at that time in any case. */
        const bool ripens = open && (!oldest_record || device->backend.kind == WGPUBackendType_Metal);
        if (ripens && (doe_monotonic_now(&bundle_now).status != DOE_HOST_OK ||
                doe_time_reached(&bundle_now, &due))) {
            /* The queue has nothing left to do, and the program may be busy with
             * something else for long: what is open goes now. */
            native_hand_over_quietly(device);
            if (device->refusal.status != NATIVE_OK || native_device_lost(device)) {
                native_unlock(device);
                (void)native_loss_report(device);
                native_lock(device);
            }
            continue;
        }
        if (!oldest_record && recover_refused(device)) continue; /* Now terminal: retire it. */
        native_command_handle *oldest = oldest_record ? &oldest_record->native : NULL;
        /* Commands can be freed and reallocated at the same address while the
         * worker publishes a callback outside this mutex. Submission serials
         * are never recycled, and remain valid across the unlocked fence wait. */
        const uint64_t oldest_serial = oldest_record ? oldest_record->serial : 0;
        if (oldest && oldest->kind == WGPUBackendType_Vulkan &&
            oldest_serial != signalled_serial && doe_vk_commands_hold(oldest->value.vulkan) == DOE_VK_OK) {
            doe_vk_commands *command = oldest->value.vulkan;
            native_unlock(device);
            doe_vk_status waited = doe_vk_commands_block(command, PROGRESS_FENCE_WAIT_NS);
            native_lock(device);
            signalled_serial = waited == DOE_VK_OK ? oldest_serial : 0;
            doe_vk_commands_unhold(command);
            continue;
        }
        uint64_t wait_ns = UINT64_C(10000000);
        if (oldest && oldest->kind == WGPUBackendType_Metal) {
            /* A handler since the poll needs another observation; the actual
             * wait below rechecks under the shared notification mutex. */
            if (native_metal_completion_count(device) != completions) continue;
            wait_ns = PROGRESS_FENCE_WAIT_NS;
        }
#if defined(_WIN32)
        if (oldest && oldest->kind == WGPUBackendType_D3D12 &&
                oldest_serial != signalled_serial) {
            doe_dx_wait_lease lease = {0};
            doe_dx_status held = doe_dx_commands_hold(oldest->value.d3d12.commands, &lease, NULL);
            if (held == DOE_DX_OK) {
                native_unlock(device);
                doe_dx_status waited = doe_dx_commands_block(&lease, 100, NULL);
                native_lock(device);
                signalled_serial = waited == DOE_DX_PENDING ? 0 : oldest_serial;
                /* The ordinary worker device lease prevents final context
                 * destruction while this event obligation is transferred. */
                doe_dx_status released = doe_dx_commands_unhold(&lease, NULL);
                if (released != DOE_DX_OK && device->retired_failure.status == NATIVE_OK)
                    device->retired_failure = native_failure_d3d12(released, NULL);
                continue;
            }
        }
#endif
        if (!oldest) signalled_serial = 0;
        if (device->pending || open) {
            struct timespec now, deadline;
            doe_host_result clock = doe_monotonic_now(&now);
            if (clock.status == DOE_HOST_OK) clock = doe_time_add(&now, wait_ns, &deadline);
            if (clock.status != DOE_HOST_OK) {
                /* Clock failure cannot discard live work or spin with its
                 * mutex held. Poll again after a real bounded host sleep. */
                native_unlock(device);
                if (doe_sleep_for(UINT64_C(10000000)).status != DOE_HOST_OK) abort();
                native_lock(device);
                continue;
            }
            if (ripens && doe_time_reached(&deadline, &due)) deadline = due;
            /* Only this worker waits: its recursive device mutex is held at
             * depth1 here; all recursive helpers above returned balanced. */
            doe_host_result waited = device->metal_completion ?
                native_metal_completion_wait(device, completions, &deadline) :
                doe_condition_wait_until_at(&device->pending_changed, &device->mutex, &deadline, &now);
            if (waited.status != DOE_HOST_OK && waited.status != DOE_HOST_TIMED_OUT) abort();
        }
    }
}

bool native_pending_progress_start(native_device *device)
{
    if (!native_provider_pin()) return false;
    if (doe_condition_init(&device->pending_changed).status != DOE_HOST_OK) {
        if (doe_condition_destroy(&device->pending_changed).status != DOE_HOST_OK) abort();
        return false;
    }
    native_device_retain(device);
    /* The worker begins by taking this mutex. Exclude execution until the host
     * thread control and its real handle have been completely published. */
    native_lock(device);
    device->pending_progress_ready = true;
    doe_host_result created = doe_thread_create(&device->pending_thread, pending_progress, device);
    if (created.status != DOE_HOST_OK) {
        device->pending_progress_ready = false;
        if (native_release_count(&device->references)) abort();
    }
    native_unlock(device);
    if (created.status != DOE_HOST_OK && doe_condition_destroy(&device->pending_changed).status != DOE_HOST_OK) abort();
    return created.status == DOE_HOST_OK;
}

void native_pending_progress_wake(native_device *device)
{
    /* Caller holds device mutex and a live lease. A worker-less device is never
     * published, so no native submission can create an unserviceable obligation. */
    if (!device->pending_progress_ready) return;
    if (device->metal_completion) native_metal_completion_wake(device);
    else if (doe_condition_signal(&device->pending_changed).status != DOE_HOST_OK) abort();
}

void native_pending_progress_destroy(native_device *device)
{
    if (device->pending_progress_ready) abort();
    if (doe_condition_destroy(&device->pending_changed).status != DOE_HOST_OK) abort();
}
