/*
 * doe_napi_queue.c — Command encoder, compute pass, and queue N-API bindings.
 *
 * Covers: createCommandEncoder, command encoder copy/clear ops, compute pass
 * encode/dispatch, queue submit/write/flush paths, and batched fast paths.
 */
#include "doe_napi_internal.h"
#include "doe_napi_timeout.h"

#define BATCH_STACK_DISPATCHES 64u
#define QUEUE_WRITE_BATCH_STACK_MAX 64u

static int submit_breakdown_enabled(void);

static uint32_t read_bind_group_value(napi_env env, napi_value value, void** bind_groups, uint32_t max_count) {
    if (!value || max_count == 0) return 0;
    napi_valuetype value_type;
    if (napi_typeof(env, value, &value_type) != napi_ok ||
        value_type == napi_null || value_type == napi_undefined) {
        return 0;
    }
    bool is_array = false;
    napi_is_array(env, value, &is_array);
    if (!is_array) {
        void* bg = unwrap_typed_ptr(env, value, DOE_HANDLE_BIND_GROUP);
        if (!bg) return 0;
        bind_groups[0] = bg;
        return 1;
    }
    uint32_t bg_count = 0;
    napi_get_array_length(env, value, &bg_count);
    if (bg_count > max_count) bg_count = max_count;
    for (uint32_t j = 0; j < bg_count; j++) {
        napi_value bg_val;
        napi_get_element(env, value, j, &bg_val);
        bind_groups[j] = unwrap_typed_ptr(env, bg_val, DOE_HANDLE_BIND_GROUP);
    }
    return bg_count;
}

static uint32_t read_command_bind_groups(napi_env env, napi_value cmd, void** bind_groups, uint32_t max_count) {
    napi_value compact_bind_groups = get_prop(env, cmd, "b");
    napi_valuetype compact_type;
    if (napi_typeof(env, compact_bind_groups, &compact_type) == napi_ok &&
        compact_type != napi_undefined && compact_type != napi_null) {
        return read_bind_group_value(env, compact_bind_groups, bind_groups, max_count);
    }
    return read_bind_group_value(env, get_prop(env, cmd, "bg"), bind_groups, max_count);
}

static inline void* get_command_ptr_prop(napi_env env, napi_value cmd, const char* key, uint32_t kind) {
    return unwrap_typed_ptr(env, get_prop(env, cmd, key), kind);
}

static inline uint32_t get_command_type(napi_env env, napi_value cmd) {
    return get_uint32_prop(env, cmd, "t");
}

static void read_texel_copy_buffer_args(napi_env env, const napi_value* args, WGPUTexelCopyBufferInfo* out) {
    memset(out, 0, sizeof(*out));
    out->buffer = unwrap_typed_ptr(env, args[0], DOE_HANDLE_BUFFER);
    int64_t offset = 0;
    napi_get_value_int64(env, args[1], &offset);
    out->layout.offset = (uint64_t)offset;
    napi_get_value_uint32(env, args[2], &out->layout.bytesPerRow);
    napi_get_value_uint32(env, args[3], &out->layout.rowsPerImage);
}

static void read_texel_copy_texture_args(napi_env env, const napi_value* args, WGPUTexelCopyTextureInfo* out) {
    memset(out, 0, sizeof(*out));
    out->texture = unwrap_typed_ptr(env, args[0], DOE_HANDLE_TEXTURE);
    napi_get_value_uint32(env, args[1], &out->mipLevel);
    napi_get_value_uint32(env, args[2], &out->origin.x);
    napi_get_value_uint32(env, args[3], &out->origin.y);
    napi_get_value_uint32(env, args[4], &out->origin.z);
    napi_get_value_uint32(env, args[5], &out->aspect);
}

static void read_extent_3d_args(napi_env env, const napi_value* args, WGPUExtent3D* out) {
    out->width = 1;
    out->height = 1;
    out->depthOrArrayLayers = 1;
    napi_get_value_uint32(env, args[0], &out->width);
    napi_get_value_uint32(env, args[1], &out->height);
    napi_get_value_uint32(env, args[2], &out->depthOrArrayLayers);
}

/* ================================================================
 * Command Encoder
 * ================================================================ */

napi_value doe_create_command_encoder(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 2);
    CHECK_LIB_LOADED(env);
    WGPUDevice device = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_DEVICE);
    if (!device) NAPI_THROW(env, "Invalid device");

    WGPUStringView label_view = { .data = NULL, .length = 0 };
    char label_buf[256] = {0};
    if (_argc > 1) {
        napi_valuetype lt;
        napi_typeof(env, _args[1], &lt);
        if (lt == napi_string) {
            size_t label_len = 0;
            napi_get_value_string_utf8(env, _args[1], label_buf, sizeof(label_buf), &label_len);
            label_view.data = label_buf;
            label_view.length = label_len;
        }
    }

    WGPUCommandEncoderDescriptor desc = { .nextInChain = NULL, .label = label_view };
    WGPUCommandEncoder enc = pfn_wgpuDeviceCreateCommandEncoder(device, &desc);
    if (!enc) NAPI_THROW(env, "createCommandEncoder failed");
    return wrap_typed_ptr(env, enc, DOE_HANDLE_COMMAND_ENCODER);
}

napi_value doe_command_encoder_release(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 1);
    if (!g_lib) return NULL;
    void* p = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_COMMAND_ENCODER);
    if (p && pfn_wgpuCommandEncoderRelease) pfn_wgpuCommandEncoderRelease(p);
    return NULL;
}

napi_value doe_command_encoder_copy_buffer_to_buffer(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 6);
    CHECK_LIB_LOADED(env);
    WGPUCommandEncoder enc = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_COMMAND_ENCODER);
    WGPUBuffer src = unwrap_typed_ptr(env, _args[1], DOE_HANDLE_BUFFER);
    int64_t src_offset, dst_offset, size;
    napi_get_value_int64(env, _args[2], &src_offset);
    WGPUBuffer dst = unwrap_typed_ptr(env, _args[3], DOE_HANDLE_BUFFER);
    if (!enc || !src || !dst) NAPI_THROW(env, "commandEncoderCopyBufferToBuffer requires encoder and buffers");
    napi_get_value_int64(env, _args[4], &dst_offset);
    napi_get_value_int64(env, _args[5], &size);
    pfn_wgpuCommandEncoderCopyBufferToBuffer(
        enc, src, (uint64_t)src_offset, dst, (uint64_t)dst_offset, (uint64_t)size);
    return NULL;
}

napi_value doe_command_encoder_copy_buffer_to_texture(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 14);
    CHECK_LIB_LOADED(env);
    WGPUCommandEncoder enc = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_COMMAND_ENCODER);
    WGPUTexelCopyBufferInfo src;
    read_texel_copy_buffer_args(env, &_args[1], &src);
    if (!enc || !src.buffer) NAPI_THROW(env, "commandEncoderCopyBufferToTexture requires encoder and buffer");
    WGPUTexelCopyTextureInfo dst;
    read_texel_copy_texture_args(env, &_args[5], &dst);
    if (!dst.texture) NAPI_THROW(env, "commandEncoderCopyBufferToTexture requires destination texture");
    WGPUExtent3D size;
    read_extent_3d_args(env, &_args[11], &size);
    if (pfn_wgpuCommandEncoderCopyBufferToTexture) {
        pfn_wgpuCommandEncoderCopyBufferToTexture(enc, &src, &dst, &size);
    } else if (pfn_doeNativeCommandEncoderCopyBufferToTexture) {
        if (dst.origin.x || dst.origin.y || dst.origin.z || dst.aspect > 1)
            NAPI_THROW(env, "commandEncoderCopyBufferToTexture: legacy native entry requires zero origin and all aspects");
        pfn_doeNativeCommandEncoderCopyBufferToTexture(enc, src.buffer,
            src.layout.offset, src.layout.bytesPerRow, src.layout.rowsPerImage,
            dst.texture, dst.mipLevel, size.width, size.height, size.depthOrArrayLayers);
    } else {
        NAPI_THROW(env, "commandEncoderCopyBufferToTexture: no implementation available in loaded library");
    }
    return NULL;
}

napi_value doe_command_encoder_copy_texture_to_buffer(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 14);
    CHECK_LIB_LOADED(env);
    WGPUCommandEncoder enc = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_COMMAND_ENCODER);
    WGPUTexelCopyTextureInfo src;
    read_texel_copy_texture_args(env, &_args[1], &src);
    if (!enc || !src.texture) NAPI_THROW(env, "commandEncoderCopyTextureToBuffer requires encoder and texture");
    WGPUTexelCopyBufferInfo dst;
    read_texel_copy_buffer_args(env, &_args[7], &dst);
    if (!dst.buffer) NAPI_THROW(env, "commandEncoderCopyTextureToBuffer requires destination buffer");
    WGPUExtent3D size;
    read_extent_3d_args(env, &_args[11], &size);
    if (pfn_wgpuCommandEncoderCopyTextureToBuffer) {
        pfn_wgpuCommandEncoderCopyTextureToBuffer(enc, &src, &dst, &size);
    } else if (pfn_doeNativeCommandEncoderCopyTextureToBuffer) {
        if (src.origin.x || src.origin.y || src.origin.z || src.aspect > 1)
            NAPI_THROW(env, "commandEncoderCopyTextureToBuffer: legacy native entry requires zero origin and all aspects");
        pfn_doeNativeCommandEncoderCopyTextureToBuffer(enc, src.texture, src.mipLevel,
            dst.buffer, dst.layout.offset, dst.layout.bytesPerRow, dst.layout.rowsPerImage,
            size.width, size.height, size.depthOrArrayLayers);
    } else {
        NAPI_THROW(env, "commandEncoderCopyTextureToBuffer: no implementation available in loaded library");
    }
    return NULL;
}

napi_value doe_command_encoder_clear_buffer(napi_env env, napi_callback_info info) {
    size_t argc = 4;
    napi_value argv[4];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    CHECK_LIB_LOADED(env);
    if (argc < 2) NAPI_THROW(env, "commandEncoderClearBuffer requires encoder and buffer");
    if (!pfn_doeNativeCommandEncoderClearBuffer && !pfn_wgpuCommandEncoderClearBuffer)
        NAPI_THROW(env, "commandEncoderClearBuffer: no implementation available in loaded library");
    WGPUCommandEncoder enc = unwrap_typed_ptr(env, argv[0], DOE_HANDLE_COMMAND_ENCODER);
    WGPUBuffer buffer = unwrap_typed_ptr(env, argv[1], DOE_HANDLE_BUFFER);
    if (!enc || !buffer) NAPI_THROW(env, "commandEncoderClearBuffer requires encoder and buffer");
    uint64_t offset = 0;
    uint64_t size = WGPU_WHOLE_SIZE;
    if (argc >= 3) {
        napi_valuetype vt;
        napi_typeof(env, argv[2], &vt);
        if (vt == napi_number || vt == napi_bigint) {
            int64_t v = 0;
            napi_get_value_int64(env, argv[2], &v);
            if (v > 0) offset = (uint64_t)v;
        }
    }
    if (argc >= 4) {
        napi_valuetype vt;
        napi_typeof(env, argv[3], &vt);
        if (vt == napi_number || vt == napi_bigint) {
            int64_t v = 0;
            napi_get_value_int64(env, argv[3], &v);
            if (v >= 0) size = (uint64_t)v;
        }
    }
    if (pfn_doeNativeCommandEncoderClearBuffer) pfn_doeNativeCommandEncoderClearBuffer(enc, buffer, offset, size);
    else pfn_wgpuCommandEncoderClearBuffer(enc, buffer, offset, size);
    return NULL;
}

napi_value doe_command_encoder_copy_texture_to_texture(napi_env env, napi_callback_info info) {
    size_t argc = 16;
    napi_value argv[16];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    CHECK_LIB_LOADED(env);
    if (argc != 16) NAPI_THROW(env, "commandEncoderCopyTextureToTexture requires 16 arguments");
    WGPUCommandEncoder enc = unwrap_typed_ptr(env, argv[0], DOE_HANDLE_COMMAND_ENCODER);
    WGPUTexelCopyTextureInfo src, dst;
    WGPUExtent3D size;
    read_texel_copy_texture_args(env, &argv[1], &src);
    read_texel_copy_texture_args(env, &argv[7], &dst);
    read_extent_3d_args(env, &argv[13], &size);
    if (!enc || !src.texture || !dst.texture)
        NAPI_THROW(env, "commandEncoderCopyTextureToTexture requires encoder and textures");
    /* doeNative has no aspect parameter: only Undefined (0) or All (1) may use it. */
    if (pfn_wgpuCommandEncoderCopyTextureToTexture) {
        pfn_wgpuCommandEncoderCopyTextureToTexture(enc, &src, &dst, &size);
    } else if (pfn_doeNativeCommandEncoderCopyTextureToTexture && src.aspect <= 1u && dst.aspect <= 1u) {
        pfn_doeNativeCommandEncoderCopyTextureToTexture(enc,
            src.texture, src.mipLevel, 0, src.origin.x, src.origin.y, src.origin.z,
            dst.texture, dst.mipLevel, 0, dst.origin.x, dst.origin.y, dst.origin.z,
            size.width, size.height, size.depthOrArrayLayers);
    } else {
        NAPI_THROW(env, "commandEncoderCopyTextureToTexture: no implementation for these aspects in loaded library");
    }
    return NULL;
}

/* ================================================================
 * Compute Pass
 * ================================================================ */

napi_value doe_begin_compute_pass(napi_env env, napi_callback_info info) {
    size_t argc = 2;
    napi_value argv[2];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    CHECK_LIB_LOADED(env);
    if (argc < 1) NAPI_THROW(env, "beginComputePass requires encoder");
    WGPUCommandEncoder enc = unwrap_typed_ptr(env, argv[0], DOE_HANDLE_COMMAND_ENCODER);
    if (!enc) NAPI_THROW(env, "Invalid encoder");

    char* label = NULL;
    size_t label_len = 0;
    WGPUComputePassTimestampWrites ts_writes = {0};
    WGPUComputePassTimestampWrites* ts_writes_ptr = NULL;
    if (argc > 1) {
        napi_valuetype desc_vt;
        napi_typeof(env, argv[1], &desc_vt);
        if (desc_vt == napi_object) {
            if (has_prop(env, argv[1], "label") && prop_type(env, argv[1], "label") == napi_string) {
                label = dup_string_value(env, get_prop(env, argv[1], "label"), &label_len);
                if (!label) NAPI_THROW(env, "beginComputePass: out of memory while reading label");
            }
            if (has_prop(env, argv[1], "timestampWrites") &&
                prop_type(env, argv[1], "timestampWrites") == napi_object) {
                napi_value tw = get_prop(env, argv[1], "timestampWrites");
                ts_writes.querySet = unwrap_typed_ptr(env, get_prop(env, tw, "querySet"), DOE_HANDLE_QUERY_SET);
                ts_writes.beginningOfPassWriteIndex = get_uint32_prop(env, tw, "beginningOfPassWriteIndex");
                ts_writes.endOfPassWriteIndex = get_uint32_prop(env, tw, "endOfPassWriteIndex");
                ts_writes_ptr = &ts_writes;
            }
        }
    }

    WGPUComputePassDescriptor desc = {
        .nextInChain = NULL,
        .label = { .data = label, .length = label ? label_len : 0 },
        .timestampWrites = ts_writes_ptr,
    };
    WGPUComputePassEncoder pass = pfn_wgpuCommandEncoderBeginComputePass(enc, &desc);
    free(label);
    if (!pass) NAPI_THROW(env, "beginComputePass failed");
    return wrap_typed_ptr(env, pass, DOE_HANDLE_COMPUTE_PASS);
}

napi_value doe_compute_pass_set_pipeline(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 2);
    WGPUComputePassEncoder pass = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_COMPUTE_PASS); WGPUComputePipeline pl = unwrap_typed_ptr(env, _args[1], DOE_HANDLE_COMPUTE_PIPELINE); if (!pass || !pl) NAPI_THROW(env, "computePassSetPipeline requires pass and pipeline"); pfn_wgpuComputePassEncoderSetPipeline(pass, pl);
    return NULL;
}

napi_value doe_compute_pass_set_immediates(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 3);
    if (!pfn_doeNativeComputePassSetImmediates && !pfn_wgpuComputePassEncoderSetImmediates)
        NAPI_THROW(env, "computePassSetImmediates not available");
    WGPUComputePassEncoder pass = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_COMPUTE_PASS);
    if (!pass) NAPI_THROW(env, "Invalid compute pass");
    uint32_t index = 0;
    napi_get_value_uint32(env, _args[1], &index);
    void* data_ptr = NULL;
    size_t data_len = 0;
    extract_buffer_data(env, _args[2], &data_ptr, &data_len);
    if (pfn_doeNativeComputePassSetImmediates)
        pfn_doeNativeComputePassSetImmediates(pass, index, (const uint8_t*)data_ptr, data_len);
    else
        pfn_wgpuComputePassEncoderSetImmediates(pass, index, data_ptr, data_len);
    return NULL;
}

napi_value doe_compute_pass_dispatch(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 4);
    WGPUComputePassEncoder pass = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_COMPUTE_PASS);
    uint32_t x, y, z;
    napi_get_value_uint32(env, _args[1], &x);
    napi_get_value_uint32(env, _args[2], &y);
    napi_get_value_uint32(env, _args[3], &z);
    pfn_wgpuComputePassEncoderDispatchWorkgroups(pass, x, y, z);
    return NULL;
}

napi_value doe_compute_pass_dispatch_bound(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 6);
    WGPUComputePassEncoder pass = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_COMPUTE_PASS);
    WGPUComputePipeline pipeline = unwrap_typed_ptr(env, _args[1], DOE_HANDLE_COMPUTE_PIPELINE);
    WGPUBindGroup bind_group = unwrap_typed_ptr(env, _args[2], DOE_HANDLE_BIND_GROUP);
    uint32_t x, y, z;
    napi_get_value_uint32(env, _args[3], &x);
    napi_get_value_uint32(env, _args[4], &y);
    napi_get_value_uint32(env, _args[5], &z);
    if (pfn_doeNativeComputePassDispatchBound) {
        pfn_doeNativeComputePassDispatchBound(pass, pipeline, bind_group, x, y, z);
        return NULL;
    }
    pfn_wgpuComputePassEncoderSetPipeline(pass, pipeline);
    pfn_wgpuComputePassEncoderSetBindGroup(pass, 0, bind_group, 0, NULL);
    pfn_wgpuComputePassEncoderDispatchWorkgroups(pass, x, y, z);
    return NULL;
}

napi_value doe_compute_pass_dispatch_indirect(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 3);
    WGPUComputePassEncoder pass = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_COMPUTE_PASS);
    WGPUBuffer buffer = unwrap_typed_ptr(env, _args[1], DOE_HANDLE_BUFFER);
    int64_t offset;
    napi_get_value_int64(env, _args[2], &offset);
    if (pfn_doeNativeComputePassDispatchIndirect)
        pfn_doeNativeComputePassDispatchIndirect(pass, buffer, (uint64_t)offset);
    else
        pfn_wgpuComputePassEncoderDispatchWorkgroupsIndirect(pass, buffer, (uint64_t)offset);
    return NULL;
}

napi_value doe_compute_pass_end(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 1);
    WGPUComputePassEncoder pass = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_COMPUTE_PASS); if (!pass) NAPI_THROW(env, "computePassEnd requires pass"); pfn_wgpuComputePassEncoderEnd(pass);
    return NULL;
}

napi_value doe_compute_pass_release(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 1);
    if (!g_lib) return NULL;
    void* p = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_COMPUTE_PASS);
    if (p && pfn_wgpuComputePassEncoderRelease) pfn_wgpuComputePassEncoderRelease(p);
    return NULL;
}

napi_value doe_command_encoder_finish(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 1);
    CHECK_LIB_LOADED(env);
    WGPUCommandEncoder enc = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_COMMAND_ENCODER);
    if (!enc) NAPI_THROW(env, "Invalid encoder");
    WGPUCommandBufferDescriptor desc = { .nextInChain = NULL, .label = { .data = NULL, .length = 0 } };
    WGPUCommandBuffer cmd = pfn_wgpuCommandEncoderFinish(enc, &desc);
    if (!cmd) NAPI_THROW(env, "commandEncoderFinish failed");
    return wrap_typed_ptr(env, cmd, DOE_HANDLE_COMMAND_BUFFER);
}

static WGPUCommandBuffer record_single_dispatch_copy_command_buffer(
    napi_env env,
    const char* create_err,
    const char* pass_err,
    const char* finish_err,
    WGPUDevice device,
    WGPUComputePipeline pipeline,
    void** bind_groups,
    uint32_t bg_count,
    uint32_t dx,
    uint32_t dy,
    uint32_t dz,
    WGPUBuffer copy_src,
    uint64_t copy_src_off,
    WGPUBuffer copy_dst,
    uint64_t copy_dst_off,
    uint64_t copy_size
) {
    WGPUCommandEncoder encoder = pfn_wgpuDeviceCreateCommandEncoder(device, NULL);
    if (!encoder) {
        napi_throw_error(env, "DOE_ERROR", create_err);
        return NULL;
    }
    WGPUComputePassEncoder pass = pfn_wgpuCommandEncoderBeginComputePass(encoder, NULL);
    if (!pass) {
        pfn_wgpuCommandEncoderRelease(encoder);
        napi_throw_error(env, "DOE_ERROR", pass_err);
        return NULL;
    }
    pfn_wgpuComputePassEncoderSetPipeline(pass, pipeline);
    for (uint32_t j = 0; j < bg_count; j++) {
        if (bind_groups[j]) pfn_wgpuComputePassEncoderSetBindGroup(pass, j, bind_groups[j], 0, NULL);
    }
    pfn_wgpuComputePassEncoderDispatchWorkgroups(pass, dx, dy, dz);
    pfn_wgpuComputePassEncoderEnd(pass);
    pfn_wgpuComputePassEncoderRelease(pass);
    pfn_wgpuCommandEncoderCopyBufferToBuffer(encoder, copy_src, copy_src_off, copy_dst, copy_dst_off, copy_size);
    WGPUCommandBufferDescriptor desc = { .nextInChain = NULL, .label = { .data = NULL, .length = 0 } };
    WGPUCommandBuffer cmd = pfn_wgpuCommandEncoderFinish(encoder, &desc);
    pfn_wgpuCommandEncoderRelease(encoder);
    if (!cmd) {
        napi_throw_error(env, "DOE_ERROR", finish_err);
        return NULL;
    }
    return cmd;
}

napi_value doe_create_compute_dispatch_copy_command_buffer(napi_env env, napi_callback_info info) {
    size_t argc = 11;
    napi_value args[11];
    if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || argc != 11) {
        NAPI_THROW(env, "createComputeDispatchCopyCommandBuffer requires 11 arguments");
    }
    CHECK_LIB_LOADED(env);
    WGPUDevice device = unwrap_typed_ptr(env, args[0], DOE_HANDLE_DEVICE);
    WGPUComputePipeline pipeline = unwrap_typed_ptr(env, args[1], DOE_HANDLE_COMPUTE_PIPELINE);
    uint32_t dx = 0, dy = 0, dz = 0;
    int64_t copy_src_off_i = 0, copy_dst_off_i = 0, copy_size_i = 0;
    napi_get_value_uint32(env, args[3], &dx);
    napi_get_value_uint32(env, args[4], &dy);
    napi_get_value_uint32(env, args[5], &dz);
    WGPUBuffer copy_src = unwrap_typed_ptr(env, args[6], DOE_HANDLE_BUFFER);
    napi_get_value_int64(env, args[7], &copy_src_off_i);
    WGPUBuffer copy_dst = unwrap_typed_ptr(env, args[8], DOE_HANDLE_BUFFER);
    napi_get_value_int64(env, args[9], &copy_dst_off_i);
    napi_get_value_int64(env, args[10], &copy_size_i);
    if (!device || !pipeline || !copy_src || !copy_dst) {
        NAPI_THROW(env, "createComputeDispatchCopyCommandBuffer requires device, pipeline, and buffers");
    }
    void* bind_groups[BATCH_MAX_BIND_GROUPS] = {NULL};
    uint32_t bg_count = read_bind_group_value(env, args[2], bind_groups, BATCH_MAX_BIND_GROUPS);
    WGPUCommandBuffer cmd = record_single_dispatch_copy_command_buffer(
        env,
        "createComputeDispatchCopyCommandBuffer: createCommandEncoder failed",
        "createComputeDispatchCopyCommandBuffer: beginComputePass failed",
        "createComputeDispatchCopyCommandBuffer: finish failed",
        device, pipeline, bind_groups, bg_count, dx, dy, dz,
        copy_src, (uint64_t)copy_src_off_i, copy_dst, (uint64_t)copy_dst_off_i, (uint64_t)copy_size_i);
    return cmd ? wrap_typed_ptr(env, cmd, DOE_HANDLE_COMMAND_BUFFER) : NULL;
}

static napi_value throw_batch_cmd_buf_error(
    napi_env env, WGPUComputePassEncoder pass, WGPUCommandEncoder encoder, const char* message
) {
    if (pass) pfn_wgpuComputePassEncoderRelease(pass);
    if (encoder) pfn_wgpuCommandEncoderRelease(encoder);
    napi_throw_error(env, "DOE_ERROR", message);
    return NULL;
}

/* (device, objects, dims, slotCount, src, srcOffset, dst, dstOffset, size): dispatch i
 * names objects[i * (1 + slotCount)] (pipeline) and the next slotCount entries (bind
 * groups, null unbound) with workgroups dims[3i..3i+2]; one copy follows the pass.
 * Flat inputs: reading per-command objects cost several named lookups per dispatch. */
napi_value doe_create_compute_dispatch_batch_copy_command_buffer(napi_env env, napi_callback_info info) {
    size_t argc = 9;
    napi_value args[9];
    if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || argc != 9) {
        NAPI_THROW(env, "createComputeDispatchBatchCopyCommandBuffer requires 9 arguments");
    }
    CHECK_LIB_LOADED(env);
    WGPUDevice device = unwrap_typed_ptr(env, args[0], DOE_HANDLE_DEVICE);
    if (!device) NAPI_THROW(env, "createComputeDispatchBatchCopyCommandBuffer requires a device");
    uint32_t object_count = 0, slot_count = 0;
    napi_typedarray_type dims_type = napi_int8_array;
    size_t dims_length = 0;
    void* dims_bytes = NULL;
    bool is_array = false;
    napi_is_array(env, args[1], &is_array);
    if (is_array) napi_get_array_length(env, args[1], &object_count);
    napi_get_value_uint32(env, args[3], &slot_count);
    if (!is_array || slot_count > BATCH_MAX_BIND_GROUPS ||
        napi_get_typedarray_info(env, args[2], &dims_type, &dims_length, &dims_bytes, NULL, NULL) != napi_ok ||
        dims_type != napi_uint32_array || dims_length == 0 || dims_length % 3 != 0 ||
        object_count != (dims_length / 3) * (1 + slot_count)) {
        NAPI_THROW(env, "createComputeDispatchBatchCopyCommandBuffer requires matching objects and dims");
    }
    const uint32_t* dims = (const uint32_t*)dims_bytes;
    WGPUBuffer copy_src = unwrap_typed_ptr(env, args[4], DOE_HANDLE_BUFFER);
    WGPUBuffer copy_dst = unwrap_typed_ptr(env, args[6], DOE_HANDLE_BUFFER);
    if (!copy_src || !copy_dst) NAPI_THROW(env, "createComputeDispatchBatchCopyCommandBuffer requires copy buffers");

    WGPUCommandEncoder encoder = pfn_wgpuDeviceCreateCommandEncoder(device, NULL);
    if (!encoder) NAPI_THROW(env, "createComputeDispatchBatchCopyCommandBuffer: createCommandEncoder failed");
    WGPUComputePassEncoder pass = pfn_wgpuCommandEncoderBeginComputePass(encoder, NULL);
    if (!pass) {
        pfn_wgpuCommandEncoderRelease(encoder);
        NAPI_THROW(env, "createComputeDispatchBatchCopyCommandBuffer: beginComputePass failed");
    }
    void* current_pipeline = NULL;
    void* current_bind_groups[BATCH_MAX_BIND_GROUPS] = {NULL};
    for (uint32_t i = 0, object = 0; i < dims_length / 3; i++) {
        napi_value value;
        napi_get_element(env, args[1], object++, &value);
        void* pipeline = unwrap_typed_ptr(env, value, DOE_HANDLE_COMPUTE_PIPELINE);
        if (!pipeline) {
            return throw_batch_cmd_buf_error(env, pass, encoder,
                "createComputeDispatchBatchCopyCommandBuffer requires dispatch pipelines");
        }
        if (pipeline != current_pipeline) {
            pfn_wgpuComputePassEncoderSetPipeline(pass, pipeline);
            current_pipeline = pipeline;
            memset(current_bind_groups, 0, sizeof(current_bind_groups));
        }
        for (uint32_t j = 0; j < slot_count; j++) {
            napi_get_element(env, args[1], object++, &value);
            void* bg = unwrap_typed_ptr(env, value, DOE_HANDLE_BIND_GROUP);
            if (bg && bg != current_bind_groups[j]) {
                pfn_wgpuComputePassEncoderSetBindGroup(pass, j, bg, 0, NULL);
                current_bind_groups[j] = bg;
            }
        }
        pfn_wgpuComputePassEncoderDispatchWorkgroups(pass, dims[3 * i], dims[3 * i + 1], dims[3 * i + 2]);
    }
    pfn_wgpuComputePassEncoderEnd(pass);
    pfn_wgpuComputePassEncoderRelease(pass);
    pfn_wgpuCommandEncoderCopyBufferToBuffer(encoder, copy_src, (uint64_t)get_int64_value(env, args[5]),
        copy_dst, (uint64_t)get_int64_value(env, args[7]), (uint64_t)get_int64_value(env, args[8]));
    WGPUCommandBufferDescriptor desc = { .nextInChain = NULL, .label = { .data = NULL, .length = 0 } };
    WGPUCommandBuffer cmd = pfn_wgpuCommandEncoderFinish(encoder, &desc);
    pfn_wgpuCommandEncoderRelease(encoder);
    if (!cmd) {
        return throw_batch_cmd_buf_error(env, NULL, NULL,
            "createComputeDispatchBatchCopyCommandBuffer: finish failed");
    }
    return wrap_typed_ptr(env, cmd, DOE_HANDLE_COMMAND_BUFFER);
}

napi_value doe_command_buffer_release(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 1);
    if (!g_lib) return NULL;
    void* p = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_COMMAND_BUFFER);
    if (p && pfn_wgpuCommandBufferRelease) pfn_wgpuCommandBufferRelease(p);
    return NULL;
}

/* ================================================================
 * Queue
 * ================================================================ */

static void set_bool_property(napi_env env, napi_value obj, const char* name, bool value) {
    napi_value js_value;
    napi_get_boolean(env, value, &js_value);
    napi_set_named_property(env, obj, name, js_value);
}

static void set_string_property(napi_env env, napi_value obj, const char* name, const char* value) {
    napi_value js_value;
    napi_create_string_utf8(env, value, NAPI_AUTO_LENGTH, &js_value);
    napi_set_named_property(env, obj, name, js_value);
}

static void set_u64_property(napi_env env, napi_value obj, const char* name, uint64_t value) {
    napi_value js_value;
    napi_create_double(env, (double)value, &js_value);
    napi_set_named_property(env, obj, name, js_value);
}

static void maybe_set_submit_breakdown_u64(napi_env env, napi_value result, const char* name, uint64_t value) {
    if (value != 0) set_u64_property(env, result, name, value);
}

static napi_value make_submit_completion_hint(
    napi_env env,
    uint64_t flush_ns,
    uint64_t wait_completed_ns,
    uint64_t deferred_copy_ns,
    uint64_t deferred_resolve_ns
) {
    if (flush_ns == 0 && wait_completed_ns == 0 && deferred_copy_ns == 0 && deferred_resolve_ns == 0) {
        return NULL;
    }
    napi_value result;
    napi_create_object(env, &result);
    maybe_set_submit_breakdown_u64(env, result, "flushNs", flush_ns);
    maybe_set_submit_breakdown_u64(env, result, "waitCompletedNs", wait_completed_ns);
    maybe_set_submit_breakdown_u64(env, result, "deferredCopyNs", deferred_copy_ns);
    maybe_set_submit_breakdown_u64(env, result, "deferredResolveNs", deferred_resolve_ns);
    return result;
}

static const char* const kSubmitBreakdownFieldNames[DOE_DISPATCH_FLUSH_BREAKDOWN_FIELD_COUNT] = {
    "commandReplayNs",
    "queueSubmitNs",
    "flushNs",
    "waitCompletedNs",
    "deferredCopyNs",
    "deferredResolveNs",
    "commandBufferEndNs",
    "syncPrepareNs",
    "driverSubmitNs",
    "commandReplayPrepareNs",
    "commandReplayRecordNs",
    "commandReplayCopyNs",
};

static napi_value make_submit_breakdown_object(
    napi_env env, const uint64_t fields[DOE_DISPATCH_FLUSH_BREAKDOWN_FIELD_COUNT]
) {
    napi_value result;
    napi_create_object(env, &result);
    for (size_t i = 0; i < DOE_DISPATCH_FLUSH_BREAKDOWN_FIELD_COUNT; i++) {
        set_u64_property(env, result, kSubmitBreakdownFieldNames[i], fields[i]);
    }
    return result;
}

static napi_value make_submit_breakdown_from_native(
    napi_env env,
    uint64_t extra_replay_ns,
    const uint64_t raw[DOE_DISPATCH_FLUSH_BREAKDOWN_FIELD_COUNT],
    bool include_deferred_wait_fields
) {
    uint64_t fields[DOE_DISPATCH_FLUSH_BREAKDOWN_FIELD_COUNT] = {0};
    fields[DOE_DISPATCH_FLUSH_BREAKDOWN_COMMAND_REPLAY] =
        extra_replay_ns + raw[DOE_DISPATCH_FLUSH_BREAKDOWN_COMMAND_REPLAY];
    fields[DOE_DISPATCH_FLUSH_BREAKDOWN_QUEUE_SUBMIT] = raw[DOE_DISPATCH_FLUSH_BREAKDOWN_QUEUE_SUBMIT];
    if (include_deferred_wait_fields) {
        fields[DOE_DISPATCH_FLUSH_BREAKDOWN_WAIT_COMPLETED] = raw[DOE_DISPATCH_FLUSH_BREAKDOWN_WAIT_COMPLETED];
        fields[DOE_DISPATCH_FLUSH_BREAKDOWN_DEFERRED_COPY] = raw[DOE_DISPATCH_FLUSH_BREAKDOWN_DEFERRED_COPY];
        fields[DOE_DISPATCH_FLUSH_BREAKDOWN_DEFERRED_RESOLVE] = raw[DOE_DISPATCH_FLUSH_BREAKDOWN_DEFERRED_RESOLVE];
    }
    for (size_t i = DOE_DISPATCH_FLUSH_BREAKDOWN_COMMAND_BUFFER_END; i < DOE_DISPATCH_FLUSH_BREAKDOWN_FIELD_COUNT; i++) {
        fields[i] = raw[i];
    }
    return make_submit_breakdown_object(env, fields);
}

static napi_value make_submit_breakdown(
    napi_env env, uint64_t command_replay_ns, uint64_t queue_submit_ns, uint64_t flush_ns
) {
    if (!submit_breakdown_enabled()) return make_submit_completion_hint(env, flush_ns, 0, 0, 0);
    uint64_t fields[DOE_DISPATCH_FLUSH_BREAKDOWN_FIELD_COUNT] = {0};
    fields[DOE_DISPATCH_FLUSH_BREAKDOWN_COMMAND_REPLAY] = command_replay_ns;
    fields[DOE_DISPATCH_FLUSH_BREAKDOWN_QUEUE_SUBMIT] = queue_submit_ns;
    fields[DOE_DISPATCH_FLUSH_BREAKDOWN_FLUSH] = flush_ns;
    return make_submit_breakdown_object(env, fields);
}

static uint64_t flush_queue_after_submit(
    WGPUQueue queue,
    uint64_t* wait_completed_ns,
    uint64_t* deferred_copy_ns,
    uint64_t* deferred_resolve_ns
) {
    if (!queue) return 0;
    const uint64_t flush_started_ns = monotonic_now_ns();
    if (pfn_doeNativeQueueFlushBreakdown) {
        uint64_t wait_ns = 0, copy_ns = 0, resolve_ns = 0;
        pfn_doeNativeQueueFlushBreakdown(queue, &wait_ns, &copy_ns, &resolve_ns);
        if (wait_completed_ns) *wait_completed_ns += wait_ns;
        if (deferred_copy_ns) *deferred_copy_ns += copy_ns;
        if (deferred_resolve_ns) *deferred_resolve_ns += resolve_ns;
        return monotonic_now_ns() - flush_started_ns;
    }
    if (pfn_doeNativeQueueFlush) {
        pfn_doeNativeQueueFlush(queue);
        const uint64_t flush_ns = monotonic_now_ns() - flush_started_ns;
        if (wait_completed_ns) *wait_completed_ns += flush_ns;
        return flush_ns;
    }
    return 0;
}

static int submit_breakdown_enabled(void) {
    static int cached = -1;
    if (cached >= 0) return cached;
    const char* value = getenv("DOE_WEBGPU_SUBMIT_BREAKDOWN");
    if (!value || value[0] == '\0' || strcmp(value, "0") == 0 ||
        strcmp(value, "false") == 0 || strcmp(value, "False") == 0 || strcmp(value, "FALSE") == 0) {
        return cached = 0;
    }
    return cached = 1;
}

#define DOE_QUEUE_SYNC_INFO_BACKEND_VULKAN 1u
#define DOE_QUEUE_SYNC_INFO_TIMELINE_SEMAPHORE 2u
#define DOE_QUEUE_SYNC_INFO_FENCE_POOL 4u
#define DOE_QUEUE_SYNC_INFO_DEFERRED_SUBMISSIONS 8u
#define DOE_QUEUE_PIPELINE_CACHE_INFO_BACKEND_VULKAN 1u
#define DOE_QUEUE_PIPELINE_CACHE_INFO_ACTIVE 2u
#define DOE_QUEUE_PIPELINE_CACHE_INFO_DISABLED 4u
#define DOE_QUEUE_PIPELINE_CACHE_INFO_SUPPORTED 8u
#define DOE_QUEUE_FAMILY_UNAVAILABLE 0xffffffffu
#define DOE_QUEUE_FAMILY_POLICY_PREFER_GRAPHICS_COMPUTE 0u
#define DOE_QUEUE_FAMILY_POLICY_PREFER_COMPUTE_ONLY 1u
#define DOE_QUEUE_FAMILY_POLICY_REQUIRE_COMPUTE_ONLY 2u
#define DOE_QUEUE_FAMILY_KIND_GRAPHICS_COMPUTE 0u
#define DOE_QUEUE_FAMILY_KIND_COMPUTE_ONLY 1u
#define DOE_DEFERRED_SYNC_POLICY_PREFER_TIMELINE_SEMAPHORE 0u
#define DOE_DEFERRED_SYNC_POLICY_REQUIRE_FENCE_POOL 1u

static void set_optional_u32_property(napi_env env, napi_value obj, const char* name, uint32_t value) {
    if (value == DOE_QUEUE_FAMILY_UNAVAILABLE) return;
    napi_value js_value;
    napi_create_uint32(env, value, &js_value);
    napi_set_named_property(env, obj, name, js_value);
}

static void set_optional_bool_code_property(napi_env env, napi_value obj, const char* name, uint32_t value) {
    if (value != DOE_QUEUE_FAMILY_UNAVAILABLE) set_bool_property(env, obj, name, value != 0);
}

static void set_optional_string_property(napi_env env, napi_value obj, const char* name, const char* value) {
    if (value) set_string_property(env, obj, name, value);
}

static const char* queue_family_policy_name(uint32_t value) {
    switch (value) {
        case DOE_QUEUE_FAMILY_POLICY_PREFER_GRAPHICS_COMPUTE: return "prefer_graphics_compute";
        case DOE_QUEUE_FAMILY_POLICY_PREFER_COMPUTE_ONLY: return "prefer_compute_only";
        case DOE_QUEUE_FAMILY_POLICY_REQUIRE_COMPUTE_ONLY: return "require_compute_only";
        default: return NULL;
    }
}

static const char* queue_family_kind_name(uint32_t value) {
    switch (value) {
        case DOE_QUEUE_FAMILY_KIND_GRAPHICS_COMPUTE: return "graphics_compute";
        case DOE_QUEUE_FAMILY_KIND_COMPUTE_ONLY: return "compute_only";
        default: return NULL;
    }
}

static const char* deferred_sync_policy_name(uint32_t value) {
    switch (value) {
        case DOE_DEFERRED_SYNC_POLICY_PREFER_TIMELINE_SEMAPHORE: return "prefer_timeline_semaphore";
        case DOE_DEFERRED_SYNC_POLICY_REQUIRE_FENCE_POOL: return "require_fence_pool";
        default: return NULL;
    }
}

napi_value doe_native_fast_path_info(napi_env env, napi_callback_info info) {
    (void)info;
    CHECK_LIB_LOADED(env);
    napi_value result;
    napi_create_object(env, &result);
#if defined(__APPLE__)
    set_bool_property(env, result, "appleFastPathCompiled", true);
#else
    set_bool_property(env, result, "appleFastPathCompiled", false);
#endif
    set_bool_property(env, result, "queueFlush", pfn_doeNativeQueueFlush != NULL);
    set_bool_property(env, result, "queueFlushBreakdown", pfn_doeNativeQueueFlushBreakdown != NULL);
    set_bool_property(env, result, "queueWriteBufferBatch", pfn_doeNativeQueueWriteBufferBatch != NULL);
    set_bool_property(env, result, "queueWriteBufferBatchDataPtrs", pfn_doeNativeQueueWriteBufferBatchDataPtrs != NULL);
    set_bool_property(env, result, "computeDispatchFlush", pfn_doeNativeComputeDispatchFlush != NULL);
    set_bool_property(env, result, "computeDispatchFlushBreakdown", pfn_doeNativeComputeDispatchFlushBreakdown != NULL);
    set_bool_property(env, result, "computeDispatchBatchFlush", pfn_doeNativeComputeDispatchBatchFlush != NULL);
    set_bool_property(env, result, "computeDispatchBatchCopyFlush", pfn_doeNativeComputeDispatchBatchCopyFlush != NULL);
    set_bool_property(env, result, "computeDispatchBatchCopyFlushBreakdown", pfn_doeNativeComputeDispatchBatchCopyFlushBreakdown != NULL);
    set_bool_property(env, result, "computePrewarmDispatchBindings", pfn_doeNativeComputePrewarmDispatchBindings != NULL);
    set_bool_property(env, result, "bufferMapReadCopyUnmap", pfn_doeBufferMapReadCopyUnmapFlat != NULL);
    return result;
}

napi_value doe_queue_sync_info(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 1);
    CHECK_LIB_LOADED(env);
    WGPUQueue queue = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_QUEUE);
    if (!queue) NAPI_THROW(env, "queueSyncInfo requires queue");
    if (!pfn_doeNativeQueueSyncInfo) {
        napi_value null_value;
        napi_get_null(env, &null_value);
        return null_value;
    }
    const uint32_t bits = pfn_doeNativeQueueSyncInfo(queue);
    napi_value result;
    napi_create_object(env, &result);
    set_bool_property(env, result, "backendVulkan", (bits & DOE_QUEUE_SYNC_INFO_BACKEND_VULKAN) != 0);
    set_bool_property(env, result, "timelineSemaphore", (bits & DOE_QUEUE_SYNC_INFO_TIMELINE_SEMAPHORE) != 0);
    set_bool_property(env, result, "fencePool", (bits & DOE_QUEUE_SYNC_INFO_FENCE_POOL) != 0);
    set_bool_property(env, result, "deferredSubmissions", (bits & DOE_QUEUE_SYNC_INFO_DEFERRED_SUBMISSIONS) != 0);
    if (pfn_doeNativeQueueFamilyPolicyCode)
        set_optional_string_property(env, result, "queueFamilyPolicy", queue_family_policy_name(pfn_doeNativeQueueFamilyPolicyCode(queue)));
    if (pfn_doeNativeQueueDeferredSubmissionSyncPolicyCode)
        set_optional_string_property(env, result, "deferredSubmissionSyncPolicy", deferred_sync_policy_name(pfn_doeNativeQueueDeferredSubmissionSyncPolicyCode(queue)));
    if (pfn_doeNativeQueueFamilyKindCode)
        set_optional_string_property(env, result, "queueFamilyKind", queue_family_kind_name(pfn_doeNativeQueueFamilyKindCode(queue)));
    if (pfn_doeNativeQueueFamilyIndex)
        set_optional_u32_property(env, result, "queueFamilyIndex", pfn_doeNativeQueueFamilyIndex(queue));
    if (pfn_doeNativeQueueFamilyQueueCount)
        set_optional_u32_property(env, result, "queueFamilyQueueCount", pfn_doeNativeQueueFamilyQueueCount(queue));
    if (pfn_doeNativeQueueFamilyTimestampValidBits)
        set_optional_u32_property(env, result, "queueFamilyTimestampValidBits", pfn_doeNativeQueueFamilyTimestampValidBits(queue));
    if (pfn_doeNativeQueueFamilySupportsGraphics)
        set_optional_bool_code_property(env, result, "queueFamilySupportsGraphics", pfn_doeNativeQueueFamilySupportsGraphics(queue));
    return result;
}

napi_value doe_queue_pipeline_cache_info(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 1);
    CHECK_LIB_LOADED(env);
    WGPUQueue queue = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_QUEUE);
    if (!queue) NAPI_THROW(env, "queuePipelineCacheInfo requires queue");
    if (!pfn_doeNativeQueuePipelineCacheInfo) {
        napi_value null_value;
        napi_get_null(env, &null_value);
        return null_value;
    }
    const uint32_t bits = pfn_doeNativeQueuePipelineCacheInfo(queue);
    if ((bits & DOE_QUEUE_PIPELINE_CACHE_INFO_BACKEND_VULKAN) == 0) {
        napi_value null_value;
        napi_get_null(env, &null_value);
        return null_value;
    }
    const bool active = (bits & DOE_QUEUE_PIPELINE_CACHE_INFO_ACTIVE) != 0;
    const bool disabled = (bits & DOE_QUEUE_PIPELINE_CACHE_INFO_DISABLED) != 0;
    const bool supported = (bits & DOE_QUEUE_PIPELINE_CACHE_INFO_SUPPORTED) != 0;
    const char* reason = !supported ? "platform-unsupported" : disabled ? "cli-flag" : active ? "default" : "non-doe-backend";
    napi_value result;
    napi_create_object(env, &result);
    set_string_property(env, result, "backend", "vulkan");
    set_string_property(env, result, "state", active ? "enabled" : "disabled");
    set_string_property(env, result, "reason", reason);
    set_u64_property(env, result, "warmupCount", pfn_doeNativeQueuePipelineCacheWarmupCount ? pfn_doeNativeQueuePipelineCacheWarmupCount(queue) : 0);
    set_u64_property(env, result, "warmupNs", pfn_doeNativeQueuePipelineCacheWarmupNs ? pfn_doeNativeQueuePipelineCacheWarmupNs(queue) : 0);
    return result;
}

napi_value doe_queue_pipeline_cache_flush(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 1);
    CHECK_LIB_LOADED(env);
    WGPUQueue queue = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_QUEUE);
    if (!queue) NAPI_THROW(env, "queuePipelineCacheFlush requires queue");
    if (pfn_doeNativeQueuePipelineCacheFlush) pfn_doeNativeQueuePipelineCacheFlush(queue);
    return NULL;
}

napi_value doe_queue_submit(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 2);
    CHECK_LIB_LOADED(env);
    WGPUQueue queue = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_QUEUE);
    if (!queue) NAPI_THROW(env, "Invalid queue");
    uint32_t cmd_count = 0;
    napi_get_array_length(env, _args[1], &cmd_count);
    const int wants_submit_breakdown = submit_breakdown_enabled();
    if (cmd_count == 0) {
        return wants_submit_breakdown ? make_submit_breakdown(env, 0, 0, 0) : NULL;
    }
    const uint64_t command_replay_started_ns = wants_submit_breakdown ? monotonic_now_ns() : 0;
    if (cmd_count == 1) {
        napi_value elem;
        napi_get_element(env, _args[1], 0, &elem);
        WGPUCommandBuffer cmd = unwrap_typed_ptr(env, elem, DOE_HANDLE_COMMAND_BUFFER);
        if (!cmd) NAPI_THROW(env, "queueSubmit requires valid command buffers");
        const uint64_t command_replay_ns = wants_submit_breakdown ? monotonic_now_ns() - command_replay_started_ns : 0;
        const uint64_t queue_submit_started_ns = wants_submit_breakdown ? monotonic_now_ns() : 0;
        pfn_wgpuQueueSubmit(queue, 1, &cmd);
        const uint64_t queue_submit_ns = wants_submit_breakdown ? monotonic_now_ns() - queue_submit_started_ns : 0;
        return wants_submit_breakdown ? make_submit_breakdown(env, command_replay_ns, queue_submit_ns, 0) : NULL;
    }
    WGPUCommandBuffer* cmds = (WGPUCommandBuffer*)calloc(cmd_count, sizeof(WGPUCommandBuffer));
    for (uint32_t i = 0; i < cmd_count; i++) {
        napi_value elem;
        napi_get_element(env, _args[1], i, &elem);
        cmds[i] = unwrap_typed_ptr(env, elem, DOE_HANDLE_COMMAND_BUFFER);
        if (!cmds[i]) { free(cmds); NAPI_THROW(env, "queueSubmit requires valid command buffers"); }
    }
    const uint64_t command_replay_ns = wants_submit_breakdown ? monotonic_now_ns() - command_replay_started_ns : 0;
    const uint64_t queue_submit_started_ns = wants_submit_breakdown ? monotonic_now_ns() : 0;
    pfn_wgpuQueueSubmit(queue, cmd_count, cmds);
    const uint64_t queue_submit_ns = wants_submit_breakdown ? monotonic_now_ns() - queue_submit_started_ns : 0;
    free(cmds);
    return wants_submit_breakdown ? make_submit_breakdown(env, command_replay_ns, queue_submit_ns, 0) : NULL;
}

napi_value doe_queue_submit_one(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 2);
    CHECK_LIB_LOADED(env);
    WGPUQueue queue = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_QUEUE);
    WGPUCommandBuffer cmd = unwrap_typed_ptr(env, _args[1], DOE_HANDLE_COMMAND_BUFFER);
    if (!queue || !cmd) NAPI_THROW(env, "queueSubmitOne requires queue and command buffer");
    const int wants_submit_breakdown = submit_breakdown_enabled();
    const uint64_t queue_submit_started_ns = wants_submit_breakdown ? monotonic_now_ns() : 0;
    pfn_wgpuQueueSubmit(queue, 1, &cmd);
    const uint64_t queue_submit_ns = wants_submit_breakdown ? monotonic_now_ns() - queue_submit_started_ns : 0;
    return wants_submit_breakdown ? make_submit_breakdown(env, 0, queue_submit_ns, 0) : NULL;
}

static bool extract_buffer_data_checked(napi_env env, napi_value val, void** out_ptr, size_t* out_len) {
    bool is_ta = false, is_ab = false, is_buf = false;
    napi_is_typedarray(env, val, &is_ta);
    if (!is_ta) napi_is_arraybuffer(env, val, &is_ab);
    if (!is_ta && !is_ab) napi_is_buffer(env, val, &is_buf);
    if (!is_ta && !is_ab && !is_buf) return false;
    extract_buffer_data(env, val, out_ptr, out_len);
    return true;
}

static inline void write_queue_buffer_single(
    WGPUQueue queue, WGPUBuffer buf, uint64_t offset, const void* data, size_t byte_length
) {
    if (pfn_doeNativeQueueWriteBuffer)
        pfn_doeNativeQueueWriteBuffer(queue, buf, offset, data, byte_length);
    else
        pfn_wgpuQueueWriteBuffer(queue, buf, offset, data, byte_length);
}

napi_value doe_queue_write_buffer(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 4);
    CHECK_LIB_LOADED(env);
    WGPUQueue queue = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_QUEUE);
    WGPUBuffer buf = unwrap_typed_ptr(env, _args[1], DOE_HANDLE_BUFFER);
    if (!queue || !buf) NAPI_THROW(env, "queueWriteBuffer requires queue and buffer");
    int64_t offset;
    napi_get_value_int64(env, _args[2], &offset);
    void* data = NULL;
    size_t byte_length = 0;
    if (!extract_buffer_data_checked(env, _args[3], &data, &byte_length)) {
        NAPI_THROW(env, "queueWriteBuffer: data must be TypedArray, ArrayBuffer, or Buffer");
    }
    write_queue_buffer_single(queue, buf, (uint64_t)offset, data, byte_length);
    return NULL;
}

typedef struct {
    bool heap_allocated;
    WGPUBuffer stack_buffers[QUEUE_WRITE_BATCH_STACK_MAX];
    uint64_t stack_offsets[QUEUE_WRITE_BATCH_STACK_MAX];
    uint32_t stack_sizes[QUEUE_WRITE_BATCH_STACK_MAX];
    const void* stack_data_ptrs[QUEUE_WRITE_BATCH_STACK_MAX];
    WGPUBuffer* buffers;
    uint64_t* offsets;
    uint32_t* sizes;
    const void** data_ptrs;
} QueueWriteBatchScratch;

static void free_queue_write_batch_scratch(QueueWriteBatchScratch* s) {
    if (!s->heap_allocated) return;
    free(s->buffers);
    free(s->offsets);
    free(s->sizes);
    free((void*)s->data_ptrs);
}

static bool init_queue_write_batch_scratch(QueueWriteBatchScratch* s, uint32_t count, bool need_data_ptrs) {
    s->heap_allocated = count > QUEUE_WRITE_BATCH_STACK_MAX;
    if (!s->heap_allocated) {
        s->buffers = s->stack_buffers;
        s->offsets = s->stack_offsets;
        s->sizes = s->stack_sizes;
        s->data_ptrs = need_data_ptrs ? s->stack_data_ptrs : NULL;
        return true;
    }
    s->buffers = (WGPUBuffer*)malloc((size_t)count * sizeof(*s->buffers));
    s->offsets = (uint64_t*)malloc((size_t)count * sizeof(*s->offsets));
    s->sizes = (uint32_t*)malloc((size_t)count * sizeof(*s->sizes));
    s->data_ptrs = need_data_ptrs ? (const void**)malloc((size_t)count * sizeof(*s->data_ptrs)) : NULL;
    if (!s->buffers || !s->offsets || !s->sizes || (need_data_ptrs && !s->data_ptrs)) {
        free_queue_write_batch_scratch(s);
        return false;
    }
    return true;
}

static void unpack_write_batch_meta(
    const void* offset_bytes, const void* size_bytes, uint32_t i, uint64_t* offset_out, uint32_t* size_out
) {
    memcpy(offset_out, ((const uint8_t*)offset_bytes) + ((size_t)i * sizeof(uint64_t)), sizeof(uint64_t));
    memcpy(size_out, ((const uint8_t*)size_bytes) + ((size_t)i * sizeof(uint32_t)), sizeof(uint32_t));
}

napi_value doe_queue_write_buffer_batch(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 5);
    CHECK_LIB_LOADED(env);
    WGPUQueue queue = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_QUEUE);
    if (!queue) NAPI_THROW(env, "queueWriteBufferBatch requires queue");

    bool is_array = false;
    napi_is_array(env, _args[1], &is_array);
    if (!is_array) NAPI_THROW(env, "queueWriteBufferBatch buffers must be an array");
    uint32_t entry_count = 0;
    napi_get_array_length(env, _args[1], &entry_count);
    if (entry_count == 0) return NULL;

    void *offset_bytes = NULL, *size_bytes = NULL, *data_bytes = NULL;
    size_t offset_byte_length = 0, size_byte_length = 0, data_byte_length = 0;
    extract_buffer_data(env, _args[2], &offset_bytes, &offset_byte_length);
    extract_buffer_data(env, _args[3], &size_bytes, &size_byte_length);
    extract_buffer_data(env, _args[4], &data_bytes, &data_byte_length);
    if (!offset_bytes || offset_byte_length < ((size_t)entry_count * sizeof(uint64_t)))
        NAPI_THROW(env, "queueWriteBufferBatch offsets must be a BigUint64Array");
    if (!size_bytes || size_byte_length < ((size_t)entry_count * sizeof(uint32_t)))
        NAPI_THROW(env, "queueWriteBufferBatch sizes must be a Uint32Array");
    if (!data_bytes && data_byte_length > 0)
        NAPI_THROW(env, "queueWriteBufferBatch data must be buffer-backed");

    size_t declared_data_byte_length = 0;
    for (uint32_t i = 0; i < entry_count; i++) {
        uint32_t byte_length = 0;
        memcpy(&byte_length, ((const uint8_t*)size_bytes) + ((size_t)i * sizeof(uint32_t)), sizeof(uint32_t));
        if (declared_data_byte_length > SIZE_MAX - (size_t)byte_length)
            NAPI_THROW(env, "queueWriteBufferBatch data length overflows size_t");
        declared_data_byte_length += (size_t)byte_length;
    }
    if (declared_data_byte_length != data_byte_length)
        NAPI_THROW(env, "queueWriteBufferBatch data length must equal declared sizes");

    QueueWriteBatchScratch batch;
    if (!init_queue_write_batch_scratch(&batch, entry_count, false))
        NAPI_THROW(env, "queueWriteBufferBatch out of memory");

    for (uint32_t i = 0; i < entry_count; i++) {
        napi_value buffer_value;
        napi_get_element(env, _args[1], i, &buffer_value);
        WGPUBuffer buffer = unwrap_typed_ptr(env, buffer_value, DOE_HANDLE_BUFFER);
        if (!buffer) {
            free_queue_write_batch_scratch(&batch);
            NAPI_THROW(env, "queueWriteBufferBatch entry requires buffer");
        }
        batch.buffers[i] = buffer;
        unpack_write_batch_meta(offset_bytes, size_bytes, i, &batch.offsets[i], &batch.sizes[i]);
    }

    const uint8_t empty_batch_data = 0;
    const uint8_t* batch_data = data_bytes ? (const uint8_t*)data_bytes : &empty_batch_data;
    if (pfn_doeNativeQueueWriteBufferBatch) {
        pfn_doeNativeQueueWriteBufferBatch(
            queue, (size_t)entry_count, batch.buffers, batch.offsets, batch.sizes, batch_data);
    } else {
        size_t data_offset = 0;
        for (uint32_t i = 0; i < entry_count; i++) {
            const size_t byte_length = (size_t)batch.sizes[i];
            write_queue_buffer_single(queue, batch.buffers[i], batch.offsets[i], batch_data + data_offset, byte_length);
            data_offset += byte_length;
        }
    }
    free_queue_write_batch_scratch(&batch);
    return NULL;
}

napi_value doe_queue_write_buffer_batch_data_ptrs(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 5);
    CHECK_LIB_LOADED(env);
    WGPUQueue queue = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_QUEUE);
    if (!queue) NAPI_THROW(env, "queueWriteBufferBatchDataPtrs requires queue");

    bool buffers_is_array = false, data_is_array = false;
    napi_is_array(env, _args[1], &buffers_is_array);
    if (!buffers_is_array) NAPI_THROW(env, "queueWriteBufferBatchDataPtrs buffers must be an array");
    napi_is_array(env, _args[4], &data_is_array);
    if (!data_is_array) NAPI_THROW(env, "queueWriteBufferBatchDataPtrs data must be an array");

    uint32_t entry_count = 0, data_count = 0;
    napi_get_array_length(env, _args[1], &entry_count);
    napi_get_array_length(env, _args[4], &data_count);
    if (data_count != entry_count)
        NAPI_THROW(env, "queueWriteBufferBatchDataPtrs data length must match buffers length");
    if (entry_count == 0) return NULL;

    void *offset_bytes = NULL, *size_bytes = NULL;
    size_t offset_byte_length = 0, size_byte_length = 0;
    extract_buffer_data(env, _args[2], &offset_bytes, &offset_byte_length);
    extract_buffer_data(env, _args[3], &size_bytes, &size_byte_length);
    if (!offset_bytes || offset_byte_length < ((size_t)entry_count * sizeof(uint64_t)))
        NAPI_THROW(env, "queueWriteBufferBatchDataPtrs offsets must be a BigUint64Array");
    if (!size_bytes || size_byte_length < ((size_t)entry_count * sizeof(uint32_t)))
        NAPI_THROW(env, "queueWriteBufferBatchDataPtrs sizes must be a Uint32Array");

    QueueWriteBatchScratch batch;
    if (!init_queue_write_batch_scratch(&batch, entry_count, true))
        NAPI_THROW(env, "queueWriteBufferBatchDataPtrs out of memory");

    const uint8_t empty_batch_data = 0;
    for (uint32_t i = 0; i < entry_count; i++) {
        napi_value buffer_value;
        napi_get_element(env, _args[1], i, &buffer_value);
        WGPUBuffer buffer = unwrap_typed_ptr(env, buffer_value, DOE_HANDLE_BUFFER);
        if (!buffer) {
            free_queue_write_batch_scratch(&batch);
            NAPI_THROW(env, "queueWriteBufferBatchDataPtrs entry requires buffer");
        }
        napi_value data_value;
        napi_get_element(env, _args[4], i, &data_value);
        void* data_ptr = NULL;
        size_t data_byte_length = 0;
        extract_buffer_data(env, data_value, &data_ptr, &data_byte_length);

        uint64_t offset = 0;
        uint32_t byte_length = 0;
        unpack_write_batch_meta(offset_bytes, size_bytes, i, &offset, &byte_length);
        if ((size_t)byte_length != data_byte_length) {
            free_queue_write_batch_scratch(&batch);
            NAPI_THROW(env, "queueWriteBufferBatchDataPtrs data length must equal declared size");
        }
        if (!data_ptr && byte_length > 0) {
            free_queue_write_batch_scratch(&batch);
            NAPI_THROW(env, "queueWriteBufferBatchDataPtrs data must be buffer-backed");
        }
        batch.buffers[i] = buffer;
        batch.offsets[i] = offset;
        batch.sizes[i] = byte_length;
        batch.data_ptrs[i] = data_ptr ? data_ptr : &empty_batch_data;
    }

    if (pfn_doeNativeQueueWriteBufferBatchDataPtrs) {
        pfn_doeNativeQueueWriteBufferBatchDataPtrs(
            queue, (size_t)entry_count, batch.buffers, batch.offsets, batch.sizes, batch.data_ptrs);
    } else {
        for (uint32_t i = 0; i < entry_count; i++) {
            write_queue_buffer_single(
                queue, batch.buffers[i], batch.offsets[i], batch.data_ptrs[i], (size_t)batch.sizes[i]);
        }
    }
    free_queue_write_batch_scratch(&batch);
    return NULL;
}

napi_value doe_queue_flush(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 2);
    CHECK_LIB_LOADED(env);
    WGPUInstance inst = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_INSTANCE);
    WGPUQueue queue = unwrap_typed_ptr(env, _args[1], DOE_HANDLE_QUEUE);
    if (!queue) NAPI_THROW(env, "queueFlush requires queue");
    if (pfn_doeNativeQueueFlushBreakdown) {
        uint64_t wait_completed_ns = 0, deferred_copy_ns = 0, deferred_resolve_ns = 0;
        pfn_doeNativeQueueFlushBreakdown(queue, &wait_completed_ns, &deferred_copy_ns, &deferred_resolve_ns);
        napi_value result;
        napi_create_object(env, &result);
        set_u64_property(env, result, "waitCompletedNs", wait_completed_ns);
        set_u64_property(env, result, "deferredCopyNs", deferred_copy_ns);
        set_u64_property(env, result, "deferredResolveNs", deferred_resolve_ns);
        return result;
    }
    if (pfn_doeNativeQueueFlush) { pfn_doeNativeQueueFlush(queue); return NULL; }
    if (!inst) {
        napi_throw_error(env, "DOE_QUEUE_UNAVAILABLE", "queueFlush requires instance when doeNativeQueueFlush is unavailable");
        return NULL;
    }
    QueueWorkDoneResult result = {0};
    if (!wait_queue_work_done_wait_any(
            env, inst, queue, WGPU_CALLBACK_MODE_WAIT_ANY_ONLY, &result, NULL,
            "queueFlush: queue work-done future unavailable",
            "queueFlush: queue wait timed out",
            "queueFlush: wgpuInstanceWaitAny failed",
            "queueFlush: unsupported wait status")) {
        return NULL;
    }
    if (result.status != WGPU_QUEUE_WORK_DONE_STATUS_SUCCESS)
        return throw_status_error(env, "DOE_QUEUE_FLUSH_ERROR", "queueFlush: queue work did not complete", result.status, result.message);
    return NULL;
}

typedef struct {
    bool heap_allocated;
    void* stack_pipelines[BATCH_STACK_DISPATCHES];
    void* stack_bind_groups[BATCH_STACK_DISPATCHES * BATCH_MAX_BIND_GROUPS];
    uint32_t stack_bg_counts[BATCH_STACK_DISPATCHES];
    uint32_t stack_dispatch_dims[BATCH_STACK_DISPATCHES * 3];
    void** pipelines;
    void** bind_groups;
    uint32_t* bg_counts;
    uint32_t* dispatch_dims;
} DispatchBatchScratch;

static void free_dispatch_batch_scratch(DispatchBatchScratch* s) {
    if (!s->heap_allocated) return;
    free(s->pipelines);
    free(s->bind_groups);
    free(s->bg_counts);
    free(s->dispatch_dims);
}

static bool init_dispatch_batch_scratch(DispatchBatchScratch* s, size_t count, bool need_dims) {
    const size_t bg_slots = count * BATCH_MAX_BIND_GROUPS;
    s->heap_allocated = count > BATCH_STACK_DISPATCHES;
    if (!s->heap_allocated) {
        s->pipelines = s->stack_pipelines;
        s->bind_groups = s->stack_bind_groups;
        s->bg_counts = s->stack_bg_counts;
        s->dispatch_dims = need_dims ? s->stack_dispatch_dims : NULL;
        memset(s->pipelines, 0, count * sizeof(void*));
        memset(s->bind_groups, 0, bg_slots * sizeof(void*));
        memset(s->bg_counts, 0, count * sizeof(uint32_t));
        if (need_dims) memset(s->dispatch_dims, 0, count * 3 * sizeof(uint32_t));
        return true;
    }
    s->pipelines = (void**)calloc(count, sizeof(void*));
    s->bind_groups = (void**)calloc(bg_slots, sizeof(void*));
    s->bg_counts = (uint32_t*)calloc(count, sizeof(uint32_t));
    s->dispatch_dims = need_dims ? (uint32_t*)calloc(count * 3, sizeof(uint32_t)) : NULL;
    if (!s->pipelines || !s->bind_groups || !s->bg_counts || (need_dims && !s->dispatch_dims)) {
        free_dispatch_batch_scratch(s);
        return false;
    }
    return true;
}

static bool unpack_dispatch_command_into_scratch(
    napi_env env, napi_value cmd, size_t index, DispatchBatchScratch* s
) {
    s->pipelines[index] = get_command_ptr_prop(env, cmd, "p", DOE_HANDLE_COMPUTE_PIPELINE);
    if (!s->pipelines[index]) return false;
    void* bg_ptrs[BATCH_MAX_BIND_GROUPS] = {NULL};
    const uint32_t bg_count = read_command_bind_groups(env, cmd, bg_ptrs, BATCH_MAX_BIND_GROUPS);
    s->bg_counts[index] = bg_count;
    for (uint32_t j = 0; j < bg_count; j++) {
        s->bind_groups[(index * BATCH_MAX_BIND_GROUPS) + j] = bg_ptrs[j];
    }
    if (s->dispatch_dims) {
        s->dispatch_dims[(index * 3)] = get_uint32_prop(env, cmd, "x");
        s->dispatch_dims[(index * 3) + 1] = get_uint32_prop(env, cmd, "y");
        s->dispatch_dims[(index * 3) + 2] = get_uint32_prop(env, cmd, "z");
    }
    return true;
}

napi_value doe_prewarm_prepared_dispatches(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 2);
    CHECK_LIB_LOADED(env);
    WGPUQueue queue = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_QUEUE);
    napi_value commands = _args[1];
    if (!queue) NAPI_THROW(env, "prewarmPreparedDispatches requires queue");
    if (!pfn_doeNativeComputePrewarmDispatchBindings) {
        napi_value zero;
        napi_create_uint32(env, 0, &zero);
        return zero;
    }
    bool is_array = false;
    napi_is_array(env, commands, &is_array);
    if (!is_array) NAPI_THROW(env, "prewarmPreparedDispatches requires a dispatch command array");
    uint32_t cmd_count = 0;
    napi_get_array_length(env, commands, &cmd_count);
    if (cmd_count == 0) {
        napi_value zero;
        napi_create_uint32(env, 0, &zero);
        return zero;
    }

    DispatchBatchScratch batch;
    if (!init_dispatch_batch_scratch(&batch, cmd_count, false))
        NAPI_THROW(env, "prewarmPreparedDispatches: out of memory while packing dispatch bindings");

    for (uint32_t i = 0; i < cmd_count; i++) {
        napi_value cmd;
        napi_get_element(env, commands, i, &cmd);
        if (get_command_type(env, cmd) != 0) continue;
        if (!unpack_dispatch_command_into_scratch(env, cmd, i, &batch)) { free_dispatch_batch_scratch(&batch); NAPI_THROW(env, "prewarmPreparedDispatches requires a valid compute pipeline"); }
    }

    const uint32_t prepared = pfn_doeNativeComputePrewarmDispatchBindings(
        queue, cmd_count, batch.pipelines, batch.bind_groups, batch.bg_counts);
    free_dispatch_batch_scratch(&batch);
    napi_value result;
    napi_create_uint32(env, prepared, &result);
    return result;
}

/* submitBatched(device, queue, commandsArray)
 * Fast path: a single dispatch or a dispatch batch ending in a copy.
 * Dispatch-only batches remain on the recorded command-buffer path until the
 * direct Vulkan batch replay has exact multi-dispatch parity. */
napi_value doe_queue_submit_batched(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 3);
    CHECK_LIB_LOADED(env);
    WGPUDevice device = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_DEVICE);
    WGPUQueue queue = unwrap_typed_ptr(env, _args[1], DOE_HANDLE_QUEUE);
    napi_value commands = _args[2];
    if (!device || !queue) NAPI_THROW(env, "submitBatched requires device and queue");
    uint32_t cmd_count = 0;
    napi_get_array_length(env, commands, &cmd_count);
    if (cmd_count == 0) return NULL;
    const int wants_submit_breakdown = submit_breakdown_enabled();

#if defined(__APPLE__)
    if (pfn_doeNativeComputeDispatchFlush && (cmd_count == 1 || cmd_count == 2)) {
        napi_value cmd0, cmd1 = NULL;
        napi_get_element(env, commands, 0, &cmd0);
        uint32_t t0 = get_command_type(env, cmd0);
        uint32_t t1 = UINT32_MAX;
        if (cmd_count == 2) { napi_get_element(env, commands, 1, &cmd1); t1 = get_command_type(env, cmd1); }
        if (t0 == 0 && (cmd_count == 1 || t1 == 1)) {
            void* pipeline = get_command_ptr_prop(env, cmd0, "p", DOE_HANDLE_COMPUTE_PIPELINE);
            if (!pipeline) NAPI_THROW(env, "submitBatched requires a valid compute pipeline");
            void* bg_ptrs[BATCH_MAX_BIND_GROUPS] = {NULL};
            uint32_t bg_count = read_command_bind_groups(env, cmd0, bg_ptrs, BATCH_MAX_BIND_GROUPS);
            uint32_t dx = get_uint32_prop(env, cmd0, "x");
            uint32_t dy = get_uint32_prop(env, cmd0, "y");
            uint32_t dz = get_uint32_prop(env, cmd0, "z");
            void *copy_src = NULL, *copy_dst = NULL;
            uint64_t copy_src_off = 0, copy_dst_off = 0, copy_size = 0;
            if (cmd_count == 2) {
                copy_src = get_command_ptr_prop(env, cmd1, "s", DOE_HANDLE_BUFFER);
                copy_dst = get_command_ptr_prop(env, cmd1, "d", DOE_HANDLE_BUFFER);
                if (!copy_src || !copy_dst) NAPI_THROW(env, "submitBatched copy requires valid source and destination buffers");
                copy_src_off = (uint64_t)get_int64_prop(env, cmd1, "so");
                copy_dst_off = (uint64_t)get_int64_prop(env, cmd1, "do");
                copy_size = (uint64_t)get_int64_prop(env, cmd1, "sz");
            }
            if (wants_submit_breakdown && pfn_doeNativeComputeDispatchFlushBreakdown) {
                uint64_t breakdown[DOE_DISPATCH_FLUSH_BREAKDOWN_FIELD_COUNT] = {0};
                pfn_doeNativeComputeDispatchFlushBreakdown(queue, pipeline, (void**)bg_ptrs, bg_count,
                    dx, dy, dz, copy_src, copy_src_off, copy_dst, copy_dst_off, copy_size, breakdown);
                return make_submit_breakdown_from_native(env, 0, breakdown, false);
            }
            const uint64_t queue_submit_started_ns = wants_submit_breakdown ? monotonic_now_ns() : 0;
            pfn_doeNativeComputeDispatchFlush(queue, pipeline, (void**)bg_ptrs, bg_count,
                dx, dy, dz, copy_src, copy_src_off, copy_dst, copy_dst_off, copy_size);
            if (wants_submit_breakdown) {
                return make_submit_breakdown(env, 0, monotonic_now_ns() - queue_submit_started_ns, 0);
            }
            return NULL;
        }
    }
#endif

    if (pfn_doeNativeComputeDispatchBatchCopyFlush && cmd_count >= 2) {
        napi_value copy_cmd;
        napi_get_element(env, commands, cmd_count - 1, &copy_cmd);
        if (get_command_type(env, copy_cmd) == 1) {
            const size_t dispatch_count = (size_t)(cmd_count - 1);
            DispatchBatchScratch batch;
            if (!init_dispatch_batch_scratch(&batch, dispatch_count, true))
                NAPI_THROW(env, "submitBatched: out of memory while packing dispatch-copy batch");
            bool dispatch_then_copy = true;
            const uint64_t command_replay_started_ns = wants_submit_breakdown ? monotonic_now_ns() : 0;
            for (uint32_t i = 0; i < dispatch_count; i++) {
                napi_value cmd;
                napi_get_element(env, commands, i, &cmd);
                if (get_command_type(env, cmd) != 0) { dispatch_then_copy = false; break; }
                if (!unpack_dispatch_command_into_scratch(env, cmd, i, &batch)) { free_dispatch_batch_scratch(&batch); NAPI_THROW(env, "submitBatched requires a valid compute pipeline"); }
            }
            if (!dispatch_then_copy) {
                free_dispatch_batch_scratch(&batch);
            } else {
                void* copy_src = get_command_ptr_prop(env, copy_cmd, "s", DOE_HANDLE_BUFFER);
                void* copy_dst = get_command_ptr_prop(env, copy_cmd, "d", DOE_HANDLE_BUFFER);
                if (!copy_src || !copy_dst) { free_dispatch_batch_scratch(&batch); NAPI_THROW(env, "submitBatched copy requires valid source and destination buffers"); }
                const uint64_t copy_src_off = (uint64_t)get_int64_prop(env, copy_cmd, "so");
                const uint64_t copy_dst_off = (uint64_t)get_int64_prop(env, copy_cmd, "do");
                const uint64_t copy_size = (uint64_t)get_int64_prop(env, copy_cmd, "sz");
                const uint64_t command_replay_ns = wants_submit_breakdown ? monotonic_now_ns() - command_replay_started_ns : 0;
                const uint64_t queue_submit_started_ns = wants_submit_breakdown ? monotonic_now_ns() : 0;
                uint64_t breakdown[DOE_DISPATCH_FLUSH_BREAKDOWN_FIELD_COUNT] = {0};
                if (wants_submit_breakdown && pfn_doeNativeComputeDispatchBatchCopyFlushBreakdown) {
                    pfn_doeNativeComputeDispatchBatchCopyFlushBreakdown(queue, dispatch_count,
                        batch.pipelines, batch.bind_groups, batch.bg_counts, batch.dispatch_dims,
                        copy_src, copy_src_off, copy_dst, copy_dst_off, copy_size, breakdown);
                } else {
                    pfn_doeNativeComputeDispatchBatchCopyFlush(queue, dispatch_count,
                        batch.pipelines, batch.bind_groups, batch.bg_counts, batch.dispatch_dims,
                        copy_src, copy_src_off, copy_dst, copy_dst_off, copy_size);
                }
                const uint64_t queue_submit_ns = wants_submit_breakdown ? monotonic_now_ns() - queue_submit_started_ns : 0;
                free_dispatch_batch_scratch(&batch);
                if (wants_submit_breakdown && pfn_doeNativeComputeDispatchBatchCopyFlushBreakdown) {
                    return make_submit_breakdown_from_native(env, command_replay_ns, breakdown, false);
                }
                return wants_submit_breakdown ? make_submit_breakdown(env, command_replay_ns, queue_submit_ns, 0) : NULL;
            }
        }
    }

    if (pfn_doeNativeComputeDispatchBatchFlush && cmd_count == 1) {
        napi_value cmd0;
        napi_get_element(env, commands, 0, &cmd0);
        if (get_command_type(env, cmd0) == 0) {
            DispatchBatchScratch batch;
            if (!init_dispatch_batch_scratch(&batch, 1, true))
                NAPI_THROW(env, "submitBatched: out of memory while packing dispatch batch");
            const uint64_t command_replay_started_ns = wants_submit_breakdown ? monotonic_now_ns() : 0;
            if (!unpack_dispatch_command_into_scratch(env, cmd0, 0, &batch)) { free_dispatch_batch_scratch(&batch); NAPI_THROW(env, "submitBatched requires a valid compute pipeline"); }
            const uint64_t command_replay_ns = wants_submit_breakdown ? monotonic_now_ns() - command_replay_started_ns : 0;
            const uint64_t queue_submit_started_ns = wants_submit_breakdown ? monotonic_now_ns() : 0;
            uint64_t breakdown[DOE_DISPATCH_FLUSH_BREAKDOWN_FIELD_COUNT] = {0};
            if (wants_submit_breakdown && pfn_doeNativeComputeDispatchBatchCopyFlushBreakdown) {
                pfn_doeNativeComputeDispatchBatchCopyFlushBreakdown(queue, 1,
                    batch.pipelines, batch.bind_groups, batch.bg_counts, batch.dispatch_dims,
                    NULL, 0, NULL, 0, 0, breakdown);
            } else {
                pfn_doeNativeComputeDispatchBatchFlush(queue, 1,
                    batch.pipelines, batch.bind_groups, batch.bg_counts, batch.dispatch_dims);
            }
            const uint64_t queue_submit_ns = wants_submit_breakdown ? monotonic_now_ns() - queue_submit_started_ns : 0;
            free_dispatch_batch_scratch(&batch);
            if (wants_submit_breakdown && pfn_doeNativeComputeDispatchBatchCopyFlushBreakdown) {
                return make_submit_breakdown_from_native(env, command_replay_ns, breakdown, true);
            }
            return wants_submit_breakdown ? make_submit_breakdown(env, command_replay_ns, queue_submit_ns, 0) : NULL;
        }
    }

    int flush_after_submit = 0;
    if (cmd_count == 2) {
        napi_value cmd0, cmd1;
        napi_get_element(env, commands, 0, &cmd0);
        napi_get_element(env, commands, 1, &cmd1);
        if (get_command_type(env, cmd0) == 0 && get_command_type(env, cmd1) == 1) flush_after_submit = 1;
    }
    const uint64_t command_replay_started_ns = wants_submit_breakdown ? monotonic_now_ns() : 0;
    WGPUCommandEncoder encoder = pfn_wgpuDeviceCreateCommandEncoder(device, NULL);
    if (!encoder) NAPI_THROW(env, "submitBatched: createCommandEncoder failed");
    WGPUComputePassEncoder pass = NULL;
    void* current_pipeline = NULL;
    void* current_bind_groups[BATCH_MAX_BIND_GROUPS] = {NULL};
    for (uint32_t i = 0; i < cmd_count; i++) {
        napi_value cmd;
        napi_get_element(env, commands, i, &cmd);
        uint32_t type = get_command_type(env, cmd);
        if (type == 0) {
            if (!pass) {
                pass = pfn_wgpuCommandEncoderBeginComputePass(encoder, NULL);
                if (!pass) {
                    pfn_wgpuCommandEncoderRelease(encoder);
                    NAPI_THROW(env, "submitBatched: beginComputePass failed");
                }
                current_pipeline = NULL;
                memset(current_bind_groups, 0, sizeof(current_bind_groups));
            }
            void* pipeline = get_command_ptr_prop(env, cmd, "p", DOE_HANDLE_COMPUTE_PIPELINE);
            if (!pipeline) {
                if (pass) { pfn_wgpuComputePassEncoderEnd(pass); pfn_wgpuComputePassEncoderRelease(pass); }
                pfn_wgpuCommandEncoderRelease(encoder);
                NAPI_THROW(env, "submitBatched requires a valid compute pipeline");
            }
            if (pipeline != current_pipeline) {
                pfn_wgpuComputePassEncoderSetPipeline(pass, pipeline);
                current_pipeline = pipeline;
                memset(current_bind_groups, 0, sizeof(current_bind_groups));
            }
            void* bind_groups[BATCH_MAX_BIND_GROUPS] = {NULL};
            uint32_t bg_count = read_command_bind_groups(env, cmd, bind_groups, BATCH_MAX_BIND_GROUPS);
            for (uint32_t j = 0; j < bg_count; j++) {
                void* bg = bind_groups[j];
                if (bg && bg != current_bind_groups[j]) {
                    pfn_wgpuComputePassEncoderSetBindGroup(pass, j, bg, 0, NULL);
                    current_bind_groups[j] = bg;
                }
            }
            pfn_wgpuComputePassEncoderDispatchWorkgroups(
                pass, get_uint32_prop(env, cmd, "x"), get_uint32_prop(env, cmd, "y"), get_uint32_prop(env, cmd, "z"));
        } else if (type == 1) {
            if (pass) {
                pfn_wgpuComputePassEncoderEnd(pass);
                pfn_wgpuComputePassEncoderRelease(pass);
                pass = NULL;
                current_pipeline = NULL;
                memset(current_bind_groups, 0, sizeof(current_bind_groups));
            }
            void* copy_src = get_command_ptr_prop(env, cmd, "s", DOE_HANDLE_BUFFER);
            void* copy_dst = get_command_ptr_prop(env, cmd, "d", DOE_HANDLE_BUFFER);
            if (!copy_src || !copy_dst) { pfn_wgpuCommandEncoderRelease(encoder); NAPI_THROW(env, "submitBatched copy requires valid source and destination buffers"); }
            pfn_wgpuCommandEncoderCopyBufferToBuffer(
                encoder, copy_src, (uint64_t)get_int64_prop(env, cmd, "so"),
                copy_dst, (uint64_t)get_int64_prop(env, cmd, "do"), (uint64_t)get_int64_prop(env, cmd, "sz"));
        }
    }
    if (pass) {
        pfn_wgpuComputePassEncoderEnd(pass);
        pfn_wgpuComputePassEncoderRelease(pass);
    }
    WGPUCommandBuffer cmd_buf = pfn_wgpuCommandEncoderFinish(encoder, NULL);
    const uint64_t command_replay_ns = wants_submit_breakdown ? monotonic_now_ns() - command_replay_started_ns : 0;
    const uint64_t queue_submit_started_ns = wants_submit_breakdown ? monotonic_now_ns() : 0;
    pfn_wgpuQueueSubmit(queue, 1, &cmd_buf);
    const uint64_t queue_submit_ns = wants_submit_breakdown ? monotonic_now_ns() - queue_submit_started_ns : 0;
    uint64_t flush_ns = 0, wait_completed_ns = 0, deferred_copy_ns = 0, deferred_resolve_ns = 0;
    if (flush_after_submit) {
        flush_ns = flush_queue_after_submit(queue, &wait_completed_ns, &deferred_copy_ns, &deferred_resolve_ns);
    }
    pfn_wgpuCommandBufferRelease(cmd_buf);
    pfn_wgpuCommandEncoderRelease(encoder);
    if (!wants_submit_breakdown) {
        return make_submit_completion_hint(env, flush_ns, wait_completed_ns, deferred_copy_ns, deferred_resolve_ns);
    }
    uint64_t fields[DOE_DISPATCH_FLUSH_BREAKDOWN_FIELD_COUNT] = {0};
    fields[DOE_DISPATCH_FLUSH_BREAKDOWN_COMMAND_REPLAY] = command_replay_ns;
    fields[DOE_DISPATCH_FLUSH_BREAKDOWN_QUEUE_SUBMIT] = queue_submit_ns;
    fields[DOE_DISPATCH_FLUSH_BREAKDOWN_FLUSH] = flush_ns;
    fields[DOE_DISPATCH_FLUSH_BREAKDOWN_WAIT_COMPLETED] = wait_completed_ns;
    fields[DOE_DISPATCH_FLUSH_BREAKDOWN_DEFERRED_COPY] = deferred_copy_ns;
    fields[DOE_DISPATCH_FLUSH_BREAKDOWN_DEFERRED_RESOLVE] = deferred_resolve_ns;
    return make_submit_breakdown_object(env, fields);
}

napi_value doe_queue_submit_compute_dispatch_copy(napi_env env, napi_callback_info info) {
    size_t argc = 12;
    napi_value args[12];
    if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || argc != 12)
        NAPI_THROW(env, "submitComputeDispatchCopy requires 12 arguments");
    CHECK_LIB_LOADED(env);
    WGPUDevice device = unwrap_typed_ptr(env, args[0], DOE_HANDLE_DEVICE);
    WGPUQueue queue = unwrap_typed_ptr(env, args[1], DOE_HANDLE_QUEUE);
    void* pipeline = unwrap_typed_ptr(env, args[2], DOE_HANDLE_COMPUTE_PIPELINE);
    uint32_t dx = 0, dy = 0, dz = 0;
    int64_t copy_src_off_i = 0, copy_dst_off_i = 0, copy_size_i = 0;
    napi_get_value_uint32(env, args[4], &dx);
    napi_get_value_uint32(env, args[5], &dy);
    napi_get_value_uint32(env, args[6], &dz);
    void* copy_src = unwrap_typed_ptr(env, args[7], DOE_HANDLE_BUFFER);
    napi_get_value_int64(env, args[8], &copy_src_off_i);
    void* copy_dst = unwrap_typed_ptr(env, args[9], DOE_HANDLE_BUFFER);
    napi_get_value_int64(env, args[10], &copy_dst_off_i);
    napi_get_value_int64(env, args[11], &copy_size_i);
    if (!device || !queue || !pipeline) NAPI_THROW(env, "submitComputeDispatchCopy requires device, queue, and pipeline");
    void* bg_ptrs[BATCH_MAX_BIND_GROUPS] = {NULL};
    uint32_t bg_count = read_bind_group_value(env, args[3], bg_ptrs, BATCH_MAX_BIND_GROUPS);
#if defined(__APPLE__)
    if (pfn_doeNativeComputeDispatchFlush) {
        pfn_doeNativeComputeDispatchFlush(queue, pipeline, (void**)bg_ptrs, bg_count, dx, dy, dz,
            copy_src, (uint64_t)copy_src_off_i, copy_dst, (uint64_t)copy_dst_off_i, (uint64_t)copy_size_i);
        return NULL;
    }
#endif
    WGPUCommandBuffer cmd_buf = record_single_dispatch_copy_command_buffer(
        env,
        "submitComputeDispatchCopy: createCommandEncoder failed",
        "submitComputeDispatchCopy: beginComputePass failed",
        "submitComputeDispatchCopy: finish failed",
        device, pipeline, bg_ptrs, bg_count, dx, dy, dz,
        copy_src, (uint64_t)copy_src_off_i, copy_dst, (uint64_t)copy_dst_off_i, (uint64_t)copy_size_i);
    if (!cmd_buf) return NULL;
    pfn_wgpuQueueSubmit(queue, 1, &cmd_buf);
    pfn_wgpuCommandBufferRelease(cmd_buf);
    return NULL;
}

napi_value doe_compute_dispatch_flush_and_map_sync(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 6);
    CHECK_LIB_LOADED(env);
    WGPUInstance inst = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_INSTANCE);
    WGPUQueue queue = unwrap_typed_ptr(env, _args[1], DOE_HANDLE_QUEUE);
    WGPUBuffer buf = unwrap_typed_ptr(env, _args[2], DOE_HANDLE_BUFFER);
    uint32_t mode;
    napi_get_value_uint32(env, _args[3], &mode);
    int64_t offset_i, size_i;
    napi_get_value_int64(env, _args[4], &offset_i);
    napi_get_value_int64(env, _args[5], &size_i);
    if (!queue || !buf) NAPI_THROW(env, "flushAndMapSync requires queue and buffer");
    const bool flushed = pfn_doeNativeQueueFlush != NULL;
    if (flushed) pfn_doeNativeQueueFlush(queue);
    if (!map_buffer_sync(env, inst, buf, (uint64_t)mode, (size_t)offset_i, (size_t)size_i)) return NULL;
    napi_value ok;
    napi_get_boolean(env, flushed, &ok);
    return ok;
}

napi_value doe_queue_release(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 1);
    if (!g_lib) return NULL;
    void* p = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_QUEUE);
    if (p && pfn_wgpuQueueRelease) pfn_wgpuQueueRelease(p);
    return NULL;
}
