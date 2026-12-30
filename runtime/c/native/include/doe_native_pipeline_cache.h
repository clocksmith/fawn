/* SPDX-License-Identifier: MIT */
#ifndef DOE_NATIVE_PIPELINE_CACHE_H
#define DOE_NATIVE_PIPELINE_CACHE_H
/* Self-contained: the browser host includes this header beside its own webgpu.h. */
#include "doe_native_extension.h"
#include <stddef.h>
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif
#define DOE_NATIVE_PIPELINE_CACHE_ABI_VERSION 1u
typedef enum DoeNativePipelineCacheStatus {
    DOE_NATIVE_PIPELINE_CACHE_OK = 0,
    DOE_NATIVE_PIPELINE_CACHE_UNSUPPORTED = 1,
    DOE_NATIVE_PIPELINE_CACHE_INVALID_ARGUMENT = 2,
    DOE_NATIVE_PIPELINE_CACHE_ERROR = 3
} DoeNativePipelineCacheStatus;
typedef struct DoeNativePipelineCacheInfo {
    uint32_t status, enabled, dirty, reserved;
    uint64_t load_attempts, load_successes, additions, addition_failures;
    uint64_t serializations, serialization_failures;
    int64_t native_code;
    char message[256];
} DoeNativePipelineCacheInfo;
/* Optional backend-owned binary archive, Metal binary archive or Vulkan driver cache. NULL/0 disables
 * it without writing. No environment-variable mutation or default directory is
 * introduced. Source libraries still compile; native descriptors select exact
 * device binaries. Counters are archive operations, not inferred cache hits.
 * Valid output storage receives status/diagnostics even on backend failure;
 * invalid ABI/record size leaves output untouched. No WebGPU error callback is
 * fired for an optional cache failure. Existing pipeline semantics are unchanged.
 * Directory bytes need not be NUL terminated and are borrowed only for this call.
 */
DOE_NATIVE_EXTENSION uint32_t doeNativeDeviceConfigurePipelineCache(void *device,
    uint32_t abi_version, const char *directory, size_t length,
    DoeNativePipelineCacheInfo *out, size_t out_size);
/* Flush also waits until every deferred embedder blob (below) has been stored. */
DOE_NATIVE_EXTENSION uint32_t doeNativeDeviceFlushPipelineCache(void *device,
    uint32_t abi_version, DoeNativePipelineCacheInfo *out, size_t out_size);
/* Info also reads the final counters of a destroyed (not yet released) device. */
DOE_NATIVE_EXTENSION uint32_t doeNativeDevicePipelineCacheInfo(void *device,
    uint32_t abi_version, DoeNativePipelineCacheInfo *out, size_t out_size);
/* Embedder-owned pipeline blob store, for example a browser that persists bytes
 * behind its GPU sandbox. Doe performs no file access for it and holds no Doe
 * lock while calling it. load runs synchronously on the thread creating a
 * compute or render pipeline of this device. On D3D12 it also runs in the calls
 * that first need a kernel of Doe's own: creating a timestamp query set and
 * recording an indirect dispatch. A miss does not serialize during
 * creation: one Doe worker thread per device serializes the driver cache and
 * calls store later, possibly concurrently with this device's other calls, so
 * store must be thread-safe. Every store returns before wgpuDeviceDestroy (or
 * the last external wgpuDeviceRelease) returns and none starts afterwards, and so
 * does every load; the embedder keeps userdata valid until then. A callback must
 * not destroy, release or flush the device, which would wait for that callback. A lookup may
 * precede reuse of an identical pipeline already held in device memory; then
 * nothing is loaded into the driver or stored. load either calls
 * receive once with the stored bytes (copied before receive returns) or not at
 * all. Keys only locate blobs: each value is an enveloped driver cache whose
 * device, driver, version and digest are checked, and the driver validates its
 * own contents, so a wrong or corrupt value is a miss, never another pipeline.
 * D3D12 also stores the compiled code of each shader stage, under keys of its own,
 * and looks it up before the shader compiler runs. Such a value names its key and
 * has a digest of its bytes, which finds damage. It is no signature: whoever can
 * write the store decides what runs on the GPU, so only the embedder may.
 * Keys bind the WGSL source, entry point and constants, the loaded compiler and
 * runtime build IDs, the exact backend shader/pipeline state and the
 * adapter/driver identity. Those of compiled code bind the generated source with
 * its compile options, the runtime build IDs and both shader compiler files.
 * Configure once per Vulkan or D3D12 device; it is exclusive with the directory
 * cache and independent of doeNativeDeviceDisablePersistentCache, which governs
 * only Doe-owned files. Info counters: load_attempts = lookups, load_successes =
 * driver-accepted loads, serializations = values handed to store (counted
 * when the worker finishes, so they may trail creation). They count pipelines, not
 * compiled code. Other backends, or a
 * runtime without loaded binary build identity, return UNSUPPORTED. */
typedef void (*DoeNativePipelineBlobReceive)(void *receiver, const void *value, size_t size);
typedef struct DoeNativePipelineBlobStore {
    void *userdata;
    void (*load)(void *userdata, const void *key, size_t key_size,
        DoeNativePipelineBlobReceive receive, void *receiver);
    void (*store)(void *userdata, const void *key, size_t key_size, const void *value, size_t size);
} DoeNativePipelineBlobStore;
DOE_NATIVE_EXTENSION uint32_t doeNativeDeviceConfigurePipelineBlobStore(void *device,
    uint32_t abi_version, const DoeNativePipelineBlobStore *store, size_t store_size,
    DoeNativePipelineCacheInfo *out, size_t out_size);
#ifdef __cplusplus
}
#endif
#endif
