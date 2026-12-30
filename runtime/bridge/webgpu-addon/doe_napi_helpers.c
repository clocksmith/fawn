/* SPDX-License-Identifier: MIT */
/*
 * doe_napi_helpers.c — N-API utility helpers, callback infrastructure, and
 * string/error helpers extracted from doe_napi.c.
 */
#include "doe_napi_internal.h"
#include "doe_napi_timeout.h"

/* ================================================================
 * Error/string helpers
 * ================================================================ */

/* Requests (adapter, device) keep the default deadline when none is explicit. */
uint64_t current_timeout_ns(napi_env env) {
    const uint64_t explicit_ns = doe_env_state(env)->timeout_ns;
    return explicit_ns ? explicit_ns : DOE_DEFAULT_TIMEOUT_NS;
}


void copy_library_error_message(char* out, size_t out_len) {
    if (!out || out_len == 0) return;
    out[0] = '\0';
    if (!pfn_doeNativeCopyLastErrorMessage) return;
    pfn_doeNativeCopyLastErrorMessage(out, out_len);
}

void copy_library_error_meta(PFN_doeNativeCopyLastErrorMessage fn, char* out, size_t out_len) {
    if (!out || out_len == 0) return;
    out[0] = '\0';
    if (!fn) return;
    fn(out, out_len);
}

uint64_t monotonic_now_ns(void) {
#ifdef _WIN32
    static LARGE_INTEGER frequency = {0};
    LARGE_INTEGER counter;
    if (frequency.QuadPart == 0) QueryPerformanceFrequency(&frequency);
    QueryPerformanceCounter(&counter);
    return (uint64_t)((counter.QuadPart * 1000000000ULL) / frequency.QuadPart);
#else
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return ((uint64_t)ts.tv_sec * 1000000000ULL) + (uint64_t)ts.tv_nsec;
#endif
}

static void wait_slice(void) {
#ifdef _WIN32
    Sleep(0);
#else
    struct timespec req = {0};
    req.tv_nsec = DOE_WAIT_SLICE_NS;
    nanosleep(&req, NULL);
#endif
}

int process_events_until(WGPUInstance inst, const _Atomic uint32_t* done, uint64_t timeout_ns) {
    const uint64_t start_ns = monotonic_now_ns();
    while (!*done) {
        pfn_wgpuInstanceProcessEvents(inst);
        const uint64_t waited_ns = monotonic_now_ns() - start_ns;
        if (waited_ns >= timeout_ns) return 0;
        /* Spin by time, not by call count: a sleep outlasts short GPU work,
         * and how long one call takes depends on the runtime. */
        if (waited_ns >= DOE_WAIT_SPIN_NS) wait_slice();
    }
    return 1;
}

void copy_string_view_message(WGPUStringView message, char* out, size_t out_len) {
    if (!out || out_len == 0) return;
    out[0] = '\0';
    if (!message.data || message.length == 0) return;
    size_t copy_len = message.length;
    if (copy_len >= out_len) copy_len = out_len - 1;
    memcpy(out, message.data, copy_len);
    out[copy_len] = '\0';
}

char* dup_string_view(WGPUStringView message) {
    size_t len = message.data ? message.length : 0;
    char* out = (char*)malloc(len + 1);
    if (!out) return NULL;
    if (len > 0 && message.data) {
        memcpy(out, message.data, len);
    }
    out[len] = '\0';
    return out;
}

char* dup_c_string(const char* message_ptr, size_t message_len) {
    size_t len = message_ptr ? message_len : 0;
    char* out = (char*)malloc(len + 1);
    if (!out) return NULL;
    if (len > 0 && message_ptr) {
        memcpy(out, message_ptr, len);
    }
    out[len] = '\0';
    return out;
}

const char* error_type_string(uint32_t error_type) {
    switch (error_type) {
        case 0x00000001: return "no-error";
        case 0x00000002: return "validation";
        case 0x00000003: return "out-of-memory";
        case 0x00000004: return "internal";
        default: return "unknown";
    }
}

const char* lost_reason_string(uint32_t reason) {
    if (g_zig_enum_order) {
        switch (reason) {
            case 0: return "unknown";
            case 1: return "destroyed";
            case 3: return "callback-cancelled";
            case 4: return "failed-creation";
            default: return "unknown";
        }
    }
    switch (reason) {
        case 0x00000001: return "unknown";
        case 0x00000002: return "destroyed";
        case 0x00000003: return "callback-cancelled";
        case 0x00000004: return "failed-creation";
        default: return "unknown";
    }
}

napi_value throw_status_error(napi_env env, const char* code, const char* prefix, uint32_t status, const char* detail) {
    char msg[DOE_ERROR_BUF_CAP];
    if (detail && detail[0] != '\0') {
        snprintf(msg, sizeof(msg), "%s (status=%u, detail=%s)", prefix, status, detail);
    } else {
        snprintf(msg, sizeof(msg), "%s (status=%u)", prefix, status);
    }
    /* The provider status travels as a property, e.g. for requestAdapter's
     * Unavailable, which JavaScript maps to a null adapter. */
    napi_value error, code_value, message_value, status_value;
    napi_create_string_utf8(env, code, NAPI_AUTO_LENGTH, &code_value);
    napi_create_string_utf8(env, msg, NAPI_AUTO_LENGTH, &message_value);
    napi_create_error(env, code_value, message_value, &error);
    napi_create_uint32(env, status, &status_value);
    napi_set_named_property(env, error, "status", status_value);
    napi_throw(env, error);
    return NULL;
}

/* ================================================================
 * Callback binding helpers
 * ================================================================ */

DeviceCallbackBinding* binding_take(DeviceCallbackBinding** head, void* device) {
    DeviceCallbackBinding* prev = NULL;
    DeviceCallbackBinding* cur = *head;
    while (cur) {
        if (cur->device == device) {
            if (prev) {
                prev->next = cur->next;
            } else {
                *head = cur->next;
            }
            cur->next = NULL;
            return cur;
        }
        prev = cur;
        cur = cur->next;
    }
    return NULL;
}

void binding_insert(DeviceCallbackBinding** head, DeviceCallbackBinding* binding) {
    binding->next = *head;
    *head = binding;
}

void binding_finalize(napi_env env, void* finalize_data, void* finalize_hint) {
    (void)env;
    (void)finalize_hint;
    DeviceCallbackBinding* binding = (DeviceCallbackBinding*)finalize_data;
    if (binding && binding->value_ref) {
        napi_delete_reference(env, binding->value_ref);
    }
    if (binding) provider_error_log_free(binding->log.head);
    free(binding);
}

void provider_error_log_append(ProviderErrorLog* log, ProviderErrorEntry* entry) {
    while (atomic_flag_test_and_set(&log->lock)) {}
    if (log->tail) log->tail->next = entry;
    else log->head = entry;
    log->tail = entry;
    atomic_flag_clear(&log->lock);
}

ProviderErrorEntry* provider_error_log_take(ProviderErrorLog* log) {
    while (atomic_flag_test_and_set(&log->lock)) {}
    ProviderErrorEntry* entries = log->head;
    log->head = log->tail = NULL;
    atomic_flag_clear(&log->lock);
    return entries;
}

void provider_error_log_free(ProviderErrorEntry* entry) {
    while (entry) {
        ProviderErrorEntry* next = entry->next;
        free(entry->message);
        free(entry);
        entry = next;
    }
}

void release_binding(DeviceCallbackBinding* binding) {
    if (!binding) return;
    if (binding->tsfn) {
        napi_release_threadsafe_function(binding->tsfn, napi_tsfn_release);
    }
}

DeviceCallbackBinding* create_device_callback_binding(
    napi_env env,
    void* device,
    napi_value js_cb,
    const char* resource_name,
    napi_threadsafe_function_call_js call_js,
    napi_value retained_value
) {
    DeviceCallbackBinding* binding = (DeviceCallbackBinding*)calloc(1, sizeof(DeviceCallbackBinding));
    if (!binding) return NULL;
    binding->device = device;

    napi_value async_name;
    if (napi_create_string_utf8(env, resource_name, NAPI_AUTO_LENGTH, &async_name) != napi_ok) {
        free(binding);
        return NULL;
    }
    if (retained_value != NULL) {
        if (napi_create_reference(env, retained_value, 1, &binding->value_ref) != napi_ok) {
            free(binding);
            return NULL;
        }
    }
    if (napi_create_threadsafe_function(
            env,
            js_cb,
            NULL,
            async_name,
            0,
            1,
            binding,
            binding_finalize,
            NULL,
            call_js,
            &binding->tsfn) != napi_ok) {
        if (binding->value_ref) {
            napi_delete_reference(env, binding->value_ref);
        }
        free(binding);
        return NULL;
    }
    napi_unref_threadsafe_function(env, binding->tsfn);
    return binding;
}

napi_value create_gpu_error_value(napi_env env, uint32_t error_type, const char* message) {
    napi_value global;
    napi_value error_ctor;
    napi_value message_val;
    napi_value error_val;
    napi_value name_val;
    napi_get_global(env, &global);
    napi_get_named_property(env, global, "Error", &error_ctor);
    napi_create_string_utf8(env, message ? message : "", NAPI_AUTO_LENGTH, &message_val);
    napi_new_instance(env, error_ctor, 1, &message_val, &error_val);
    napi_create_string_utf8(env,
        error_type == 0x00000002 ? "GPUValidationError"
        : error_type == 0x00000003 ? "GPUOutOfMemoryError"
        : error_type == 0x00000004 ? "GPUInternalError"
        : "GPUError",
        NAPI_AUTO_LENGTH,
        &name_val);
    napi_set_named_property(env, error_val, "name", name_val);
    return error_val;
}

void pop_error_scope_native_callback(uint32_t error_type, WGPUStringView message, void* userdata1, void* userdata2) {
    (void)userdata2;
    PopErrorScopeRequest* request = (PopErrorScopeRequest*)userdata1;
    if (!request) return;

    napi_value result;
    if (error_type == 0x00000001) {
        napi_get_null(request->env, &result);
    } else {
        char error_message[DOE_ERROR_BUF_CAP];
        copy_string_view_message(message, error_message, sizeof(error_message));
        result = create_gpu_error_value(request->env, error_type, error_message);
    }
    napi_resolve_deferred(request->env, request->deferred, result);
    free(request);
}

/* Wakes JS to take the device's provider error log (see the native callback). */
void js_call_uncaptured_error(napi_env env, napi_value js_cb, void* context, void* data) {
    (void)context;
    (void)data;
    if (env == NULL || js_cb == NULL) return;
    napi_value undefined_value;
    napi_get_undefined(env, &undefined_value);
    napi_call_function(env, undefined_value, js_cb, 0, NULL, NULL);
}

void js_call_lost_callback(napi_env env, napi_value js_cb, void* context, void* data) {
    (void)context;
    LostCallbackData* payload = (LostCallbackData*)data;
    if (!payload) return;
    if (env != NULL && js_cb != NULL) {
        napi_value global;
        napi_value undefined_value;
        napi_value result_obj;
        napi_value reason_val;
        napi_value message_val;
        napi_value args[1];

        napi_get_global(env, &global);
        napi_get_undefined(env, &undefined_value);
        napi_create_object(env, &result_obj);
        napi_create_string_utf8(env, lost_reason_string(payload->reason), NAPI_AUTO_LENGTH, &reason_val);
        napi_create_string_utf8(env, payload->message ? payload->message : "", NAPI_AUTO_LENGTH, &message_val);
        napi_set_named_property(env, result_obj, "reason", reason_val);
        napi_set_named_property(env, result_obj, "message", message_val);
        args[0] = result_obj;
        napi_call_function(env, undefined_value, js_cb, 1, args, NULL);
    }
    if (payload->message) free(payload->message);
    free(payload);
}

/* Every provider error lands here, in report order: the package keeps no
 * native error scopes, so JavaScript owns scope routing. The entry joins the
 * device's log, the global sequence moves (JS reads it without a call to tell
 * whether anything was reported), and the JS callback is woken to take the
 * log when nothing else does first. */
void uncaptured_error_native_callback(uint32_t error_type, WGPUStringView message, void* userdata1, void* userdata2) {
    (void)userdata2;
    DeviceCallbackBinding* binding = (DeviceCallbackBinding*)userdata1;
    if (!binding || !binding->tsfn) return;
    ProviderErrorEntry* entry = (ProviderErrorEntry*)calloc(1, sizeof(*entry));
    if (!entry) return;
    entry->type = error_type;
    entry->message = dup_string_view(message);
    provider_error_log_append(&binding->log, entry);
    doe_provider_error_sequence_advance();
    napi_call_threadsafe_function(binding->tsfn, NULL, napi_tsfn_nonblocking);
}

void lost_native_callback(uint32_t reason, const char* message_ptr, size_t message_len, void* userdata) {
    DeviceCallbackBinding* binding = (DeviceCallbackBinding*)userdata;
    if (!binding || !binding->tsfn) return;
    LostCallbackData* payload = (LostCallbackData*)malloc(sizeof(LostCallbackData));
    if (!payload) return;
    payload->reason = reason;
    payload->message = dup_c_string(message_ptr, message_len);
    if (napi_call_threadsafe_function(binding->tsfn, payload, napi_tsfn_nonblocking) != napi_ok) {
        if (payload->message) free(payload->message);
        free(payload);
    }
}

/* ================================================================
 * N-API property helpers: with an exception pending, N-API writes no result, so
 * each starts as "nothing" (NULL, undefined).
 * ================================================================ */

uint32_t get_uint32_prop(napi_env env, napi_value obj, const char* key) {
    napi_value val = NULL;
    napi_get_named_property(env, obj, key, &val);
    uint32_t out = 0;
    napi_get_value_uint32(env, val, &out);
    return out;
}

int64_t get_int64_prop(napi_env env, napi_value obj, const char* key) {
    napi_value val = NULL;
    napi_get_named_property(env, obj, key, &val);
    int64_t out = 0;
    napi_get_value_int64(env, val, &out);
    return out;
}

int64_t get_int64_value(napi_env env, napi_value value) {
    int64_t out = 0;
    napi_get_value_int64(env, value, &out);
    return out;
}

double get_double_prop(napi_env env, napi_value obj, const char* key) {
    napi_value val = NULL;
    napi_get_named_property(env, obj, key, &val);
    double out = 0.0;
    napi_get_value_double(env, val, &out);
    return out;
}

bool get_bool_prop(napi_env env, napi_value obj, const char* key) {
    napi_value val = NULL;
    napi_get_named_property(env, obj, key, &val);
    napi_valuetype vt = napi_undefined;
    napi_typeof(env, val, &vt);
    if (vt != napi_boolean) return false;
    bool out = false;
    napi_get_value_bool(env, val, &out);
    return out;
}

/* A WebIDL dictionary member whose value is undefined is not present. */
bool has_prop(napi_env env, napi_value obj, const char* key) {
    bool result = false;
    napi_has_named_property(env, obj, key, &result);
    return result && prop_type(env, obj, key) != napi_undefined;
}

napi_value get_prop(napi_env env, napi_value obj, const char* key) {
    napi_value val = NULL;
    napi_get_named_property(env, obj, key, &val);
    return val;
}

char* dup_string_value(napi_env env, napi_value value, size_t* out_len) {
    size_t len = 0;
    napi_get_value_string_utf8(env, value, NULL, 0, &len);
    char* out = (char*)malloc(len + 1);
    if (!out) return NULL;
    napi_get_value_string_utf8(env, value, out, len + 1, &len);
    if (out_len) *out_len = len;
    return out;
}

napi_valuetype prop_type(napi_env env, napi_value obj, const char* key) {
    napi_value val = NULL;
    napi_get_named_property(env, obj, key, &val);
    napi_valuetype vt = napi_undefined;
    napi_typeof(env, val, &vt);
    return vt;
}

/* ================================================================
 * Adapter/device/buffer/queue callback functions
 * ================================================================ */

static void adapter_callback(uint32_t status, WGPUAdapter adapter,
    WGPUStringView message, void* userdata1, void* userdata2) {
    (void)userdata2;
    AdapterRequestResult* r = (AdapterRequestResult*)userdata1;
    r->status = status;
    r->adapter = adapter;
    copy_string_view_message(message, r->message, sizeof(r->message));
    r->done = 1;
}

static void device_callback(uint32_t status, WGPUDevice device,
    WGPUStringView message, void* userdata1, void* userdata2) {
    (void)userdata2;
    DeviceRequestResult* r = (DeviceRequestResult*)userdata1;
    r->status = status;
    r->device = device;
    copy_string_view_message(message, r->message, sizeof(r->message));
    r->done = 1;
}

static void buffer_map_callback(uint32_t status, WGPUStringView message,
    void* userdata1, void* userdata2) {
    (void)userdata2;
    BufferMapResult* r = (BufferMapResult*)userdata1;
    r->status = status;
    copy_string_view_message(message, r->message, sizeof(r->message));
    r->done = 1;
}

/* The callback and whoever began the map share the allocation: the second to end frees it. */
struct PendingBufferMap {
    BufferMapResult result;
    DoeWaker* waker; /* Called after the callback, which then runs on the provider's thread. NULL:
                      * it runs in wgpuInstanceProcessEvents. */
    _Atomic uint32_t ends;
};
enum { MAP_CALLBACK_ENDED = 1, MAP_RELEASED = 2 };

static void pending_buffer_map_callback(uint32_t status, WGPUStringView message,
    void* userdata1, void* userdata2) {
    PendingBufferMap* pending = userdata1;
    DoeWaker* waker = pending->waker;
    buffer_map_callback(status, message, &pending->result, userdata2);
    if (atomic_fetch_or(&pending->ends, MAP_CALLBACK_ENDED) & MAP_RELEASED) free(pending);
    if (!waker) return;
    waker_call(waker, NULL);
    waker_release(waker);
}

PendingBufferMap* begin_buffer_map(napi_env env, WGPUBuffer buffer, uint64_t mode, size_t offset, size_t size, DoeWaker* waker) {
    if (!buffer || !pfn_wgpuInstanceProcessEvents ||
        (!pfn_doeNativeBufferMapAsync && !pfn_wgpuBufferMapAsync2)) {
        napi_throw_error(env, "DOE_BUFFER_MAP_ERROR", "bufferMapAsync unavailable");
        return NULL;
    }
    PendingBufferMap* pending = calloc(1, sizeof(*pending));
    if (!pending) {
        napi_throw_error(env, "DOE_BUFFER_MAP_ERROR", "bufferMapAsync allocation failed");
        return NULL;
    }
    pending->waker = waker ? waker_retain(waker) : NULL;
    WGPUBufferMapCallbackInfo callback = {
        .mode = waker ? WGPU_CALLBACK_MODE_ALLOW_SPONTANEOUS : WGPU_CALLBACK_MODE_ALLOW_PROCESS_EVENTS,
        .callback = pending_buffer_map_callback,
        .userdata1 = pending,
    };
    WGPUFuture future = pfn_doeNativeBufferMapAsync
        ? pfn_doeNativeBufferMapAsync(buffer, mode, offset, size, callback)
        : pfn_wgpuBufferMapAsync2(buffer, mode, offset, size, callback);
    if (future.id == 0) {
        if (waker) waker_release(waker);
        free(pending);
        napi_throw_error(env, "DOE_BUFFER_MAP_ERROR", "bufferMapAsync future unavailable");
        return NULL;
    }
    return pending;
}

bool has_buffer_map_ended(WGPUInstance inst, PendingBufferMap* pending) {
    if (!pending->waker && !pending->result.done) pfn_wgpuInstanceProcessEvents(inst);
    return pending->result.done != 0;
}

int wait_buffer_map(napi_env env, WGPUInstance inst, PendingBufferMap* pending) {
    process_events_until(inst, &pending->result.done, gpu_work_timeout_ns(env));
    if (!pending->result.done) {
        napi_throw_error(env, "DOE_BUFFER_MAP_TIMEOUT", "bufferMapAsync timed out");
        return 0;
    }
    if (pending->result.status != WGPU_MAP_ASYNC_STATUS_SUCCESS) {
        throw_status_error(env, "DOE_BUFFER_MAP_ERROR", "bufferMapAsync failed",
            pending->result.status, pending->result.message);
        return 0;
    }
    return 1;
}

void release_buffer_map(PendingBufferMap* pending) {
    if (atomic_fetch_or(&pending->ends, MAP_RELEASED) & MAP_CALLBACK_ENDED) free(pending);
}

int map_buffer_sync(napi_env env, WGPUInstance inst, WGPUBuffer buffer,
    uint64_t mode, size_t offset, size_t size) {
    if (!inst) {
        napi_throw_error(env, "DOE_BUFFER_MAP_ERROR", "bufferMapAsync unavailable");
        return 0;
    }
    PendingBufferMap* pending = begin_buffer_map(env, buffer, mode, offset, size, NULL);
    if (!pending) return 0;
    const int mapped = wait_buffer_map(env, inst, pending);
    release_buffer_map(pending);
    return mapped;
}

void queue_work_done_callback(uint32_t status, WGPUStringView message,
    void* userdata1, void* userdata2) {
    (void)userdata2;
    QueueWorkDoneResult* r = (QueueWorkDoneResult*)userdata1;
    r->status = status;
    copy_string_view_message(message, r->message, sizeof(r->message));
    r->done = 1;
}

/* Heap-backed pending states keep callback userdata valid if a sync wait times
 * out before the provider delivers or cancels the future. */
typedef struct { QueueWorkDoneResult result; bool abandoned; } PendingQueueWorkDone;
typedef struct { AdapterRequestResult result; bool abandoned; } PendingAdapterRequest;
typedef struct { DeviceRequestResult result; bool abandoned; } PendingDeviceRequest;

static void pending_queue_work_done_callback(uint32_t status, WGPUStringView message,
    void* userdata1, void* userdata2) {
    PendingQueueWorkDone* pending = userdata1;
    queue_work_done_callback(status, message, &pending->result, userdata2);
    if (pending->abandoned) free(pending);
}

static void pending_adapter_callback(uint32_t status, WGPUAdapter adapter,
    WGPUStringView message, void* userdata1, void* userdata2) {
    PendingAdapterRequest* pending = userdata1;
    adapter_callback(status, adapter, message, &pending->result, userdata2);
    if (pending->abandoned) {
        if (pending->result.adapter && pfn_wgpuAdapterRelease) pfn_wgpuAdapterRelease(pending->result.adapter);
        free(pending);
    }
}

static void pending_device_callback(uint32_t status, WGPUDevice device,
    WGPUStringView message, void* userdata1, void* userdata2) {
    PendingDeviceRequest* pending = userdata1;
    device_callback(status, device, message, &pending->result, userdata2);
    if (pending->abandoned) {
        if (pending->result.device && pfn_wgpuDeviceRelease) pfn_wgpuDeviceRelease(pending->result.device);
        free(pending);
    }
}

int wait_queue_work_done_events(
    napi_env env, WGPUInstance inst, WGPUQueue queue,
    QueueWorkDoneResult* out_result, uint64_t* out_wait_ns,
    const char* future_msg, const char* timeout_code, const char* timeout_msg) {
    PendingQueueWorkDone* pending = calloc(1, sizeof(*pending));
    if (!pending) {
        napi_throw_error(env, "DOE_QUEUE_FLUSH_ERROR", "queue wait allocation failed");
        return 0;
    }
    WGPUQueueWorkDoneCallbackInfo cb_info = {
        .nextInChain = NULL,
        .mode = WGPU_CALLBACK_MODE_ALLOW_PROCESS_EVENTS,
        .callback = pending_queue_work_done_callback,
        .userdata1 = pending,
        .userdata2 = NULL,
    };
    WGPUFuture future = pfn_wgpuQueueOnSubmittedWorkDone(queue, cb_info);
    if (future.id == 0) {
        free(pending);
        napi_throw_error(env, "DOE_ERROR", future_msg);
        return 0;
    }
    const uint64_t wait_started_ns = monotonic_now_ns();
    if (!process_events_until(inst, &pending->result.done, gpu_work_timeout_ns(env))) {
        const uint32_t st = pending->result.status;
        char msg[DOE_ERROR_BUF_CAP];
        memcpy(msg, pending->result.message, sizeof(msg));
        pending->abandoned = true;
        if (timeout_code) throw_status_error(env, timeout_code, timeout_msg, st, msg);
        else napi_throw_error(env, "DOE_ERROR", timeout_msg);
        return 0;
    }
    if (out_wait_ns) *out_wait_ns = monotonic_now_ns() - wait_started_ns;
    *out_result = pending->result;
    free(pending);
    return 1;
}

int wait_queue_work_done_wait_any(
    napi_env env, WGPUInstance inst, WGPUQueue queue, uint32_t callback_mode,
    QueueWorkDoneResult* out_result, uint64_t* out_wait_ns,
    const char* future_msg, const char* timeout_msg, const char* unavail_msg, const char* unsup_msg) {
    PendingQueueWorkDone* pending = calloc(1, sizeof(*pending));
    if (!pending) {
        napi_throw_error(env, "DOE_QUEUE_FLUSH_ERROR", "queue wait allocation failed");
        return 0;
    }
    WGPUQueueWorkDoneCallbackInfo cb_info = {
        .nextInChain = NULL,
        .mode = callback_mode,
        .callback = pending_queue_work_done_callback,
        .userdata1 = pending,
        .userdata2 = NULL,
    };
    WGPUFuture future = pfn_wgpuQueueOnSubmittedWorkDone(queue, cb_info);
    if (future.id == 0) {
        free(pending);
        napi_throw_error(env, "DOE_ERROR", future_msg);
        return 0;
    }
    const uint64_t start_ns = monotonic_now_ns();
    while (!pending->result.done) {
        WGPUFutureWaitInfo wait_info = { .future = future, .completed = 0 };
        uint32_t wait_status = pfn_wgpuInstanceWaitAny(inst, 1, &wait_info, 0);
        if (wait_status == WGPU_WAIT_STATUS_SUCCESS) {
            if (!pending->result.done) pfn_wgpuInstanceProcessEvents(inst);
        } else if (wait_status == WGPU_WAIT_STATUS_TIMED_OUT) {
            pfn_wgpuInstanceProcessEvents(inst);
            if (!pending->result.done && monotonic_now_ns() - start_ns >= gpu_work_timeout_ns(env)) {
                pending->abandoned = true;
                napi_throw_error(env, "DOE_QUEUE_TIMEOUT", timeout_msg);
                return 0;
            }
            if (!pending->result.done) wait_slice();
        } else if (wait_status == WGPU_WAIT_STATUS_ERROR) {
            pending->abandoned = true;
            napi_throw_error(env, "DOE_QUEUE_UNAVAILABLE", unavail_msg);
            return 0;
        } else {
            pending->abandoned = true;
            napi_throw_error(env, "DOE_ERROR", unsup_msg);
            return 0;
        }
    }
    if (out_wait_ns) *out_wait_ns = monotonic_now_ns() - start_ns;
    *out_result = pending->result;
    free(pending);
    return 1;
}

int request_adapter_sync_pending(
    napi_env env, WGPUInstance inst, const WGPURequestAdapterOptions* opts,
    AdapterRequestResult* out_result) {
    PendingAdapterRequest* pending = calloc(1, sizeof(*pending));
    if (!pending) {
        napi_throw_error(env, "DOE_REQUEST_ADAPTER_ERROR", "requestAdapter allocation failed");
        return 0;
    }
    WGPUFuture future;
    if (pfn_doeRequestAdapterFlat) {
        future = pfn_doeRequestAdapterFlat(
            inst, opts, WGPU_CALLBACK_MODE_ALLOW_PROCESS_EVENTS, pending_adapter_callback, pending, NULL);
    } else {
        const WGPURequestAdapterCallbackInfo cb_info = {
            .nextInChain = NULL,
            .mode = WGPU_CALLBACK_MODE_ALLOW_PROCESS_EVENTS,
            .callback = pending_adapter_callback,
            .userdata1 = pending,
            .userdata2 = NULL,
        };
        future = pfn_wgpuInstanceRequestAdapter(inst, opts, cb_info);
    }
    if (future.id == 0) {
        free(pending);
        napi_throw_error(env, "DOE_ERROR", "requestAdapter future unavailable");
        return 0;
    }
    if (!process_events_until(inst, &pending->result.done, current_timeout_ns(env))) {
        const uint32_t st = pending->result.status;
        char msg[DOE_ERROR_BUF_CAP];
        memcpy(msg, pending->result.message, sizeof(msg));
        pending->abandoned = true;
        throw_status_error(env, "DOE_REQUEST_ADAPTER_TIMEOUT", "requestAdapter timed out", st, msg);
        return 0;
    }
    *out_result = pending->result;
    free(pending);
    return 1;
}

int request_device_sync_pending(
    napi_env env, WGPUInstance inst, WGPUAdapter adapter, const WGPUDeviceDescriptor* desc,
    bool allow_flat, DeviceRequestResult* out_result) {
    PendingDeviceRequest* pending = calloc(1, sizeof(*pending));
    if (!pending) {
        napi_throw_error(env, "DOE_REQUEST_DEVICE_ERROR", "requestDevice allocation failed");
        return 0;
    }
    const WGPURequestDeviceCallbackInfo cb_info = {
        .nextInChain = NULL,
        .mode = WGPU_CALLBACK_MODE_ALLOW_PROCESS_EVENTS,
        .callback = pending_device_callback,
        .userdata1 = pending,
        .userdata2 = NULL,
    };
    WGPUFuture future = (allow_flat && pfn_doeRequestDeviceFlat)
        ? pfn_doeRequestDeviceFlat(adapter, desc, WGPU_CALLBACK_MODE_ALLOW_PROCESS_EVENTS, pending_device_callback, pending, NULL)
        : (pfn_doeNativeAdapterRequestDevice
            ? pfn_doeNativeAdapterRequestDevice(adapter, desc, cb_info)
            : pfn_wgpuAdapterRequestDevice(adapter, desc, cb_info));
    if (future.id == 0) {
        free(pending);
        napi_throw_error(env, "DOE_ERROR", "requestDevice future unavailable");
        return 0;
    }
    if (!process_events_until(inst, &pending->result.done, current_timeout_ns(env))) {
        const uint32_t st = pending->result.status;
        char msg[DOE_ERROR_BUF_CAP];
        memcpy(msg, pending->result.message, sizeof(msg));
        pending->abandoned = true;
        throw_status_error(env, "DOE_REQUEST_DEVICE_TIMEOUT", "requestDevice timed out", st, msg);
        return 0;
    }
    *out_result = pending->result;
    free(pending);
    return 1;
}

/* ================================================================
 * Buffer data extraction helper (ArrayBuffer / TypedArray / Buffer)
 * ================================================================ */

void extract_buffer_data(napi_env env, napi_value val, void** out_ptr, size_t* out_len) {
    *out_ptr = NULL;
    *out_len = 0;
    bool is_typedarray = false;
    napi_is_typedarray(env, val, &is_typedarray);
    if (is_typedarray) {
        napi_typedarray_type ta_type;
        size_t ta_length = 0;
        void* ta_data = NULL;
        napi_value ta_ab;
        size_t ta_byte_offset = 0;
        napi_get_typedarray_info(env, val, &ta_type, &ta_length, &ta_data, &ta_ab, &ta_byte_offset);
        *out_ptr = ta_data;
        size_t elem_size = 1;
        switch (ta_type) {
            case napi_int16_array: case napi_uint16_array: elem_size = 2; break;
            case napi_int32_array: case napi_uint32_array: case napi_float32_array: elem_size = 4; break;
            case napi_float64_array: case napi_bigint64_array: case napi_biguint64_array: elem_size = 8; break;
            default: elem_size = 1; break;
        }
        *out_len = ta_length * elem_size;
        return;
    }
    bool is_ab = false;
    napi_is_arraybuffer(env, val, &is_ab);
    if (is_ab) {
        napi_get_arraybuffer_info(env, val, out_ptr, out_len);
        return;
    }
    bool is_buffer = false;
    napi_is_buffer(env, val, &is_buffer);
    if (is_buffer) {
        napi_get_buffer_info(env, val, out_ptr, out_len);
    }
}
