/* SPDX-License-Identifier: MIT */
#include "doe_napi_internal.h"

#define ENCODER_LABEL_BYTES 256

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

/* A string that fits the buffer (a longer one is cut), or no label. */
static WGPUStringView read_encoder_label(napi_env env, napi_value value, char label[ENCODER_LABEL_BYTES]) {
    napi_valuetype type = napi_undefined;
    size_t length = 0;
    if (napi_typeof(env, value, &type) != napi_ok || type != napi_string ||
        napi_get_value_string_utf8(env, value, label, ENCODER_LABEL_BYTES, &length) != napi_ok) {
        return (WGPUStringView){ .data = NULL, .length = 0 };
    }
    return (WGPUStringView){ .data = label, .length = length };
}

napi_value doe_create_command_encoder(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 2);
    CHECK_LIB_LOADED(env);
    WGPUDevice device = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_DEVICE);
    if (!device) NAPI_THROW(env, "Invalid device");

    char label[ENCODER_LABEL_BYTES];
    WGPUCommandEncoderDescriptor desc = { .nextInChain = NULL, .label = read_encoder_label(env, _args[1], label) };
    WGPUCommandEncoder enc = pfn_wgpuDeviceCreateCommandEncoder(device, &desc);
    if (!enc) NAPI_THROW(env, "createCommandEncoder failed");
    return wrap_typed_ptr(env, enc, DOE_HANDLE_COMMAND_ENCODER);
}

napi_value doe_command_encoder_release(napi_env env, napi_callback_info info) {
    return release_handle_argument(env, info, DOE_HANDLE_COMMAND_ENCODER);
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
    return release_handle_argument(env, info, DOE_HANDLE_COMPUTE_PASS);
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

/* What a command recorded in one call is: the first of its four numbers. The
 * package writes these (index.js, packLazyCommands); keep both in step. */
enum {
    RECORDED_NUMBERS = 4,
    RECORDED_COPY = 1u << 0,     /* source offset, target offset, size; objects: source, target */
    RECORDED_NEW_PASS = 1u << 1, /* a dispatch: workgroups x, y, z; the rest applies to dispatches */
    RECORDED_PIPELINE = 1u << 2, /* objects: the pipeline */
    RECORDED_GROUPS_SHIFT = 3,   /* one bit per slot; objects: its bind group */
};

typedef struct recorded_objects {
    napi_value array;
    uint32_t next, count;
} recorded_objects;

static void* next_recorded_object(napi_env env, recorded_objects* objects, uint32_t kind) {
    napi_value value;
    if (objects->next >= objects->count ||
        napi_get_element(env, objects->array, objects->next++, &value) != napi_ok) return NULL;
    return unwrap_typed_ptr(env, value, kind);
}

static void end_recorded_pass(WGPUComputePassEncoder* pass) {
    if (!*pass) return;
    pfn_wgpuComputePassEncoderEnd(*pass);
    pfn_wgpuComputePassEncoderRelease(*pass);
    *pass = NULL;
}

/* Records one command. False when its objects are not what its numbers say. */
static bool record_command(
    napi_env env, WGPUCommandEncoder encoder, WGPUComputePassEncoder* pass, recorded_objects* objects, const double* numbers
) {
    const uint32_t what = (uint32_t)numbers[0];
    if (what & RECORDED_COPY) {
        end_recorded_pass(pass);
        WGPUBuffer source = next_recorded_object(env, objects, DOE_HANDLE_BUFFER);
        WGPUBuffer target = next_recorded_object(env, objects, DOE_HANDLE_BUFFER);
        if (!source || !target) return false;
        pfn_wgpuCommandEncoderCopyBufferToBuffer(encoder, source, (uint64_t)numbers[1],
            target, (uint64_t)numbers[2], (uint64_t)numbers[3]);
        return true;
    }
    if (what & RECORDED_NEW_PASS) {
        end_recorded_pass(pass);
        *pass = pfn_wgpuCommandEncoderBeginComputePass(encoder, NULL);
    }
    if (!*pass) return false;
    if (what & RECORDED_PIPELINE) {
        WGPUComputePipeline pipeline = next_recorded_object(env, objects, DOE_HANDLE_COMPUTE_PIPELINE);
        if (!pipeline) return false;
        pfn_wgpuComputePassEncoderSetPipeline(*pass, pipeline);
    }
    for (uint32_t slots = what >> RECORDED_GROUPS_SHIFT, slot = 0; slots; slots >>= 1, slot++) {
        if (!(slots & 1u)) continue;
        WGPUBindGroup group = next_recorded_object(env, objects, DOE_HANDLE_BIND_GROUP);
        if (!group) return false;
        pfn_wgpuComputePassEncoderSetBindGroup(*pass, slot, group, 0, NULL);
    }
    pfn_wgpuComputePassEncoderDispatchWorkgroups(*pass, (uint32_t)numbers[1], (uint32_t)numbers[2], (uint32_t)numbers[3]);
    return true;
}

/* (device, label, objects, numbers, count): a finished command buffer with these
 * commands. Each has RECORDED_NUMBERS numbers, and its objects follow those of
 * the command before. A call for every command of a small encoder cost more than
 * recording it. */
napi_value doe_create_recorded_command_buffer(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 5);
    CHECK_LIB_LOADED(env);
    WGPUDevice device = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_DEVICE);
    if (!device) NAPI_THROW(env, "createRecordedCommandBuffer requires a device");
    recorded_objects objects = { .array = _args[2] };
    napi_typedarray_type type = napi_int8_array;
    size_t length = 0;
    void* data = NULL;
    uint32_t count = 0;
    if (napi_get_array_length(env, _args[2], &objects.count) != napi_ok ||
        napi_get_typedarray_info(env, _args[3], &type, &length, &data, NULL, NULL) != napi_ok ||
        type != napi_float64_array || napi_get_value_uint32(env, _args[4], &count) != napi_ok ||
        count > length / RECORDED_NUMBERS) {
        NAPI_THROW(env, "createRecordedCommandBuffer requires objects and four numbers per command");
    }
    char label[ENCODER_LABEL_BYTES];
    const WGPUCommandEncoderDescriptor desc = { .nextInChain = NULL, .label = read_encoder_label(env, _args[1], label) };
    WGPUCommandEncoder encoder = pfn_wgpuDeviceCreateCommandEncoder(device, &desc);
    if (!encoder) NAPI_THROW(env, "createRecordedCommandBuffer: createCommandEncoder failed");
    WGPUComputePassEncoder pass = NULL;
    bool recorded = true;
    for (uint32_t i = 0; i < count && recorded; i++)
        recorded = record_command(env, encoder, &pass, &objects, (const double*)data + (size_t)i * RECORDED_NUMBERS);
    end_recorded_pass(&pass);
    WGPUCommandBuffer commands = recorded ? pfn_wgpuCommandEncoderFinish(encoder, NULL) : NULL;
    pfn_wgpuCommandEncoderRelease(encoder);
    if (!commands) {
        NAPI_THROW(env, recorded ? "createRecordedCommandBuffer: finish failed"
                                 : "createRecordedCommandBuffer: a command is not what its numbers say");
    }
    return wrap_typed_ptr(env, commands, DOE_HANDLE_COMMAND_BUFFER);
}

napi_value doe_command_buffer_release(napi_env env, napi_callback_info info) {
    return release_handle_argument(env, info, DOE_HANDLE_COMMAND_BUFFER);
}
