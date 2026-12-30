/* SPDX-License-Identifier: MIT */
#include "internal.h"
#include "pipeline_blob_publisher.h"
#include "doe_vk_cache.h"
#include "../../backends/d3d12/include/doe_d3d12_cache.h"
#include <stdlib.h>
#include <string.h>

typedef struct blob_item {
    uint64_t cache; /* A deferred backend handle, or 0: */
    uint8_t *bytes; /* the finished value. */
    size_t size;
    uint8_t key[32];
} blob_item;
struct native_blob_job {
    native_blob_job *next;
    blob_item item;
};

static void must(doe_host_result result)
{
    if (result.status != DOE_HOST_OK) abort();
}

static void blob_discard(native_device *device, const blob_item *item)
{
    free(item->bytes);
    const uint64_t cache = item->cache;
    if (!cache) return;
    if (device->backend.kind == WGPUBackendType_Vulkan)
        doe_vk_pipeline_blob_discard(device->backend.value.vulkan.context, cache);
#if defined(_WIN32)
    else if (device->backend.kind == WGPUBackendType_D3D12)
        doe_dx_pipeline_blob_discard(device->backend.value.d3d12.context, cache);
#endif
}

static void publish_now(native_device *device, const blob_item *item)
{
    const uint64_t cache = item->cache;
    uint8_t *bytes = item->bytes;
    size_t size = item->size;
    bool serialized = bytes != NULL;
    if (bytes) {
        native_lock(device);
    } else if (device->backend.kind == WGPUBackendType_Vulkan) {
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
    if (serialized && store.store) store.store(store.userdata, item->key, 32, bytes, size);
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
        publish_now(device, &job->item);
        free(job);
        must(doe_mutex_lock(&publisher->mutex));
        --publisher->outstanding;
        must(doe_condition_broadcast(&publisher->changed)); /* Drainers and finish wait for zero. */
    }
    must(doe_mutex_unlock(&publisher->mutex));
}

/* Caller holds the device mutex. */
static bool ready(native_blob_publisher *publisher)
{
    if (publisher->initialized) return true;
    if (doe_mutex_init(&publisher->mutex, false).status != DOE_HOST_OK) return false;
    if (doe_condition_init(&publisher->changed).status != DOE_HOST_OK) {
        must(doe_mutex_destroy(&publisher->mutex));
        return false;
    }
    return publisher->initialized = true;
}

void native_blob_load(void *handle, const void *key, size_t key_size,
    void (*receive)(void *receiver, const void *value, size_t size), void *receiver)
{
    native_device *device = handle;
    native_blob_publisher *publisher = &device->blob_publisher;
    /* As for a store, the device mutex orders admission with destruction. */
    native_lock(device);
    const DoeNativePipelineBlobStore store = device->pipeline_blobs;
    const bool admitted = store.load && !device->destroyed && !publisher->stopping && ready(publisher);
    if (admitted) {
        must(doe_mutex_lock(&publisher->mutex));
        ++publisher->loads;
        must(doe_mutex_unlock(&publisher->mutex));
    }
    native_unlock(device);
    if (!admitted) return;
    store.load(store.userdata, key, key_size, receive, receiver);
    must(doe_mutex_lock(&publisher->mutex));
    --publisher->loads;
    must(doe_condition_broadcast(&publisher->changed));
    must(doe_mutex_unlock(&publisher->mutex));
}

static void submit(native_device *device, const blob_item *item)
{
    native_blob_publisher *publisher = &device->blob_publisher;
    native_blob_job *job = calloc(1, sizeof(*job));
    if (job) job->item = *item;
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
    active = active && ready(publisher);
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
        publish_now(device, item);
        must(doe_mutex_lock(&publisher->mutex));
        --publisher->outstanding;
        must(doe_condition_broadcast(&publisher->changed));
        must(doe_mutex_unlock(&publisher->mutex));
        return;
    }
    blob_discard(device, item);
}

void native_blob_publisher_submit(native_device *device, uint64_t cache, const uint8_t key[32])
{
    if (!device || !cache) return;
    blob_item item = {.cache = cache};
    memcpy(item.key, key, sizeof(item.key));
    submit(device, &item);
}

void native_blob_publisher_submit_bytes(native_device *device, uint8_t *bytes, size_t size, const uint8_t key[32])
{
    if (!device || !bytes || !size) {
        free(bytes);
        return;
    }
    blob_item item = {.bytes = bytes, .size = size};
    memcpy(item.key, key, sizeof(item.key));
    submit(device, &item);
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
    /* Wait for any load or tracked inline fallback store admitted before stopping. */
    if (initialized) {
        must(doe_mutex_lock(&publisher->mutex));
        while (publisher->outstanding || publisher->loads) must(doe_condition_wait(&publisher->changed, &publisher->mutex));
        must(doe_mutex_unlock(&publisher->mutex));
    }
}

void native_blob_publisher_destroy(native_device *device)
{
    native_blob_publisher *publisher = &device->blob_publisher;
    if (!publisher->initialized) return;
    if (publisher->started || publisher->queued || publisher->outstanding || publisher->loads) abort();
    must(doe_condition_destroy(&publisher->changed));
    must(doe_mutex_destroy(&publisher->mutex));
    publisher->initialized = false;
}
