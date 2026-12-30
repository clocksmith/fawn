/* SPDX-License-Identifier: MIT */
/*
 * doe_napi_handles.c — The native objects that JavaScript holds.
 *
 * An external holds a record of its native object, not the object itself.
 * Releasing the object empties the record, so nothing is released twice and no
 * later call reaches a released object. What the records of an environment
 * still hold when it ends is released then: JavaScript no longer can, and every
 * object keeps its whole device alive, so a worker that ended without
 * device.destroy() would leave all its GPU memory behind.
 */
#include "doe_napi_internal.h"

typedef struct {
    void* ptr;       /* NULL once released. */
    uint32_t kind;
    bool is_owner;   /* False: another record holds this reference. */
    bool is_lent;    /* JavaScript was given the memory of this mapped buffer. */
} NativeHandle;

static const napi_type_tag DOE_ND_TAG_HANDLE = { 0x646f656e64686e64ULL, 0x71b4a8c39f205e01ULL };
static const napi_type_tag DOE_ND_TAG_QUEUE  = { 0x646f656e64717565ULL, 0x71b4a8c39f205e02ULL };
static const napi_type_tag DOE_ND_TAG_BUFFER = { 0x646f656e64627566ULL, 0x71b4a8c39f205e03ULL };

static const napi_type_tag DOE_HANDLE_TAGS[DOE_HANDLE_KIND_COUNT] = {
    { 0x646f6568616e646cULL, 0xa91c4e7200000001ULL }, /* INSTANCE */
    { 0x646f6568616e646cULL, 0xa91c4e7200000002ULL }, /* ADAPTER */
    { 0x646f6568616e646cULL, 0xa91c4e7200000003ULL }, /* DEVICE */
    { 0x646f6568616e646cULL, 0xa91c4e7200000004ULL }, /* QUEUE */
    { 0x646f6568616e646cULL, 0xa91c4e7200000005ULL }, /* BUFFER */
    { 0x646f6568616e646cULL, 0xa91c4e7200000006ULL }, /* TEXTURE */
    { 0x646f6568616e646cULL, 0xa91c4e7200000007ULL }, /* TEXTURE_VIEW */
    { 0x646f6568616e646cULL, 0xa91c4e7200000008ULL }, /* SAMPLER */
    { 0x646f6568616e646cULL, 0xa91c4e7200000009ULL }, /* SHADER_MODULE */
    { 0x646f6568616e646cULL, 0xa91c4e720000000aULL }, /* BIND_GROUP_LAYOUT */
    { 0x646f6568616e646cULL, 0xa91c4e720000000bULL }, /* PIPELINE_LAYOUT */
    { 0x646f6568616e646cULL, 0xa91c4e720000000cULL }, /* BIND_GROUP */
    { 0x646f6568616e646cULL, 0xa91c4e720000000dULL }, /* COMPUTE_PIPELINE */
    { 0x646f6568616e646cULL, 0xa91c4e720000000eULL }, /* RENDER_PIPELINE */
    { 0x646f6568616e646cULL, 0xa91c4e720000000fULL }, /* COMMAND_ENCODER */
    { 0x646f6568616e646cULL, 0xa91c4e7200000010ULL }, /* COMPUTE_PASS */
    { 0x646f6568616e646cULL, 0xa91c4e7200000011ULL }, /* RENDER_PASS */
    { 0x646f6568616e646cULL, 0xa91c4e7200000012ULL }, /* COMMAND_BUFFER */
    { 0x646f6568616e646cULL, 0xa91c4e7200000013ULL }, /* QUERY_SET */
    { 0x646f6568616e646cULL, 0xa91c4e7200000014ULL }, /* SURFACE */
    { 0x646f6568616e646cULL, 0xa91c4e7200000015ULL }, /* PROGRAM */
    { 0x646f6568616e646cULL, 0xa91c4e7200000016ULL }, /* RENDER_BUNDLE_ENCODER */
    { 0x646f6568616e646cULL, 0xa91c4e7200000017ULL }, /* RENDER_BUNDLE */
};

const napi_type_tag* doe_nd_type_tag_handle(void) { return &DOE_ND_TAG_HANDLE; }
const napi_type_tag* doe_nd_type_tag_queue(void) { return &DOE_ND_TAG_QUEUE; }
const napi_type_tag* doe_nd_type_tag_buffer(void) { return &DOE_ND_TAG_BUFFER; }

static int doe_handle_kind_index(uint32_t kind) {
    if (kind == 0 || (kind & (kind - 1u)) != 0) return -1;
    for (uint32_t i = 0; i < DOE_HANDLE_KIND_COUNT; i++) {
        if ((1u << i) == kind) return (int)i;
    }
    return -1;
}

static bool doe_external_matches_mask(napi_env env, napi_value val, uint32_t allowed_mask) {
    if ((allowed_mask & (allowed_mask - 1u)) == 0) {
        int idx = doe_handle_kind_index(allowed_mask);
        if (idx < 0) return false;
        bool matched = false;
        return napi_check_object_type_tag(env, val, &DOE_HANDLE_TAGS[idx], &matched) == napi_ok && matched;
    }
    for (uint32_t i = 0; i < DOE_HANDLE_KIND_COUNT; i++) {
        if ((allowed_mask & (1u << i)) == 0) continue;
        bool matched = false;
        if (napi_check_object_type_tag(env, val, &DOE_HANDLE_TAGS[i], &matched) == napi_ok && matched) {
            return true;
        }
    }
    return false;
}

/* Gives up one reference to an object of `kind`. */
static void release_native(napi_env env, void* ptr, uint32_t kind) {
    switch (kind) {
    case DOE_HANDLE_INSTANCE: if (pfn_wgpuInstanceRelease) pfn_wgpuInstanceRelease(ptr); break;
    case DOE_HANDLE_ADAPTER: if (pfn_wgpuAdapterRelease) pfn_wgpuAdapterRelease(ptr); break;
    case DOE_HANDLE_DEVICE: doe_detach_and_release_device(env, ptr); break;
    case DOE_HANDLE_QUEUE: if (pfn_wgpuQueueRelease) pfn_wgpuQueueRelease(ptr); break;
    case DOE_HANDLE_BUFFER: if (pfn_wgpuBufferRelease) pfn_wgpuBufferRelease(ptr); break;
    case DOE_HANDLE_TEXTURE: if (pfn_wgpuTextureRelease) pfn_wgpuTextureRelease(ptr); break;
    case DOE_HANDLE_TEXTURE_VIEW: if (pfn_wgpuTextureViewRelease) pfn_wgpuTextureViewRelease(ptr); break;
    case DOE_HANDLE_SAMPLER: if (pfn_wgpuSamplerRelease) pfn_wgpuSamplerRelease(ptr); break;
    case DOE_HANDLE_SHADER_MODULE: if (pfn_wgpuShaderModuleRelease) pfn_wgpuShaderModuleRelease(ptr); break;
    case DOE_HANDLE_BIND_GROUP_LAYOUT: if (pfn_wgpuBindGroupLayoutRelease) pfn_wgpuBindGroupLayoutRelease(ptr); break;
    case DOE_HANDLE_PIPELINE_LAYOUT: if (pfn_wgpuPipelineLayoutRelease) pfn_wgpuPipelineLayoutRelease(ptr); break;
    case DOE_HANDLE_BIND_GROUP: if (pfn_wgpuBindGroupRelease) pfn_wgpuBindGroupRelease(ptr); break;
    case DOE_HANDLE_COMPUTE_PIPELINE: if (pfn_wgpuComputePipelineRelease) pfn_wgpuComputePipelineRelease(ptr); break;
    case DOE_HANDLE_RENDER_PIPELINE: if (pfn_wgpuRenderPipelineRelease) pfn_wgpuRenderPipelineRelease(ptr); break;
    case DOE_HANDLE_COMMAND_ENCODER: if (pfn_wgpuCommandEncoderRelease) pfn_wgpuCommandEncoderRelease(ptr); break;
    case DOE_HANDLE_COMPUTE_PASS: if (pfn_wgpuComputePassEncoderRelease) pfn_wgpuComputePassEncoderRelease(ptr); break;
    case DOE_HANDLE_RENDER_PASS: if (pfn_wgpuRenderPassEncoderRelease) pfn_wgpuRenderPassEncoderRelease(ptr); break;
    case DOE_HANDLE_COMMAND_BUFFER: if (pfn_wgpuCommandBufferRelease) pfn_wgpuCommandBufferRelease(ptr); break;
    case DOE_HANDLE_QUERY_SET:
        if (pfn_doeNativeQuerySetRelease) pfn_doeNativeQuerySetRelease(ptr);
        else if (pfn_wgpuQuerySetRelease) pfn_wgpuQuerySetRelease(ptr);
        break;
    case DOE_HANDLE_SURFACE: release_canvas_surface(ptr); break;
    case DOE_HANDLE_PROGRAM: if (pfn_doeNativeComputeProgramRelease) pfn_doeNativeComputeProgramRelease(ptr); break;
    case DOE_HANDLE_RENDER_BUNDLE_ENCODER:
        if (pfn_doeNativeRenderBundleEncoderRelease) pfn_doeNativeRenderBundleEncoderRelease(ptr);
        break;
    case DOE_HANDLE_RENDER_BUNDLE: if (pfn_doeNativeRenderBundleRelease) pfn_doeNativeRenderBundleRelease(ptr); break;
    default: break;
    }
}

/* Runs when the external is collected, and for every remaining one when the
 * environment ends. A collected external gives nothing back: JavaScript keeps
 * the externals it still has to release, so what is left there is not ours to
 * judge. At the end a lent buffer stays, as another thread may read its memory. */
static void handle_finalize(napi_env env, void* data, void* hint) {
    (void)hint;
    NativeHandle* handle = data;
    if (handle->ptr && handle->is_owner && !handle->is_lent && !can_run_scripts(env)) {
        /* A map that is still pending keeps its buffer and device until its event is
         * delivered. Destroying the buffer cancels the map; the instance, which Node
         * finalizes last because it was made first, delivers what was cancelled. */
        if (handle->kind == DOE_HANDLE_BUFFER && pfn_wgpuBufferDestroy) pfn_wgpuBufferDestroy(handle->ptr);
        if (handle->kind == DOE_HANDLE_INSTANCE && pfn_wgpuInstanceProcessEvents) pfn_wgpuInstanceProcessEvents(handle->ptr);
        /* env_cleanup has already taken the callbacks off every device. */
        if (handle->kind != DOE_HANDLE_DEVICE) release_native(env, handle->ptr, handle->kind);
        else if (pfn_wgpuDeviceRelease) pfn_wgpuDeviceRelease(handle->ptr);
    }
    free(handle);
}

/* The record of an external, or of a native-direct object's own external. */
static NativeHandle* find_handle(napi_env env, napi_value val, uint32_t allowed_mask) {
    if (!val || allowed_mask == 0) return NULL;
    napi_valuetype value_type;
    if (napi_typeof(env, val, &value_type) != napi_ok) return NULL;
    if (value_type == napi_object) {
        if (!has_prop(env, val, DOE_DIRECT_NATIVE)) return NULL;
        val = get_prop(env, val, DOE_DIRECT_NATIVE);
        if (napi_typeof(env, val, &value_type) != napi_ok) return NULL;
    }
    if (value_type != napi_external || !doe_external_matches_mask(env, val, allowed_mask)) return NULL;
    void* handle = NULL;
    return napi_get_value_external(env, val, &handle) == napi_ok ? handle : NULL;
}

void* unwrap_typed_ptr(napi_env env, napi_value val, uint32_t allowed_mask) {
    const NativeHandle* handle = find_handle(env, val, allowed_mask);
    return handle ? handle->ptr : NULL;
}

void* take_typed_ptr(napi_env env, napi_value val, uint32_t allowed_mask) {
    NativeHandle* handle = find_handle(env, val, allowed_mask);
    if (!handle) return NULL;
    void* ptr = handle->ptr;
    handle->ptr = NULL;
    return ptr;
}

void set_buffer_lent(napi_env env, napi_value val, bool is_lent) {
    NativeHandle* handle = find_handle(env, val, DOE_HANDLE_BUFFER);
    if (handle) handle->is_lent = is_lent;
}

napi_value release_handle_argument(napi_env env, napi_callback_info info, uint32_t kind) {
    NAPI_ASSERT_ARGC(env, info, 1);
    void* ptr = take_typed_ptr(env, _args[0], kind);
    if (ptr) release_native(env, ptr, kind);
    return NULL;
}

static napi_value wrap_handle(napi_env env, void* ptr, uint32_t kind, bool is_owner) {
    const int idx = doe_handle_kind_index(kind);
    NativeHandle* handle = idx < 0 ? NULL : malloc(sizeof(*handle));
    napi_value result = NULL;
    if (handle) {
        *handle = (NativeHandle){ .ptr = ptr, .kind = kind, .is_owner = is_owner };
        if (napi_create_external(env, handle, handle_finalize, NULL, &result) != napi_ok) {
            free(handle);
        } else if (napi_type_tag_object(env, result, &DOE_HANDLE_TAGS[idx]) == napi_ok) {
            return result;
        } else {
            handle->ptr = NULL;
        }
    }
    if (ptr && is_owner) release_native(env, ptr, kind); /* Nobody else could. */
    return NULL;
}

napi_value wrap_typed_ptr(napi_env env, void* ptr, uint32_t kind) { return wrap_handle(env, ptr, kind, true); }
napi_value wrap_borrowed_ptr(napi_env env, void* ptr, uint32_t kind) { return wrap_handle(env, ptr, kind, false); }
