/* SPDX-License-Identifier: MIT */
#include "exit_wait.h"
#include "pending.h"
#include "../include/doe_native_exit.h"
#include <stdlib.h>

#define EXIT_POLL_NS UINT64_C(1000000)

/* Every device from creation until its last reference is gone: destroyed and
 * released devices stay while their work runs. Taken before a device's own
 * mutex, never while holding one. */
static struct {
    doe_mutex mutex;
    native_device *first;
} open_devices = { .mutex = DOE_MUTEX_STATIC_INITIALIZER };

static void lock_devices(void)
{
    if (doe_mutex_lock(&open_devices.mutex).status != DOE_HOST_OK) abort();
}

static void unlock_devices(void)
{
    if (doe_mutex_unlock(&open_devices.mutex).status != DOE_HOST_OK) abort();
}

void native_exit_wait_add(native_device *device)
{
    lock_devices();
    device->next_open = open_devices.first;
    if (open_devices.first) open_devices.first->previous_open = device;
    open_devices.first = device;
    unlock_devices();
}

void native_exit_wait_remove(native_device *device)
{
    lock_devices();
    if (device->previous_open) device->previous_open->next_open = device->next_open;
    else open_devices.first = device->next_open;
    if (device->next_open) device->next_open->previous_open = device->previous_open;
    unlock_devices();
}

static bool try_retain(native_device *device)
{
    unsigned count = atomic_load_explicit(&device->references, memory_order_relaxed);
    while (count)
        if (atomic_compare_exchange_weak_explicit(&device->references, &count, count + 1,
                memory_order_relaxed, memory_order_relaxed)) return true;
    return false; /* Being finalized: it has no work, and leaves the list next. */
}

/* The next device after `after`, or the first, with a reference for the caller. */
static native_device *next_device(native_device *after)
{
    lock_devices();
    native_device *device = after ? after->next_open : open_devices.first;
    while (device && !try_retain(device)) device = device->next_open;
    unlock_devices();
    return device;
}

/* Only a Vulkan driver was seen to crash; with the others a program ends at once. */
static bool device_is_running(native_device *device)
{
    if (device->backend.kind != WGPUBackendType_Vulkan) return false;
    bool running = false;
    native_lock(device);
    if (device->pending) native_progress_pending(device);
    if (native_backend_status(&device->backend) != NATIVE_DEVICE_LOST)
        for (native_pending *pending = device->pending; pending && !running; pending = pending->next)
            running = pending->kind == NATIVE_PENDING_COMMANDS && native_command_in_flight(&pending->native);
    native_unlock(device);
    return running;
}

/* Settling work and releasing a device can finalize it, so neither happens
 * under the list's mutex. The reference keeps the current device linked. */
static bool any_is_running(void)
{
    bool running = false;
    native_device *device = next_device(NULL);
    while (device) {
        running = running || device_is_running(device);
        native_device *next = running ? NULL : next_device(device);
        native_device_release(device);
        device = next;
    }
    return running;
}

bool doeNativeWaitSubmittedWork(uint64_t timeout_ns)
{
    if (!any_is_running()) return true;
    struct timespec now, deadline;
    if (doe_monotonic_now(&deadline).status != DOE_HOST_OK) return false;
    const uint64_t end_ns = (uint64_t)deadline.tv_nsec + timeout_ns % UINT64_C(1000000000);
    deadline.tv_sec += (time_t)(timeout_ns / UINT64_C(1000000000) + end_ns / UINT64_C(1000000000));
    deadline.tv_nsec = (long)(end_ns % UINT64_C(1000000000));
    do {
        if (doe_sleep_for(EXIT_POLL_NS).status != DOE_HOST_OK || doe_monotonic_now(&now).status != DOE_HOST_OK) return false;
        if (!any_is_running()) return true;
    } while (!doe_time_reached(&now, &deadline));
    return false;
}
