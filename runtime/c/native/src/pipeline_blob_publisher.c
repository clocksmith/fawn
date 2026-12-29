/* SPDX-License-Identifier: MIT */
#include "internal.h"
#include "pipeline_blob_publisher.h"
#include "doe_vk_cache.h"
#include "../../backends/d3d12/include/doe_d3d12_cache.h"
#include <stdlib.h>
#include <string.h>

struct native_blob_job {
    native_blob_job *next;
    uint64_t cache;
    uint8_t key[32];
};

static void must(doe_host_result result)
{
    if (result.status != DOE_HOST_OK) abort();
}

static void blob_discard(native_device *device, uint64_t cache)
{
    if (!cache) return;
    if (device->backend.kind == WGPUBackendType_Vulkan)
        doe_vk_pipeline_blob_discard(device->backend.value.vulkan.context, cache);
#if defined(_WIN32)
    else if (device->backend.kind == WGPUBackendType_D3D12)
        doe_dx_pipeline_blob_discard(device->backend.value.d3d12.context, cache);
#endif
}

static void publish_now(native_device *device, uint64_t cache, const uint8_t key[32])
{
    uint8_t *bytes = NULL;
    size_t size = 0;
    bool serialized = false;
    if (device->backend.kind == WGPUBackendType_Vulkan) {
        doe_vk_context *context = device->backend.value.vulkan.context;
        serialized = doe_vk_pipeline_blob_serialize(context, cache, &bytes, &size) == DOE_VK_OK;
        native_lock(device);
        doe_vk_pipeline_blob_counted(context, serialized);
    }
#if defined(_WIN32)
    else if (device->backend.kind == WGPUBackendType_D3D12) {
        doe_dx_context *context = device->backend.value.d3d12.context;
        serialized = doe_dx_pipeline_blob_serialize(context, cache, &bytes, &size) == DOE_DX_OK;
        native_lock(device);
        doe_dx_pipeline_blob_counted(context, serialized);
    }
#endif
    else {
        native_lock(device);
    }
    DoeNativePipelineBlobStore store = device->pipeline_blobs;
    native_unlock(device);
    if (serialized && store.store) store.store(store.userdata, key, 32, bytes, size);
    free(bytes);
}

static void work(void *argument)
{
    native_device *device = argument;
    native_blob_publisher *publisher = &device->blob_publisher;
    must(doe_mutex_lock(&publisher->mutex));
    for (;;) {
        while (!publisher->queued && !publisher->stopping)
            must(doe_condition_wait(&publisher->changed, &publisher->mutex));
        native_blob_job *job = publisher->queued;
        if (!job) break; /* Stopping with nothing left. */
        publisher->queued = job->next;
        if (!publisher->queued) publisher->last = NULL;
        must(doe_mutex_unlock(&publisher->mutex));
        publish_now(device, job->cache, job->key);
        free(job);
        must(doe_mutex_lock(&publisher->mutex));
        --publisher->outstanding;
        must(doe_condition_broadcast(&publisher->changed)); /* Drainers and finish wait for zero. */
    }
    must(doe_mutex_unlock(&publisher->mutex));
}

void native_blob_publisher_submit(native_device *device, uint64_t cache, const uint8_t key[32])
{
    if (!device || !cache) return;
    native_blob_publisher *publisher = &device->blob_publisher;
    native_blob_job *job = calloc(1, sizeof(*job));
    if (job) {
        job->cache = cache;
        memcpy(job->key, key, sizeof(job->key));
    }
    bool enqueued = false;
    bool run_inline = false;
    /* The device mutex orders admission with destruction and finish: a cache is
     * either accepted and tracked in outstanding before stopping begins, or
     * discarded cleanly without invoking store. */
    native_lock(device);
    const bool supported = device->backend.kind == WGPUBackendType_Vulkan
#if defined(_WIN32)
        || device->backend.kind == WGPUBackendType_D3D12
#endif
        ;
    bool active = supported && !device->destroyed && !publisher->stopping &&
        device->pipeline_blobs.store != NULL;
    if (active && !publisher->initialized) {
        if (doe_mutex_init(&publisher->mutex, false).status != DOE_HOST_OK) active = false;
        else if (doe_condition_init(&publisher->changed).status != DOE_HOST_OK) {
            must(doe_mutex_destroy(&publisher->mutex));
            active = false;
        } else publisher->initialized = true;
    }
    if (active) {
        if (job && !publisher->started)
            publisher->started = doe_thread_create(&publisher->thread, work, device).status == DOE_HOST_OK;
        must(doe_mutex_lock(&publisher->mutex));
        if (!publisher->stopping) {
            if (job && publisher->started && publisher->outstanding < NATIVE_BLOB_PUBLISHER_LIMIT) {
                if (publisher->last) publisher->last->next = job;
                else publisher->queued = job;
                publisher->last = job;
                ++publisher->outstanding;
                must(doe_condition_broadcast(&publisher->changed));
                enqueued = true;
            } else {
                /* Track inline fallback in outstanding before unlocking so
                 * drain and finish wait for store to return. */
                ++publisher->outstanding;
                run_inline = true;
            }
        }
        must(doe_mutex_unlock(&publisher->mutex));
    }
    native_unlock(device);
    if (!enqueued) free(job);
    if (enqueued) return;
    if (run_inline) {
        publish_now(device, cache, key);
        must(doe_mutex_lock(&publisher->mutex));
        --publisher->outstanding;
        must(doe_condition_broadcast(&publisher->changed));
        must(doe_mutex_unlock(&publisher->mutex));
        return;
    }
    blob_discard(device, cache);
}

void native_blob_publisher_drain(native_device *device)
{
    native_blob_publisher *publisher = &device->blob_publisher;
    native_lock(device);
    const bool initialized = publisher->initialized;
    native_unlock(device);
    if (!initialized) return; /* Initialized once, under the device mutex, before any job. */
    must(doe_mutex_lock(&publisher->mutex));
    while (publisher->outstanding) must(doe_condition_wait(&publisher->changed, &publisher->mutex));
    must(doe_mutex_unlock(&publisher->mutex));
}

void native_blob_publisher_finish(native_device *device)
{
    native_blob_publisher *publisher = &device->blob_publisher;
    native_lock(device);
    const bool initialized = publisher->initialized;
    const bool started = publisher->started;
    publisher->started = false;
    if (initialized) {
        must(doe_mutex_lock(&publisher->mutex));
        publisher->stopping = true;
        must(doe_condition_broadcast(&publisher->changed));
        must(doe_mutex_unlock(&publisher->mutex));
    } else {
        publisher->stopping = true;
    }
    native_unlock(device);
    /* The worker drains its queue, storing each envelope, before it exits. */
    if (started) must(doe_thread_join(&publisher->thread));
    /* Wait for any tracked inline fallback store admitted before stopping. */
    if (initialized) {
        must(doe_mutex_lock(&publisher->mutex));
        while (publisher->outstanding) must(doe_condition_wait(&publisher->changed, &publisher->mutex));
        must(doe_mutex_unlock(&publisher->mutex));
    }
}

void native_blob_publisher_destroy(native_device *device)
{
    native_blob_publisher *publisher = &device->blob_publisher;
    if (!publisher->initialized) return;
    if (publisher->started || publisher->queued || publisher->outstanding) abort();
    must(doe_condition_destroy(&publisher->changed));
    must(doe_mutex_destroy(&publisher->mutex));
    publisher->initialized = false;
}
