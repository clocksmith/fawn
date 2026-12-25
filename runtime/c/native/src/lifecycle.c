/* SPDX-License-Identifier: MIT */
#include "exit_wait.h"
#include "surface.h"
#include "d3d12_queries.h"
#include "adapter_request.h"
#include "runtime_receipt.h"
#include "doe_native_shared_memory.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* Instance-owned adapter source. Its private Vulkan adapter context lends the
 * loader and VkInstance to later adapter requests with the same surface
 * platforms, as each device already borrows its adapter's instance. Physical
 * selection, identity, caps and admission still run for every request. An open
 * VkInstance holds the driver's device files, so the source closes with the
 * instance's last adapter; devices hold their adapter. */
typedef struct native_instance_state {
    doe_mutex mutex;
    uint32_t adapters;
    bool has_source;
    native_backend source;
} native_instance_state;

static void instance_state_remove(void *userdata, doe_instance *instance)
{
    native_instance_state *state = userdata;
    (void)instance;
    if (state->has_source) native_backend_close(&state->source);
    if (doe_mutex_destroy(&state->mutex).status != DOE_HOST_OK) abort();
    free(state);
}

/* change: +1 published an adapter, -1 closed one, 0 abandoned an opened backend. */
static void instance_adapters_changed(doe_instance *instance, int change)
{
    native_instance_state *state = doe_instance_hook_userdata(instance);
    if (doe_mutex_lock(&state->mutex).status != DOE_HOST_OK) abort();
    if (change < 0 && !state->adapters) abort();
    state->adapters += (uint32_t)change;
    if (!state->adapters && state->has_source) {
        native_backend_close(&state->source);
        state->has_source = false;
    }
    if (doe_mutex_unlock(&state->mutex).status != DOE_HOST_OK) abort();
}

static native_result open_adapter(doe_instance *instance, WGPUBackendType kind, bool fallback,
    uint32_t surface_platforms, native_backend *out)
{
    native_instance_state *state = doe_instance_hook_userdata(instance);
    if (kind != WGPUBackendType_Vulkan) return native_backend_open(kind, fallback, surface_platforms, out);
    if (doe_mutex_lock(&state->mutex).status != DOE_HOST_OK) abort();
    native_result status = native_backend_open_shared(kind, fallback, surface_platforms,
        state->has_source ? &state->source : NULL, out);
    /* The source is a separate adapter context: callers never share one. */
    if (status == NATIVE_OK && !state->has_source &&
            native_backend_open_shared(kind, fallback, surface_platforms, out, &state->source) == NATIVE_OK)
        state->has_source = true;
    if (doe_mutex_unlock(&state->mutex).status != DOE_HOST_OK) abort();
    return status;
}

WGPUInstance wgpuCreateInstance(const WGPUInstanceDescriptor *descriptor)
{
    if (descriptor) {
        if (descriptor->nextInChain ||
                (descriptor->requiredFeatureCount && !descriptor->requiredFeatures)) return NULL;
        for (size_t i = 0; i < descriptor->requiredFeatureCount; ++i)
            if (!doe_instance_has_feature(descriptor->requiredFeatures[i])) return NULL;
        if (descriptor->requiredLimits && (descriptor->requiredLimits->nextInChain ||
                descriptor->requiredLimits->timedWaitAnyMaxCount >
                    doe_instance_limits().timedWaitAnyMaxCount)) return NULL;
    }
    native_instance_state *state = calloc(1, sizeof(*state));
    if (!state) return NULL;
    if (doe_mutex_init(&state->mutex, false).status != DOE_HOST_OK) {
        free(state);
        return NULL;
    }
    doe_instance_config config = {
        .abi_version = DOE_INSTANCE_ABI_VERSION,
        .object_allocator = {NULL, NULL, native_allocate, native_deallocate},
        .wait_allocator = {NULL, NULL, native_allocate, native_deallocate},
        .hook_userdata = state,
        .remove_label = instance_state_remove
    };
    doe_instance *instance = NULL;
    if (doe_instance_create(&config, &instance) != DOE_INSTANCE_OK) {
        instance_state_remove(state, NULL);
        return NULL;
    }
    native_receipt_lifecycle_event(NATIVE_RECEIPT_INSTANCE_CREATED);
    return (WGPUInstance)instance;
}

void wgpuInstanceAddRef(WGPUInstance instance) { doe_instance_retain((doe_instance *)instance); }
void wgpuInstanceRelease(WGPUInstance instance) { doe_instance_release((doe_instance *)instance); }
void wgpuInstanceProcessEvents(WGPUInstance instance) { doe_instance_process_events((doe_instance *)instance); }
WGPUWaitStatus wgpuInstanceWaitAny(WGPUInstance instance, size_t count,
    WGPUFutureWaitInfo *infos, uint64_t timeout)
{
    return doe_instance_wait_any((doe_instance *)instance, count, infos, timeout);
}

void wgpuAdapterAddRef(WGPUAdapter handle)
{
    native_adapter *adapter = (native_adapter *)handle;
    if (adapter) native_retain_count(&adapter->references);
}

void wgpuAdapterRelease(WGPUAdapter handle)
{
    native_adapter *adapter = (native_adapter *)handle;
    if (!adapter || !native_release_count(&adapter->references)) return;
    doe_instance *instance = adapter->instance;
    native_backend_close(&adapter->backend);
    instance_adapters_changed(instance, -1);
    native_shared_identity_finish(adapter->identity);
    if (doe_mutex_destroy(&adapter->mutex).status != DOE_HOST_OK) abort();
    free(adapter);
    doe_instance_release(instance);
}

/* The receipt records the info this adapter reports through GetInfo. */
static void receipt_adapter(const native_adapter *adapter)
{
    if (!native_receipt_enabled()) return;
    WGPUAdapterInfo info = WGPU_ADAPTER_INFO_INIT;
    if (native_backend_info(&adapter->backend, adapter->features, &info) != WGPUStatus_Success) {
        fprintf(stderr, "doe_runtime_receipt_failed: adapter info unavailable\n");
        return;
    }
    native_receipt_adapter(&info);
    wgpuAdapterInfoFreeMembers(info);
}

typedef struct adapter_delivery {
    WGPURequestAdapterCallbackInfo callback;
    WGPURequestAdapterStatus status;
    native_adapter *adapter;
    const char *message;
} adapter_delivery;

static void copy_adapter(void *destination, const void *source)
{
    *(adapter_delivery *)destination = *(const adapter_delivery *)source;
}

static void deliver_adapter(void *context)
{
    adapter_delivery value = *(adapter_delivery *)context;
    if (value.callback.callback)
        value.callback.callback(value.status, (WGPUAdapter)value.adapter,
            native_string(value.message), value.callback.userdata1, value.callback.userdata2);
    else wgpuAdapterRelease((WGPUAdapter)value.adapter);
}

WGPUFuture wgpuInstanceRequestAdapter(WGPUInstance handle,
    const WGPURequestAdapterOptions *options, WGPURequestAdapterCallbackInfo callback)
{
    doe_instance *instance = (doe_instance *)handle;
    if (!instance || callback.nextInChain) return (WGPUFuture){0};
    doe_instance_retain(instance);
    adapter_delivery delivery = {
        .callback = callback, .status = WGPURequestAdapterStatus_Unavailable,
        .message = "requested C backend unavailable"
    };
    native_adapter_selection selection = {0};
    /* A compatibleSurface enables exactly its platform's WSI chain on this
     * adapter and its devices; absence of that chain is unavailable, not fallback. */
    WGPUSurface compatible = options ? options->compatibleSurface : NULL;
    WGPUBackendType kind = options ? options->backendType : WGPUBackendType_Undefined;
    if (kind == WGPUBackendType_Undefined) {
#if defined(__APPLE__)
        kind = WGPUBackendType_Metal;
#elif defined(_WIN32)
        kind = WGPUBackendType_D3D12;
#else
        kind = WGPUBackendType_Vulkan;
#endif
    }
    const bool valid = native_adapter_request_decode(kind, options, &selection);
    /* First, so the image hash overlaps the adapter open below. */
    native_shared_identity *identity = valid && kind == WGPUBackendType_Metal ? native_shared_identity_start() : NULL;
    if (valid) {
        native_backend backend = {0};
        const bool force_fallback = options && options->forceFallbackAdapter;
        /* webgpu.h lets any adapter that can present configure a surface;
         * compatibleSurface only narrows selection to adapters that can. So a
         * default Vulkan request enables every composed WSI platform when the
         * loader and device provide it, and opens without WSI when they do not
         * (UNSUPPORTED; UNAVAILABLE means no such device at all). The
         * device order is kept: a non-CPU device without WSI is preferred to
         * the CPU fallback with it. */
        const uint32_t required = native_surface_platform(compatible);
        const bool discover = !compatible && kind == WGPUBackendType_Vulkan && native_surface_default_platforms();
        native_result status = selection.has_luid ?
            native_backend_open_luid(selection.luid_low, selection.luid_high, required, &backend) :
            open_adapter(instance, kind, force_fallback,
                discover ? native_surface_default_platforms() : required, &backend);
        if (discover && status == NATIVE_UNSUPPORTED)
            status = open_adapter(instance, kind, force_fallback, 0, &backend);
        /* WebGPU may answer a default request with the fallback adapter; on
         * Vulkan a host whose only device is a CPU implementation (lavapipe)
         * gets it from the default open, reported as the fallback adapter,
         * and a non-CPU device that fails admission retries with the CPU one. */
        if ((status == NATIVE_UNAVAILABLE || status == NATIVE_UNSUPPORTED) && !force_fallback &&
            kind == WGPUBackendType_Vulkan) {
            status = open_adapter(instance, kind, true, discover ? native_surface_default_platforms() : required, &backend);
            if (discover && status == NATIVE_UNSUPPORTED)
                status = open_adapter(instance, kind, true, 0, &backend);
        }
        if (status == NATIVE_OK && compatible) {
            status = native_surface_compatible(compatible, &backend);
            if (status != NATIVE_OK) {
                native_backend_close(&backend);
                instance_adapters_changed(instance, 0);
            }
        }
        if (status == NATIVE_OK) {
            native_adapter *adapter = calloc(1, sizeof(*adapter));
            if (adapter && doe_mutex_init(&adapter->mutex, false).status != DOE_HOST_OK) {
                if (doe_mutex_destroy(&adapter->mutex).status != DOE_HOST_OK) abort();
                free(adapter);
                adapter = NULL;
            }
            if (adapter) {
                atomic_init(&adapter->references, 1);
                adapter->instance = instance;
                doe_instance_retain(instance);
                instance_adapters_changed(instance, 1);
                adapter->backend = backend;
                adapter->features = native_adapter_features(&adapter->backend);
                adapter->identity = identity;
                identity = NULL;
                delivery.adapter = adapter;
                delivery.status = WGPURequestAdapterStatus_Success;
                delivery.message = "";
                receipt_adapter(adapter);
            } else {
                native_backend_close(&backend);
                instance_adapters_changed(instance, 0);
                delivery.status = WGPURequestAdapterStatus_Error;
                delivery.message = "adapter allocation failed";
            }
        } else if (status != NATIVE_UNAVAILABLE && status != NATIVE_UNSUPPORTED) {
            delivery.status = WGPURequestAdapterStatus_Error;
            delivery.message = "requested backend initialization failed";
        }
    } else delivery.message = "requested adapter extension is unsupported";
    native_shared_identity_finish(identity); /* No adapter adopted it. */
    doe_callback_status admitted;
    WGPUFuture future = native_callback_admit(instance, callback.mode, &delivery,
        sizeof(delivery), _Alignof(adapter_delivery), copy_adapter, deliver_adapter, &admitted);
    if (!future.id) {
        wgpuAdapterRelease((WGPUAdapter)delivery.adapter);
        /* No device channel exists here. A spontaneous callback may run on the
         * calling thread, so a refusal for lack of memory is delivered now as
         * an error; other modes only ever run inside WaitAny/ProcessEvents and
         * get the null future, webgpu.h's synchronous-error sentinel. */
        if (admitted == DOE_CALLBACK_OUT_OF_MEMORY && callback.mode == WGPUCallbackMode_AllowSpontaneous &&
                callback.callback)
            callback.callback(WGPURequestAdapterStatus_Error, NULL,
                native_string("adapter callback registration failed for lack of memory"),
                callback.userdata1, callback.userdata2);
    }
    doe_instance_release(instance);
    return future;
}

static void uncaptured_error(uint32_t type, WGPUStringView message,
    void *userdata1, void *userdata2)
{
    (void)userdata2;
    native_device *device = userdata1;
    native_lock(device);
    WGPUUncapturedErrorCallbackInfo callback = device->uncaptured;
    DoeLegacyUncapturedErrorCallback legacy = device->legacy_uncaptured;
    native_unlock(device);
    if (legacy) {
        legacy(type, message, callback.userdata1, callback.userdata2);
        return;
    }
    if (callback.callback) {
        WGPUDevice handle = (WGPUDevice)device;
        callback.callback(&handle, (WGPUErrorType)type, message, callback.userdata1, callback.userdata2);
    }
}

void native_device_retain(void *identity)
{
    native_device *device = identity;
    if (device) native_retain_count(&device->references);
}

bool native_device_alive(void *identity)
{
    return native_device_result(identity) == NATIVE_OK;
}

native_result native_device_result(native_device *device)
{
    if (!device || device->destroyed) return NATIVE_INVALID_STATE;
    return device->lost ? NATIVE_DEVICE_LOST : native_backend_status(&device->backend);
}

bool native_device_lost(const native_device *device)
{
    return device->lost || native_backend_status(&device->backend) == NATIVE_DEVICE_LOST;
}

doe_vk_status native_device_status(native_device *device)
{
    if (!device || device->backend.kind != WGPUBackendType_Vulkan) return DOE_VK_UNSUPPORTED;
    return native_to_vulkan(native_device_result(device));
}

void native_device_release(void *identity)
{
    native_device *device = identity;
    if (!device) return;
    /* Serialize the last caller's drop with the progress owner's sleep/exit.
     * Its ordinary device lease prevents finalization while work is unresolved. */
    native_lock(device);
    if (device->pending_progress_ready && !device->pending &&
            atomic_load_explicit(&device->references, memory_order_acquire) == 2 &&
            !doe_thread_equal(doe_thread_current(), doe_thread_identity(&device->pending_thread))) {
        /* No pending native use remains. Keep this caller's lease while joining
         * so ordinary final release completes before a loader may unload us. */
        device->pending_progress_join = true;
        native_pending_progress_wake(device);
        native_unlock(device);
        /* This caller's ordinary lease keeps the stored handle alive while the
         * worker drops its lease; join consumes the one real host handle. */
        if (doe_thread_join(&device->pending_thread).status != DOE_HOST_OK) abort();
        native_device_release(device);
        return;
    }
    bool last = native_release_count(&device->references);
    /* With nothing pending the worker sleeps until only its own lease remains,
     * so any other lease drop would wake it, and contend for this mutex, for
     * nothing. A live Metal worker also sleeps through pending work: completed
     * handlers, not lease drops, report Metal completion (metal_progress.c). */
    const bool worker_waits = device->backend.kind == WGPUBackendType_Metal ?
        native_metal_completion_armed(device) : device->pending != NULL;
    if (!last && (worker_waits || atomic_load_explicit(&device->references, memory_order_acquire) == 1))
        native_pending_progress_wake(device);
    native_unlock(device);
    if (!last) return;
    /* Pending resource submissions hold device leases, so finalization cannot
     * race or discard an unresolved backend obligation. */
    if (device->pending || device->bundle.open) abort();
    const bool counted = native_exit_wait_remove(device);
    native_identity_worker_finish(&device->identity_worker);
    native_blob_publisher_finish(device);
    native_blob_publisher_destroy(device);
    native_release_initialization(device);
    native_release_access_batch(device);
    native_release_metal_writes(device);
    doe_vk_writes_release(device->vulkan_writes);
    native_metal_completion_detach(device);
    native_pending_progress_destroy(device);
    if (doe_error_scope_deinit(device->errors).status != DOE_ERROR_SCOPE_OK) abort();
    free(device->error_storage);
    if (doe_label_store_destroy(device->labels) != DOE_LABEL_OK) abort();
    native_loss_bind(device->loss, NULL);
    native_loss_release(device->loss);
    doe_vk_timestamp_normalizer_release(device->timestamp_normalizer);
    doe_mtl_pipeline_release(device->metal_timestamp_pipeline);
    native_d3d12_timestamp_close(device);
    native_indirect_guards_release(device);
    doe_mtl_dispatch_guard_release(device->metal_dispatch_guard);
    doe_mtl_draw_guard_release(device->metal_draw_guard);
    native_shader_cache_clear(&device->shaders);
    native_backend_close(&device->backend);
    wgpuAdapterRelease((WGPUAdapter)device->adapter);
    doe_instance *instance = device->instance;
    if (doe_mutex_destroy(&device->mutex).status != DOE_HOST_OK) abort();
    free(device);
    doe_instance_release(instance);
    if (counted) native_exit_wait_closed();
}

static native_device *create_device(native_adapter *adapter, const WGPUDeviceDescriptor *descriptor, native_loss *loss, const DoeNativeDevicePolicy *policy)
{
    uint32_t features = 0;
    if (!native_requested_features(adapter->features, descriptor, &features)) return NULL;
    if (descriptor && (descriptor->nextInChain || descriptor->defaultQueue.nextInChain ||
        descriptor->deviceLostCallbackInfo.nextInChain ||
        descriptor->uncapturedErrorCallbackInfo.nextInChain)) return NULL;
    WGPULimits limits;
    if (!native_resolve_limits(&adapter->backend.limits, descriptor ? descriptor->requiredLimits : NULL, &limits))
        return NULL;
    native_device *device = calloc(1, sizeof(*device));
    if (!device) return NULL;
    if (doe_mutex_init(&device->mutex, true).status != DOE_HOST_OK) {
        if (doe_mutex_destroy(&device->mutex).status != DOE_HOST_OK) abort();
        free(device);
        return NULL;
    }
    /* First, so the image hash overlaps the backend open below. */
    if (adapter->backend.kind == WGPUBackendType_D3D12) native_identity_worker_start(&device->identity_worker);
    doe_error_scope_requirements requirements;
    doe_error_scope_result result = doe_error_scope_storage_requirements(DOE_ERROR_SCOPES_ABI_VERSION,
        &requirements);
    if (result.status != DOE_ERROR_SCOPE_OK) goto failed_mutex;
    device->error_storage = native_allocate(NULL, NULL, requirements.size, requirements.alignment);
    if (!device->error_storage) goto failed_mutex;
    result = doe_error_scope_init(DOE_ERROR_SCOPES_ABI_VERSION, device->error_storage,
        requirements.size, &device->errors);
    if (result.status != DOE_ERROR_SCOPE_OK) {
        if (result.status == DOE_ERROR_SCOPE_CLEANUP_REQUIRED) abort();
        goto failed_storage;
    }
    doe_label_config label_config = {.abi_version=DOE_LABELS_ABI_VERSION,
        .allocator={NULL,NULL,native_allocate,native_deallocate}};
    if (doe_label_store_create(&label_config, &device->labels) != DOE_LABEL_OK) goto failed_errors;
    if (descriptor) {
        size_t label_size, queue_size;
        if (!native_string_size(descriptor->label, &label_size) ||
            !native_string_size(descriptor->defaultQueue.label, &queue_size) ||
            doe_label_store_set(device->labels, device, (const unsigned char *)descriptor->label.data,
                label_size) != DOE_LABEL_OK ||
            doe_label_store_set(device->labels, &device->queue_label_key,
                (const unsigned char *)descriptor->defaultQueue.label.data, queue_size) != DOE_LABEL_OK)
            goto failed_errors;
    }
    const bool external_fd = (features & (NATIVE_FEATURE(DOE_SHARED_FEATURE_SLOT_OPAQUE_FD) |
        NATIVE_FEATURE(DOE_SHARED_FEATURE_SLOT_SYNC_FD) |
        NATIVE_FEATURE(DOE_SHARED_FEATURE_SLOT_OPAQUE_SEMAPHORE))) != 0;
    if (native_backend_device_select(&adapter->backend, policy, external_fd, &device->backend) != NATIVE_OK)
        goto failed_errors;
    /* The device context reopens the adapter's own hardware, so its facts match
     * the adapter's; every frontend check reads the resolved device limits. */
    device->backend.limits = limits;
    device->features = features;
    /* Before any submission (timestamp initialization below may submit). */
    if (device->backend.kind == WGPUBackendType_Metal && !native_metal_completion_attach(device)) {
        native_backend_close(&device->backend);
        goto failed_errors;
    }
    /* Metal does this with the first timestamp query set: its pipeline takes
     * about 15 ms in a new process, and many programs never make such a set. */
    if ((features & NATIVE_FEATURE(WGPUFeatureName_TimestampQuery)) &&
        device->backend.kind != WGPUBackendType_Metal &&
        (device->backend.kind == WGPUBackendType_D3D12 ?
            native_d3d12_timestamp_initialize(device).status != NATIVE_OK :
            native_timestamp_initialize(device) != DOE_VK_OK)) {
        native_backend_close(&device->backend);
        goto failed_errors;
    }
    atomic_init(&device->references, 1);
    atomic_init(&device->external_references, 1);
    device->loss = loss;
    device->instance = adapter->instance;
    doe_instance_retain(device->instance);
    device->resources = (doe_resource_config){
        .allocator = {NULL, NULL, native_allocate, native_deallocate},
        .device = {device, native_device_alive, native_device_retain, native_device_release},
        .labels = device->labels,
        .format_features = native_resource_format_features(features),
        .max_texture_dimension_2d = device->backend.limits.maxTextureDimension2D,
        .max_color_attachments = device->backend.limits.maxColorAttachments,
        .max_color_attachment_bytes_per_sample = device->backend.limits.maxColorAttachmentBytesPerSample,
        .max_immediate_size = device->backend.limits.maxImmediateSize,
        .slot_limits = {
            .max_bind_groups = limits.maxBindGroups,
            .max_dynamic_uniform_buffers = limits.maxDynamicUniformBuffersPerPipelineLayout,
            .max_dynamic_storage_buffers = limits.maxDynamicStorageBuffersPerPipelineLayout,
            .max_sampled_textures = limits.maxSampledTexturesPerShaderStage,
            .max_samplers = limits.maxSamplersPerShaderStage,
            .max_storage_buffers = limits.maxStorageBuffersPerShaderStage,
            .max_storage_textures = limits.maxStorageTexturesPerShaderStage,
            .max_uniform_buffers = limits.maxUniformBuffersPerShaderStage
        }
    };
    if (descriptor) device->uncaptured = descriptor->uncapturedErrorCallbackInfo;
    result = doe_error_scope_set_handler(device->errors, uncaptured_error, device, NULL);
    if (result.status != DOE_ERROR_SCOPE_OK) abort();
    if (!native_pending_progress_start(device)) {
        doe_vk_timestamp_normalizer_release(device->timestamp_normalizer);
        doe_mtl_pipeline_release(device->metal_timestamp_pipeline);
        native_d3d12_timestamp_close(device);
        native_backend_close(&device->backend);
        doe_instance_release(device->instance);
        goto failed_errors;
    }
    device->adapter = adapter;
    wgpuAdapterAddRef((WGPUAdapter)adapter);
    native_loss_bind(loss, device);
    native_receipt_lifecycle_event(NATIVE_RECEIPT_DEVICE_CREATED);
    native_exit_wait_add(device);
    return device;
failed_errors:
    native_metal_completion_detach(device);
    if (doe_label_store_destroy(device->labels) != DOE_LABEL_OK) abort();
    if (doe_error_scope_deinit(device->errors).status != DOE_ERROR_SCOPE_OK) abort();
failed_storage:
    free(device->error_storage);
failed_mutex:
    native_identity_worker_finish(&device->identity_worker);
    if (doe_mutex_destroy(&device->mutex).status != DOE_HOST_OK) abort();
    free(device);
    return NULL;
}

WGPUDevice wgpuAdapterCreateDevice(WGPUAdapter handle, const WGPUDeviceDescriptor *descriptor)
{
    native_adapter *adapter = (native_adapter *)handle;
    if (!adapter) return NULL;
    wgpuAdapterAddRef(handle);
    WGPUDeviceLostCallbackInfo callback = descriptor ? descriptor->deviceLostCallbackInfo :
        (WGPUDeviceLostCallbackInfo){0};
    native_loss *loss = native_loss_create(adapter->instance, callback);
    native_device *device = loss ? create_device(adapter, descriptor, loss, NULL) : NULL;
    if (loss && !device) {
        native_loss_complete(loss, WGPUDeviceLostReason_FailedCreation, "device initialization failed");
        native_loss_release(loss);
    }
    wgpuAdapterRelease(handle);
    return (WGPUDevice)device;
}

typedef struct device_delivery {
    WGPURequestDeviceCallbackInfo callback;
    native_device *device;
} device_delivery;

static void copy_device(void *destination, const void *source)
{
    *(device_delivery *)destination = *(const device_delivery *)source;
}

static void deliver_device(void *context)
{
    device_delivery value = *(device_delivery *)context;
    if (value.callback.callback)
        value.callback.callback(value.device ? WGPURequestDeviceStatus_Success : WGPURequestDeviceStatus_Error,
            (WGPUDevice)value.device, native_string(value.device ? "" : "C device creation failed or descriptor unsupported"),
            value.callback.userdata1, value.callback.userdata2);
    else wgpuDeviceRelease((WGPUDevice)value.device);
}

static WGPUFuture request_device(WGPUAdapter handle,
    const WGPUDeviceDescriptor *descriptor, WGPURequestDeviceCallbackInfo callback,
    const DoeNativeDevicePolicy *policy, bool valid_policy)
{
    native_adapter *adapter = (native_adapter *)handle;
    if (!adapter || callback.nextInChain) return (WGPUFuture){0};
    wgpuAdapterAddRef(handle);
    WGPUDeviceLostCallbackInfo lost = descriptor ? descriptor->deviceLostCallbackInfo :
        (WGPUDeviceLostCallbackInfo){0};
    native_loss *loss = native_loss_create(adapter->instance, lost);
    device_delivery delivery = {callback, loss && valid_policy ? create_device(adapter, descriptor, loss, policy) : NULL};
    if (loss && !delivery.device) {
        native_loss_complete(loss, WGPUDeviceLostReason_FailedCreation, "device initialization failed");
        native_loss_release(loss);
    }
    doe_callback_status admitted;
    WGPUFuture future = native_callback_admit(adapter->instance, callback.mode, &delivery,
        sizeof(delivery), _Alignof(device_delivery), copy_device, deliver_device, &admitted);
    if (!future.id) {
        wgpuDeviceRelease((WGPUDevice)delivery.device);
        /* As for adapters: spontaneous mode reports the refusal now; others
         * get the null future. */
        if (admitted == DOE_CALLBACK_OUT_OF_MEMORY && callback.mode == WGPUCallbackMode_AllowSpontaneous &&
                callback.callback)
            callback.callback(WGPURequestDeviceStatus_Error, NULL,
                native_string("device callback registration failed for lack of memory"),
                callback.userdata1, callback.userdata2);
    }
    wgpuAdapterRelease(handle);
    return future;
}

void wgpuDeviceDestroy(WGPUDevice handle)
{
    native_device *device = (native_device *)handle;
    if (!device) return;
    native_device_retain(device);
    native_lock(device);
    bool first = !device->destroyed;
    doe_resource_buffer *mark_sink = first ? device->mark_sink : NULL;
    if (first) device->mark_sink = NULL;
    if (first) {
        native_hand_over_quietly(device);
        /* Destruction does not observe a queue error. Poll without consuming
         * its receipt; a later work-done callback must retain the first detail. */
        native_progress_pending(device);
        device->destroyed = true;
        /* No public call is obliged to observe what remains: Metal handlers now
         * wake the worker, which owns that retirement from here on. */
        native_metal_completion_arm(device);
        if (device->backend.kind == WGPUBackendType_Metal) native_pending_progress_wake(device);
        if (doe_error_scope_set_handler(device->errors, NULL, NULL, NULL).status != DOE_ERROR_SCOPE_OK) abort();
    }
    native_unlock(device);
    /* The sink buffer leases the device; drop it with no owner lock held. */
    doe_resource_buffer_release(mark_sink);
    if (first) native_loss_complete(device->loss, WGPUDeviceLostReason_Destroyed, "device destroyed");
    /* Every deferred pipeline blob is stored before destruction returns. */
    if (first) native_blob_publisher_finish(device);
    native_device_release(device);
}

WGPUQueue wgpuDeviceGetQueue(WGPUDevice handle)
{
    native_device_retain((native_device *)handle);
    return (WGPUQueue)handle;
}
void wgpuQueueAddRef(WGPUQueue queue) { native_device_retain((native_device *)queue); }
void wgpuQueueRelease(WGPUQueue queue) { native_device_release((native_device *)queue); }
WGPUStatus wgpuAdapterGetInfo(WGPUAdapter adapter, WGPUAdapterInfo *out)
{
    native_adapter *value = (native_adapter *)adapter;
    return value ? native_backend_info(&value->backend, value->features, out) : WGPUStatus_Error;
}
WGPUStatus wgpuDeviceGetAdapterInfo(WGPUDevice device, WGPUAdapterInfo *out)
{
    native_device *value = (native_device *)device;
    return value ? native_backend_info(&value->backend, value->adapter->features, out) : WGPUStatus_Error;
}
WGPUStatus wgpuAdapterGetLimits(WGPUAdapter adapter, WGPULimits *out)
{
    return adapter ? native_limits(&((native_adapter *)adapter)->backend, out) : WGPUStatus_Error;
}
WGPUStatus wgpuDeviceGetLimits(WGPUDevice device, WGPULimits *out)
{
    return device ? native_limits(&((native_device *)device)->backend, out) : WGPUStatus_Error;
}

WGPUFuture wgpuAdapterRequestDevice(WGPUAdapter handle,
    const WGPUDeviceDescriptor *descriptor, WGPURequestDeviceCallbackInfo callback)
{
    return request_device(handle, descriptor, callback, NULL, true);
}

WGPUFuture doeNativeAdapterRequestDeviceWithPolicy(WGPUAdapter adapter,
    const WGPUDeviceDescriptor *descriptor, WGPURequestDeviceCallbackInfo callback,
    uint32_t version, const DoeNativeDevicePolicy *policy, size_t policy_size)
{
    bool valid = version == DOE_NATIVE_DEVICE_POLICY_ABI_VERSION && policy && policy_size == sizeof(*policy);
    DoeNativeDevicePolicy snapshot = {0};
    if (valid) snapshot = *policy;
    return request_device(adapter, descriptor, callback, &snapshot, valid);
}
