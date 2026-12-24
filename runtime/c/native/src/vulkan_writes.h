/* SPDX-License-Identifier: MIT */
#ifndef DOE_NATIVE_VULKAN_WRITES_H
#define DOE_NATIVE_VULKAN_WRITES_H
#include "internal.h"
native_failure native_vulkan_write_record(native_device *device, native_buffer *destination,
    uint64_t offset, const void *bytes, size_t size);
/* Records the waiting writes at the head of a fresh recording. */
native_failure native_adopt_vulkan_writes(native_device *device, native_pending *pending);
void native_vulkan_writes_submitted(native_device *device, const native_pending *pending);
native_failure native_flush_vulkan_writes(native_device *device);
/* The pending owner adopts the record on every result (queue.c). */
native_failure native_submit_pending_async(native_device *device, native_pending *pending);
/* Ends every command buffer of a record and frees it. */
void native_settle_resources(native_pending *pending, bool success);
#endif
