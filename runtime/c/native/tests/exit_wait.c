/* SPDX-License-Identifier: MIT
 * doeNativeWaitSubmittedWork and a device that its own worker closes. The
 * application releases everything while work runs, so the last reference is
 * dropped by the worker, and the driver closes the device on that thread. A
 * program that ends meanwhile takes the driver's libraries away under it. */
#include "../src/internal.h"
#include "../include/doe_native_exit.h"
#include "consumer.h"
#include <time.h>

static atomic_bool work_held, close_held;
static atomic_uint closing, closed;
static doe_thread_id application;
static atomic_bool closed_elsewhere;
doe_vk_status __real_doe_vk_commands_poll(doe_vk_commands *, doe_vk_error *);
doe_vk_status __wrap_doe_vk_commands_poll(doe_vk_commands *commands, doe_vk_error *error)
{
    return atomic_load(&work_held) ? DOE_VK_PENDING : __real_doe_vk_commands_poll(commands, error);
}
static void pause_briefly(void)
{
    struct timespec delay = {.tv_sec = 0, .tv_nsec = 1000000};
    (void)nanosleep(&delay, NULL);
}
void __real_native_backend_close(native_backend *);
void __wrap_native_backend_close(native_backend *backend)
{
    if (!doe_thread_equal(doe_thread_current(), application)) atomic_store(&closed_elsewhere, true);
    atomic_fetch_add(&closing, 1);
    while (atomic_load(&close_held)) pause_briefly();
    __real_native_backend_close(backend);
    atomic_fetch_add(&closed, 1);
}

int main(void)
{
    const uint64_t moment = UINT64_C(20000000), long_enough = UINT64_C(5000000000);
    application = doe_thread_current();
    state s = {0};
    consumer_init(&s);
    assert(doeNativeWaitSubmittedWork(0)); /* An idle device that the application holds. */
    WGPUBuffer source = buffer(&s, 16, WGPUBufferUsage_CopySrc);
    WGPUBuffer target = buffer(&s, 16, WGPUBufferUsage_CopyDst);
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s.device, NULL);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, source, 0, target, 0, 16);
    atomic_store(&work_held, true);
    atomic_store(&close_held, true);
    submit(&s, encoder);
    wgpuBufferRelease(source);
    wgpuBufferRelease(target);
    consumer_finish(&s);
    assert(!doeNativeWaitSubmittedWork(moment)); /* The work runs. */
    atomic_store(&work_held, false);
    for (unsigned i = 0; i < 5000 && !atomic_load(&closing); ++i) pause_briefly();
    assert(atomic_load(&closing) == 1 && atomic_load(&closed_elsewhere));
    assert(!doeNativeWaitSubmittedWork(moment)); /* The worker closes the device. */
    atomic_store(&close_held, false);
    /* The device goes first, then the adapter and the instance that it kept. */
    assert(doeNativeWaitSubmittedWork(long_enough));
    assert(atomic_load(&closed) == 3 && atomic_load(&closing) == 3);
    printf("PASS exit wait: covers running work and the closing of a released device by its worker, and not an idle device %s\n",
        adapter_class_scope());
}
