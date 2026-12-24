/* SPDX-License-Identifier: MIT
 * Device-loss obligation translated from native/support/doe_device_loss.zig.
 * Uses the accepted callback owner; this file never owns a future queue. */
#include "internal.h"
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

struct native_loss {
    atomic_uint references; /* Device/creator lease plus pending callback lease. */
    doe_mutex mutex;
    doe_callback_event *event;
    WGPUFuture future;
    WGPUDeviceLostCallbackInfo callback;
    native_device *device; /* Weak, cleared before last external reference drops. */
    WGPUDeviceLostReason reason;
    char message[NATIVE_FAILURE_MESSAGE_CAPACITY];
};
typedef struct loss_delivery { native_loss *loss; } loss_delivery;

static void lock_loss(native_loss *loss)
{
    if (doe_mutex_lock(&loss->mutex).status != DOE_HOST_OK) abort();
}
static void unlock_loss(native_loss *loss)
{
    if (doe_mutex_unlock(&loss->mutex).status != DOE_HOST_OK) abort();
}
void native_loss_release(native_loss *loss)
{
    if (!loss || !native_release_count(&loss->references)) return;
    if (doe_mutex_destroy(&loss->mutex).status != DOE_HOST_OK) abort();
    free(loss);
}
static void copy_loss(void *destination, const void *source)
{
    *(loss_delivery *)destination = *(const loss_delivery *)source;
}
static void deliver_loss(void *context)
{
    native_loss *loss = ((loss_delivery *)context)->loss;
    lock_loss(loss);
    WGPUDeviceLostCallbackInfo callback = loss->callback;
    native_device *device = loss->device;
    native_device_retain(device);
    WGPUDeviceLostReason reason = loss->reason;
    unlock_loss(loss);
    if (callback.callback) {
        WGPUDevice handle = (WGPUDevice)device;
        /* Written once, before this delivery was made ready. */
        callback.callback(&handle, reason, native_string(loss->message), callback.userdata1, callback.userdata2);
    }
    native_device_release(device);
    native_loss_release(loss);
}
static void store_event(doe_callback_event *event, void *userdata)
{
    ((native_loss *)userdata)->event = event;
}

native_loss *native_loss_create(doe_instance *instance, WGPUDeviceLostCallbackInfo callback)
{
    if (callback.nextInChain) return NULL;
    native_loss *loss = calloc(1, sizeof(*loss));
    if (!loss) return NULL;
    if (doe_mutex_init(&loss->mutex, false).status != DOE_HOST_OK) {
        if (doe_mutex_destroy(&loss->mutex).status != DOE_HOST_OK) abort();
        free(loss);
        return NULL;
    }
    atomic_init(&loss->references, 2);
    loss->callback = callback;
    doe_instance_queue_lease lease = doe_instance_borrow_queue(instance);
    doe_callback_owner owner = {lease.queue, lease.userdata, lease.retain, lease.release};
    loss_delivery delivery = {loss};
    doe_callback_request request = {
        .abi_version=DOE_CALLBACKS_ABI_VERSION, .mode=(uint32_t)callback.mode, .owner=&owner,
        .allocator={NULL,NULL,native_allocate,native_deallocate}, .source_context=&delivery,
        .context_size=sizeof(delivery), .context_alignment=_Alignof(loss_delivery),
        .copy=copy_loss, .deliver=deliver_loss
    };
    if (doe_callback_publish(&request, store_event, loss, &loss->future.id) != DOE_CALLBACK_OK) {
        native_loss_release(loss);
        native_loss_release(loss);
        return NULL;
    }
    return loss;
}
void native_loss_bind(native_loss *loss, native_device *device)
{
    lock_loss(loss);
    loss->device = device;
    unlock_loss(loss);
}
void native_loss_complete(native_loss *loss, WGPUDeviceLostReason reason, const char *message)
{
    if (!loss) return;
    lock_loss(loss);
    if (loss->reason) { unlock_loss(loss); return; }
    loss->reason = reason;
    (void)snprintf(loss->message, sizeof(loss->message), "%s", message);
    doe_callback_event *event = loss->event;
    loss->event = NULL;
    unlock_loss(loss);
    doe_callback_mark_ready(event);
}

void native_device_refused(native_device *device, native_failure failure)
{
    native_hand_over_quietly(device); /* What came before the refused work still runs. */
    /* Work with an unknown result may have run, so it was not refused; and a
     * backend that lost the device says so itself. */
    if (failure.status != NATIVE_UNKNOWN && device->refusal.status == NATIVE_OK && !native_device_lost(device)) device->refusal = failure;
}

void native_device_work_failed(native_device *device, native_failure failure)
{
    if (device->refusal.status != NATIVE_OK || native_device_lost(device)) return;
    device->refusal = failure;
    device->work_failed = true;
}

bool native_loss_report(native_device *device)
{
    char message[NATIVE_FAILURE_MESSAGE_CAPACITY] = "native device lost";
    native_lock(device);
    if (device->refusal.status != NATIVE_OK) {
        char detail[NATIVE_FAILURE_MESSAGE_CAPACITY];
        native_failure_format(&device->refusal, device->work_failed ? "no reason is known" :
            device->refusal.status == NATIVE_OUT_OF_MEMORY ? "out of memory while recording it" :
            "recording it failed", detail);
        const char *what = device->work_failed ? "a submission failed on the GPU: " : "a submission could not run: ";
        (void)snprintf(message, sizeof(message), "%s%.*s", what, (int)(sizeof(message) - strlen(what) - 1), detail);
        /* Its accepted work still runs and keeps its leases until it has
         * finished. The worker ends the maps and waits that are open. */
        if (!device->lost) native_pending_progress_wake(device);
        device->lost = true;
    }
    const bool lost = native_device_lost(device);
    native_unlock(device);
    if (lost) native_loss_complete(device->loss, WGPUDeviceLostReason_Unknown, message);
    return lost;
}

void wgpuDeviceAddRef(WGPUDevice handle)
{
    native_device *device = (native_device *)handle;
    if (!device) return;
    lock_loss(device->loss);
    /* A callback may lend live storage after another thread dropped the last
     * external reference. Acquiring that borrowed object is legal; its logical
     * destruction and cleared weak loss identity remain irreversible. */
    unsigned previous = atomic_load_explicit(&device->external_references, memory_order_relaxed);
    if (previous == UINT_MAX) abort();
    native_device_retain(device);
    atomic_store_explicit(&device->external_references, previous + 1, memory_order_relaxed);
    unlock_loss(device->loss);
}
void wgpuDeviceRelease(WGPUDevice handle)
{
    native_device *device = (native_device *)handle;
    if (!device) return;
    lock_loss(device->loss);
    bool last_external = native_release_count(&device->external_references);
    if (last_external) device->loss->device = NULL;
    unlock_loss(device->loss);
    if (last_external) wgpuDeviceDestroy(handle);
    native_device_release(device);
}
WGPUFuture wgpuDeviceGetLostFuture(WGPUDevice handle)
{
    native_device *device = (native_device *)handle;
    return device ? device->loss->future : (WGPUFuture){0};
}

void wgpuDeviceSetDeviceLostCallback(WGPUDevice handle, WGPUDeviceLostCallback callback,
    void *userdata1, void *userdata2)
{
    native_device *device = (native_device *)handle;
    if (!device) return;
    native_loss *loss = device->loss;
    lock_loss(loss);
    if (!loss->reason) {
        loss->callback.callback = callback;
        loss->callback.userdata1 = userdata1;
        loss->callback.userdata2 = userdata2;
    }
    unlock_loss(loss);
}
