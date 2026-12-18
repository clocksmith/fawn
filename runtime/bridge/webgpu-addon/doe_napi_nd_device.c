#include "doe_napi_internal.h"

/* Forward declarations for object constructors and shared parsers */
napi_value create_native_direct_buffer_object(napi_env env, WGPUInstance instance, napi_value queue_obj, WGPUBuffer buffer, uint64_t size, uint64_t usage);
napi_value create_native_direct_shader_module_object(napi_env env, WGPUShaderModule shader_module);
napi_value create_native_direct_compute_pipeline_object(napi_env env, WGPUComputePipeline pipeline);
napi_value create_native_direct_bind_group_layout_object(napi_env env, WGPUBindGroupLayout layout);
napi_value create_native_direct_bind_group_object(napi_env env, WGPUBindGroup group);
napi_value create_native_direct_pipeline_layout_object(napi_env env, WGPUPipelineLayout layout);
napi_value create_native_direct_command_encoder_object(napi_env env, WGPUCommandEncoder encoder);
bool doe_parse_compilation_hints(napi_env env, napi_value hints_value, WGPUShaderModuleCompilationHint** out_hints, char*** out_entry_points, size_t* out_count);
void doe_free_compilation_hints(WGPUShaderModuleCompilationHint* hints, char** entry_points, size_t count);
void doe_parse_bgl_entry_common(napi_env env, napi_value elem, WGPUBindGroupLayoutEntry* entry);
void doe_detach_and_release_device(napi_env env, void* device);

static napi_value nd_throw_library_error(napi_env env, const char* code, const char* fallback_msg) {
    char msg[DOE_ERROR_BUF_CAP];
    char stage[64];
    char kind[64];
    copy_library_error_message(msg, sizeof(msg));
    copy_library_error_meta(pfn_doeNativeCopyLastErrorStage, stage, sizeof(stage));
    copy_library_error_meta(pfn_doeNativeCopyLastErrorKind, kind, sizeof(kind));
    if (msg[0] != '\0') {
        char full_msg[DOE_ERROR_BUF_CAP];
        doe_format_library_error_message(full_msg, sizeof(full_msg), stage, kind, msg);
        napi_throw_error(env, code, full_msg);
    } else {
        napi_throw_error(env, code, fallback_msg);
    }
    return NULL;
}

static WGPUStringView nd_read_label_buf(napi_env env, napi_value desc_obj, char* buf, size_t cap) {
    WGPUStringView view = { .data = NULL, .length = 0 };
    if (desc_obj && has_prop(env, desc_obj, "label") && prop_type(env, desc_obj, "label") == napi_string) {
        size_t len = 0;
        napi_get_value_string_utf8(env, get_prop(env, desc_obj, "label"), buf, cap, &len);
        view.data = buf;
        view.length = len;
    }
    return view;
}

napi_value native_direct_device_create_buffer(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1];
    napi_value this_arg;
    napi_get_cb_info(env, info, &argc, argv, &this_arg, NULL);
    if (argc < 1) NAPI_THROW(env, "createBuffer requires a descriptor");
    WGPUDevice device = native_direct_unwrap_typed_external_prop(env, this_arg, DOE_DIRECT_NATIVE, DOE_HANDLE_DEVICE);
    WGPUInstance inst = native_direct_unwrap_typed_external_prop(env, this_arg, DOE_DIRECT_INSTANCE, DOE_HANDLE_INSTANCE);
    napi_value queue_obj = get_prop(env, this_arg, "queue");
    if (!device) NAPI_THROW(env, "Invalid device");

    WGPUBufferDescriptor desc;
    memset(&desc, 0, sizeof(desc));
    desc.usage = (uint64_t)get_int64_prop(env, argv[0], "usage");
    desc.size = (uint64_t)get_int64_prop(env, argv[0], "size");
    desc.mappedAtCreation = get_bool_prop(env, argv[0], "mappedAtCreation") ? 1 : 0;

    WGPUBuffer buffer = pfn_wgpuDeviceCreateBuffer(device, &desc);
    if (!buffer) NAPI_THROW(env, "createBuffer failed");
    napi_value result = create_native_direct_buffer_object(env, inst, queue_obj, buffer, desc.size, desc.usage);
    NativeDirectBufferCache* cache = native_direct_get_buffer_cache(env, result);
    if (cache && desc.mappedAtCreation) cache->map_mode = DOE_GPU_MAP_WRITE;
    return result;
}

napi_value native_direct_device_create_shader_module(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1];
    napi_value this_arg;
    napi_get_cb_info(env, info, &argc, argv, &this_arg, NULL);
    if (argc < 1) NAPI_THROW(env, "createShaderModule requires a descriptor");
    WGPUDevice device = native_direct_unwrap_typed_external_prop(env, this_arg, DOE_DIRECT_NATIVE, DOE_HANDLE_DEVICE);
    if (!device) NAPI_THROW(env, "Invalid device");
    napi_value code_value = has_prop(env, argv[0], "code") ? get_prop(env, argv[0], "code") : get_prop(env, argv[0], "source");
    size_t code_len = 0;
    char* code = dup_string_value(env, code_value, &code_len);
    if (!code) NAPI_THROW(env, "createShaderModule: out of memory");

    WGPUShaderModuleCompilationHint* hints = NULL;
    char** hint_entry_points = NULL;
    size_t hint_count = 0;
    if (has_prop(env, argv[0], "compilationHints")
        && !doe_parse_compilation_hints(env, get_prop(env, argv[0], "compilationHints"), &hints, &hint_entry_points, &hint_count)) {
        free(code);
        return NULL;
    }

    char* label_str = NULL;
    size_t label_len = 0;
    if (has_prop(env, argv[0], "label") && prop_type(env, argv[0], "label") == napi_string) {
        label_str = dup_string_value(env, get_prop(env, argv[0], "label"), &label_len);
        if (!label_str) {
            free(code);
            doe_free_compilation_hints(hints, hint_entry_points, hint_count);
            NAPI_THROW(env, "createShaderModule: out of memory while parsing label");
        }
    }

    WGPUShaderSourceWGSL wgsl_source = {
        .chain = { .next = NULL, .sType = WGPU_STYPE_SHADER_SOURCE_WGSL },
        .code = { .data = code, .length = code_len },
    };
    WGPUShaderModuleDescriptor desc = {
        .nextInChain = (void*)&wgsl_source,
        .label = { .data = label_str, .length = label_str ? label_len : 0 },
        .compilationHintCount = hint_count,
        .compilationHints = hints,
    };

    WGPUShaderModule mod = pfn_wgpuDeviceCreateShaderModule(device, &desc);
    free(label_str);
    free(code);
    doe_free_compilation_hints(hints, hint_entry_points, hint_count);
    if (!mod) return nd_throw_library_error(env, "DOE_SHADER_MODULE_ERROR", "createShaderModule failed");
    return create_native_direct_shader_module_object(env, mod);
}

napi_value native_direct_device_create_compute_pipeline(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1];
    napi_value this_arg;
    napi_get_cb_info(env, info, &argc, argv, &this_arg, NULL);
    if (argc < 1) NAPI_THROW(env, "createComputePipeline requires a descriptor");
    WGPUDevice device = native_direct_unwrap_typed_external_prop(env, this_arg, DOE_DIRECT_NATIVE, DOE_HANDLE_DEVICE);
    if (!device) NAPI_THROW(env, "Invalid device");

    napi_value compute = get_prop(env, argv[0], "compute");
    napi_value module_obj = get_prop(env, compute, "module");
    WGPUShaderModule shader = native_direct_unwrap_typed_external_prop(env, module_obj, DOE_DIRECT_NATIVE, DOE_HANDLE_SHADER_MODULE);
    if (!shader) NAPI_THROW(env, "createComputePipeline: compute.module is required");
    napi_value entry_value = has_prop(env, compute, "entryPoint") ? get_prop(env, compute, "entryPoint") : NULL;
    char* entry_point = NULL;
    size_t entry_len = 0;
    if (entry_value) {
        entry_point = dup_string_value(env, entry_value, &entry_len);
    } else {
        entry_len = 4;
        entry_point = (char*)malloc(entry_len + 1);
        if (entry_point) memcpy(entry_point, "main", entry_len + 1);
    }
    if (!entry_point) NAPI_THROW(env, "createComputePipeline: out of memory");

    WGPUPipelineLayout layout = has_prop(env, argv[0], "layout")
        ? native_direct_unwrap_typed_external_prop(env, get_prop(env, argv[0], "layout"), DOE_DIRECT_NATIVE, DOE_HANDLE_PIPELINE_LAYOUT)
        : NULL;

    WGPUConstantEntry* override_entries = NULL;
    size_t override_count = has_prop(env, compute, "constants")
        ? parse_js_override_constants(env, get_prop(env, compute, "constants"), &override_entries)
        : 0;

    char label_buf[256] = {0};
    WGPUComputePipelineDescriptor desc;
    memset(&desc, 0, sizeof(desc));
    desc.label = nd_read_label_buf(env, argv[0], label_buf, sizeof(label_buf));
    desc.layout = layout;
    desc.compute.module = shader;
    desc.compute.entryPoint.data = entry_point;
    desc.compute.entryPoint.length = entry_len;
    desc.compute.constantCount = override_count;
    desc.compute.constants = override_entries;

    WGPUComputePipeline pipeline = pfn_wgpuDeviceCreateComputePipeline(device, &desc);
    free(entry_point);
    free_override_constants(override_entries, override_count);
    if (!pipeline) return nd_throw_library_error(env, "DOE_COMPUTE_PIPELINE_ERROR", "createComputePipeline failed");
    return create_native_direct_compute_pipeline_object(env, pipeline);
}

napi_value native_direct_device_create_compute_pipeline_async(napi_env env, napi_callback_info info) {
    napi_value result = native_direct_device_create_compute_pipeline(env, info);
    if (!result) return NULL;
    return native_direct_resolved_promise(env, result);
}

napi_value native_direct_device_create_bind_group_layout(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1];
    napi_value this_arg;
    napi_get_cb_info(env, info, &argc, argv, &this_arg, NULL);
    if (argc < 1) NAPI_THROW(env, "createBindGroupLayout requires a descriptor");
    WGPUDevice device = native_direct_unwrap_typed_external_prop(env, this_arg, DOE_DIRECT_NATIVE, DOE_HANDLE_DEVICE);
    if (!device) NAPI_THROW(env, "Invalid device");

    uint32_t entry_count = 0;
    napi_value entries_array = get_prop(env, argv[0], "entries");
    napi_get_array_length(env, entries_array, &entry_count);
    WGPUBindGroupLayoutEntry* entries = (WGPUBindGroupLayoutEntry*)calloc(entry_count, sizeof(WGPUBindGroupLayoutEntry));
    if (!entries && entry_count > 0) NAPI_THROW(env, "createBindGroupLayout: out of memory");

    for (uint32_t i = 0; i < entry_count; i++) {
        napi_value elem;
        napi_get_element(env, entries_array, i, &elem);
        doe_parse_bgl_entry_common(env, elem, &entries[i]);
    }

    char label_buf[256] = {0};
    WGPUBindGroupLayoutDescriptor desc = {
        .nextInChain = NULL,
        .label = nd_read_label_buf(env, argv[0], label_buf, sizeof(label_buf)),
        .entryCount = entry_count,
        .entries = entries,
    };
    WGPUBindGroupLayout layout = pfn_wgpuDeviceCreateBindGroupLayout(device, &desc);
    free(entries);
    if (!layout) NAPI_THROW(env, "createBindGroupLayout failed");
    return create_native_direct_bind_group_layout_object(env, layout);
}

napi_value native_direct_device_create_bind_group(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1];
    napi_value this_arg;
    napi_get_cb_info(env, info, &argc, argv, &this_arg, NULL);
    if (argc < 1) NAPI_THROW(env, "createBindGroup requires a descriptor");
    WGPUDevice device = native_direct_unwrap_typed_external_prop(env, this_arg, DOE_DIRECT_NATIVE, DOE_HANDLE_DEVICE);
    WGPUBindGroupLayout layout = native_direct_unwrap_typed_external_prop(env, get_prop(env, argv[0], "layout"), DOE_DIRECT_NATIVE, DOE_HANDLE_BIND_GROUP_LAYOUT);
    if (!device || !layout) NAPI_THROW(env, "Invalid device or layout");

    napi_value entries_array = get_prop(env, argv[0], "entries");
    uint32_t entry_count = 0;
    napi_get_array_length(env, entries_array, &entry_count);
    WGPUBindGroupEntry* entries = (WGPUBindGroupEntry*)calloc(entry_count, sizeof(WGPUBindGroupEntry));
    if (!entries && entry_count > 0) NAPI_THROW(env, "createBindGroup: out of memory");

    for (uint32_t i = 0; i < entry_count; i++) {
        napi_value elem;
        napi_value resource;
        napi_get_element(env, entries_array, i, &elem);
        entries[i].binding = get_uint32_prop(env, elem, "binding");
        resource = get_prop(env, elem, "resource");
        if (has_prop(env, resource, "buffer")) entries[i].buffer = unwrap_typed_ptr(env, get_prop(env, resource, "buffer"), DOE_HANDLE_BUFFER);
        if (has_prop(env, resource, "sampler")) entries[i].sampler = unwrap_typed_ptr(env, get_prop(env, resource, "sampler"), DOE_HANDLE_SAMPLER);
        if (has_prop(env, resource, "textureView")) entries[i].textureView = unwrap_typed_ptr(env, get_prop(env, resource, "textureView"), DOE_HANDLE_TEXTURE_VIEW);
        if (has_prop(env, resource, "offset")) entries[i].offset = (uint64_t)get_int64_prop(env, resource, "offset");
        entries[i].size = has_prop(env, resource, "size") ? (uint64_t)get_int64_prop(env, resource, "size") : WGPU_WHOLE_SIZE;
    }

    char label_buf[256] = {0};
    WGPUBindGroupDescriptor desc = {
        .nextInChain = NULL,
        .label = nd_read_label_buf(env, argv[0], label_buf, sizeof(label_buf)),
        .layout = layout,
        .entryCount = entry_count,
        .entries = entries,
    };
    WGPUBindGroup group = pfn_wgpuDeviceCreateBindGroup(device, &desc);
    free(entries);
    if (!group) NAPI_THROW(env, "createBindGroup failed");
    return create_native_direct_bind_group_object(env, group);
}

napi_value native_direct_device_create_pipeline_layout(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1];
    napi_value this_arg;
    napi_get_cb_info(env, info, &argc, argv, &this_arg, NULL);
    if (argc < 1) NAPI_THROW(env, "createPipelineLayout requires a descriptor");
    WGPUDevice device = native_direct_unwrap_typed_external_prop(env, this_arg, DOE_DIRECT_NATIVE, DOE_HANDLE_DEVICE);
    if (!device) NAPI_THROW(env, "Invalid device");

    napi_value layouts_array = get_prop(env, argv[0], "bindGroupLayouts");
    uint32_t layout_count = 0;
    napi_get_array_length(env, layouts_array, &layout_count);
    WGPUBindGroupLayout* layouts = (WGPUBindGroupLayout*)calloc(layout_count, sizeof(WGPUBindGroupLayout));
    if (!layouts && layout_count > 0) NAPI_THROW(env, "createPipelineLayout: out of memory");
    for (uint32_t i = 0; i < layout_count; i++) {
        napi_value elem;
        napi_get_element(env, layouts_array, i, &elem);
        layouts[i] = unwrap_typed_ptr(env, elem, DOE_HANDLE_BIND_GROUP_LAYOUT);
    }

    char label_buf[256] = {0};
    uint32_t immediate_size = 0;
    if (has_prop(env, argv[0], "immediateSize") && prop_type(env, argv[0], "immediateSize") == napi_number) {
        napi_get_value_uint32(env, get_prop(env, argv[0], "immediateSize"), &immediate_size);
    }

    WGPUPipelineLayoutDescriptor desc = {
        .nextInChain = NULL,
        .label = nd_read_label_buf(env, argv[0], label_buf, sizeof(label_buf)),
        .bindGroupLayoutCount = layout_count,
        .bindGroupLayouts = layouts,
        .immediateSize = immediate_size,
    };
    WGPUPipelineLayout pipeline_layout = pfn_wgpuDeviceCreatePipelineLayout(device, &desc);
    free(layouts);
    if (!pipeline_layout) NAPI_THROW(env, "createPipelineLayout failed");
    return create_native_direct_pipeline_layout_object(env, pipeline_layout);
}

napi_value native_direct_device_create_command_encoder(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value argv[1];
    napi_value this_arg;
    napi_get_cb_info(env, info, &argc, argv, &this_arg, NULL);
    NativeDirectHandleCache* device_cache = native_direct_get_typed_handle_cache(env, this_arg, DOE_HANDLE_DEVICE);
    WGPUDevice device = device_cache ? (WGPUDevice)device_cache->native : native_direct_unwrap_typed_external_prop(env, this_arg, DOE_DIRECT_NATIVE, DOE_HANDLE_DEVICE);
    if (!device) NAPI_THROW(env, "Invalid device");

    char label_buf[256] = {0};
    napi_valuetype desc_vt = napi_undefined;
    if (argc >= 1) napi_typeof(env, argv[0], &desc_vt);
    WGPUCommandEncoderDescriptor desc = {
        .nextInChain = NULL,
        .label = (desc_vt == napi_object) ? nd_read_label_buf(env, argv[0], label_buf, sizeof(label_buf)) : (WGPUStringView){0},
    };
    WGPUCommandEncoder encoder = pfn_wgpuDeviceCreateCommandEncoder(device, &desc);
    if (!encoder) NAPI_THROW(env, "createCommandEncoder failed");
    return create_native_direct_command_encoder_object(env, encoder);
}

napi_value native_direct_device_destroy(napi_env env, napi_callback_info info) {
    size_t argc = 0;
    napi_value this_arg;
    napi_get_cb_info(env, info, &argc, NULL, &this_arg, NULL);
    NativeDirectHandleCache* device_cache = native_direct_get_typed_handle_cache(env, this_arg, DOE_HANDLE_DEVICE);
    WGPUDevice device = device_cache ? (WGPUDevice)device_cache->native : native_direct_unwrap_typed_external_prop(env, this_arg, DOE_DIRECT_NATIVE, DOE_HANDLE_DEVICE);
    if (device) {
        doe_detach_and_release_device(env, device);
        native_direct_set_external_prop(env, this_arg, DOE_DIRECT_NATIVE, NULL);
        if (device_cache) device_cache->native = NULL;
    }
    if (has_prop(env, this_arg, "queue")) {
        napi_value queue_obj = get_prop(env, this_arg, "queue");
        NativeDirectQueueCache* queue_cache = native_direct_get_queue_cache(env, queue_obj);
        WGPUQueue queue = queue_cache ? queue_cache->queue : native_direct_unwrap_typed_external_prop(env, queue_obj, DOE_DIRECT_NATIVE, DOE_HANDLE_QUEUE);
        native_direct_set_external_prop(env, queue_obj, DOE_DIRECT_NATIVE, NULL);
        native_direct_set_external_prop(env, queue_obj, DOE_DIRECT_QUEUE_NATIVE, NULL);
        if (queue_cache) queue_cache->queue = NULL;
        if (queue) pfn_wgpuQueueRelease(queue);
    }
    napi_value undefined_value;
    napi_get_undefined(env, &undefined_value);
    return undefined_value;
}
