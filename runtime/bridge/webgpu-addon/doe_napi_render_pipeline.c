/* SPDX-License-Identifier: MIT
 * Render pipelines: what createRenderPipeline and createRenderPipelineAsync read
 * from JavaScript, and the pipeline's own functions. Format converters are in
 * doe_napi_formats.c. */
#include "doe_napi_pipeline.h"

/* Stencil operation string-to-enum (WebGPU GPUStencilOperation) */
static uint32_t stencil_operation_from_string(napi_env env, napi_value val) {
    napi_valuetype vt = napi_undefined; napi_typeof(env, val, &vt);
    if (vt == napi_number) { uint32_t out = 0; napi_get_value_uint32(env, val, &out); return out; }
    char buf[24] = {0}; size_t len = 0;
    napi_get_value_string_utf8(env, val, buf, sizeof(buf), &len);
    static const char* const names[] = {"keep", "zero", "replace", "invert", "increment-clamp",
        "decrement-clamp", "increment-wrap", "decrement-wrap"};
    for (uint32_t i = 0; i < sizeof(names) / sizeof(names[0]); i++) {
        /* WGPUStencilOperation_Keep is 1; the Zig runtime counts from Keep = 0. */
        if (strcmp(buf, names[i]) == 0) return g_zig_enum_order ? i : i + 1;
    }
    napi_throw_type_error(env, "DOE_ERROR", "Unsupported stencil operation"); return 0;
}

/* Parse a GPUStencilFaceState object into a WGPURenderStencilFaceState.
   Defaults per WebGPU spec: compare=always, failOp/depthFailOp/passOp=keep. */
static WGPURenderStencilFaceState parse_stencil_face(napi_env env, napi_value obj) {
    WGPURenderStencilFaceState face;
    face.compare     = has_prop(env, obj, "compare")     ? compare_func_from_value(env, get_prop(env, obj, "compare"))            : 0x00000008;
    face.failOp      = has_prop(env, obj, "failOp")      ? stencil_operation_from_string(env, get_prop(env, obj, "failOp"))        : 0;
    face.depthFailOp = has_prop(env, obj, "depthFailOp") ? stencil_operation_from_string(env, get_prop(env, obj, "depthFailOp"))   : 0;
    face.passOp      = has_prop(env, obj, "passOp")      ? stencil_operation_from_string(env, get_prop(env, obj, "passOp"))        : 0;
    return face;
}

static WGPUBlendComponent parse_blend_component(napi_env env, napi_value obj) {
    WGPUBlendComponent comp;
    comp.operation = has_prop(env, obj, "operation")
        ? blend_operation_from_string(env, get_prop(env, obj, "operation")) : 1; /* add */
    comp.srcFactor = has_prop(env, obj, "srcFactor")
        ? blend_factor_from_string(env, get_prop(env, obj, "srcFactor")) : 2; /* one */
    comp.dstFactor = has_prop(env, obj, "dstFactor")
        ? blend_factor_from_string(env, get_prop(env, obj, "dstFactor")) : 1; /* zero */
    return comp;
}

static bool is_object(napi_env env, napi_value value) {
    napi_valuetype type = napi_undefined;
    napi_typeof(env, value, &type);
    return type == napi_object;
}

/* The member if it is an object, or NULL. */
static napi_value object_member(napi_env env, napi_value object, const char* name) {
    return prop_type(env, object, name) == napi_object ? get_prop(env, object, name) : NULL;
}

static bool refuse(napi_env env, const char* message) {
    napi_throw_error(env, "DOE_ERROR", message);
    return false;
}

static bool out_of_memory(napi_env env) {
    return refuse(env, "createRenderPipeline: out of memory");
}

/* An array member and its length, false for anything else. */
static bool array_member(napi_env env, napi_value object, const char* name, napi_value* array, uint32_t* count) {
    bool is_array = false;
    *array = get_prop(env, object, name);
    napi_is_array(env, *array, &is_array);
    return is_array && napi_get_array_length(env, *array, count) == napi_ok;
}

/* The stage's entry point ("main" by default) and constants. */
static bool read_stage(napi_env env, napi_value stage, WGPUStringView* entry_point,
    WGPUConstantEntry** constants, size_t* constant_count) {
    size_t length = 4;
    char* name = has_prop(env, stage, "entryPoint")
        ? dup_string_value(env, get_prop(env, stage, "entryPoint"), &length)
        : dup_c_string("main", length);
    if (!name) return out_of_memory(env);
    *entry_point = (WGPUStringView){ .data = name, .length = length };
    napi_value values = object_member(env, stage, "constants");
    if (values) *constant_count = parse_js_override_constants(env, values, constants);
    return true;
}

/* A null slot stays zeroed: step mode Undefined and no attributes. */
static bool read_vertex_buffers(napi_env env, napi_value vertex, RenderPipelineRequest* request) {
    if (!has_prop(env, vertex, "buffers")) return true;
    napi_value buffers;
    uint32_t count = 0;
    if (!array_member(env, vertex, "buffers", &buffers, &count))
        return refuse(env, "createRenderPipeline: descriptor.vertex.buffers must be an array");
    if (count == 0) return true;

    size_t total_attributes = 0;
    for (uint32_t i = 0; i < count; i++) {
        napi_value buffer = NULL, attributes;
        uint32_t attribute_count = 0;
        napi_get_element(env, buffers, i, &buffer);
        if (!is_object(env, buffer) || !object_member(env, buffer, "attributes")) continue;
        if (!array_member(env, buffer, "attributes", &attributes, &attribute_count))
            return refuse(env, "createRenderPipeline: descriptor.vertex.buffers[*].attributes must be an array");
        total_attributes += attribute_count;
    }
    request->vertex_buffers = calloc(count, sizeof(*request->vertex_buffers));
    if (!request->vertex_buffers) return out_of_memory(env);
    if (total_attributes > 0) {
        request->vertex_attributes = calloc(total_attributes, sizeof(*request->vertex_attributes));
        if (!request->vertex_attributes) return out_of_memory(env);
    }
    size_t used = 0;
    for (uint32_t i = 0; i < count; i++) {
        napi_value buffer = NULL, attributes;
        uint32_t attribute_count = 0;
        napi_get_element(env, buffers, i, &buffer);
        if (!is_object(env, buffer)) continue;
        WGPURenderVertexBufferLayout* layout = &request->vertex_buffers[i];
        layout->stepMode = has_prop(env, buffer, "stepMode")
            ? vertex_step_mode_from_value(env, get_prop(env, buffer, "stepMode")) : 0x00000001;
        layout->arrayStride = has_prop(env, buffer, "arrayStride")
            ? (uint64_t)get_int64_prop(env, buffer, "arrayStride") : 0;
        if (!object_member(env, buffer, "attributes") ||
            !array_member(env, buffer, "attributes", &attributes, &attribute_count)) continue;
        /* A getter may answer differently the second time. */
        if (attribute_count > total_attributes - used)
            return refuse(env, "createRenderPipeline: descriptor.vertex.buffers changed while it was read");
        layout->attributeCount = attribute_count;
        layout->attributes = attribute_count > 0 ? &request->vertex_attributes[used] : NULL;
        for (uint32_t j = 0; j < attribute_count; j++) {
            napi_value attribute = NULL;
            napi_get_element(env, attributes, j, &attribute);
            WGPURenderVertexAttribute* out = &request->vertex_attributes[used++];
            out->format = vertex_format_from_value(env, get_prop(env, attribute, "format"));
            out->offset = has_prop(env, attribute, "offset") ? (uint64_t)get_int64_prop(env, attribute, "offset") : 0;
            out->shaderLocation = get_uint32_prop(env, attribute, "shaderLocation");
        }
    }
    request->desc.vertex.bufferCount = count;
    request->desc.vertex.buffers = request->vertex_buffers;
    return true;
}

/* A null slot is a color attachment that the pipeline does not write. */
static void read_color_targets(napi_env env, napi_value targets, RenderPipelineRequest* request) {
    static const WGPUBlendComponent replace = { 1, 2, 1 }; /* add, one, zero */
    for (uint32_t i = 0; i < request->fragment.targetCount; i++) {
        napi_value target = NULL;
        napi_get_element(env, targets, i, &target);
        if (!is_object(env, target)) continue; /* WGPUTextureFormat_Undefined. */
        WGPURenderColorTargetState* out = &request->color_targets[i];
        out->format = texture_format_from_string(env, get_prop(env, target, "format"));
        out->writeMask = has_prop(env, target, "writeMask") ? (uint64_t)get_uint32_prop(env, target, "writeMask") : 0xF;
        napi_value blend = object_member(env, target, "blend");
        if (!blend) continue;
        napi_value color = object_member(env, blend, "color"), alpha = object_member(env, blend, "alpha");
        request->blend_states[i].color = color ? parse_blend_component(env, color) : replace;
        request->blend_states[i].alpha = alpha ? parse_blend_component(env, alpha) : replace;
        out->blend = &request->blend_states[i];
    }
}

static void read_primitive(napi_env env, napi_value primitive, WGPURenderPrimitiveState* out) {
    out->topology = 0x00000004;
    out->frontFace = 0x00000001;
    out->cullMode = 0x00000001;
    if (!primitive) return;
    if (has_prop(env, primitive, "topology"))
        out->topology = primitive_topology_from_string(env, get_prop(env, primitive, "topology"));
    if (has_prop(env, primitive, "frontFace"))
        out->frontFace = front_face_from_string(env, get_prop(env, primitive, "frontFace"));
    if (has_prop(env, primitive, "cullMode"))
        out->cullMode = cull_mode_from_string(env, get_prop(env, primitive, "cullMode"));
    if (has_prop(env, primitive, "unclippedDepth"))
        out->unclippedDepth = get_bool_prop(env, primitive, "unclippedDepth") ? 1 : 0;
    if (prop_type(env, primitive, "stripIndexFormat") == napi_string)
        out->stripIndexFormat = index_format_from_value(env, get_prop(env, primitive, "stripIndexFormat"));
}

static void read_depth_stencil(napi_env env, napi_value value, WGPURenderDepthStencilState* out) {
    static const WGPURenderStencilFaceState always = { 0x00000008, 0, 0, 0 };
    out->format = texture_format_from_string(env, get_prop(env, value, "format"));
    out->depthWriteEnabled = has_prop(env, value, "depthWriteEnabled") && get_bool_prop(env, value, "depthWriteEnabled") ? 1 : 0;
    out->depthCompare = has_prop(env, value, "depthCompare")
        ? compare_func_from_value(env, get_prop(env, value, "depthCompare")) : 0x00000008;
    out->stencilReadMask = has_prop(env, value, "stencilReadMask") ? get_uint32_prop(env, value, "stencilReadMask") : UINT32_MAX;
    out->stencilWriteMask = has_prop(env, value, "stencilWriteMask") ? get_uint32_prop(env, value, "stencilWriteMask") : UINT32_MAX;
    out->depthBias = has_prop(env, value, "depthBias") ? (int32_t)get_int64_prop(env, value, "depthBias") : 0;
    out->depthBiasSlopeScale = has_prop(env, value, "depthBiasSlopeScale") ? (float)get_double_prop(env, value, "depthBiasSlopeScale") : 0.0f;
    out->depthBiasClamp = has_prop(env, value, "depthBiasClamp") ? (float)get_double_prop(env, value, "depthBiasClamp") : 0.0f;
    napi_value front = object_member(env, value, "stencilFront"), back = object_member(env, value, "stencilBack");
    out->stencilFront = front ? parse_stencil_face(env, front) : always;
    out->stencilBack = back ? parse_stencil_face(env, back) : always;
}

static void read_multisample(napi_env env, napi_value value, WGPURenderMultisampleState* out) {
    out->count = 1;
    out->mask = UINT32_MAX;
    if (!value) return;
    if (has_prop(env, value, "count")) out->count = get_uint32_prop(env, value, "count");
    if (has_prop(env, value, "mask")) out->mask = get_uint32_prop(env, value, "mask");
    if (has_prop(env, value, "alphaToCoverageEnabled"))
        out->alphaToCoverageEnabled = get_bool_prop(env, value, "alphaToCoverageEnabled") ? 1 : 0;
}

/* No fragment stage is a depth/stencil-only pipeline. */
static bool read_fragment(napi_env env, napi_value fragment, RenderPipelineRequest* request) {
    if (!fragment) return true;
    napi_value targets;
    uint32_t target_count = 0;
    if (!array_member(env, fragment, "targets", &targets, &target_count))
        return refuse(env, "createRenderPipeline requires descriptor.fragment.targets");
    if (target_count > DOE_MAX_COLOR_TARGETS)
        return refuse(env, "createRenderPipeline: descriptor.fragment.targets exceeds the color attachment limit");
    WGPURenderFragmentState* out = &request->fragment;
    out->module = unwrap_typed_ptr(env, get_prop(env, fragment, "module"), DOE_HANDLE_SHADER_MODULE);
    if (!out->module) return refuse(env, "createRenderPipeline: descriptor.fragment.module must be a shader module");
    if (!read_stage(env, fragment, &out->entryPoint, &request->fragment_constants, &out->constantCount)) return false;
    out->constants = request->fragment_constants;
    out->targetCount = target_count;
    out->targets = request->color_targets;
    read_color_targets(env, targets, request);
    request->desc.fragment = out;
    return true;
}

static bool read_descriptor(napi_env env, napi_value value, RenderPipelineRequest* request) {
    WGPURenderPipelineDescriptor* desc = &request->desc;
    if (!is_object(env, value)) return refuse(env, "createRenderPipeline requires a descriptor object");
    napi_value vertex = object_member(env, value, "vertex");
    if (!vertex) return refuse(env, "createRenderPipeline requires descriptor.vertex");
    desc->vertex.module = unwrap_typed_ptr(env, get_prop(env, vertex, "module"), DOE_HANDLE_SHADER_MODULE);
    if (!desc->vertex.module) return refuse(env, "createRenderPipeline: descriptor.vertex.module must be a shader module");
    if (!read_stage(env, vertex, &desc->vertex.entryPoint, &request->vertex_constants, &desc->vertex.constantCount)) return false;
    desc->vertex.constants = request->vertex_constants;
    if (!read_vertex_buffers(env, vertex, request)) return false;
    if (!read_fragment(env, object_member(env, value, "fragment"), request)) return false;
    if (has_prop(env, value, "label"))
        desc->label.data = dup_string_value(env, get_prop(env, value, "label"), &desc->label.length);
    if (prop_type(env, value, "layout") == napi_external)
        desc->layout = unwrap_typed_ptr(env, get_prop(env, value, "layout"), DOE_HANDLE_PIPELINE_LAYOUT);
    read_primitive(env, object_member(env, value, "primitive"), &desc->primitive);
    read_multisample(env, object_member(env, value, "multisample"), &desc->multisample);
    napi_value depth_stencil = object_member(env, value, "depthStencil");
    if (depth_stencil) {
        read_depth_stencil(env, depth_stencil, &request->depth_stencil);
        desc->depthStencil = &request->depth_stencil;
    }
    /* An unknown enum string has thrown without ending the walk. */
    bool has_thrown = false;
    return napi_is_exception_pending(env, &has_thrown) == napi_ok && !has_thrown;
}

bool render_pipeline_request_read(napi_env env, const napi_value* args, RenderPipelineRequest* request) {
    memset(request, 0, sizeof(*request));
    request->device = unwrap_typed_ptr(env, args[0], DOE_HANDLE_DEVICE);
    if (!request->device) return refuse(env, "Invalid device");
    if (read_descriptor(env, args[1], request)) return true;
    render_pipeline_request_free(request);
    return false;
}

void render_pipeline_request_free(RenderPipelineRequest* request) {
    free_override_constants(request->vertex_constants, request->desc.vertex.constantCount);
    free_override_constants(request->fragment_constants, request->fragment.constantCount);
    free(request->vertex_attributes);
    free(request->vertex_buffers);
    free((void*)request->desc.vertex.entryPoint.data);
    free((void*)request->fragment.entryPoint.data);
    free((void*)request->desc.label.data);
}

napi_value doe_create_render_pipeline(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 2);
    CHECK_LIB_LOADED(env);
    RenderPipelineRequest request;
    if (!render_pipeline_request_read(env, _args, &request)) return NULL;
    WGPURenderPipeline pipeline = pfn_wgpuDeviceCreateRenderPipeline(request.device, &request.desc);
    render_pipeline_request_free(&request);
    if (!pipeline) NAPI_RETURN_PROVIDER_REJECTED(env);
    return wrap_typed_ptr(env, pipeline, DOE_HANDLE_RENDER_PIPELINE);
}

napi_value doe_render_pipeline_release(napi_env env, napi_callback_info info) {
    return release_handle_argument(env, info, DOE_HANDLE_RENDER_PIPELINE);
}

napi_value doe_render_pipeline_get_bind_group_layout(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 2);
    CHECK_LIB_LOADED(env);
    void* pipeline = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_RENDER_PIPELINE);
    if (!pipeline) NAPI_THROW(env, "Invalid render pipeline");
    uint32_t index; napi_get_value_uint32(env, _args[1], &index);
    void* layout;
    if (pfn_doeNativeRenderPipelineGetBindGroupLayout) layout = pfn_doeNativeRenderPipelineGetBindGroupLayout(pipeline, index);
    else if (pfn_wgpuRenderPipelineGetBindGroupLayout) layout = pfn_wgpuRenderPipelineGetBindGroupLayout(pipeline, index);
    else NAPI_THROW(env, "renderPipelineGetBindGroupLayout not available");
    /* null: the provider reports no automatic layout for this group (a Doe
     * backend without shader reflection); the caller derives one. */
    if (!layout) NAPI_RETURN_PROVIDER_REJECTED(env);
    return wrap_typed_ptr(env, layout, DOE_HANDLE_BIND_GROUP_LAYOUT);
}
