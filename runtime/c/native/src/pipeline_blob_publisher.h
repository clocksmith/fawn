/* SPDX-License-Identifier: MIT */
#ifndef DOE_NATIVE_PIPELINE_BLOB_PUBLISHER_H
#define DOE_NATIVE_PIPELINE_BLOB_PUBLISHER_H
#include "doe_platform.h"
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/* One per Vulkan or D3D12 device with an embedder pipeline blob store. A
 * pipeline creation that missed hands its populated driver cache or AddRef'd
 * PSO handle here instead of serializing it, so the creating call pays neither
 * driver blob extraction, the envelope digest nor the embedder's store. One
 * worker thread serializes the items in creation order, releases each deferred
 * backend handle and hands each envelope to the store, holding no Doe lock.
 * Device destruction serializes and stores what remains, joins the worker and
 * waits for running loads: no store or load runs after it returns. The worker uses only the deferred handles,
 * read-only context state and the device mutex for counters. */
typedef struct native_blob_job native_blob_job;
typedef struct native_blob_publisher {
    doe_mutex mutex;
    doe_condition changed;
    doe_thread thread;
    bool initialized, started, stopping;
    native_blob_job *queued, *last; /* Oldest first. */
    size_t outstanding;             /* Queued or being serialized. */
    size_t loads;                   /* Embedder loads running now. */
} native_blob_publisher;

/* Jobs the publisher holds before creation serializes inline again. */
#define NATIVE_BLOB_PUBLISHER_LIMIT 64u

struct native_device;
/* The only way to the embedder's load, in the form of such a callback itself with
 * the device as userdata. A miss without a call once destruction has begun, which
 * waits for the loads before that. Caller holds no Doe lock. */
void native_blob_load(void *device, const void *key, size_t key_size,
    void (*receive)(void *receiver, const void *value, size_t size), void *receiver);
/* Caller holds no Doe lock. Takes ownership of `cache` on every path:
 * enqueues it for the worker thread, runs a tracked inline fallback while
 * the device is still live (bounded by outstanding so finish waits for it),
 * or discards the backend handle cleanly without calling store once
 * destruction/stopping has begun. */
void native_blob_publisher_submit(struct native_device *device, uint64_t cache, const uint8_t key[32]);
/* The same for a value that needs no serialization, such as compiled shader code.
 * Takes ownership of `bytes`, from malloc, on every path. Not counted: the
 * counters are for pipelines. */
void native_blob_publisher_submit_bytes(struct native_device *device, uint8_t *bytes, size_t size, const uint8_t key[32]);
/* Waits until every deferred or tracked-inline cache has been serialized and
 * stored; caller holds no Doe lock. doeNativeDeviceFlushPipelineCache uses it. */
void native_blob_publisher_drain(struct native_device *device);
/* Every device destruction and the final release; caller holds no Doe lock.
 * Returns when no store or load runs or can start, whoever began the destruction. */
void native_blob_publisher_finish(struct native_device *device);
/* Final release, after finish. */
void native_blob_publisher_destroy(struct native_device *device);
#endif
