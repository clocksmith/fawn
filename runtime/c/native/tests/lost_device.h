/* SPDX-License-Identifier: MIT */
#ifndef DOE_TESTS_LOST_DEVICE_H
#define DOE_TESTS_LOST_DEVICE_H
#include "../src/internal.h"
#include <assert.h>

/* A submission that cannot run loses the device; what an application sees then
 * is in tests/device_refusal.c. Tests that inject several such failures into
 * one device look at what each left behind: they check the loss here and take
 * the mark back, which no public call can do. */
static inline void expect_lost_and_go_on(WGPUDevice handle)
{
    native_device *device = (native_device *)handle;
    native_lock(device);
    assert(device->lost && device->refusal.status != NATIVE_OK);
    if (device->work_failed) device->retired_failure = native_failure_status(NATIVE_OK);
    device->lost = device->work_failed = false;
    device->refusal = native_failure_status(NATIVE_OK);
    native_unlock(device);
}
#endif
