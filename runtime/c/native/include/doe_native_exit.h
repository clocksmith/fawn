/* SPDX-License-Identifier: MIT */
#ifndef DOE_NATIVE_EXIT_H
#define DOE_NATIVE_EXIT_H
#include "doe_native_extension.h"
#include <stdbool.h>
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif
/* For a host that is about to end the process: waits until no device has
 * submitted work running and no released device is still being closed, or until
 * timeout_ns has passed. A driver may still be using its own threads and
 * libraries for either, and those are torn down under it when the process ends.
 * Counts Vulkan devices; the work of a lost one does not count. Returns whether
 * nothing was running at the end. Does not sleep when nothing is running. */
DOE_NATIVE_EXTENSION bool doeNativeWaitSubmittedWork(uint64_t timeout_ns);
#ifdef __cplusplus
}
#endif
#endif
