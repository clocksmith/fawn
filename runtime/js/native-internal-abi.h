/* SPDX-License-Identifier: MIT */
#ifndef DOE_JS_NATIVE_INTERNAL_ABI_H
#define DOE_JS_NATIVE_INTERNAL_ABI_H
#include "native-abi.h"
#include <stdbool.h>
#include <stdint.h>

enum { LAST_FEATURE = WGPUFeatureName_AtomicVec2uMinMax }; /* as FEATURE_NAMES in native-abi-bridge.js */

enum {
    ABI_MAX_PAYLOAD = 262144,
    ABI_MAX_FUTURES = 256,
    ABI_MAX_STRING = 4096,
};

typedef enum abi_future_kind {
    FUTURE_NONE = 0,
    FUTURE_ADAPTER = 1,
    FUTURE_DEVICE = 2,
    FUTURE_MAP = 3,
    FUTURE_WORK_DONE = 4,
    FUTURE_POP_SCOPE = 5,
    FUTURE_PIPELINE_ASYNC = 6,
    FUTURE_COMPILATION_INFO = 7,
} abi_future_kind;

typedef struct abi_object {
    uint32_t id;
    uint32_t refs;
    uint32_t kind;
    uint64_t size;
    uint64_t usage;
    WGPUBufferMapState map_state;
    uint64_t map_request;
    size_t begin;
    size_t length;
    unsigned char *range;
    int writable;
    bool dirty;
} abi_object;

typedef struct abi_device {
    abi_object object;
    struct abi_device *next;
    WGPUUncapturedErrorCallbackInfo uncaptured;
    WGPUDeviceLostCallbackInfo lost;
    bool destroyed;
} abi_device;

typedef struct abi_future {
    uint64_t id;
    uint32_t token;
    abi_future_kind kind;
    WGPUCallbackMode mode;
    int completed;
    int invoked;
    int status;
    int error_type;
    uint32_t result_id;
    char *message;
    union {
        WGPURequestAdapterCallbackInfo adapter;
        WGPURequestDeviceCallbackInfo device;
        WGPUBufferMapCallbackInfo map;
        WGPUQueueWorkDoneCallbackInfo work_done;
        WGPUPopErrorScopeCallbackInfo pop_scope;
        WGPUCreateComputePipelineAsyncCallbackInfo pipeline;
        WGPUCompilationInfoCallbackInfo compilation_info;
    } cb;
    abi_object *target;
    WGPUUncapturedErrorCallbackInfo uncaptured;
    WGPUDeviceLostCallbackInfo lost;
} abi_future;

typedef struct abi_reply {
    uint32_t value;
    size_t length;
    unsigned char *bytes;
    int ok;
} abi_reply;

/* The connection and all callback storage stay in native-abi.c. */
#define DOE_JS_PRIVATE __attribute__((visibility("hidden")))
DOE_JS_PRIVATE uint32_t doe_js_abi_obj_id(const void *handle);
DOE_JS_PRIVATE size_t doe_js_abi_string_view_len(WGPUStringView sv);
DOE_JS_PRIVATE void doe_js_abi_set_last_error(const char *msg);
DOE_JS_PRIVATE void doe_js_abi_add_ref(void *handle);
DOE_JS_PRIVATE abi_future *doe_js_abi_alloc_future(abi_future_kind kind, WGPUCallbackMode mode, uint32_t token);
DOE_JS_PRIVATE uint32_t doe_js_abi_rpc_simple(const char *op, uint32_t a, uint32_t b, uint64_t x, uint64_t y, uint64_t z);
DOE_JS_PRIVATE abi_reply doe_js_abi_rpc_call(const char *op, uint32_t a, uint32_t b, uint64_t x, uint64_t y, uint64_t z,
                          const void *bytes, size_t length);
DOE_JS_PRIVATE abi_object *doe_js_abi_wrap_object(uint32_t id, uint32_t kind);
DOE_JS_PRIVATE uint32_t doe_js_abi_label_call(const char *operation, const void *handle, WGPUStringView label);
DOE_JS_PRIVATE void doe_js_abi_release_obj(void *handle);
#undef DOE_JS_PRIVATE

void wgpuDeviceSetDeviceLostCallback(WGPUDevice d, WGPUDeviceLostCallback callback, void *userdata);
void wgpuDeviceSetUncapturedErrorCallback(WGPUDevice d, WGPUUncapturedErrorCallback callback, void *userdata);
void wgpuDeviceTick(WGPUDevice d);
#endif
