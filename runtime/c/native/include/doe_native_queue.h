/* SPDX-License-Identifier: MIT
 * Doe queue synchronization state extension ABI (not webgpu.h). The signature
 * matches the retained Zig export in
 * runtime/zig/src/native/queue/doe_queue_submit_native.zig that the addon's
 * queueSyncInfo (doe-gpu nativeQueueSyncInfo) resolves. Listed in
 * ../EXTENSION_SYMBOLS.txt, never resolved by wgpuGetProcAddress. */
#ifndef DOE_NATIVE_QUEUE_H
#define DOE_NATIVE_QUEUE_H
#include "doe_native_extension.h"
#include "webgpu.h"
#include <stdbool.h>
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif

/* Queue synchronization state bits; 0 for a NULL queue or an unsupported backend. */
enum {
    DOE_NATIVE_QUEUE_SYNC_BACKEND_VULKAN = 1u << 0,
    DOE_NATIVE_QUEUE_SYNC_BACKEND_METAL = 1u << 4,
    DOE_NATIVE_QUEUE_SYNC_BACKEND_D3D12 = 1u << 5,
    DOE_NATIVE_QUEUE_SYNC_TIMELINE_SEMAPHORE = 1u << 1, /* Actual enabled timeline mode. */
    DOE_NATIVE_QUEUE_SYNC_FENCE_POOL = 1u << 2,         /* Proven-terminal tuples reused by command owner. */
    /* A submitted command record whose completion or failure has not yet been
     * observed by a public wait or the pending progress worker. */
    DOE_NATIVE_QUEUE_SYNC_DEFERRED_SUBMISSIONS = 1u << 3,
};
DOE_NATIVE_EXTENSION uint32_t doeNativeQueueSyncInfo(WGPUQueue queue);

/* For a program that submits many small command buffers one by one: submissions
 * with together up to `limit` dispatches and draws reach the driver as one, in
 * their order, and fewer if they take long or have not run before. A `limit`
 * above 16 on Direct3D 12 or above 4 on Metal counts as 16 or 4. Everything else
 * about a submission still happens in wgpuQueueSubmit. Every call that waits
 * for work or asks about it hands over what is open, and so does the library
 * after a few milliseconds once the queue has no other work. 0 and 1, the
 * default, end it. False if the backend does not do this: nothing changes then. */
DOE_NATIVE_EXTENSION bool doeNativeQueueBundle(WGPUQueue queue, uint32_t limit);
/* Hands over what is open now, for a program that has no more to submit. */
DOE_NATIVE_EXTENSION void doeNativeQueueHandOver(WGPUQueue queue);
#ifdef __cplusplus
}
#endif
#endif
