/* SPDX-License-Identifier: MIT */
#ifndef DOE_NAPI_HANDLES_H
#define DOE_NAPI_HANDLES_H

/* Bitmask of WebGPU native handle kinds attached via napi_type_tag_object so
 * unwrap_typed_ptr rejects foreign or mismatched Doe handles at the C boundary. */
enum {
    DOE_HANDLE_INSTANCE               = 1u << 0,
    DOE_HANDLE_ADAPTER                = 1u << 1,
    DOE_HANDLE_DEVICE                 = 1u << 2,
    DOE_HANDLE_QUEUE                  = 1u << 3,
    DOE_HANDLE_BUFFER                 = 1u << 4,
    DOE_HANDLE_TEXTURE                = 1u << 5,
    DOE_HANDLE_TEXTURE_VIEW           = 1u << 6,
    DOE_HANDLE_SAMPLER                = 1u << 7,
    DOE_HANDLE_SHADER_MODULE          = 1u << 8,
    DOE_HANDLE_BIND_GROUP_LAYOUT      = 1u << 9,
    DOE_HANDLE_PIPELINE_LAYOUT        = 1u << 10,
    DOE_HANDLE_BIND_GROUP             = 1u << 11,
    DOE_HANDLE_COMPUTE_PIPELINE       = 1u << 12,
    DOE_HANDLE_RENDER_PIPELINE        = 1u << 13,
    DOE_HANDLE_COMMAND_ENCODER        = 1u << 14,
    DOE_HANDLE_COMPUTE_PASS           = 1u << 15,
    DOE_HANDLE_RENDER_PASS            = 1u << 16,
    DOE_HANDLE_COMMAND_BUFFER         = 1u << 17,
    DOE_HANDLE_QUERY_SET              = 1u << 18,
    DOE_HANDLE_SURFACE                = 1u << 19,
    DOE_HANDLE_PROGRAM                = 1u << 20,
    DOE_HANDLE_RENDER_BUNDLE_ENCODER  = 1u << 21,
    DOE_HANDLE_RENDER_BUNDLE          = 1u << 22,
    DOE_HANDLE_ANY                    = (1u << 23) - 1u,
};

#define DOE_HANDLE_KIND_COUNT 23u

/* Hands the caller's reference to a new external. */
napi_value wrap_typed_ptr(napi_env env, void* ptr, uint32_t kind);
/* A second external for an object whose reference another external holds. */
napi_value wrap_borrowed_ptr(napi_env env, void* ptr, uint32_t kind);
/* NULL for a value of another kind and for an object that was released. */
void* unwrap_typed_ptr(napi_env env, napi_value val, uint32_t allowed_mask);
/* The same, and the caller now owns the reference. */
void* take_typed_ptr(napi_env env, napi_value val, uint32_t allowed_mask);
/* Whether JavaScript has an ArrayBuffer over the buffer's own mapped memory. */
void set_buffer_lent(napi_env env, napi_value val, bool is_lent);
/* The addon's release functions: release(handle), which a second call ignores. */
napi_value release_handle_argument(napi_env env, napi_callback_info info, uint32_t kind);
void release_canvas_surface(WGPUSurface surface);
void doe_detach_and_release_device(napi_env env, void* device);
/* False while the thread of `env` ends: Node then lets no script run. */
bool can_run_scripts(napi_env env);
void native_direct_set_typed_external_prop(napi_env env, napi_value obj, const char* key, void* ptr, uint32_t kind);
void native_direct_set_borrowed_external_prop(napi_env env, napi_value obj, const char* key, void* ptr, uint32_t kind);
void* native_direct_unwrap_typed_external_prop(napi_env env, napi_value obj, const char* key, uint32_t allowed_mask);
void native_direct_wrap_typed_handle_cache(napi_env env, napi_value obj, WGPUInstance instance, void* native, uint32_t kind);
NativeDirectHandleCache* native_direct_get_typed_handle_cache(napi_env env, napi_value obj, uint32_t allowed_mask);

const napi_type_tag* doe_nd_type_tag_handle(void);
const napi_type_tag* doe_nd_type_tag_queue(void);
const napi_type_tag* doe_nd_type_tag_buffer(void);

/* Heap-backed async callback waits (safe against late delivery after timeout). */
int wait_queue_work_done_events(
    napi_env env, WGPUInstance inst, WGPUQueue queue,
    QueueWorkDoneResult* out_result, uint64_t* out_wait_ns,
    const char* future_msg, const char* timeout_code, const char* timeout_msg);
int wait_queue_work_done_wait_any(
    napi_env env, WGPUInstance inst, WGPUQueue queue, uint32_t callback_mode,
    QueueWorkDoneResult* out_result, uint64_t* out_wait_ns,
    const char* future_msg, const char* timeout_msg, const char* unavail_msg, const char* unsup_msg);
int request_adapter_sync_pending(
    napi_env env, WGPUInstance inst, const WGPURequestAdapterOptions* opts,
    AdapterRequestResult* out_result);
int request_device_sync_pending(
    napi_env env, WGPUInstance inst, WGPUAdapter adapter, const WGPUDeviceDescriptor* desc,
    bool allow_flat, DeviceRequestResult* out_result);

#endif
