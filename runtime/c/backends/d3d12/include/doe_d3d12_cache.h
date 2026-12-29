/* SPDX-License-Identifier: MIT */
#ifndef DOE_D3D12_CACHE_H
#define DOE_D3D12_CACHE_H
#include "doe_d3d12.h"
#ifdef __cplusplus
extern "C" {
#endif
enum { DOE_DX_CACHE_BLOB_LIMIT = 32 * 1024 * 1024 };
typedef struct doe_dx_pipeline_cache_stats {
    uint64_t load_attempts, load_successes, additions, addition_failures;
    uint64_t serializations, serialization_failures;
    bool enabled, dirty;
} doe_dx_pipeline_cache_stats;
typedef void (*doe_dx_pipeline_blob_receive)(void *receiver, const void *value, size_t size);
typedef void (*doe_dx_pipeline_blob_load)(void *userdata, const void *key, size_t key_size,
    doe_dx_pipeline_blob_receive receive, void *receiver);
/* Caller-owned per-pipeline CachedPSO blob lookup/defer record. Lookup runs
 * outside the caller's device mutex via doe_outside; on miss or fallback, an
 * AddRef'd ID3D12PipelineState* is returned in deferred for off-thread
 * GetCachedBlob serialization and unconditional Release. */
typedef struct doe_dx_pipeline_blob {
    void *userdata;
    doe_dx_pipeline_blob_load load;
    const uint8_t *build_identity;
    const uint8_t *source_keys[2];
    uint64_t deferred;
    uint8_t deferred_key[32];
} doe_dx_pipeline_blob;
/* Explicit directory, serialized with pipeline creation. Native library bytes
 * are driver/adapter-specific, not shader semantics or evidence of cache hits.
 * NULL/0 disables without writing. Failure leaves the current cache unchanged. */
doe_dx_status doe_dx_context_pipeline_cache(doe_dx_context *, const char *, size_t, doe_dx_error *);
doe_dx_status doe_dx_context_pipeline_cache_flush(doe_dx_context *, doe_dx_error *);
doe_dx_status doe_dx_context_pipeline_cache_stats(const doe_dx_context *, doe_dx_pipeline_cache_stats *);
/* Embedder-owned per-PSO CachedPSO blob store; exclusive with directory cache. */
doe_dx_status doe_dx_context_pipeline_blobs(doe_dx_context *, doe_dx_error *);
/* Serializes one deferred PSO (GetCachedBlob + envelope) and unconditionally
 * releases its COM reference on every path. Safe off the creating thread while
 * the context remains alive. */
doe_dx_status doe_dx_pipeline_blob_serialize(doe_dx_context *, uint64_t, uint8_t **, size_t *);
void doe_dx_pipeline_blob_discard(doe_dx_context *, uint64_t);
void doe_dx_pipeline_blob_counted(doe_dx_context *, bool);
#ifdef __cplusplus
}
#endif
#endif
