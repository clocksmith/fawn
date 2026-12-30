/* SPDX-License-Identifier: MIT */
#include "doe_napi_internal.h"

napi_value doe_compute_program_contract_version(napi_env env, napi_callback_info info) {
    (void)info;
    CHECK_LIB_LOADED(env);
    const uint32_t unsupported_contract = 0;
    napi_value result;
    napi_create_uint32(env, pfn_doeNativeComputeProgramContractVersion ? pfn_doeNativeComputeProgramContractVersion() : unsupported_contract, &result);
    return result;
}

/* ================================================================
 * Device capabilities: limits, features
 * ================================================================ */

typedef struct {
    const char* name;
    size_t offset;
} LimitFieldSpec;

static void set_obj_u32(napi_env env, napi_value obj, const char* name, uint32_t value) {
    napi_value v;
    napi_create_uint32(env, value, &v);
    napi_set_named_property(env, obj, name, v);
}

static void set_obj_bool(napi_env env, napi_value obj, const char* name, bool value) {
    napi_value v;
    napi_get_boolean(env, value, &v);
    napi_set_named_property(env, obj, name, v);
}

static void set_obj_utf8(napi_env env, napi_value obj, const char* name, const char* value) {
    napi_value v;
    napi_create_string_utf8(env, value ? value : "", NAPI_AUTO_LENGTH, &v);
    napi_set_named_property(env, obj, name, v);
}

napi_value create_limits_object(napi_env env, const WGPULimits* limits) {
    static const LimitFieldSpec u32_fields[] = {
        { "maxTextureDimension1D", offsetof(WGPULimits, maxTextureDimension1D) },
        { "maxTextureDimension2D", offsetof(WGPULimits, maxTextureDimension2D) },
        { "maxTextureDimension3D", offsetof(WGPULimits, maxTextureDimension3D) },
        { "maxTextureArrayLayers", offsetof(WGPULimits, maxTextureArrayLayers) },
        { "maxBindGroups", offsetof(WGPULimits, maxBindGroups) },
        { "maxBindGroupsPlusVertexBuffers", offsetof(WGPULimits, maxBindGroupsPlusVertexBuffers) },
        { "maxBindingsPerBindGroup", offsetof(WGPULimits, maxBindingsPerBindGroup) },
        { "maxDynamicUniformBuffersPerPipelineLayout", offsetof(WGPULimits, maxDynamicUniformBuffersPerPipelineLayout) },
        { "maxDynamicStorageBuffersPerPipelineLayout", offsetof(WGPULimits, maxDynamicStorageBuffersPerPipelineLayout) },
        { "maxSampledTexturesPerShaderStage", offsetof(WGPULimits, maxSampledTexturesPerShaderStage) },
        { "maxSamplersPerShaderStage", offsetof(WGPULimits, maxSamplersPerShaderStage) },
        { "maxStorageBuffersPerShaderStage", offsetof(WGPULimits, maxStorageBuffersPerShaderStage) },
        { "maxStorageTexturesPerShaderStage", offsetof(WGPULimits, maxStorageTexturesPerShaderStage) },
        { "maxUniformBuffersPerShaderStage", offsetof(WGPULimits, maxUniformBuffersPerShaderStage) },
        { "minUniformBufferOffsetAlignment", offsetof(WGPULimits, minUniformBufferOffsetAlignment) },
        { "minStorageBufferOffsetAlignment", offsetof(WGPULimits, minStorageBufferOffsetAlignment) },
        { "maxVertexBuffers", offsetof(WGPULimits, maxVertexBuffers) },
        { "maxVertexAttributes", offsetof(WGPULimits, maxVertexAttributes) },
        { "maxVertexBufferArrayStride", offsetof(WGPULimits, maxVertexBufferArrayStride) },
        { "maxInterStageShaderVariables", offsetof(WGPULimits, maxInterStageShaderVariables) },
        { "maxColorAttachments", offsetof(WGPULimits, maxColorAttachments) },
        { "maxColorAttachmentBytesPerSample", offsetof(WGPULimits, maxColorAttachmentBytesPerSample) },
        { "maxComputeWorkgroupStorageSize", offsetof(WGPULimits, maxComputeWorkgroupStorageSize) },
        { "maxComputeInvocationsPerWorkgroup", offsetof(WGPULimits, maxComputeInvocationsPerWorkgroup) },
        { "maxComputeWorkgroupSizeX", offsetof(WGPULimits, maxComputeWorkgroupSizeX) },
        { "maxComputeWorkgroupSizeY", offsetof(WGPULimits, maxComputeWorkgroupSizeY) },
        { "maxComputeWorkgroupSizeZ", offsetof(WGPULimits, maxComputeWorkgroupSizeZ) },
        { "maxComputeWorkgroupsPerDimension", offsetof(WGPULimits, maxComputeWorkgroupsPerDimension) },
        { "maxImmediateSize", offsetof(WGPULimits, maxImmediateSize) },
        { "maxStorageBuffersInVertexStage", offsetof(WGPULimits, maxStorageBuffersPerShaderStage) },
        { "maxStorageBuffersInFragmentStage", offsetof(WGPULimits, maxStorageBuffersPerShaderStage) },
        { "maxStorageTexturesInVertexStage", offsetof(WGPULimits, maxStorageTexturesPerShaderStage) },
        { "maxStorageTexturesInFragmentStage", offsetof(WGPULimits, maxStorageTexturesPerShaderStage) },
    };
    static const LimitFieldSpec u64_fields[] = {
        { "maxUniformBufferBindingSize", offsetof(WGPULimits, maxUniformBufferBindingSize) },
        { "maxStorageBufferBindingSize", offsetof(WGPULimits, maxStorageBufferBindingSize) },
        { "maxBufferSize", offsetof(WGPULimits, maxBufferSize) },
    };

    napi_value obj;
    napi_create_object(env, &obj);
    const char* base = (const char*)limits;
    for (size_t i = 0; i < sizeof(u32_fields) / sizeof(u32_fields[0]); i++) {
        uint32_t value = 0;
        memcpy(&value, base + u32_fields[i].offset, sizeof(value));
        set_obj_u32(env, obj, u32_fields[i].name, value);
    }
    for (size_t i = 0; i < sizeof(u64_fields) / sizeof(u64_fields[0]); i++) {
        uint64_t value = 0;
        napi_value v;
        memcpy(&value, base + u64_fields[i].offset, sizeof(value));
        napi_create_double(env, (double)value, &v);
        napi_set_named_property(env, obj, u64_fields[i].name, v);
    }
    return obj;
}

static napi_value query_handle_limits_object(
    napi_env env,
    napi_callback_info info,
    const char* null_msg,
    uint32_t (*fn)(void*, void*)
) {
    NAPI_ASSERT_ARGC(env, info, 1);
    CHECK_LIB_LOADED(env);
    void* handle = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_ADAPTER | DOE_HANDLE_DEVICE);
    if (!handle) NAPI_THROW(env, null_msg);
    WGPULimits limits;
    memset(&limits, 0, sizeof(limits));
    if (!fn || fn(handle, &limits) != WGPU_STATUS_SUCCESS) {
        napi_value ret;
        napi_get_null(env, &ret);
        return ret;
    }
    return create_limits_object(env, &limits);
}

napi_value doe_device_get_limits(napi_env env, napi_callback_info info) {
    uint32_t (*fn)(WGPUDevice, void*) = pfn_doeNativeDeviceGetLimits ? pfn_doeNativeDeviceGetLimits : pfn_wgpuDeviceGetLimits;
    return query_handle_limits_object(env, info, "deviceGetLimits: null device", fn);
}

napi_value doe_adapter_get_limits(napi_env env, napi_callback_info info) {
    uint32_t (*fn)(WGPUAdapter, void*) = pfn_doeNativeAdapterGetLimits ? pfn_doeNativeAdapterGetLimits : pfn_wgpuAdapterGetLimits;
    return query_handle_limits_object(env, info, "adapterGetLimits: null adapter", fn);
}

static napi_value query_handle_has_feature(
    napi_env env,
    napi_callback_info info,
    uint32_t (*fn)(void*, uint32_t)
) {
    NAPI_ASSERT_ARGC(env, info, 2);
    CHECK_LIB_LOADED(env);
    void* handle = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_ADAPTER | DOE_HANDLE_DEVICE);
    uint32_t feature = 0;
    napi_get_value_uint32(env, _args[1], &feature);
    napi_value ret;
    napi_get_boolean(env, fn != NULL && fn(handle, feature) != 0, &ret);
    return ret;
}

napi_value doe_device_has_feature(napi_env env, napi_callback_info info) {
    uint32_t (*fn)(WGPUDevice, uint32_t) = pfn_doeNativeDeviceHasFeature ? pfn_doeNativeDeviceHasFeature : pfn_wgpuDeviceHasFeature;
    return query_handle_has_feature(env, info, fn);
}

napi_value doe_adapter_has_feature(napi_env env, napi_callback_info info) {
    uint32_t (*fn)(WGPUAdapter, uint32_t) = pfn_doeNativeAdapterHasFeature ? pfn_doeNativeAdapterHasFeature : pfn_wgpuAdapterHasFeature;
    return query_handle_has_feature(env, info, fn);
}

/* Instance-level WGSL language feature query. Both providers export the
 * webgpu.h procedure; a provider without it throws rather than reporting none. */
napi_value doe_instance_has_wgsl_language_feature(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 2);
    CHECK_LIB_LOADED(env);
    if (!pfn_wgpuInstanceHasWGSLLanguageFeature) {
        NAPI_THROW(env, "instanceHasWGSLLanguageFeature: provider does not export wgpuInstanceHasWGSLLanguageFeature");
    }
    WGPUInstance instance = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_INSTANCE);
    uint32_t feature;
    napi_get_value_uint32(env, _args[1], &feature);
    napi_value ret;
    napi_get_boolean(env, pfn_wgpuInstanceHasWGSLLanguageFeature(instance, feature) != 0, &ret);
    return ret;
}

/* Returns the preferred swapchain format string for the bound adapter.
 * Falls back to "bgra8unorm" (Metal swapchain default) when the native
 * symbol is absent. */
napi_value doe_get_preferred_canvas_format(napi_env env, napi_callback_info info) {
    size_t argc = 0;
    napi_value this_arg;
    napi_get_cb_info(env, info, &argc, NULL, &this_arg, NULL);
    if (!pfn_doeNativeAdapterGetPreferredCanvasFormat) {
        napi_value result;
        napi_create_string_utf8(env, "bgra8unorm", NAPI_AUTO_LENGTH, &result);
        return result;
    }
    NativeDirectHandleCache* cache = native_direct_get_typed_handle_cache(env, this_arg, DOE_HANDLE_ADAPTER);
    void* adapter = cache ? cache->native : native_direct_unwrap_typed_external_prop(env, this_arg, DOE_DIRECT_NATIVE, DOE_HANDLE_ADAPTER);
    if (!adapter) NAPI_THROW(env, "Invalid adapter");
    uint32_t fmt = pfn_doeNativeAdapterGetPreferredCanvasFormat(adapter);
    const char* name = texture_format_u32_to_string(fmt);
    if (name) {
        napi_value result;
        napi_create_string_utf8(env, name, NAPI_AUTO_LENGTH, &result);
        return result;
    }
    napi_value result;
    napi_create_uint32(env, fmt, &result);
    return result;
}

/* ================================================================
 * Error scope
 * ================================================================ */

static void pop_error_scope_callback(uint32_t error_type, WGPUStringView message, void* userdata1, void* userdata2) {
    (void)userdata2;
    DevicePopErrorScopeResult* result = (DevicePopErrorScopeResult*)userdata1;
    result->done = 1;
    result->error_type = error_type;
    copy_string_view_message(message, result->message, sizeof(result->message));
}

napi_value doe_device_push_error_scope(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 2);
    CHECK_LIB_LOADED(env);
    if (!pfn_doeNativeDevicePushErrorScope && !pfn_wgpuDevicePushErrorScope) NAPI_THROW(env, "devicePushErrorScope not available");
    WGPUDevice device = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_DEVICE);
    if (!device) NAPI_THROW(env, "Invalid device");
    uint32_t filter = 0;
    napi_get_value_uint32(env, _args[1], &filter);
    if (pfn_doeNativeDevicePushErrorScope) {
        pfn_doeNativeDevicePushErrorScope(device, filter);
    } else {
        pfn_wgpuDevicePushErrorScope(device, filter);
    }
    return NULL;
}

napi_value doe_device_pop_error_scope(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 1);
    CHECK_LIB_LOADED(env);
    if (!pfn_doeNativeDevicePopErrorScope && !pfn_wgpuDevicePopErrorScope) NAPI_THROW(env, "devicePopErrorScope not available");
    WGPUDevice device = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_DEVICE);
    if (!device) NAPI_THROW(env, "Invalid device");

    DevicePopErrorScopeResult result = {0};
    if (pfn_doeNativeDevicePopErrorScope) {
        WGPUPopErrorScopeCallbackInfo2 cb_info = {
            .next_in_chain = NULL,
            .mode = WGPU_CALLBACK_MODE_ALLOW_PROCESS_EVENTS,
            .callback = pop_error_scope_callback,
            .userdata1 = &result,
            .userdata2 = NULL,
        };
        pfn_doeNativeDevicePopErrorScope(device, cb_info); /* The Doe entry delivers in the call. */
    } else {
        result.done = doe_standard_pop_error_scope(device, &result.error_type, result.message, sizeof(result.message));
    }
    if (!result.done) {
        NAPI_THROW(env, "popErrorScope: no active error scope");
    }
    if (result.error_type == 0x00000001) {
        return NULL;
    }

    napi_value out, type_val, message_val;
    napi_create_object(env, &out);
    napi_create_string_utf8(env, error_type_string(result.error_type), NAPI_AUTO_LENGTH, &type_val);
    napi_create_string_utf8(env, result.message, NAPI_AUTO_LENGTH, &message_val);
    napi_set_named_property(env, out, "type", type_val);
    napi_set_named_property(env, out, "message", message_val);
    return out;
}

napi_value doe_device_set_uncaptured_error_callback(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 2);
    CHECK_LIB_LOADED(env);
    if (!pfn_doeNativeDeviceSetUncapturedErrorCallback) {
        napi_value result;
        napi_get_boolean(env, false, &result);
        return result;
    }
    WGPUDevice device = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_DEVICE);
    if (!device) NAPI_THROW(env, "Invalid device");

    DeviceCallbackBinding* old = binding_take(&doe_env_state(env)->uncaptured_bindings, device);
    ProviderErrorEntry* pending = NULL;
    if (old) {
        pfn_doeNativeDeviceSetUncapturedErrorCallback(device, NULL, NULL, NULL);
        pending = provider_error_log_take(&old->log);
        release_binding(old);
    }

    napi_valuetype cb_type;
    napi_typeof(env, _args[1], &cb_type);
    if (cb_type == napi_null || cb_type == napi_undefined) {
        provider_error_log_free(pending);
        return NULL;
    }
    if (cb_type != napi_function) {
        provider_error_log_free(pending);
        NAPI_THROW(env, "deviceSetUncapturedErrorCallback requires a function or null");
    }

    DeviceCallbackBinding* binding = create_device_callback_binding(
        env, device, _args[1], "doeDeviceUncapturedError", js_call_uncaptured_error, NULL);
    if (!binding) {
        provider_error_log_free(pending);
        NAPI_THROW(env, "Failed to create uncaptured-error callback bridge");
    }
    /* A replaced binding hands over the errors JS has not taken yet. */
    for (ProviderErrorEntry* entry = pending; entry;) {
        ProviderErrorEntry* next = entry->next;
        entry->next = NULL;
        provider_error_log_append(&binding->log, entry);
        entry = next;
    }
    binding_insert(&doe_env_state(env)->uncaptured_bindings, binding);
    pfn_doeNativeDeviceSetUncapturedErrorCallback(device, uncaptured_error_native_callback, binding, NULL);
    napi_value result;
    napi_get_boolean(env, true, &result);
    return result;
}

/* Counts provider errors across devices. JS reads it through
 * providerErrorSequence() without a call: a changed value means some device's
 * log may hold errors. */
static _Atomic uint32_t g_provider_error_sequence = 0;

void doe_provider_error_sequence_advance(void) {
    atomic_fetch_add(&g_provider_error_sequence, 1u);
}

/* providerErrorSequence() -> a Uint32Array of length 1 over the counter, or
 * null when the runtime refuses external memory. */
napi_value doe_provider_error_sequence(napi_env env, napi_callback_info info) {
    (void)info;
    napi_value buffer, result;
    if (napi_create_external_arraybuffer(env, (void*)&g_provider_error_sequence,
            sizeof(g_provider_error_sequence), NULL, NULL, &buffer) != napi_ok ||
        napi_create_typedarray(env, napi_uint32_array, 1, buffer, 0, &result) != napi_ok) {
        napi_get_null(env, &result);
    }
    return result;
}

/* deviceTakeErrors(device) -> [{type, message}] the provider reported since
 * the last take, in report order; empty when the device has no binding. */
napi_value doe_device_take_errors(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 1);
    void* device = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_DEVICE);
    if (!device) NAPI_THROW(env, "Invalid device");
    ProviderErrorEntry* entries = NULL;
    for (DeviceCallbackBinding* binding = doe_env_state(env)->uncaptured_bindings; binding; binding = binding->next) {
        if (binding->device != device) continue;
        entries = provider_error_log_take(&binding->log);
        break;
    }
    napi_value result;
    napi_create_array(env, &result);
    uint32_t index = 0;
    for (ProviderErrorEntry* entry = entries; entry; entry = entry->next) {
        napi_value item;
        napi_create_object(env, &item);
        set_obj_utf8(env, item, "type", error_type_string(entry->type));
        set_obj_utf8(env, item, "message", entry->message);
        napi_set_element(env, result, index++, item);
    }
    provider_error_log_free(entries);
    return result;
}

napi_value doe_device_register_lost_callback(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 2);
    CHECK_LIB_LOADED(env);
    if (!pfn_doeNativeDeviceRegisterLostCallback) {
        napi_value result;
        napi_get_boolean(env, false, &result);
        return result;
    }
    WGPUDevice device = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_DEVICE);
    if (!device) NAPI_THROW(env, "Invalid device");

    napi_valuetype cb_type;
    napi_typeof(env, _args[1], &cb_type);
    if (cb_type != napi_function) {
        NAPI_THROW(env, "deviceRegisterLostCallback requires a function");
    }

    DeviceCallbackBinding* binding = create_device_callback_binding(
        env, device, _args[1], "doeDeviceLost", js_call_lost_callback, NULL);
    if (!binding) NAPI_THROW(env, "Failed to create device-lost callback bridge");

    DeviceCallbackBinding* old = binding_take(&doe_env_state(env)->lost_bindings, device);
    pfn_doeNativeDeviceRegisterLostCallback(device, NULL, NULL);
    if (old) release_binding(old);

    binding_insert(&doe_env_state(env)->lost_bindings, binding);
    pfn_doeNativeDeviceRegisterLostCallback(device, lost_native_callback, binding);
    napi_value result;
    napi_get_boolean(env, true, &result);
    return result;
}

/* ================================================================
 * Adapter info and shader module compilation info
 * ================================================================ */

static size_t adapter_info_string_len(WGPUStringView view) {
    return view.length == WGPU_STRLEN ? NAPI_AUTO_LENGTH : view.length;
}

static void set_adapter_info_string_prop(napi_env env, napi_value obj, const char* name, WGPUStringView view) {
    napi_value value;
    const char* data = view.data ? view.data : "";
    napi_create_string_utf8(env, data, adapter_info_string_len(view), &value);
    napi_set_named_property(env, obj, name, value);
}

/* WebGPU's fallback adapter is the CPU implementation (WGPUAdapterType_CPU).
 * The doeNative info fast path carries no adapter type, so it is read from
 * the standard info when the provider exports it. */
static bool adapter_is_cpu(void* adapter) {
    if (!pfn_wgpuAdapterGetInfo) return false;
    WGPUAdapterInfo view;
    memset(&view, 0, sizeof(view));
    if (pfn_wgpuAdapterGetInfo(adapter, &view) != WGPU_STATUS_SUCCESS) return false;
    const bool cpu = view.adapterType == 0x00000003u;
    if (pfn_wgpuAdapterInfoFreeMembers) pfn_wgpuAdapterInfoFreeMembers(view);
    return cpu;
}

napi_value doe_adapter_get_info(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 1);
    CHECK_LIB_LOADED(env);
    return create_adapter_info_object(env, unwrap_typed_ptr(env, _args[0], DOE_HANDLE_ADAPTER));
}

/* Report only the standard provider's observed value, including the private-info path. */
static void set_observed_adapter_backend(napi_env env, napi_value object, void* adapter) {
    WGPUAdapterInfo standard_info;
    memset(&standard_info, 0, sizeof(standard_info));
    if (!pfn_wgpuAdapterGetInfo
        || pfn_wgpuAdapterGetInfo(adapter, &standard_info) != WGPU_STATUS_SUCCESS) return;
    set_obj_u32(env, object, "backendType", standard_info.backendType);
    if (pfn_wgpuAdapterInfoFreeMembers) pfn_wgpuAdapterInfoFreeMembers(standard_info);
}

static void set_adapter_info_common(
    napi_env env,
    napi_value obj,
    bool is_fallback,
    uint32_t sg_min,
    uint32_t sg_max
) {
    set_obj_bool(env, obj, "isFallbackAdapter", is_fallback);
    set_obj_u32(env, obj, "subgroupMinSize", sg_min);
    set_obj_u32(env, obj, "subgroupMaxSize", sg_max);
}

static void set_adapter_pci_identity(
    napi_env env,
    napi_value obj,
    void* adapter,
    uint32_t vendor_id,
    uint32_t device_id,
    bool emit_ids_without_native
) {
    uint32_t driver_version = 0;
    const bool has_native = pfn_doeNativeAdapterGetPciIdentity != NULL;
    if (has_native) {
        pfn_doeNativeAdapterGetPciIdentity(adapter, &vendor_id, &device_id, &driver_version);
    }
    if (has_native || emit_ids_without_native) {
        set_obj_u32(env, obj, "vendorID", vendor_id);
        set_obj_u32(env, obj, "deviceID", device_id);
    }
    if (has_native) {
        set_obj_u32(env, obj, "driverVersion", driver_version);
    }
}

napi_value create_adapter_info_object(napi_env env, void* adapter) {
    if (!adapter) NAPI_THROW(env, "Invalid adapter");
    napi_value obj;
    napi_create_object(env, &obj);
    set_observed_adapter_backend(env, obj, adapter);
    set_obj_utf8(env, obj, "vendor", "");
    set_obj_utf8(env, obj, "architecture", "");
    set_obj_utf8(env, obj, "device", "");
    set_obj_utf8(env, obj, "description", "");
    set_adapter_info_common(env, obj, false, 0, 0);

    const char* vendor = "";
    const char* arch = "";
    const char* device = "";
    const char* desc = "";
    char* block = NULL;
    if (pfn_doeNativeAdapterGetInfo && pfn_doeNativeAdapterFreeInfo) {
        pfn_doeNativeAdapterGetInfo(adapter, &vendor, &arch, &device, &desc, &block);
    }
    if (block && pfn_doeNativeAdapterFreeInfo) {
        set_obj_utf8(env, obj, "vendor", vendor);
        set_obj_utf8(env, obj, "architecture", arch);
        set_obj_utf8(env, obj, "device", device);
        set_obj_utf8(env, obj, "description", desc);
        set_adapter_info_common(env, obj, adapter_is_cpu(adapter), 32, 32);
        set_adapter_pci_identity(env, obj, adapter, 0, 0, false);
        pfn_doeNativeAdapterFreeInfo(block);
        return obj;
    }

    WGPUAdapterInfo info_view;
    memset(&info_view, 0, sizeof(info_view));
    info_view.vendor.length = WGPU_STRLEN;
    info_view.architecture.length = WGPU_STRLEN;
    info_view.device.length = WGPU_STRLEN;
    info_view.description.length = WGPU_STRLEN;
    if (pfn_wgpuAdapterGetInfo && pfn_wgpuAdapterGetInfo(adapter, &info_view) == WGPU_STATUS_SUCCESS) {
        set_adapter_info_string_prop(env, obj, "vendor", info_view.vendor);
        set_adapter_info_string_prop(env, obj, "architecture", info_view.architecture);
        set_adapter_info_string_prop(env, obj, "device", info_view.device);
        set_adapter_info_string_prop(env, obj, "description", info_view.description);
        /* WebGPU's fallback adapter is the CPU implementation (WGPUAdapterType_CPU). */
        set_adapter_info_common(
            env, obj, info_view.adapterType == 0x00000003u,
            info_view.subgroupMinSize, info_view.subgroupMaxSize);
        /* PCI identity for providers without the Doe info block: the standard
         * IDs, or the Doe extension when exported, which also reports the
         * driver's version. driverVersion stays absent without it. */
        set_adapter_pci_identity(env, obj, adapter, info_view.vendorID, info_view.deviceID, true);
        if (pfn_wgpuAdapterInfoFreeMembers) {
            pfn_wgpuAdapterInfoFreeMembers(info_view);
        }
    }
    return obj;
}

/* doe_shader_module_get_compilation_info moved to doe_napi_shader.c */

/* ================================================================
 * Sampler
 * ================================================================ */

napi_value doe_create_sampler(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 2);
    CHECK_LIB_LOADED(env);
    WGPUDevice device = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_DEVICE);
    if (!device) NAPI_THROW(env, "Invalid device");

    WGPUSamplerDescriptor desc;
    memset(&desc, 0, sizeof(desc));
    desc.lodMaxClamp = 32.0f;
    desc.maxAnisotropy = 1;

    char* label_str = NULL;
    size_t label_len = 0;
    napi_valuetype desc_type;
    napi_typeof(env, _args[1], &desc_type);
    if (desc_type == napi_object) {
        if (has_prop(env, _args[1], "label"))
            label_str = dup_string_value(env, get_prop(env, _args[1], "label"), &label_len);
        if (has_prop(env, _args[1], "magFilter"))
            desc.magFilter = filter_mode_from_string(env, get_prop(env, _args[1], "magFilter"));
        if (has_prop(env, _args[1], "minFilter"))
            desc.minFilter = filter_mode_from_string(env, get_prop(env, _args[1], "minFilter"));
        if (has_prop(env, _args[1], "mipmapFilter"))
            desc.mipmapFilter = filter_mode_from_string(env, get_prop(env, _args[1], "mipmapFilter"));
        if (has_prop(env, _args[1], "addressModeU"))
            desc.addressModeU = address_mode_from_string(env, get_prop(env, _args[1], "addressModeU"));
        if (has_prop(env, _args[1], "addressModeV"))
            desc.addressModeV = address_mode_from_string(env, get_prop(env, _args[1], "addressModeV"));
        if (has_prop(env, _args[1], "addressModeW"))
            desc.addressModeW = address_mode_from_string(env, get_prop(env, _args[1], "addressModeW"));
        if (has_prop(env, _args[1], "lodMinClamp"))
            desc.lodMinClamp = (float)get_double_prop(env, _args[1], "lodMinClamp");
        if (has_prop(env, _args[1], "lodMaxClamp"))
            desc.lodMaxClamp = (float)get_double_prop(env, _args[1], "lodMaxClamp");
        if (has_prop(env, _args[1], "compare"))
            desc.compare = compare_func_from_value(env, get_prop(env, _args[1], "compare"));
        if (has_prop(env, _args[1], "maxAnisotropy"))
            desc.maxAnisotropy = (uint16_t)get_uint32_prop(env, _args[1], "maxAnisotropy");
    }
    desc.label.data = label_str;
    desc.label.length = label_str ? label_len : 0;

    WGPUSampler sampler = pfn_wgpuDeviceCreateSampler(device, &desc);
    free(label_str);
    if (!sampler) NAPI_RETURN_PROVIDER_REJECTED(env);
    return wrap_typed_ptr(env, sampler, DOE_HANDLE_SAMPLER);
}

napi_value doe_sampler_release(napi_env env, napi_callback_info info) {
    return release_handle_argument(env, info, DOE_HANDLE_SAMPLER);
}

/* ================================================================
 * Texture and texture view
 * ================================================================ */

napi_value doe_create_texture(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 2);
    CHECK_LIB_LOADED(env);
    WGPUDevice device = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_DEVICE);
    if (!device) NAPI_THROW(env, "Invalid device");

    char* label_str = NULL;
    size_t label_len = 0;
    if (has_prop(env, _args[1], "label"))
        label_str = dup_string_value(env, get_prop(env, _args[1], "label"), &label_len);

    WGPUTextureDescriptor desc;
    memset(&desc, 0, sizeof(desc));
    desc.label.data = label_str;
    desc.label.length = label_str ? label_len : 0;
    desc.format = texture_format_from_string(env, get_prop(env, _args[1], "format"));
    desc.size.width = get_uint32_prop(env, _args[1], "width");
    desc.size.height = get_uint32_prop(env, _args[1], "height");
    desc.size.depthOrArrayLayers = 1;
    if (has_prop(env, _args[1], "depthOrArrayLayers"))
        desc.size.depthOrArrayLayers = get_uint32_prop(env, _args[1], "depthOrArrayLayers");
    desc.usage = (uint64_t)get_int64_prop(env, _args[1], "usage");
    desc.mipLevelCount = 1;
    if (has_prop(env, _args[1], "mipLevelCount"))
        desc.mipLevelCount = get_uint32_prop(env, _args[1], "mipLevelCount");
    desc.sampleCount = 1;
    if (has_prop(env, _args[1], "sampleCount"))
        desc.sampleCount = get_uint32_prop(env, _args[1], "sampleCount");
    desc.dimension = 2; /* WGPUTextureDimension_2D */
    if (has_prop(env, _args[1], "dimension"))
        desc.dimension = get_uint32_prop(env, _args[1], "dimension");

    uint32_t* view_formats = NULL;
    uint32_t view_format_count = 0;
    if (has_prop(env, _args[1], "viewFormats")) {
        napi_value vf_arr = get_prop(env, _args[1], "viewFormats");
        bool vf_is_array = false;
        napi_is_array(env, vf_arr, &vf_is_array);
        if (vf_is_array) {
            napi_get_array_length(env, vf_arr, &view_format_count);
            if (view_format_count > 0) {
                view_formats = (uint32_t*)calloc(view_format_count, sizeof(uint32_t));
                for (uint32_t i = 0; i < view_format_count; i++) {
                    napi_value elem;
                    napi_get_element(env, vf_arr, i, &elem);
                    view_formats[i] = texture_format_from_string(env, elem);
                }
            }
        }
    }
    desc.viewFormatCount = (size_t)view_format_count;
    desc.viewFormats = view_formats;

    /* textureBindingViewDimension: string → enum, defaults to matching dimension */
    if (has_prop(env, _args[1], "textureBindingViewDimension"))
        desc.textureBindingViewDimension = texture_view_dimension_from_string(
            env, get_prop(env, _args[1], "textureBindingViewDimension"));

    WGPUTexture tex = pfn_wgpuDeviceCreateTexture(device, &desc);
    free(view_formats);
    free(label_str);
    if (!tex) NAPI_RETURN_PROVIDER_REJECTED(env);
    return wrap_typed_ptr(env, tex, DOE_HANDLE_TEXTURE);
}

napi_value doe_texture_create_view(napi_env env, napi_callback_info info) {
    size_t argc = 3;
    napi_value argv[3];
    napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
    CHECK_LIB_LOADED(env);
    if (argc < 1) NAPI_THROW(env, "textureCreateView requires texture");
    WGPUTexture tex = unwrap_typed_ptr(env, argv[0], DOE_HANDLE_TEXTURE);
    if (!tex) NAPI_THROW(env, "Invalid texture");

    /* Build a view descriptor when one is provided (argv[1] or argv[2]). */
    napi_value desc_arg = NULL;
    for (size_t i = 1; i < argc; i++) {
        napi_valuetype vt; napi_typeof(env, argv[i], &vt);
        if (vt == napi_object) { desc_arg = argv[i]; break; }
    }

    WGPUTextureViewDescriptor view_desc;
    memset(&view_desc, 0, sizeof(view_desc));
    WGPUTextureComponentSwizzleDescriptor swizzle;
    const WGPUTextureViewDescriptor* view_desc_ptr = NULL;
    if (desc_arg) {
        if (has_prop(env, desc_arg, "format"))
            view_desc.format = texture_format_from_string(env, get_prop(env, desc_arg, "format"));
        if (has_prop(env, desc_arg, "dimension"))
            view_desc.dimension = get_uint32_prop(env, desc_arg, "dimension");
        if (has_prop(env, desc_arg, "baseMipLevel"))
            view_desc.baseMipLevel = get_uint32_prop(env, desc_arg, "baseMipLevel");
        if (has_prop(env, desc_arg, "mipLevelCount"))
            view_desc.mipLevelCount = get_uint32_prop(env, desc_arg, "mipLevelCount");
        if (has_prop(env, desc_arg, "baseArrayLayer"))
            view_desc.baseArrayLayer = get_uint32_prop(env, desc_arg, "baseArrayLayer");
        if (has_prop(env, desc_arg, "arrayLayerCount"))
            view_desc.arrayLayerCount = get_uint32_prop(env, desc_arg, "arrayLayerCount");
        if (has_prop(env, desc_arg, "aspect"))
            view_desc.aspect = get_uint32_prop(env, desc_arg, "aspect");
        if (has_prop(env, desc_arg, "usage"))
            view_desc.usage = (uint64_t)get_int64_prop(env, desc_arg, "usage");
        /* webgpu.h carries the swizzle in a chained descriptor, never in the view itself. */
        if (has_prop(env, desc_arg, "swizzle") && prop_type(env, desc_arg, "swizzle") == napi_string) {
            char text[8] = {0};
            size_t length = 0;
            napi_get_value_string_utf8(env, get_prop(env, desc_arg, "swizzle"), text, sizeof(text), &length);
            if (length != 4) NAPI_THROW(env, "textureCreateView: swizzle must have 4 components");
            uint32_t values[4];
            for (size_t i = 0; i < 4; i++) {
                const char* found = strchr("01rgba", text[i]);
                if (!found || !text[i]) NAPI_THROW(env, "textureCreateView: swizzle components are 0, 1, r, g, b or a");
                values[i] = (uint32_t)(found - "01rgba") + 1u; /* WGPUComponentSwizzle_Zero = 1 ... _A = 6 */
            }
            swizzle = (WGPUTextureComponentSwizzleDescriptor){
                {NULL, 0x0000000Cu /* WGPUSType_TextureComponentSwizzleDescriptor */},
                {values[0], values[1], values[2], values[3]}};
            view_desc.nextInChain = &swizzle.chain;
        }
        view_desc_ptr = &view_desc;
    }

    WGPUTextureView view = pfn_wgpuTextureCreateView(tex, view_desc_ptr);
    if (!view) NAPI_RETURN_PROVIDER_REJECTED(env);
    return wrap_typed_ptr(env, view, DOE_HANDLE_TEXTURE_VIEW);
}

napi_value doe_texture_release(napi_env env, napi_callback_info info) {
    return release_handle_argument(env, info, DOE_HANDLE_TEXTURE);
}

/* GPUTexture.destroy(): the provider marks the texture destroyed, so a later
 * submission that uses it is rejected; the caller still releases its handle. */
napi_value doe_texture_destroy(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 1);
    if (!pfn_wgpuTextureDestroy) NAPI_THROW(env, "textureDestroy not available");
    void* p = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_TEXTURE);
    if (p) pfn_wgpuTextureDestroy(p);
    return NULL;
}

napi_value doe_texture_view_release(napi_env env, napi_callback_info info) {
    return release_handle_argument(env, info, DOE_HANDLE_TEXTURE_VIEW);
}

/* ================================================================
 * QuerySet (timestamp query)
 * ================================================================ */

napi_value doe_device_create_query_set(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 3);
    CHECK_LIB_LOADED(env);
    if (!pfn_doeNativeDeviceCreateQuerySet && !pfn_wgpuDeviceCreateQuerySet)
        NAPI_THROW(env, "createQuerySet not available in loaded library");
    WGPUDevice device = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_DEVICE);
    if (!device) NAPI_THROW(env, "Invalid device");
    uint32_t query_type = 0;
    napi_get_value_uint32(env, _args[1], &query_type);
    uint32_t count = 0;
    napi_get_value_uint32(env, _args[2], &count);
    WGPUQuerySet qs;
    if (pfn_doeNativeDeviceCreateQuerySet) {
        qs = pfn_doeNativeDeviceCreateQuerySet(device, query_type, count);
    } else {
        /* Doe type codes equal WGPUQueryType_Occlusion (1) and _Timestamp (2). */
        const WGPUQuerySetDescriptor desc = {NULL, {NULL, 0}, query_type, count};
        qs = pfn_wgpuDeviceCreateQuerySet(device, &desc);
    }
    if (!qs) NAPI_RETURN_PROVIDER_REJECTED(env);
    return wrap_typed_ptr(env, qs, DOE_HANDLE_QUERY_SET);
}

napi_value doe_command_encoder_write_timestamp(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 3);
    CHECK_LIB_LOADED(env);
    if (!pfn_doeNativeCommandEncoderWriteTimestamp && !pfn_wgpuCommandEncoderWriteTimestamp)
        NAPI_THROW(env, "writeTimestamp not available in loaded library");
    WGPUCommandEncoder enc = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_COMMAND_ENCODER);
    WGPUQuerySet qs = unwrap_typed_ptr(env, _args[1], DOE_HANDLE_QUERY_SET);
    uint32_t query_index = 0;
    napi_get_value_uint32(env, _args[2], &query_index);
    if (pfn_doeNativeCommandEncoderWriteTimestamp) pfn_doeNativeCommandEncoderWriteTimestamp(enc, qs, query_index);
    else pfn_wgpuCommandEncoderWriteTimestamp(enc, qs, query_index);
    return NULL;
}

napi_value doe_command_encoder_resolve_query_set(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 6);
    CHECK_LIB_LOADED(env);
    if (!pfn_doeNativeCommandEncoderResolveQuerySet && !pfn_wgpuCommandEncoderResolveQuerySet)
        NAPI_THROW(env, "resolveQuerySet not available in loaded library");
    WGPUCommandEncoder enc = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_COMMAND_ENCODER);
    WGPUQuerySet qs = unwrap_typed_ptr(env, _args[1], DOE_HANDLE_QUERY_SET);
    uint32_t first_query = 0;
    napi_get_value_uint32(env, _args[2], &first_query);
    uint32_t query_count = 0;
    napi_get_value_uint32(env, _args[3], &query_count);
    WGPUBuffer dst = unwrap_typed_ptr(env, _args[4], DOE_HANDLE_BUFFER);
    int64_t dst_offset = 0;
    napi_get_value_int64(env, _args[5], &dst_offset);
    if (pfn_doeNativeCommandEncoderResolveQuerySet)
        pfn_doeNativeCommandEncoderResolveQuerySet(enc, qs, first_query, query_count, dst, (uint64_t)dst_offset);
    else pfn_wgpuCommandEncoderResolveQuerySet(enc, qs, first_query, query_count, dst, (uint64_t)dst_offset);
    return NULL;
}

napi_value doe_query_set_destroy(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 1);
    const bool doe_lifecycle = pfn_doeNativeQuerySetDestroy && pfn_doeNativeQuerySetRelease;
    if (!doe_lifecycle && !(pfn_wgpuQuerySetDestroy && pfn_wgpuQuerySetRelease))
        NAPI_THROW(env, "querySet.destroy: native query lifecycle unavailable; rebuild the native library");
    WGPUQuerySet qs = take_typed_ptr(env, _args[0], DOE_HANDLE_QUERY_SET);
    if (qs) {
        if (doe_lifecycle) {
            pfn_doeNativeQuerySetDestroy(qs);
            pfn_doeNativeQuerySetRelease(qs);
        } else {
            pfn_wgpuQuerySetDestroy(qs);
            pfn_wgpuQuerySetRelease(qs);
        }
    }
    return NULL;
}

/* querySetSetLabel(querySet, label): the Doe label store when the provider
 * has one, else wgpuQuerySetSetLabel; throws when neither is exported. */
napi_value doe_query_set_set_label(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 2);
    WGPUQuerySet query_set = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_QUERY_SET);
    if (!query_set) NAPI_THROW(env, "Invalid query set");
    if (!pfn_doeNativeObjectSetLabel && !pfn_wgpuQuerySetSetLabel)
        NAPI_THROW(env, "querySetSetLabel is not available in the loaded library");
    size_t label_len = 0;
    char* label = dup_string_value(env, _args[1], &label_len);
    if (!label) NAPI_THROW(env, "out of memory copying a query set label");
    if (pfn_doeNativeObjectSetLabel) pfn_doeNativeObjectSetLabel(query_set, (const uint8_t*)label, label_len);
    else pfn_wgpuQuerySetSetLabel(query_set, (WGPUStringView){label, label_len});
    free(label);
    return NULL;
}

/* ================================================================
 * Timeout
 * ================================================================ */

napi_value doe_set_timeout_ms(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 1);
    uint32_t timeout_ms = 0;
    napi_get_value_uint32(env, _args[0], &timeout_ms);
    doe_env_state(env)->timeout_ns = (uint64_t)timeout_ms * 1000000ULL;
    return NULL;
}

/* waitSubmittedWork(milliseconds, endsProcess): for the 'exit' event, where nothing can be awaited. The end of a
 * worker is no end of the process: only the last environment waits then, because nothing may follow it. */
napi_value doe_wait_submitted_work(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 2);
    uint32_t milliseconds = 0;
    bool ends_process = false;
    if (napi_get_value_uint32(env, _args[0], &milliseconds) != napi_ok || napi_get_value_bool(env, _args[1], &ends_process) != napi_ok)
        NAPI_THROW(env, "waitSubmittedWork requires milliseconds and whether the process ends");
    napi_value result;
    const bool is_last = doe_env_leave_library(env);
    bool idle = (!is_last && !ends_process) || !g_lib || !pfn_doeNativeWaitSubmittedWork || pfn_doeNativeWaitSubmittedWork((uint64_t)milliseconds * 1000000ULL);
    napi_get_boolean(env, idle, &result);
    return result;
}

napi_value doe_package_pipeline_cache_flush(napi_env env, napi_callback_info info) {
    size_t argc = 1;
    napi_value args[1];
    if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok) {
        NAPI_THROW(env, "napi_get_cb_info failed");
    }
    CHECK_LIB_LOADED(env);
    if (argc >= 1 && pfn_doeNativeQueuePipelineCacheFlush) {
        WGPUQueue queue = unwrap_typed_ptr(env, args[0], DOE_HANDLE_QUEUE);
        if (queue) {
            pfn_doeNativeQueuePipelineCacheFlush(queue);
        }
    }
    if (pfn_doeNativePackagePipelineCacheFlush) {
        pfn_doeNativePackagePipelineCacheFlush();
    }
    return NULL;
}
