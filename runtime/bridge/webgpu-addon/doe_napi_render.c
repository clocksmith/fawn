/* SPDX-License-Identifier: MIT */
/*
 * doe_napi_render.c — Render pass, debug markers, and render bundle N-API
 * bindings. Render pipelines are in doe_napi_render_pipeline.c.
 */
#include "doe_napi_internal.h"

static uint32_t load_op_from_value(napi_env env, napi_value val) {
    napi_valuetype vt = napi_undefined; napi_typeof(env, val, &vt);
    if (vt == napi_number) { uint32_t out = 0; napi_get_value_uint32(env, val, &out); return out; }
    char buf[16] = {0}; size_t len = 0;
    napi_get_value_string_utf8(env, val, buf, sizeof(buf), &len);
    if (strcmp(buf, "load") == 0)  return 0x00000001;
    if (strcmp(buf, "clear") == 0) return 0x00000002;
    napi_throw_type_error(env, "DOE_ERROR", "Unsupported loadOp"); return 0;
}

/* Optional depth/stencil ops: absent or undefined is WGPU*Op_Undefined (0), which
 * WebGPU requires for an aspect the format lacks or that is read-only. */
static bool op_present(napi_env env, napi_value object, const char* name) {
    return has_prop(env, object, name) && prop_type(env, object, name) != napi_undefined;
}

static uint32_t store_op_from_value(napi_env env, napi_value val) {
    napi_valuetype vt = napi_undefined; napi_typeof(env, val, &vt);
    if (vt == napi_number) { uint32_t out = 0; napi_get_value_uint32(env, val, &out); return out; }
    char buf[16] = {0}; size_t len = 0;
    napi_get_value_string_utf8(env, val, buf, sizeof(buf), &len);
    if (strcmp(buf, "store") == 0)   return 0x00000001;
    if (strcmp(buf, "discard") == 0) return 0x00000002;
    napi_throw_type_error(env, "DOE_ERROR", "Unsupported storeOp"); return 0;
}

/* Render Pass */

napi_value doe_begin_render_pass(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 2);
    CHECK_LIB_LOADED(env);
    WGPUCommandEncoder enc = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_COMMAND_ENCODER);
    if (!enc) NAPI_THROW(env, "Invalid encoder");
    if (prop_type(env, _args[1], "colorAttachments") != napi_object)
        NAPI_THROW(env, "beginRenderPass requires descriptor.colorAttachments");
    napi_value color_attachments = get_prop(env, _args[1], "colorAttachments");
    uint32_t att_count = 0; napi_get_array_length(env, color_attachments, &att_count);
    if (att_count > DOE_MAX_COLOR_TARGETS) NAPI_THROW(env, "beginRenderPass: too many color attachments");
    /* An empty list (depth/stencil-only pass) still gets one slot of storage. */
    WGPURenderPassColorAttachment* atts = (WGPURenderPassColorAttachment*)calloc(att_count ? att_count : 1, sizeof(WGPURenderPassColorAttachment));
    if (!atts) NAPI_THROW(env, "beginRenderPass: out of memory");
    WGPURenderPassDepthStencilAttachment depth_att; memset(&depth_att, 0, sizeof(depth_att));
    bool has_depth_att = false;
    for (uint32_t i = 0; i < att_count; i++) {
        napi_value elem = NULL; napi_get_element(env, color_attachments, i, &elem);
        napi_valuetype elem_type = napi_undefined; napi_typeof(env, elem, &elem_type);
        if (elem_type != napi_object) { /* Null slot: no view, no operations. */
            atts[i].depthSlice = UINT32_MAX;
            continue;
        }
        atts[i].view = unwrap_typed_ptr(env, get_prop(env, elem, "view"), DOE_HANDLE_TEXTURE_VIEW);
        if (has_prop(env, elem, "resolveTarget") && prop_type(env, elem, "resolveTarget") == napi_external)
            atts[i].resolveTarget = unwrap_typed_ptr(env, get_prop(env, elem, "resolveTarget"), DOE_HANDLE_TEXTURE_VIEW);
        atts[i].depthSlice = has_prop(env, elem, "depthSlice")
            ? get_uint32_prop(env, elem, "depthSlice") : UINT32_MAX;
        atts[i].loadOp = has_prop(env, elem, "loadOp")
            ? load_op_from_value(env, get_prop(env, elem, "loadOp"))
            : 0x00000001;
        atts[i].storeOp = has_prop(env, elem, "storeOp")
            ? store_op_from_value(env, get_prop(env, elem, "storeOp"))
            : 0x00000001;
        if (has_prop(env, elem, "clearValue") && prop_type(env, elem, "clearValue") == napi_object) {
            napi_value cv = get_prop(env, elem, "clearValue");
            double r = 0, g = 0, b = 0, a = 1; napi_value tmp;
            if (napi_get_named_property(env, cv, "r", &tmp) == napi_ok) napi_get_value_double(env, tmp, &r);
            if (napi_get_named_property(env, cv, "g", &tmp) == napi_ok) napi_get_value_double(env, tmp, &g);
            if (napi_get_named_property(env, cv, "b", &tmp) == napi_ok) napi_get_value_double(env, tmp, &b);
            if (napi_get_named_property(env, cv, "a", &tmp) == napi_ok) napi_get_value_double(env, tmp, &a);
            atts[i].clearValue = (WGPUColor){ r, g, b, a };
        }
    }
    if (has_prop(env, _args[1], "depthStencilAttachment") && prop_type(env, _args[1], "depthStencilAttachment") == napi_object) {
        napi_value depth_obj = get_prop(env, _args[1], "depthStencilAttachment");
        depth_att.view = unwrap_typed_ptr(env, get_prop(env, depth_obj, "view"), DOE_HANDLE_TEXTURE_VIEW);
        depth_att.depthLoadOp = op_present(env, depth_obj, "depthLoadOp")
            ? load_op_from_value(env, get_prop(env, depth_obj, "depthLoadOp"))
            : 0;
        depth_att.depthStoreOp = op_present(env, depth_obj, "depthStoreOp")
            ? store_op_from_value(env, get_prop(env, depth_obj, "depthStoreOp"))
            : 0;
        depth_att.depthClearValue = has_prop(env, depth_obj, "depthClearValue")
            ? (float)get_double_prop(env, depth_obj, "depthClearValue") : 1.0f;
        depth_att.depthReadOnly = has_prop(env, depth_obj, "depthReadOnly")
            ? (get_bool_prop(env, depth_obj, "depthReadOnly") ? 1 : 0) : 0;
        depth_att.stencilLoadOp = op_present(env, depth_obj, "stencilLoadOp")
            ? load_op_from_value(env, get_prop(env, depth_obj, "stencilLoadOp"))
            : 0;
        depth_att.stencilStoreOp = op_present(env, depth_obj, "stencilStoreOp")
            ? store_op_from_value(env, get_prop(env, depth_obj, "stencilStoreOp"))
            : 0;
        depth_att.stencilClearValue = has_prop(env, depth_obj, "stencilClearValue")
            ? get_uint32_prop(env, depth_obj, "stencilClearValue") : 0;
        depth_att.stencilReadOnly = has_prop(env, depth_obj, "stencilReadOnly")
            ? (get_bool_prop(env, depth_obj, "stencilReadOnly") ? 1 : 0) : 0;
        has_depth_att = true;
    }
    WGPURenderPassTimestampWrites ts_writes = {0};
    WGPURenderPassTimestampWrites* ts_writes_ptr = NULL;
    if (has_prop(env, _args[1], "timestampWrites") &&
        prop_type(env, _args[1], "timestampWrites") == napi_object) {
        napi_value tw = get_prop(env, _args[1], "timestampWrites");
        ts_writes.querySet = unwrap_typed_ptr(env, get_prop(env, tw, "querySet"), DOE_HANDLE_QUERY_SET);
        ts_writes.beginningOfPassWriteIndex = get_uint32_prop(env, tw, "beginningOfPassWriteIndex");
        ts_writes.endOfPassWriteIndex = get_uint32_prop(env, tw, "endOfPassWriteIndex");
        ts_writes_ptr = &ts_writes;
    }

    char* label_str = NULL;
    size_t label_len = 0;
    if (has_prop(env, _args[1], "label")) {
        label_str = dup_string_value(env, get_prop(env, _args[1], "label"), &label_len);
    }
    WGPURenderPassDescriptor desc; memset(&desc, 0, sizeof(desc));
    desc.label.data = label_str;
    desc.label.length = label_str ? label_len : 0;
    desc.colorAttachmentCount = att_count; desc.colorAttachments = atts;
    desc.depthStencilAttachment = has_depth_att ? &depth_att : NULL;
    if (has_prop(env, _args[1], "occlusionQuerySet") && prop_type(env, _args[1], "occlusionQuerySet") == napi_external)
        desc.occlusionQuerySet = unwrap_typed_ptr(env, get_prop(env, _args[1], "occlusionQuerySet"), DOE_HANDLE_QUERY_SET);
    desc.timestampWrites = ts_writes_ptr;
    WGPURenderPassMaxDrawCount max_draw_count = {
        .chain = { .next = NULL, .sType = WGPU_STYPE_RENDER_PASS_MAX_DRAW_COUNT },
        .maxDrawCount = has_prop(env, _args[1], "maxDrawCount")
            ? (uint64_t)get_double_prop(env, _args[1], "maxDrawCount") : DOE_DEFAULT_MAX_DRAW_COUNT,
    };
    desc.nextInChain = &max_draw_count.chain;
    WGPURenderPassEncoder pass = pfn_wgpuCommandEncoderBeginRenderPass(enc, &desc);
    free(atts);
    free(label_str);
    if (!pass) NAPI_THROW(env, "beginRenderPass failed");
    return wrap_typed_ptr(env, pass, DOE_HANDLE_RENDER_PASS);
}

napi_value doe_render_pass_set_pipeline(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 2);
    WGPURenderPassEncoder rp = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_RENDER_PASS); WGPURenderPipeline pl = unwrap_typed_ptr(env, _args[1], DOE_HANDLE_RENDER_PIPELINE); if (!rp || !pl) NAPI_THROW(env, "renderPassSetPipeline requires pass and pipeline"); pfn_wgpuRenderPassEncoderSetPipeline(rp, pl);
    return NULL;
}

static napi_value call_encoder_set_immediates(
    napi_env env,
    napi_callback_info info,
    const char* invalid_msg,
    const char* unavail_msg,
    void (*native_fn)(void*, uint32_t, const uint8_t*, size_t),
    void (*std_fn)(void*, uint32_t, const void*, size_t)
) {
    NAPI_ASSERT_ARGC(env, info, 3);
    if (!native_fn && !std_fn) NAPI_THROW(env, unavail_msg);
    void* encoder = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_COMPUTE_PASS | DOE_HANDLE_RENDER_PASS | DOE_HANDLE_RENDER_BUNDLE_ENCODER);
    if (!encoder) NAPI_THROW(env, invalid_msg);
    uint32_t index = 0;
    napi_get_value_uint32(env, _args[1], &index);
    void* data_ptr = NULL;
    size_t data_len = 0;
    extract_buffer_data(env, _args[2], &data_ptr, &data_len);
    if (native_fn) native_fn(encoder, index, (const uint8_t*)data_ptr, data_len);
    else std_fn(encoder, index, data_ptr, data_len);
    return NULL;
}

napi_value doe_render_pass_set_immediates(napi_env env, napi_callback_info info) {
    return call_encoder_set_immediates(
        env, info, "Invalid render pass", "renderPassSetImmediates not available",
        pfn_doeNativeRenderPassSetImmediates, pfn_wgpuRenderPassEncoderSetImmediates);
}

napi_value doe_render_pass_set_vertex_buffer(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 5);
    WGPURenderPassEncoder pass = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_RENDER_PASS);
    uint32_t slot = 0; napi_get_value_uint32(env, _args[1], &slot);
    WGPUBuffer buffer = unwrap_typed_ptr(env, _args[2], DOE_HANDLE_BUFFER);
    uint64_t offset = (uint64_t)get_int64_value(env, _args[3]);
    uint64_t size   = (uint64_t)get_int64_value(env, _args[4]);
    pfn_wgpuRenderPassEncoderSetVertexBuffer(pass, slot, buffer, offset, size);
    return NULL;
}

napi_value doe_render_pass_set_index_buffer(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 5);
    WGPURenderPassEncoder pass = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_RENDER_PASS);
    WGPUBuffer buffer = unwrap_typed_ptr(env, _args[1], DOE_HANDLE_BUFFER);
    uint32_t format = index_format_from_value(env, _args[2]);
    uint64_t offset = (uint64_t)get_int64_value(env, _args[3]);
    uint64_t size   = (uint64_t)get_int64_value(env, _args[4]);
    pfn_wgpuRenderPassEncoderSetIndexBuffer(pass, buffer, format, offset, size);
    return NULL;
}

napi_value doe_render_pass_draw(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 5);
    WGPURenderPassEncoder pass = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_RENDER_PASS);
    uint32_t vc, ic, fv, fi;
    napi_get_value_uint32(env, _args[1], &vc); napi_get_value_uint32(env, _args[2], &ic);
    napi_get_value_uint32(env, _args[3], &fv); napi_get_value_uint32(env, _args[4], &fi);
    pfn_wgpuRenderPassEncoderDraw(pass, vc, ic, fv, fi);
    return NULL;
}

napi_value doe_render_pass_draw_indexed(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 6);
    WGPURenderPassEncoder pass = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_RENDER_PASS);
    uint32_t index_count = 0, instance_count = 0, first_index = 0; int32_t base_vertex = 0; uint32_t first_instance = 0;
    napi_get_value_uint32(env, _args[1], &index_count); napi_get_value_uint32(env, _args[2], &instance_count);
    napi_get_value_uint32(env, _args[3], &first_index); napi_get_value_int32(env, _args[4], &base_vertex);
    napi_get_value_uint32(env, _args[5], &first_instance);
    pfn_wgpuRenderPassEncoderDrawIndexed(pass, index_count, instance_count, first_index, base_vertex, first_instance);
    return NULL;
}

napi_value doe_render_pass_execute_bundles(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 2);
    void* pass = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_RENDER_PASS);
    FnDoeNativeRenderPassExecuteBundles fn = pfn_doeNativeRenderPassExecuteBundles;
    if (!pass || !fn) NAPI_THROW(env, "renderPassExecuteBundles not available");
    bool is_array = false;
    napi_is_array(env, _args[1], &is_array);
    if (!is_array) NAPI_THROW(env, "renderPassExecuteBundles requires an array of bundles");

    uint32_t bundle_count = 0;
    napi_get_array_length(env, _args[1], &bundle_count);
    void** bundles = bundle_count ? (void**)calloc(bundle_count, sizeof(void*)) : NULL;
    if (bundle_count && !bundles) NAPI_THROW(env, "renderPassExecuteBundles: out of memory");

    for (uint32_t i = 0; i < bundle_count; i++) {
        napi_value bundle_value;
        napi_get_element(env, _args[1], i, &bundle_value);
        bundles[i] = unwrap_typed_ptr(env, bundle_value, DOE_HANDLE_RENDER_BUNDLE);
    }

    fn(pass, (size_t)bundle_count, bundles);
    free(bundles);
    return NULL;
}

napi_value doe_render_pass_end(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 1);
    WGPURenderPassEncoder rp = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_RENDER_PASS); if (!rp) NAPI_THROW(env, "renderPassEnd requires pass"); pfn_wgpuRenderPassEncoderEnd(rp);
    return NULL;
}

napi_value doe_render_pass_release(napi_env env, napi_callback_info info) {
    return release_handle_argument(env, info, DOE_HANDLE_RENDER_PASS);
}

napi_value doe_render_pass_set_viewport(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 7);
    void* pass = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_RENDER_PASS);
    if (!pass) NAPI_THROW(env, "setViewport: invalid render pass");
    if (!pfn_doeNativeRenderPassSetViewport && !pfn_wgpuRenderPassEncoderSetViewport)
        NAPI_THROW(env, "setViewport not available in loaded library");
    double x = 0, y = 0, width = 0, height = 0, min_depth = 0, max_depth = 1;
    napi_get_value_double(env, _args[1], &x); napi_get_value_double(env, _args[2], &y);
    napi_get_value_double(env, _args[3], &width); napi_get_value_double(env, _args[4], &height);
    napi_get_value_double(env, _args[5], &min_depth); napi_get_value_double(env, _args[6], &max_depth);
    if (pfn_doeNativeRenderPassSetViewport) pfn_doeNativeRenderPassSetViewport(pass, x, y, width, height, min_depth, max_depth);
    else pfn_wgpuRenderPassEncoderSetViewport(pass, (float)x, (float)y, (float)width, (float)height,
        (float)min_depth, (float)max_depth); /* GPUViewport is f32 in the standard ABI. */
    return NULL;
}

napi_value doe_render_pass_set_scissor_rect(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 5);
    void* pass = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_RENDER_PASS);
    if (!pass) NAPI_THROW(env, "setScissorRect: invalid render pass");
    if (!pfn_doeNativeRenderPassSetScissorRect && !pfn_wgpuRenderPassEncoderSetScissorRect)
        NAPI_THROW(env, "setScissorRect not available in loaded library");
    uint32_t x = 0, y = 0, width = 0, height = 0;
    napi_get_value_uint32(env, _args[1], &x); napi_get_value_uint32(env, _args[2], &y);
    napi_get_value_uint32(env, _args[3], &width); napi_get_value_uint32(env, _args[4], &height);
    if (pfn_doeNativeRenderPassSetScissorRect) pfn_doeNativeRenderPassSetScissorRect(pass, x, y, width, height);
    else pfn_wgpuRenderPassEncoderSetScissorRect(pass, x, y, width, height);
    return NULL;
}

napi_value doe_render_pass_set_blend_constant(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 5);
    void* pass = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_RENDER_PASS);
    if (!pass) NAPI_THROW(env, "setBlendConstant: invalid render pass");
    if (!pfn_doeNativeRenderPassSetBlendConstant && !pfn_wgpuRenderPassEncoderSetBlendConstant)
        NAPI_THROW(env, "setBlendConstant not available in loaded library");
    double r = 0, g = 0, b = 0, a = 1;
    napi_get_value_double(env, _args[1], &r); napi_get_value_double(env, _args[2], &g);
    napi_get_value_double(env, _args[3], &b); napi_get_value_double(env, _args[4], &a);
    if (pfn_doeNativeRenderPassSetBlendConstant) pfn_doeNativeRenderPassSetBlendConstant(pass, r, g, b, a);
    else {
        const WGPUColor color = {r, g, b, a};
        pfn_wgpuRenderPassEncoderSetBlendConstant(pass, &color);
    }
    return NULL;
}

napi_value doe_render_pass_set_stencil_reference(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 2);
    void* pass = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_RENDER_PASS);
    if (!pass) NAPI_THROW(env, "setStencilReference: invalid render pass");
    if (!pfn_doeNativeRenderPassSetStencilReference && !pfn_wgpuRenderPassEncoderSetStencilReference)
        NAPI_THROW(env, "setStencilReference not available in loaded library");
    uint32_t reference = 0; napi_get_value_uint32(env, _args[1], &reference);
    if (pfn_doeNativeRenderPassSetStencilReference) pfn_doeNativeRenderPassSetStencilReference(pass, reference);
    else pfn_wgpuRenderPassEncoderSetStencilReference(pass, reference);
    return NULL;
}

napi_value doe_render_pass_begin_occlusion_query(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 2);
    void* pass = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_RENDER_PASS);
    if (!pass) NAPI_THROW(env, "beginOcclusionQuery: invalid render pass");
    if (!pfn_doeNativeRenderPassBeginOcclusionQuery && !pfn_wgpuRenderPassEncoderBeginOcclusionQuery)
        NAPI_THROW(env, "beginOcclusionQuery not available in loaded library");
    uint32_t query_index = 0; napi_get_value_uint32(env, _args[1], &query_index);
    if (pfn_doeNativeRenderPassBeginOcclusionQuery) pfn_doeNativeRenderPassBeginOcclusionQuery(pass, query_index);
    else pfn_wgpuRenderPassEncoderBeginOcclusionQuery(pass, query_index);
    return NULL;
}

napi_value doe_render_pass_end_occlusion_query(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 1);
    void* pass = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_RENDER_PASS);
    if (!pass) NAPI_THROW(env, "endOcclusionQuery: invalid render pass");
    if (!pfn_doeNativeRenderPassEndOcclusionQuery && !pfn_wgpuRenderPassEncoderEndOcclusionQuery)
        NAPI_THROW(env, "endOcclusionQuery not available in loaded library");
    if (pfn_doeNativeRenderPassEndOcclusionQuery) pfn_doeNativeRenderPassEndOcclusionQuery(pass);
    else pfn_wgpuRenderPassEncoderEndOcclusionQuery(pass);
    return NULL;
}

/* Debug markers */

static napi_value call_debug_label_op(
    napi_env env,
    napi_callback_info info,
    const char* invalid_msg,
    const char* unavail_msg,
    const char* oom_msg,
    void (*native_fn)(void*, const char*, size_t),
    void (*std_fn)(void*, WGPUStringView)
) {
    NAPI_ASSERT_ARGC(env, info, 2);
    void* target = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_COMMAND_ENCODER | DOE_HANDLE_COMPUTE_PASS | DOE_HANDLE_RENDER_PASS | DOE_HANDLE_RENDER_BUNDLE_ENCODER);
    if (!target) NAPI_THROW(env, invalid_msg ? invalid_msg : unavail_msg);
    if (!native_fn && !std_fn) NAPI_THROW(env, unavail_msg);
    size_t label_len = 0;
    char* label = dup_string_value(env, _args[1], &label_len);
    if (!label) NAPI_THROW(env, oom_msg);
    if (native_fn) native_fn(target, label, label_len);
    else std_fn(target, (WGPUStringView){ .data = label, .length = label_len });
    free(label);
    return NULL;
}

static napi_value call_debug_pop_op(
    napi_env env,
    napi_callback_info info,
    const char* invalid_msg,
    const char* unavail_msg,
    void (*native_fn)(void*),
    void (*std_fn)(void*)
) {
    NAPI_ASSERT_ARGC(env, info, 1);
    void* target = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_COMMAND_ENCODER | DOE_HANDLE_COMPUTE_PASS | DOE_HANDLE_RENDER_PASS | DOE_HANDLE_RENDER_BUNDLE_ENCODER);
    if (!target) NAPI_THROW(env, invalid_msg ? invalid_msg : unavail_msg);
    if (native_fn) native_fn(target);
    else if (std_fn) std_fn(target);
    else NAPI_THROW(env, unavail_msg);
    return NULL;
}

static napi_value call_indirect_draw_op(
    napi_env env,
    napi_callback_info info,
    void (*fn)(void*, WGPUBuffer, uint64_t),
    const char* unavail_msg
) {
    NAPI_ASSERT_ARGC(env, info, 3);
    void* target = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_RENDER_PASS | DOE_HANDLE_RENDER_BUNDLE_ENCODER);
    WGPUBuffer buffer = unwrap_typed_ptr(env, _args[1], DOE_HANDLE_BUFFER);
    if (!target || !buffer || !fn) NAPI_THROW(env, unavail_msg);
    uint64_t offset = (uint64_t)get_int64_value(env, _args[2]);
    fn(target, buffer, offset);
    return NULL;
}

napi_value doe_render_pass_push_debug_group(napi_env env, napi_callback_info info) {
    return call_debug_label_op(
        env, info, "pushDebugGroup: invalid render pass", "pushDebugGroup not available in loaded library",
        "pushDebugGroup: out of memory", pfn_doeNativeRenderPassPushDebugGroup, pfn_wgpuRenderPassEncoderPushDebugGroup);
}

napi_value doe_render_pass_pop_debug_group(napi_env env, napi_callback_info info) {
    return call_debug_pop_op(
        env, info, "popDebugGroup: invalid render pass", "popDebugGroup not available in loaded library",
        pfn_doeNativeRenderPassPopDebugGroup, pfn_wgpuRenderPassEncoderPopDebugGroup);
}

napi_value doe_render_pass_insert_debug_marker(napi_env env, napi_callback_info info) {
    return call_debug_label_op(
        env, info, "insertDebugMarker: invalid render pass", "insertDebugMarker not available in loaded library",
        "insertDebugMarker: out of memory", pfn_doeNativeRenderPassInsertDebugMarker, pfn_wgpuRenderPassEncoderInsertDebugMarker);
}

napi_value doe_compute_pass_push_debug_group(napi_env env, napi_callback_info info) {
    return call_debug_label_op(
        env, info, NULL, "computePassPushDebugGroup not available",
        "computePassPushDebugGroup: out of memory", NULL, pfn_wgpuComputePassEncoderPushDebugGroup);
}

napi_value doe_compute_pass_pop_debug_group(napi_env env, napi_callback_info info) {
    return call_debug_pop_op(
        env, info, NULL, "computePassPopDebugGroup not available",
        NULL, pfn_wgpuComputePassEncoderPopDebugGroup);
}

napi_value doe_compute_pass_insert_debug_marker(napi_env env, napi_callback_info info) {
    return call_debug_label_op(
        env, info, NULL, "computePassInsertDebugMarker not available",
        "computePassInsertDebugMarker: out of memory", NULL, pfn_wgpuComputePassEncoderInsertDebugMarker);
}

napi_value doe_render_pass_draw_indirect(napi_env env, napi_callback_info info) {
    return call_indirect_draw_op(env, info, pfn_wgpuRenderPassEncoderDrawIndirect, "renderPassDrawIndirect not available");
}

napi_value doe_render_pass_draw_indexed_indirect(napi_env env, napi_callback_info info) {
    return call_indirect_draw_op(env, info, pfn_wgpuRenderPassEncoderDrawIndexedIndirect, "renderPassDrawIndexedIndirect not available");
}

napi_value doe_render_bundle_encoder_draw_indirect(napi_env env, napi_callback_info info) {
    return call_indirect_draw_op(env, info, pfn_wgpuRenderBundleEncoderDrawIndirect, "renderBundleEncoderDrawIndirect not available");
}

napi_value doe_render_bundle_encoder_draw_indexed_indirect(napi_env env, napi_callback_info info) {
    return call_indirect_draw_op(env, info, pfn_wgpuRenderBundleEncoderDrawIndexedIndirect, "renderBundleEncoderDrawIndexedIndirect not available");
}

/* Render Bundle Encoder */

/* RenderBundleEncoderDescriptor layout matching wgpu_render_types.zig. */
typedef struct {
    void*    nextInChain;
    void*    label_data;
    size_t   label_len;
    size_t   colorFormatCount;
    uint32_t* colorFormats;
    uint32_t depthStencilFormat;
    uint32_t sampleCount;
    uint32_t depthReadOnly;
    uint32_t stencilReadOnly;
} BundleEncoderDescC;

napi_value doe_create_render_bundle_encoder(napi_env env, napi_callback_info info) {
    size_t argc = 7;
    napi_value argv[7];
    if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok) {
        NAPI_THROW(env, "napi_get_cb_info failed");
    }
    if (argc < 6) NAPI_THROW(env, "createRenderBundleEncoder requires device, formats, depth format, sample count, and read-only flags");
    CHECK_LIB_LOADED(env);
    if (!pfn_doeNativeDeviceCreateRenderBundleEncoder) NAPI_THROW(env, "createRenderBundleEncoder not available");
    void* device = unwrap_typed_ptr(env, argv[0], DOE_HANDLE_DEVICE);
    if (!device) NAPI_THROW(env, "createRenderBundleEncoder: invalid device");
    uint32_t fmt_count = 0; bool is_array = false;
    napi_is_array(env, argv[1], &is_array);
    if (is_array) napi_get_array_length(env, argv[1], &fmt_count);
    uint32_t* fmts = fmt_count > 0 ? (uint32_t*)malloc(fmt_count * sizeof(uint32_t)) : NULL;
    for (uint32_t i = 0; i < fmt_count; i++) {
        napi_value elem = NULL; napi_get_element(env, argv[1], i, &elem);
        napi_valuetype type = napi_undefined; napi_typeof(env, elem, &type);
        fmts[i] = type == napi_null || type == napi_undefined ? 0 : texture_format_from_string(env, elem);
    }
    napi_valuetype depth_type; napi_typeof(env, argv[2], &depth_type);
    uint32_t depth_stencil_format = depth_type == napi_null || depth_type == napi_undefined
        ? 0 : texture_format_from_string(env, argv[2]);
    uint32_t sample_count = 1;         napi_get_value_uint32(env, argv[3], &sample_count);
    bool depth_read_only = false;      napi_get_value_bool(env, argv[4], &depth_read_only);
    bool stencil_read_only = false;    napi_get_value_bool(env, argv[5], &stencil_read_only);
    char* label = NULL;
    size_t label_len = 0;
    if (argc >= 7) {
        napi_valuetype label_type = napi_undefined;
        if (napi_typeof(env, argv[6], &label_type) == napi_ok && label_type == napi_string) {
            label = dup_string_value(env, argv[6], &label_len);
            if (!label) {
                free(fmts);
                NAPI_THROW(env, "createRenderBundleEncoder: out of memory while parsing label");
            }
        }
    }
    BundleEncoderDescC desc = {
        .nextInChain = NULL, .label_data = label, .label_len = label_len,
        .colorFormatCount   = (size_t)fmt_count, .colorFormats = fmts,
        .depthStencilFormat = depth_stencil_format,
        .sampleCount        = sample_count == 0 ? 1 : sample_count,
        .depthReadOnly      = depth_read_only ? 1 : 0,
        .stencilReadOnly    = stencil_read_only ? 1 : 0,
    };
    void* enc = pfn_doeNativeDeviceCreateRenderBundleEncoder(device, &desc);
    free(label);
    free(fmts);
    if (!enc) NAPI_RETURN_PROVIDER_REJECTED(env);
    return wrap_typed_ptr(env, enc, DOE_HANDLE_RENDER_BUNDLE_ENCODER);
}

napi_value doe_render_bundle_encoder_set_pipeline(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 2);
    void* enc = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_RENDER_BUNDLE_ENCODER); void* pipeline = unwrap_typed_ptr(env, _args[1], DOE_HANDLE_RENDER_PIPELINE);
    if (!enc || !pipeline) return NULL;
    if (!pfn_doeNativeRenderBundleEncoderSetPipeline) NAPI_THROW(env, "renderBundleEncoderSetPipeline not available");
    pfn_doeNativeRenderBundleEncoderSetPipeline(enc, pipeline);
    return NULL;
}

napi_value doe_render_bundle_encoder_set_immediates(napi_env env, napi_callback_info info) {
    return call_encoder_set_immediates(
        env, info, "Invalid render bundle encoder", "renderBundleEncoderSetImmediates not available",
        pfn_doeNativeRenderBundleEncoderSetImmediates, pfn_wgpuRenderBundleEncoderSetImmediates);
}

napi_value doe_render_bundle_encoder_set_vertex_buffer(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 5);
    void* enc = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_RENDER_BUNDLE_ENCODER); if (!enc) return NULL;
    uint32_t slot = 0; napi_get_value_uint32(env, _args[1], &slot);
    void* buf = unwrap_typed_ptr(env, _args[2], DOE_HANDLE_BUFFER); if (!buf) return NULL;
    int64_t offset = 0; napi_get_value_int64(env, _args[3], &offset);
    int64_t size   = 0; napi_get_value_int64(env, _args[4], &size);
    if (!pfn_doeNativeRenderBundleEncoderSetVertexBuffer) NAPI_THROW(env, "renderBundleEncoderSetVertexBuffer not available");
    pfn_doeNativeRenderBundleEncoderSetVertexBuffer(enc, slot, buf, (uint64_t)offset, (uint64_t)size);
    return NULL;
}

napi_value doe_render_bundle_encoder_set_index_buffer(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 5);
    void* enc = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_RENDER_BUNDLE_ENCODER); if (!enc) return NULL;
    void* buf = unwrap_typed_ptr(env, _args[1], DOE_HANDLE_BUFFER); if (!buf) return NULL;
    uint32_t format = index_format_from_value(env, _args[2]);
    int64_t offset = 0; napi_get_value_int64(env, _args[3], &offset);
    int64_t size   = 0; napi_get_value_int64(env, _args[4], &size);
    if (!pfn_doeNativeRenderBundleEncoderSetIndexBuffer) NAPI_THROW(env, "renderBundleEncoderSetIndexBuffer not available");
    pfn_doeNativeRenderBundleEncoderSetIndexBuffer(enc, buf, format, (uint64_t)offset, (uint64_t)size);
    return NULL;
}

napi_value doe_render_bundle_encoder_draw(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 5);
    void* enc = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_RENDER_BUNDLE_ENCODER); if (!enc) return NULL;
    uint32_t vertex_count = 0, instance_count = 1, first_vertex = 0, first_instance = 0;
    napi_get_value_uint32(env, _args[1], &vertex_count); napi_get_value_uint32(env, _args[2], &instance_count);
    napi_get_value_uint32(env, _args[3], &first_vertex); napi_get_value_uint32(env, _args[4], &first_instance);
    if (!pfn_doeNativeRenderBundleEncoderDraw) NAPI_THROW(env, "renderBundleEncoderDraw not available");
    pfn_doeNativeRenderBundleEncoderDraw(enc, vertex_count, instance_count, first_vertex, first_instance);
    return NULL;
}

napi_value doe_render_bundle_encoder_draw_indexed(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 6);
    void* enc = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_RENDER_BUNDLE_ENCODER); if (!enc) return NULL;
    uint32_t index_count = 0, instance_count = 1, first_index = 0; int32_t base_vertex = 0; uint32_t first_instance = 0;
    napi_get_value_uint32(env, _args[1], &index_count); napi_get_value_uint32(env, _args[2], &instance_count);
    napi_get_value_uint32(env, _args[3], &first_index);
    napi_valuetype bv_type; napi_typeof(env, _args[4], &bv_type);
    if (bv_type == napi_number) { int64_t bv = 0; napi_get_value_int64(env, _args[4], &bv); base_vertex = (int32_t)bv; }
    napi_get_value_uint32(env, _args[5], &first_instance);
    if (!pfn_doeNativeRenderBundleEncoderDrawIndexed) NAPI_THROW(env, "renderBundleEncoderDrawIndexed not available");
    pfn_doeNativeRenderBundleEncoderDrawIndexed(enc, index_count, instance_count, first_index, base_vertex, first_instance);
    return NULL;
}

napi_value doe_render_bundle_encoder_push_debug_group(napi_env env, napi_callback_info info) {
    return call_debug_label_op(
        env, info, "renderBundleEncoderPushDebugGroup: invalid encoder", "renderBundleEncoderPushDebugGroup not available",
        "renderBundleEncoderPushDebugGroup: out of memory",
        pfn_doeNativeRenderBundleEncoderPushDebugGroup, pfn_wgpuRenderBundleEncoderPushDebugGroup);
}

napi_value doe_render_bundle_encoder_pop_debug_group(napi_env env, napi_callback_info info) {
    return call_debug_pop_op(
        env, info, "renderBundleEncoderPopDebugGroup: invalid encoder", "renderBundleEncoderPopDebugGroup not available",
        pfn_doeNativeRenderBundleEncoderPopDebugGroup, pfn_wgpuRenderBundleEncoderPopDebugGroup);
}

napi_value doe_render_bundle_encoder_insert_debug_marker(napi_env env, napi_callback_info info) {
    return call_debug_label_op(
        env, info, "renderBundleEncoderInsertDebugMarker: invalid encoder", "renderBundleEncoderInsertDebugMarker not available",
        "renderBundleEncoderInsertDebugMarker: out of memory",
        pfn_doeNativeRenderBundleEncoderInsertDebugMarker, pfn_wgpuRenderBundleEncoderInsertDebugMarker);
}

napi_value doe_render_bundle_encoder_finish(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 1);
    CHECK_LIB_LOADED(env);
    if (!pfn_doeNativeRenderBundleEncoderFinish) NAPI_THROW(env, "renderBundleEncoderFinish not available");
    void* enc = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_RENDER_BUNDLE_ENCODER);
    if (!enc) NAPI_THROW(env, "renderBundleEncoderFinish: invalid encoder");
    void* bundle = pfn_doeNativeRenderBundleEncoderFinish(enc, NULL);
    if (!bundle) NAPI_THROW(env, "renderBundleEncoderFinish failed");
    return wrap_typed_ptr(env, bundle, DOE_HANDLE_RENDER_BUNDLE);
}

napi_value doe_render_bundle_encoder_release(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 1);
    void* enc = take_typed_ptr(env, _args[0], DOE_HANDLE_RENDER_BUNDLE_ENCODER);
    if (enc && pfn_doeNativeRenderBundleEncoderRelease) pfn_doeNativeRenderBundleEncoderRelease(enc);
    else if (enc) NAPI_THROW(env, "renderBundleEncoderRelease not available");
    return NULL;
}

napi_value doe_render_bundle_release(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 1);
    void* bundle = take_typed_ptr(env, _args[0], DOE_HANDLE_RENDER_BUNDLE);
    if (bundle && pfn_doeNativeRenderBundleRelease) pfn_doeNativeRenderBundleRelease(bundle);
    else if (bundle) NAPI_THROW(env, "renderBundleRelease not available");
    return NULL;
}
