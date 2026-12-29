/* SPDX-License-Identifier: MIT */
#include "windows_cache.h"
#ifdef _WIN32
#include "../../../common/include/doe_sha256.h"

enum { BLOB_ENVELOPE_SIZE = 96 };

typedef struct dx_blob_buffer {
    uint8_t *bytes;
    size_t size;
} dx_blob_buffer;

static void blob_tick(uint64_t *value) { if (*value != UINT64_MAX) ++*value; }
static void blob_put32(uint8_t *p, uint32_t value)
{
    for (unsigned i = 0; i < 4; ++i) p[i] = (uint8_t)(value >> (8u * i));
}
static void blob_put64(uint8_t *p, uint64_t value)
{
    for (unsigned i = 0; i < 8; ++i) p[i] = (uint8_t)(value >> (8u * i));
}
static uint64_t blob_get64(const uint8_t *p)
{
    uint64_t value = 0;
    for (unsigned i = 0; i < 8; ++i) value |= (uint64_t)p[i] << (8u * i);
    return value;
}

static void blob_key_add(uint8_t key[32], const void *bytes, size_t size)
{
    uint8_t row[72] = {0};
    memcpy(row, key, 32);
    blob_put64(row + 32, size);
    doe_common_sha256(bytes, size, row + 40);
    doe_common_sha256(row, sizeof(row), key);
}

void doe_dx_blob_envelope_write(uint8_t header[BLOB_ENVELOPE_SIZE],
    const uint8_t identity[32], const void *payload, size_t size)
{
    memset(header, 0, BLOB_ENVELOPE_SIZE);
    memcpy(header, "DOEDXPB1", 8);
    blob_put32(header + 8, 1u);
    blob_put32(header + 12, BLOB_ENVELOPE_SIZE);
    memcpy(header + 16, identity, 32);
    blob_put64(header + 48, (uint64_t)size);
    doe_common_sha256(payload, size, header + 56);
    blob_put32(header + 88, 1u);
}

bool doe_dx_blob_envelope_valid(const uint8_t identity[32], const uint8_t *bytes, size_t size)
{
    if (!bytes || size <= BLOB_ENVELOPE_SIZE || size > DOE_DX_CACHE_BLOB_LIMIT) return false;
    const size_t payload_size = size - BLOB_ENVELOPE_SIZE;
    if (blob_get64(bytes + 48) != payload_size) return false;
    uint8_t expected[BLOB_ENVELOPE_SIZE];
    doe_dx_blob_envelope_write(expected, identity, bytes + BLOB_ENVELOPE_SIZE, payload_size);
    return memcmp(bytes, expected, BLOB_ENVELOPE_SIZE) == 0;
}

static void blob_receive(void *receiver, const void *value, size_t size)
{
    dx_blob_buffer *buffer = receiver;
    if (buffer->bytes || !value || !size || size > DOE_DX_CACHE_BLOB_LIMIT) return;
    buffer->bytes = malloc(size);
    if (!buffer->bytes) return;
    memcpy(buffer->bytes, value, size);
    buffer->size = size;
}

static void compute_blob_key(const uint8_t identity[32], const doe_dx_pipeline_blob *blob,
    const uint8_t state_digest[32], uint8_t key[32])
{
    static const char domain[] = "doe.c.d3d12.compute-pipeline-blob.v1";
    doe_common_sha256(domain, sizeof(domain) - 1, key);
    blob_key_add(key, identity, 32);
    blob_key_add(key, blob->build_identity, 32);
    blob_key_add(key, blob->source_keys[0], 32);
    blob_key_add(key, state_digest, 32);
}

static void graphics_blob_key(const uint8_t identity[32], const doe_dx_pipeline_blob *blob,
    const uint8_t state_digest[32], uint8_t key[32])
{
    static const char domain[] = "doe.c.d3d12.graphics-pipeline-blob.v1";
    const uint8_t zero[32] = {0};
    const uint8_t has_fragment = blob->source_keys[1] ? 1u : 0u;
    doe_common_sha256(domain, sizeof(domain) - 1, key);
    blob_key_add(key, identity, 32);
    blob_key_add(key, blob->build_identity, 32);
    blob_key_add(key, blob->source_keys[0], 32);
    blob_key_add(key, &has_fragment, sizeof(has_fragment));
    blob_key_add(key, blob->source_keys[1] ? blob->source_keys[1] : zero, 32);
    blob_key_add(key, state_digest, 32);
}

doe_dx_status doe_dx_native_blobs_configure(doe_dx_native_context *context,
    const doe_dx_caps *caps, doe_dx_error *error)
{
    if (!context || !caps) return doe_dx_fail(DOE_DX_INVALID_ARGUMENT, 0, "blobs.configure", error);
    if (!context->cache_driver_known)
        return doe_dx_fail(DOE_DX_UNSUPPORTED, 0, "blobs.driver_identity", error);
    if (context->cache)
        return doe_dx_fail(DOE_DX_INVALID_STATE, 0, "blobs.with_directory_cache", error);
    if (context->pipeline_blobs)
        return doe_dx_fail(DOE_DX_INVALID_STATE, 0, "blobs.already_configured", error);
    D3D12_FEATURE_DATA_SHADER_CACHE support = {0};
    HRESULT hr = ID3D12Device_CheckFeatureSupport(context->device, D3D12_FEATURE_SHADER_CACHE,
        &support, sizeof(support));
    if (FAILED(hr)) return doe_dx_hresult(hr, "blobs.shader_support", error);
    if (!(support.SupportFlags & D3D12_SHADER_CACHE_SUPPORT_SINGLE_PSO))
        return doe_dx_fail(DOE_DX_UNSUPPORTED, 0, "blobs.single_pso_support", error);
    memset(context->blob_identity, 0, sizeof(context->blob_identity));
    blob_put32(context->blob_identity, caps->vendor_id);
    blob_put32(context->blob_identity + 4, caps->device_id);
    blob_put32(context->blob_identity + 8, caps->luid_low);
    blob_put32(context->blob_identity + 12, (uint32_t)caps->luid_high);
    blob_put64(context->blob_identity + 16, context->cache_driver_version);
    blob_put32(context->blob_identity + 24, caps->software_adapter ? 1u : 0u);
    context->pipeline_blobs = true;
    context->blob_stats.enabled = true;
    return doe_dx_fail(DOE_DX_OK, 0, "blobs.configured", error);
}

doe_dx_status doe_dx_blob_compute(doe_dx_native_context *context, const doe_outside *outside,
    doe_dx_pipeline_blob *blob, const D3D12_COMPUTE_PIPELINE_STATE_DESC *desc,
    const uint8_t root[32], ID3D12PipelineState **out, doe_dx_error *error)
{
    uint8_t state_digest[32], key[32], identity[32];
    if (!outside || !blob || !blob->load || !blob->build_identity || !blob->source_keys[0] ||
        !doe_dx_cache_compute_digest(desc, root, state_digest))
        return doe_dx_fail(DOE_DX_RANGE, 0, "blobs.compute_key", error);
    memcpy(identity, context->blob_identity, sizeof(identity));
    compute_blob_key(identity, blob, state_digest, key);

    D3D12_COMPUTE_PIPELINE_STATE_DESC local = *desc;
    dx_blob_buffer loaded = {0};
    ID3D12PipelineState *pipeline = NULL;
    bool used_cached = false;
    doe_outside_begin(outside);
    blob->load(blob->userdata, key, sizeof(key), blob_receive, &loaded);
    if (doe_dx_blob_envelope_valid(identity, loaded.bytes, loaded.size)) {
        local.CachedPSO.pCachedBlob = loaded.bytes + BLOB_ENVELOPE_SIZE;
        local.CachedPSO.CachedBlobSizeInBytes = loaded.size - BLOB_ENVELOPE_SIZE;
        used_cached = true;
    }
    HRESULT hr = ID3D12Device_CreateComputePipelineState(context->device, &local,
        &IID_ID3D12PipelineState, (void **)&pipeline);
    if (FAILED(hr) && used_cached) {
        if (pipeline) { ID3D12PipelineState_Release(pipeline); pipeline = NULL; }
        local.CachedPSO.pCachedBlob = NULL;
        local.CachedPSO.CachedBlobSizeInBytes = 0;
        used_cached = false;
        hr = ID3D12Device_CreateComputePipelineState(context->device, &local,
            &IID_ID3D12PipelineState, (void **)&pipeline);
    }
    free(loaded.bytes);
    doe_outside_end(outside);

    blob_tick(&context->blob_stats.load_attempts);
    if (FAILED(hr)) {
        blob_tick(&context->blob_stats.addition_failures);
        if (pipeline) ID3D12PipelineState_Release(pipeline);
        return doe_dx_hresult(hr, "ID3D12Device.CreateComputePipelineState", error);
    }
    blob_tick(&context->blob_stats.additions);
    if (used_cached) {
        blob_tick(&context->blob_stats.load_successes);
    } else {
        ID3D12PipelineState_AddRef(pipeline);
        blob->deferred = (uint64_t)(uintptr_t)pipeline;
        memcpy(blob->deferred_key, key, sizeof(blob->deferred_key));
    }
    *out = pipeline;
    return DOE_DX_OK;
}

doe_dx_status doe_dx_blob_graphics(doe_dx_native_context *context, const doe_outside *outside,
    doe_dx_pipeline_blob *blob, const D3D12_GRAPHICS_PIPELINE_STATE_DESC *desc,
    const uint8_t root[32], ID3D12PipelineState **out, doe_dx_error *error)
{
    uint8_t state_digest[32], key[32], identity[32];
    if (!outside || !blob || !blob->load || !blob->build_identity || !blob->source_keys[0] ||
        !doe_dx_cache_graphics_digest(desc, root, state_digest))
        return doe_dx_fail(DOE_DX_RANGE, 0, "blobs.graphics_key", error);
    memcpy(identity, context->blob_identity, sizeof(identity));
    graphics_blob_key(identity, blob, state_digest, key);

    D3D12_GRAPHICS_PIPELINE_STATE_DESC local = *desc;
    dx_blob_buffer loaded = {0};
    ID3D12PipelineState *pipeline = NULL;
    bool used_cached = false;
    doe_outside_begin(outside);
    blob->load(blob->userdata, key, sizeof(key), blob_receive, &loaded);
    if (doe_dx_blob_envelope_valid(identity, loaded.bytes, loaded.size)) {
        local.CachedPSO.pCachedBlob = loaded.bytes + BLOB_ENVELOPE_SIZE;
        local.CachedPSO.CachedBlobSizeInBytes = loaded.size - BLOB_ENVELOPE_SIZE;
        used_cached = true;
    }
    HRESULT hr = ID3D12Device_CreateGraphicsPipelineState(context->device, &local,
        &IID_ID3D12PipelineState, (void **)&pipeline);
    if (FAILED(hr) && used_cached) {
        if (pipeline) { ID3D12PipelineState_Release(pipeline); pipeline = NULL; }
        local.CachedPSO.pCachedBlob = NULL;
        local.CachedPSO.CachedBlobSizeInBytes = 0;
        used_cached = false;
        hr = ID3D12Device_CreateGraphicsPipelineState(context->device, &local,
            &IID_ID3D12PipelineState, (void **)&pipeline);
    }
    free(loaded.bytes);
    doe_outside_end(outside);

    blob_tick(&context->blob_stats.load_attempts);
    if (FAILED(hr)) {
        blob_tick(&context->blob_stats.addition_failures);
        if (pipeline) ID3D12PipelineState_Release(pipeline);
        return doe_dx_hresult(hr, "ID3D12Device.CreateGraphicsPipelineState", error);
    }
    blob_tick(&context->blob_stats.additions);
    if (used_cached) {
        blob_tick(&context->blob_stats.load_successes);
    } else {
        ID3D12PipelineState_AddRef(pipeline);
        blob->deferred = (uint64_t)(uintptr_t)pipeline;
        memcpy(blob->deferred_key, key, sizeof(blob->deferred_key));
    }
    *out = pipeline;
    return DOE_DX_OK;
}

doe_dx_status doe_dx_native_blob_serialize(const doe_dx_native_context *context,
    uint64_t deferred, uint8_t **out, size_t *out_size)
{
    ID3D12PipelineState *pso = (ID3D12PipelineState *)(uintptr_t)deferred;
    if (!pso) return DOE_DX_INVALID_ARGUMENT;
    if (!context || !out || !out_size || !context->pipeline_blobs) {
        ID3D12PipelineState_Release(pso);
        return DOE_DX_INVALID_ARGUMENT;
    }
    ID3DBlob *cached = NULL;
    HRESULT hr = ID3D12PipelineState_GetCachedBlob(pso, &cached);
    ID3D12PipelineState_Release(pso);
    if (FAILED(hr) || !cached) {
        if (cached) ID3D10Blob_Release(cached);
        return doe_dx_hresult(FAILED(hr) ? hr : E_FAIL, "ID3D12PipelineState.GetCachedBlob", NULL);
    }
    const void *payload = ID3D10Blob_GetBufferPointer(cached);
    const size_t payload_size = ID3D10Blob_GetBufferSize(cached);
    if (!payload || !payload_size || payload_size > DOE_DX_CACHE_BLOB_LIMIT - BLOB_ENVELOPE_SIZE) {
        ID3D10Blob_Release(cached);
        return DOE_DX_RANGE;
    }
    uint8_t *bytes = malloc(BLOB_ENVELOPE_SIZE + payload_size);
    if (!bytes) {
        ID3D10Blob_Release(cached);
        return DOE_DX_OUT_OF_MEMORY;
    }
    doe_dx_blob_envelope_write(bytes, context->blob_identity, payload, payload_size);
    memcpy(bytes + BLOB_ENVELOPE_SIZE, payload, payload_size);
    ID3D10Blob_Release(cached);
    *out = bytes;
    *out_size = BLOB_ENVELOPE_SIZE + payload_size;
    return DOE_DX_OK;
}

void doe_dx_native_blob_discard(uint64_t deferred)
{
    ID3D12PipelineState *pso = (ID3D12PipelineState *)(uintptr_t)deferred;
    if (pso) ID3D12PipelineState_Release(pso);
}

void doe_dx_native_blob_counted(doe_dx_native_context *context, bool serialized)
{
    if (!context) return;
    if (serialized) blob_tick(&context->blob_stats.serializations);
    else blob_tick(&context->blob_stats.serialization_failures);
}
#endif
