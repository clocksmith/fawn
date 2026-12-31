/* SPDX-License-Identifier: MIT */
#include "windows_internal.h"
#include "windows_cache.h"
#ifdef _WIN32

doe_dx_status doe_dx_hresult(HRESULT result, const char *operation, doe_dx_error *error) {
    doe_dx_status status = DOE_DX_NATIVE_FAILURE;
    if (SUCCEEDED(result)) status = DOE_DX_OK;
    else if (result == E_OUTOFMEMORY) status = DOE_DX_OUT_OF_MEMORY;
    else if (result == DXGI_ERROR_DEVICE_REMOVED || result == DXGI_ERROR_DEVICE_RESET ||
        result == DXGI_ERROR_DEVICE_HUNG) status = DOE_DX_DEVICE_LOST;
    return doe_dx_fail(status, (int32_t)result, operation, error);
}

doe_dx_status doe_dx_native_close(doe_dx_native_context *context) {
    if (!context) return DOE_DX_OK;
    doe_dx_status progress = doe_dx_native_progress_close(context);
    if (progress != DOE_DX_OK) return progress;
    /* The common owner permits destruction only after completion or terminal
     * device loss. Drain the corresponding event notification before closing
     * its handle; timed-out waits keep both registration and context alive. */
    if (context->completion_registered) {
        if (WaitForSingleObject(context->completion_event, INFINITE) != WAIT_OBJECT_0)
            return DOE_DX_COMPLETION_UNKNOWN;
        context->completion_registered = false;
    }
    if (context->completion_event) {
        if (!CloseHandle(context->completion_event)) return DOE_DX_NATIVE_FAILURE;
        context->completion_event = NULL;
    }
    doe_dx_cache_close(context);
    doe_dx_native_commands_cache_close(context);
    doe_dx_buffer_heaps_close(context);
    doe_dx_descriptor_rings_close(context);
    doe_dx_sampler_tables_close(context);
    doe_dx_target_heaps_close(context);
    if (context->draw_signature) ID3D12CommandSignature_Release(context->draw_signature);
    if (context->draw_indexed_signature) ID3D12CommandSignature_Release(context->draw_indexed_signature);
    if (context->dispatch_signature) ID3D12CommandSignature_Release(context->dispatch_signature);
    if (context->shared_timeline_handle) CloseHandle(context->shared_timeline_handle);
    doe_dx_shared_waits_close(&context->shared_waits);
    if (context->fence) ID3D12Fence_Release(context->fence);
    if (context->queue) ID3D12CommandQueue_Release(context->queue);
    if (context->device) ID3D12Device_Release(context->device);
    free(context);
    return DOE_DX_OK;
}

doe_dx_status doe_dx_native_open(const doe_dx_options *options,
    doe_dx_native_context **out, doe_dx_caps *caps, doe_dx_error *error) {
    doe_dx_native_context *context = calloc(1, sizeof(*context));
    if (!context) return doe_dx_fail(DOE_DX_OUT_OF_MEMORY, 0, "native.context.allocate", error);
    IDXGIFactory4 *factory = NULL;
    IDXGIAdapter1 *adapter = NULL;
    const char *operation = "CreateDXGIFactory1";
    HRESULT result = CreateDXGIFactory1(&IID_IDXGIFactory4, (void **)&factory);
    if (FAILED(result)) goto fail;
    doe_dx_caps found = {0};
    doe_dx_status selected = doe_dx_open_adapter(factory, options, &adapter, &found, error);
    if (selected != DOE_DX_OK) {
        IDXGIFactory4_Release(factory);
        (void)doe_dx_native_close(context);
        return selected;
    }
    operation = "D3D12CreateDevice";
    result = D3D12CreateDevice((IUnknown *)adapter, D3D_FEATURE_LEVEL_11_0,
        &IID_ID3D12Device, (void **)&context->device);
    if (FAILED(result)) goto fail;
    LUID created_identity;
    context->device->lpVtbl->GetAdapterLuid(context->device, &created_identity);
    if (created_identity.LowPart != found.luid_low || created_identity.HighPart != found.luid_high) {
        IDXGIAdapter1_Release(adapter);
        IDXGIFactory4_Release(factory);
        (void)doe_dx_native_close(context);
        return doe_dx_fail(DOE_DX_DEVICE_MISMATCH, 0, "ID3D12Device.GetAdapterLuid", error);
    }
    D3D12_COMMAND_QUEUE_DESC queue = {0};
    queue.Type = D3D12_COMMAND_LIST_TYPE_DIRECT;
    operation = "ID3D12Device.CreateCommandQueue";
    result = ID3D12Device_CreateCommandQueue(context->device, &queue,
        &IID_ID3D12CommandQueue, (void **)&context->queue);
    if (FAILED(result)) goto fail;
    operation = "ID3D12Device.CreateFence";
    result = ID3D12Device_CreateFence(context->device, 0, D3D12_FENCE_FLAG_SHARED,
        &IID_ID3D12Fence, (void **)&context->fence);
    if (FAILED(result)) goto fail;
    doe_dx_status caps_status = doe_dx_query_caps(context, &found, error);
    if (caps_status==DOE_DX_OK)
        caps_status=doe_dx_native_timestamp_frequency(context,&found.timestamp_frequency,error);
    if (caps_status != DOE_DX_OK) {
        IDXGIAdapter1_Release(adapter);
        IDXGIFactory4_Release(factory);
        (void)doe_dx_native_close(context);
        return caps_status;
    }
    /* OpenSharedHandle is the SDK path; each supplied handle still earns its
     * resource/shape/format validation. The queue fence was created SHARED. */
    found.shared_texture_import = true;
    found.shared_fence_import = true;
    doe_dx_cache_adapter(context,adapter);
    DXGI_ADAPTER_DESC1 memory;
    if (SUCCEEDED(IDXGIAdapter1_GetDesc1(adapter, &memory)))
        context->memory_bytes = (uint64_t)memory.DedicatedVideoMemory + memory.DedicatedSystemMemory + memory.SharedSystemMemory;
    IDXGIAdapter1_Release(adapter);
    IDXGIFactory4_Release(factory);
    *caps = found;
    *out = context;
    return doe_dx_fail(DOE_DX_OK, 0, "native.context.open", error);
fail:
    if (adapter) IDXGIAdapter1_Release(adapter);
    if (factory) IDXGIFactory4_Release(factory);
    (void)doe_dx_native_close(context);
    return doe_dx_hresult(result, operation, error);
}

doe_dx_status doe_dx_native_completed(doe_dx_native_context *context, uint64_t *out,
    doe_dx_error *error) {
    /* Removal moves every fence of the device to UINT64_MAX. Its reason is a
     * system call, so ask only then, not at each of several checks per frame. */
    uint64_t completed = ID3D12Fence_GetCompletedValue(context->fence);
    if (completed == UINT64_MAX) {
        HRESULT removed = ID3D12Device_GetDeviceRemovedReason(context->device);
        if (FAILED(removed))
            return doe_dx_fail(DOE_DX_DEVICE_LOST, (int32_t)removed, "GetDeviceRemovedReason", error);
        return doe_dx_fail(DOE_DX_DEVICE_LOST, (int32_t)DXGI_ERROR_DEVICE_REMOVED,
            "ID3D12Fence.GetCompletedValue", error);
    }
    *out = completed;
    return doe_dx_fail(DOE_DX_OK, 0, "ID3D12Fence.GetCompletedValue", error);
}

doe_dx_status doe_dx_native_signal(doe_dx_native_context *context, uint64_t value,
    doe_dx_error *error) {
    HRESULT result = ID3D12CommandQueue_Signal(context->queue, context->fence, value);
    if (FAILED(result)) {
        HRESULT removed = ID3D12Device_GetDeviceRemovedReason(context->device);
        if (FAILED(removed))
            return doe_dx_fail(DOE_DX_DEVICE_LOST, (int32_t)removed, "GetDeviceRemovedReason", error);
    } else doe_dx_shared_waits_signaled(context, value);
    return doe_dx_hresult(result, "ID3D12CommandQueue.Signal", error);
}

doe_dx_status doe_dx_native_wait(doe_dx_native_context *context, uint64_t value,
    uint32_t wait_ms, doe_dx_error *error) {
    /* One event registration belongs to this serialized context until its
     * signal is consumed. Repeated timeouts do not close or multiply it. An
     * event wakes the observer; only the queried fence/device state settles
     * work. In particular UINT64_MAX remains terminal loss, never success. */
    ULONGLONG start = GetTickCount64();
    for (;;) {
        uint64_t completed = 0;
        doe_dx_status status = doe_dx_native_completed(context, &completed, error);
        if (status != DOE_DX_OK) return status;
        if (completed >= value) return doe_dx_fail(DOE_DX_OK, 0, "fence.wait", error);
        ULONGLONG elapsed = GetTickCount64() - start;
        if (elapsed >= wait_ms)
            return doe_dx_fail(DOE_DX_PENDING, 0, "fence.wait", error);
        if (!context->completion_event) {
            context->completion_event = CreateEventW(NULL, FALSE, FALSE, NULL);
            if (!context->completion_event)
                return doe_dx_fail(DOE_DX_NATIVE_FAILURE, (int32_t)GetLastError(),
                    "CreateEventW.fence", error);
        }
        if (!context->completion_registered) {
            HRESULT result = ID3D12Fence_SetEventOnCompletion(context->fence,
                value, context->completion_event);
            if (FAILED(result))
                return doe_dx_hresult(result, "ID3D12Fence.SetEventOnCompletion", error);
            context->completion_registered = true;
        }
        elapsed = GetTickCount64() - start;
        if (elapsed >= wait_ms)
            return doe_dx_fail(DOE_DX_PENDING, 0, "fence.wait", error);
        DWORD result = WaitForSingleObject(context->completion_event,
            (DWORD)(wait_ms - elapsed));
        if (result == WAIT_OBJECT_0) {
            context->completion_registered = false;
            continue;
        }
        if (result == WAIT_TIMEOUT) {
            status = doe_dx_native_completed(context, &completed, error);
            if (status != DOE_DX_OK) return status;
            return doe_dx_fail(completed >= value ? DOE_DX_OK : DOE_DX_PENDING,
                0, "fence.wait", error);
        }
        return doe_dx_fail(DOE_DX_NATIVE_FAILURE, (int32_t)GetLastError(),
            "WaitForSingleObject.fence", error);
    }
}
#endif
