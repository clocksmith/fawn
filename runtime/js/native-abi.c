/* SPDX-License-Identifier: MIT */
/* Expanded C11 webgpu.h ABI frontend backed by the Doe JavaScript host.
 * Never calls Doe C, Dawn, or CPU fallbacks; fails closed if no JS host is attached. */
#include "native-abi.h"
#include <assert.h>
#include <errno.h>
#include <inttypes.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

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

static _Thread_local FILE *g_input = NULL;
static _Thread_local FILE *g_output = NULL;
static _Thread_local int g_attached = 0;
static _Thread_local char g_last_error[256] = "no_js_host_attached";
static _Thread_local uint64_t g_next_future = 0;
static _Thread_local abi_future g_futures[ABI_MAX_FUTURES];
static _Thread_local abi_device *g_devices;

static void set_last_error(const char *msg)
{
    snprintf(g_last_error, sizeof(g_last_error), "%s", msg ? msg : "unknown");
}

void doe_js_abi_attach_fd(int fd)
{
    if (g_attached)
        doe_js_abi_detach();
    if (fd < 0) {
        set_last_error("invalid_fd");
        return;
    }
    int dup_fd = dup(fd);
    if (dup_fd < 0) {
        set_last_error("dup_failed");
        return;
    }
    g_input = fdopen(dup_fd, "r");
    g_output = fdopen(fd, "w");
    if (!g_input || !g_output) {
        if (g_input)
            fclose(g_input);
        else
            close(dup_fd);
        if (g_output)
            fclose(g_output);
        else
            close(fd);
        g_input = NULL;
        g_output = NULL;
        set_last_error("fdopen_failed");
        return;
    }
    g_attached = 1;
    g_next_future = 0;
    memset(g_futures, 0, sizeof(g_futures));
    g_devices = NULL;
    set_last_error("ok");
}

static void release_obj(void *handle);

void doe_js_abi_detach(void)
{
    if (g_output) {
        fclose(g_output);
        g_output = NULL;
    }
    if (g_input) {
        fclose(g_input);
        g_input = NULL;
    }
    for (size_t i = 0; i < ABI_MAX_FUTURES; ++i) {
        release_obj(g_futures[i].target);
        free(g_futures[i].message);
        g_futures[i].message = NULL;
    }
    memset(g_futures, 0, sizeof(g_futures));
    g_attached = 0;
    set_last_error("no_js_host_attached");
}

int doe_js_abi_is_attached(void)
{
    return g_attached && g_input && g_output;
}

int doe_js_abi_connect_env(void)
{
    if (doe_js_abi_is_attached())
        return 1;
    const char *sock_path = getenv("DOE_JS_WEBGPU_HOST_SOCK");
    if (!sock_path || !*sock_path) {
        set_last_error("missing_js_host_socket");
        return 0;
    }
    struct sockaddr_un addr;
    if (strlen(sock_path) >= sizeof(addr.sun_path)) {
        set_last_error("js_host_socket_path_too_long");
        return 0;
    }
    int fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (fd < 0) {
        set_last_error("socket_create_failed");
        return 0;
    }
    memset(&addr, 0, sizeof(addr));
    addr.sun_family = AF_UNIX;
    snprintf(addr.sun_path, sizeof(addr.sun_path), "%s", sock_path);
    if (connect(fd, (struct sockaddr *)&addr, sizeof(addr)) != 0) {
        close(fd);
        set_last_error("js_host_connect_failed");
        return 0;
    }
    doe_js_abi_attach_fd(fd);
    return doe_js_abi_is_attached();
}

const char *doe_js_abi_last_error(void)
{
    return g_last_error;
}

static size_t string_view_len(WGPUStringView sv)
{
    if (!sv.data)
        return 0;
    if (sv.length == WGPU_STRLEN)
        return strlen(sv.data);
    return sv.length;
}

static abi_reply rpc_call(const char *op, uint32_t a, uint32_t b, uint64_t x, uint64_t y, uint64_t z,
                          const void *bytes, size_t length)
{
    abi_reply err = {.value = 0, .length = 0, .bytes = NULL, .ok = 0};
    if (!doe_js_abi_is_attached()) {
        set_last_error("missing_js_host");
        return err;
    }
    if (length > ABI_MAX_PAYLOAD) {
        set_last_error("payload_too_large");
        return err;
    }
    fprintf(g_output, "%s %u %u %" PRIu64 " %" PRIu64 " %" PRIu64 " ", op, a, b, x, y, z);
    const unsigned char *src = (const unsigned char *)bytes;
    for (size_t i = 0; i < length; i++)
        fprintf(g_output, "%02x", src[i]);
    fputc('\n', g_output);
    if (fflush(g_output) != 0) {
        set_last_error("js_host_write_failed");
        return err;
    }
    size_t line_cap = ABI_MAX_PAYLOAD * 2 + 128;
    char *line = (char *)malloc(line_cap);
    if (!line) {
        set_last_error("oom");
        return err;
    }
    if (!fgets(line, (int)line_cap, g_input) || line[0] != '=' || !strchr(line, '\n')) {
        free(line);
        set_last_error("js_host_reply_failed");
        return err;
    }
    char *hex = NULL;
    unsigned long value = strtoul(line + 1, &hex, 10);
    if (!hex || *hex != ' ') {
        free(line);
        set_last_error("js_host_malformed_reply");
        return err;
    }
    hex++;
    size_t digits = strcspn(hex, "\n");
    if ((digits % 2) != 0 || digits / 2 > ABI_MAX_PAYLOAD) {
        free(line);
        set_last_error("js_host_malformed_hex");
        return err;
    }
    abi_reply r = {.value = (uint32_t)value, .length = digits / 2, .bytes = NULL, .ok = 1};
    if (r.length) {
        r.bytes = (unsigned char *)malloc(r.length);
        if (!r.bytes) {
            free(line);
            set_last_error("oom");
            return err;
        }
        for (size_t i = 0; i < r.length; i++) {
            char pair[3] = {hex[i * 2], hex[i * 2 + 1], 0};
            r.bytes[i] = (unsigned char)strtoul(pair, NULL, 16);
        }
    }
    free(line);
    return r;
}

static uint32_t rpc_simple(const char *op, uint32_t a, uint32_t b, uint64_t x, uint64_t y, uint64_t z)
{
    abi_reply r = rpc_call(op, a, b, x, y, z, NULL, 0);
    free(r.bytes);
    return r.ok ? r.value : 0;
}

static abi_object *wrap_object(uint32_t id, uint32_t kind)
{
    if (!id)
        return NULL;
    abi_object *o = (abi_object *)calloc(1, sizeof(*o));
    if (!o)
        return NULL;
    o->id = id;
    o->refs = 1;
    o->kind = kind;
    o->map_state = WGPUBufferMapState_Unmapped;
    return o;
}

static WGPUDevice wrap_device(uint32_t id, WGPUUncapturedErrorCallbackInfo uncaptured, WGPUDeviceLostCallbackInfo lost)
{
    if (!id) return NULL;
    abi_device *d = calloc(1, sizeof(*d));
    if (!d) {
        rpc_simple("release", id, 0, 0, 0, 0);
        return NULL;
    }
    d->object = (abi_object){.id = id, .refs = 1, .kind = 3};
    d->uncaptured = uncaptured;
    d->lost = lost;
    d->next = g_devices;
    g_devices = d;
    return (WGPUDevice)d;
}

static uint32_t obj_id(const void *handle)
{
    return handle ? ((const abi_object *)handle)->id : 0;
}

static void add_ref(void *handle)
{
    if (handle)
        ((abi_object *)handle)->refs += 1;
}

static void release_obj(void *handle)
{
    if (!handle)
        return;
    abi_object *o = (abi_object *)handle;
    if (o->refs > 1) {
        o->refs -= 1;
        return;
    }
    if (o->kind == 3) {
        abi_device **link = &g_devices;
        while (*link && &(*link)->object != o) link = &(*link)->next;
        if (*link) *link = (*link)->next;
    }
    if (doe_js_abi_is_attached())
        rpc_simple("release", o->id, 0, 0, 0, 0);
    free(o->range);
    free(o);
}

static abi_future *alloc_future(abi_future_kind kind, WGPUCallbackMode mode, uint32_t token)
{
    for (size_t i = 0; i < ABI_MAX_FUTURES; ++i) {
        if (g_futures[i].kind == FUTURE_NONE) {
            memset(&g_futures[i], 0, sizeof(g_futures[i]));
            g_futures[i].id = ++g_next_future;
            g_futures[i].kind = kind;
            g_futures[i].mode = mode;
            g_futures[i].token = token;
            return &g_futures[i];
        }
    }
    return NULL;
}

static abi_future *find_future(uint64_t id)
{
    if (!id)
        return NULL;
    for (size_t i = 0; i < ABI_MAX_FUTURES; ++i) {
        if (g_futures[i].kind != FUTURE_NONE && g_futures[i].id == id)
            return &g_futures[i];
    }
    return NULL;
}

/* Diagnostic records hold six little-endian u32 fields followed by UTF-8 text.
 * The callback borrows the decoded records and strings for its invocation. */
static bool decode_compilation_info(const unsigned char *data, size_t size, WGPUCompilationInfo *info)
{
    size_t pos = 0, count = 0;
    while (pos < size) {
        uint32_t length;
        if (size - pos < 24) return false;
        memcpy(&length, data + pos + 20, 4);
        if (length > size - pos - 24) return false;
        pos += 24 + (size_t)length;
        count++;
    }
    if (!count) return true;
    WGPUCompilationMessage *messages = calloc(count, sizeof(*messages));
    if (!messages) return false;
    pos = 0;
    for (size_t i = 0; i < count; ++i) {
        uint32_t fields[6];
        memcpy(fields, data + pos, sizeof(fields));
        messages[i] = (WGPUCompilationMessage){
            .type = (WGPUCompilationMessageType)fields[0], .lineNum = fields[1],
            .linePos = fields[2], .offset = fields[3], .length = fields[4],
            .message = {(const char *)data + pos + 24, fields[5]},
        };
        pos += 24 + (size_t)fields[5];
    }
    info->messageCount = count;
    info->messages = messages;
    return true;
}

static void deliver_compilation_info(abi_future *f)
{
    WGPUCompilationInfo info = WGPU_COMPILATION_INFO_INIT;
    WGPUCompilationInfoRequestStatus status = (WGPUCompilationInfoRequestStatus)f->status;
    unsigned char *data = NULL;
    if (f->result_id) {
        uint32_t id = f->result_id;
        abi_reply header = rpc_call("diagnostics", id, 0, 0, 0, 0, NULL, 0);
        size_t size = header.value;
        free(header.bytes);
        if (header.ok && size) data = malloc(size);
        bool ok = data != NULL;
        for (size_t pos = 0; ok && pos < size;) {
            size_t length = size - pos < ABI_MAX_PAYLOAD ? size - pos : ABI_MAX_PAYLOAD;
            abi_reply chunk = rpc_call("diagnostics", id, 0, pos, length, 0, NULL, 0);
            ok = chunk.ok && chunk.value == size && chunk.length == length;
            if (ok) memcpy(data + pos, chunk.bytes, length);
            free(chunk.bytes);
            pos += length;
        }
        if (!ok || !decode_compilation_info(data, size, &info))
            status = WGPUCompilationInfoRequestStatus_CallbackCancelled;
        rpc_simple("release", id, 0, 0, 0, 0);
    }
    if (f->cb.compilation_info.callback)
        f->cb.compilation_info.callback(status, status == WGPUCompilationInfoRequestStatus_Success ? &info : NULL,
                                        f->cb.compilation_info.userdata1, f->cb.compilation_info.userdata2);
    free((void *)info.messages);
    free(data);
}

static void fire_future(abi_future *f)
{
    if (!f || !f->completed || f->invoked)
        return;
    f->invoked = 1;
    WGPUStringView msg = f->message ? (WGPUStringView){f->message, strlen(f->message)} : (WGPUStringView){"", 0};
    switch (f->kind) {
    case FUTURE_ADAPTER: {
        WGPUAdapter a = (WGPUAdapter)wrap_object(f->result_id, 2);
        if (f->cb.adapter.callback)
            f->cb.adapter.callback((WGPURequestAdapterStatus)f->status, a, msg, f->cb.adapter.userdata1,
                                   f->cb.adapter.userdata2);
        break;
    }
    case FUTURE_DEVICE: {
        WGPUDevice d = wrap_device(f->result_id, f->uncaptured, f->lost);
        if (f->cb.device.callback)
            f->cb.device.callback((WGPURequestDeviceStatus)f->status, d, msg, f->cb.device.userdata1,
                                  f->cb.device.userdata2);
        break;
    }
    case FUTURE_MAP:
        if (f->target) {
            if (f->target->map_request == f->id) {
                f->target->map_request = 0;
                f->target->map_state = f->status == WGPUMapAsyncStatus_Success
                    ? WGPUBufferMapState_Mapped : WGPUBufferMapState_Unmapped;
            } else {
                f->status = WGPUMapAsyncStatus_Aborted;
            }
            release_obj(f->target);
            f->target = NULL;
        }
        if (f->cb.map.callback)
            f->cb.map.callback((WGPUMapAsyncStatus)f->status, msg, f->cb.map.userdata1, f->cb.map.userdata2);
        break;
    case FUTURE_WORK_DONE:
        if (f->cb.work_done.callback)
            f->cb.work_done.callback((WGPUQueueWorkDoneStatus)f->status, msg, f->cb.work_done.userdata1,
                                     f->cb.work_done.userdata2);
        break;
    case FUTURE_POP_SCOPE:
        if (f->cb.pop_scope.callback)
            f->cb.pop_scope.callback((WGPUPopErrorScopeStatus)f->status, (WGPUErrorType)f->error_type, msg,
                                     f->cb.pop_scope.userdata1, f->cb.pop_scope.userdata2);
        break;
    case FUTURE_PIPELINE_ASYNC: {
        WGPUComputePipeline p = (WGPUComputePipeline)wrap_object(f->result_id, 10);
        if (f->cb.pipeline.callback)
            f->cb.pipeline.callback((WGPUCreatePipelineAsyncStatus)f->status, p, msg, f->cb.pipeline.userdata1,
                                    f->cb.pipeline.userdata2);
        break;
    }
    case FUTURE_COMPILATION_INFO:
        deliver_compilation_info(f);
        break;
    default:
        break;
    }
    free(f->message);
    f->message = NULL;
    f->kind = FUTURE_NONE;
}

static void drain_uncaptured_errors(void)
{
    if (!doe_js_abi_is_attached())
        return;
    abi_reply r = rpc_call("take_errors", 0, 0, 0, 0, 0, NULL, 0);
    if (r.ok) {
        size_t pos = 0;
        while (r.length - pos >= 12) {
            uint32_t fields[3]; /* device, error type, UTF-8 byte length */
            memcpy(fields, r.bytes + pos, sizeof(fields));
            pos += sizeof(fields);
            if (fields[2] > r.length - pos) break;
            for (abi_device *d = g_devices; d; d = d->next) {
                if (d->object.id != fields[0]) continue;
                WGPUUncapturedErrorCallbackInfo cb = d->uncaptured;
                WGPUDevice handle = (WGPUDevice)d;
                WGPUStringView sv = {(const char *)(r.bytes + pos), fields[2]};
                if (cb.callback) cb.callback(&handle, (WGPUErrorType)fields[1], sv, cb.userdata1, cb.userdata2);
                break;
            }
            pos += fields[2];
        }
    }
    free(r.bytes);
}

static void update_future_from_reply(abi_future *f, const unsigned char *entry, size_t entry_len)
{
    if (!f || entry_len < 16)
        return;
    uint32_t completed = 0;
    uint32_t status = 0;
    uint32_t err_type = 0;
    uint32_t result_id = 0;
    memcpy(&completed, entry, 4);
    memcpy(&status, entry + 4, 4);
    memcpy(&err_type, entry + 8, 4);
    memcpy(&result_id, entry + 12, 4);
    if (!completed)
        return;
    f->completed = 1;
    f->status = (int)status;
    f->error_type = (int)err_type;
    f->result_id = result_id;
    if (entry_len > 16) {
        size_t mlen = entry_len - 16;
        f->message = (char *)malloc(mlen + 1);
        if (f->message) {
            memcpy(f->message, entry + 16, mlen);
            f->message[mlen] = 0;
        }
    }
}

static void poll_pending_futures(uint32_t instance_id, const uint32_t *tokens, size_t count, uint64_t timeout_ns)
{
    if (!doe_js_abi_is_attached())
        return;
    size_t payload_len = count * 4;
    unsigned char *payload = payload_len ? (unsigned char *)malloc(payload_len) : NULL;
    if (payload_len && !payload)
        return;
    for (size_t i = 0; i < count; ++i)
        memcpy(payload + i * 4, &tokens[i], 4);
    abi_reply r = rpc_call("wait_many", instance_id, (uint32_t)count, timeout_ns, 0, 0, payload, payload_len);
    free(payload);
    if (r.ok && r.length > 0) {
        size_t pos = 0;
        while (pos + 24 <= r.length) {
            uint32_t token = 0;
            uint32_t mlen = 0;
            memcpy(&token, r.bytes + pos, 4);
            memcpy(&mlen, r.bytes + pos + 20, 4);
            if (pos + 24 + mlen > r.length)
                break;
            unsigned char entry[ABI_MAX_STRING + 16];
            size_t copy_mlen = mlen < ABI_MAX_STRING ? mlen : ABI_MAX_STRING;
            memcpy(entry, r.bytes + pos + 4, 16);
            if (copy_mlen)
                memcpy(entry + 16, r.bytes + pos + 24, copy_mlen);
            for (size_t i = 0; i < ABI_MAX_FUTURES; ++i) {
                if (g_futures[i].kind != FUTURE_NONE && g_futures[i].token == token) {
                    update_future_from_reply(&g_futures[i], entry, 16 + copy_mlen);
                    break;
                }
            }
            pos += 24 + mlen;
        }
    }
    free(r.bytes);
    drain_uncaptured_errors();
}

int doe_js_abi_query_identity(char *out, size_t capacity)
{
    if (!out || capacity == 0)
        return 0;
    out[0] = 0;
    if (!doe_js_abi_is_attached()) {
        set_last_error("missing_js_host");
        return 0;
    }
    abi_reply r = rpc_call("identity", 0, 0, 0, 0, 0, NULL, 0);
    if (!r.ok || r.value != 1 || r.length == 0) {
        free(r.bytes);
        set_last_error("identity_probe_failed");
        return 0;
    }
    size_t n = r.length < capacity - 1 ? r.length : capacity - 1;
    memcpy(out, r.bytes, n);
    out[n] = 0;
    free(r.bytes);
    return 1;
}

static const WGPUStringView EMPTY_STR = {"", 0};

/* === WebGPU C API Entrypoints === */

WGPUInstance wgpuCreateInstance(const WGPUInstanceDescriptor *desc)
{
    (void)desc;
    if (!doe_js_abi_is_attached() && !doe_js_abi_connect_env())
        return NULL;
    char identity[64] = {0};
    if (!doe_js_abi_query_identity(identity, sizeof(identity)) || strcmp(identity, "doe-js") != 0) {
        set_last_error("provider_identity_mismatch");
        return NULL;
    }
    return (WGPUInstance)wrap_object(rpc_simple("instance", 0, 0, 0, 0, 0), 1);
}

void wgpuInstanceAddRef(WGPUInstance i) { add_ref(i); }
void wgpuInstanceRelease(WGPUInstance i) { release_obj(i); }

WGPUFuture wgpuInstanceRequestAdapter(WGPUInstance instance, const WGPURequestAdapterOptions *opts,
                                      WGPURequestAdapterCallbackInfo cb)
{
    uint32_t fallback = opts ? !!opts->forceFallbackAdapter : 1;
    uint32_t level = opts ? (uint32_t)opts->featureLevel : 0;
    uint32_t adapter_id = rpc_simple("adapter", obj_id(instance), 0, fallback, level, 0);
    WGPURequestAdapterStatus st = adapter_id ? WGPURequestAdapterStatus_Success : WGPURequestAdapterStatus_Unavailable;
    if (cb.mode == WGPUCallbackMode_AllowSpontaneous || cb.mode == 0) {
        WGPUAdapter a = (WGPUAdapter)wrap_object(adapter_id, 2);
        if (cb.callback)
            cb.callback(st, a, EMPTY_STR, cb.userdata1, cb.userdata2);
        return (WGPUFuture){++g_next_future};
    }
    abi_future *f = alloc_future(FUTURE_ADAPTER, cb.mode, 0);
    if (!f)
        return WGPU_FUTURE_INIT;
    f->completed = 1;
    f->status = (int)st;
    f->result_id = adapter_id;
    f->cb.adapter = cb;
    return (WGPUFuture){f->id};
}

void wgpuInstanceProcessEvents(WGPUInstance instance)
{
    if (!instance || !doe_js_abi_is_attached())
        return;
    uint32_t tokens[ABI_MAX_FUTURES];
    size_t count = 0;
    for (size_t i = 0; i < ABI_MAX_FUTURES; ++i) {
        if (g_futures[i].kind != FUTURE_NONE && !g_futures[i].completed &&
            (g_futures[i].mode == WGPUCallbackMode_AllowProcessEvents ||
             g_futures[i].mode == WGPUCallbackMode_AllowSpontaneous)) {
            tokens[count++] = g_futures[i].token;
        }
    }
    poll_pending_futures(obj_id(instance), tokens, count, 0);
    for (size_t i = 0; i < ABI_MAX_FUTURES; ++i) {
        if (g_futures[i].kind != FUTURE_NONE && g_futures[i].completed && !g_futures[i].invoked &&
            (g_futures[i].mode == WGPUCallbackMode_AllowProcessEvents ||
             g_futures[i].mode == WGPUCallbackMode_AllowSpontaneous)) {
            fire_future(&g_futures[i]);
        }
    }
}

WGPUWaitStatus wgpuInstanceWaitAny(WGPUInstance instance, size_t count, WGPUFutureWaitInfo *futures,
                                   uint64_t timeoutNS)
{
    if (!instance)
        return WGPUWaitStatus_Error;
    if (count == 0)
        return WGPUWaitStatus_Success;
    if (!futures)
        return WGPUWaitStatus_Error;
    uint32_t tokens[ABI_MAX_FUTURES];
    size_t token_count = 0;
    for (size_t i = 0; i < count; ++i) {
        abi_future *f = find_future(futures[i].future.id);
        if (!f) {
            futures[i].completed = WGPU_TRUE;
            continue;
        }
        if (!f->completed && token_count < ABI_MAX_FUTURES) {
            int seen = 0;
            for (size_t j = 0; j < token_count; ++j) {
                if (tokens[j] == f->token) {
                    seen = 1;
                    break;
                }
            }
            if (!seen)
                tokens[token_count++] = f->token;
        }
    }
    if (token_count > 0)
        poll_pending_futures(obj_id(instance), tokens, token_count, timeoutNS);
    int any_ready = 0;
    for (size_t i = 0; i < count; ++i) {
        abi_future *f = find_future(futures[i].future.id);
        if (!f) {
            futures[i].completed = WGPU_TRUE;
            any_ready = 1;
            continue;
        }
        futures[i].completed = f->completed ? WGPU_TRUE : WGPU_FALSE;
        if (f->completed) {
            any_ready = 1;
            fire_future(f);
        }
    }
    return any_ready ? WGPUWaitStatus_Success : WGPUWaitStatus_TimedOut;
}

void wgpuAdapterAddRef(WGPUAdapter a) { add_ref(a); }
void wgpuAdapterRelease(WGPUAdapter a) { release_obj(a); }

WGPUStatus wgpuAdapterGetInfo(WGPUAdapter a, WGPUAdapterInfo *info)
{
    if (!a || !info)
        return WGPUStatus_Error;
    abi_reply r = rpc_call("info", obj_id(a), 0, 0, 0, 0, NULL, 0);
    if (!r.ok || r.length < 8) {
        free(r.bytes);
        return WGPUStatus_Error;
    }
    *info = (WGPUAdapterInfo)WGPU_ADAPTER_INFO_INIT;
    memcpy(&info->vendorID, r.bytes, 4);
    memcpy(&info->deviceID, r.bytes + 4, 4);
    size_t len = r.length - 8;
    char *name = (char *)malloc(len + 1);
    if (!name) {
        free(r.bytes);
        return WGPUStatus_Error;
    }
    memcpy(name, r.bytes + 8, len);
    name[len] = 0;
    info->device = (WGPUStringView){name, len};
    const char *vendor_tag = "doe-js";
    char *vendor = (char *)malloc(strlen(vendor_tag) + 1);
    if (vendor) {
        memcpy(vendor, vendor_tag, strlen(vendor_tag) + 1);
        info->vendor = (WGPUStringView){vendor, strlen(vendor_tag)};
    }
    info->backendType = WGPUBackendType_Vulkan;
    info->adapterType = r.value ? WGPUAdapterType_CPU : WGPUAdapterType_DiscreteGPU;
    free(r.bytes);
    return WGPUStatus_Success;
}

void wgpuAdapterInfoFreeMembers(WGPUAdapterInfo info)
{
    free((void *)info.device.data);
    free((void *)info.vendor.data);
}

/* Ordered as LIMIT_KEYS in native-abi-bridge.js. */
#define ABI_LIMIT_FIELDS(X) \
    X(maxTextureDimension1D, uint32_t) \
    X(maxTextureDimension2D, uint32_t) \
    X(maxTextureDimension3D, uint32_t) \
    X(maxTextureArrayLayers, uint32_t) \
    X(maxBindGroups, uint32_t) \
    X(maxBindGroupsPlusVertexBuffers, uint32_t) \
    X(maxBindingsPerBindGroup, uint32_t) \
    X(maxDynamicUniformBuffersPerPipelineLayout, uint32_t) \
    X(maxDynamicStorageBuffersPerPipelineLayout, uint32_t) \
    X(maxSampledTexturesPerShaderStage, uint32_t) \
    X(maxSamplersPerShaderStage, uint32_t) \
    X(maxStorageBuffersPerShaderStage, uint32_t) \
    X(maxStorageTexturesPerShaderStage, uint32_t) \
    X(maxUniformBuffersPerShaderStage, uint32_t) \
    X(maxUniformBufferBindingSize, uint64_t) \
    X(maxStorageBufferBindingSize, uint64_t) \
    X(minUniformBufferOffsetAlignment, uint32_t) \
    X(minStorageBufferOffsetAlignment, uint32_t) \
    X(maxVertexBuffers, uint32_t) \
    X(maxBufferSize, uint64_t) \
    X(maxVertexAttributes, uint32_t) \
    X(maxVertexBufferArrayStride, uint32_t) \
    X(maxInterStageShaderVariables, uint32_t) \
    X(maxColorAttachments, uint32_t) \
    X(maxColorAttachmentBytesPerSample, uint32_t) \
    X(maxComputeWorkgroupStorageSize, uint32_t) \
    X(maxComputeInvocationsPerWorkgroup, uint32_t) \
    X(maxComputeWorkgroupSizeX, uint32_t) \
    X(maxComputeWorkgroupSizeY, uint32_t) \
    X(maxComputeWorkgroupSizeZ, uint32_t) \
    X(maxComputeWorkgroupsPerDimension, uint32_t) \
    X(maxImmediateSize, uint32_t)

static WGPUStatus read_limits_from_rpc(const char *op, uint32_t handle_id, WGPULimits *limits)
{
    if (!limits)
        return WGPUStatus_Error;
    abi_reply r = rpc_call(op, handle_id, 0, 0, 0, 0, NULL, 0);
    if (!r.ok || r.length < 32 * 8) {
        free(r.bytes);
        return WGPUStatus_Error;
    }
    const uint64_t *vals = (const uint64_t *)r.bytes;
    *limits = (WGPULimits)WGPU_LIMITS_INIT;
    size_t i = 0;
#define READ_LIMIT(name, type) limits->name = (type)vals[i++];
    ABI_LIMIT_FIELDS(READ_LIMIT)
#undef READ_LIMIT
    free(r.bytes);
    return WGPUStatus_Success;
}

WGPUStatus wgpuAdapterGetLimits(WGPUAdapter a, WGPULimits *limits)
{
    return a ? read_limits_from_rpc("adapter_limits", obj_id(a), limits) : WGPUStatus_Error;
}

/* `operation` names the kind of object that is asked: an adapter or a device. */
static WGPUBool has_feature(const char *operation, const void *handle, WGPUFeatureName feature)
{
    if (!handle) return WGPU_FALSE;
    abi_reply r = rpc_call(operation, obj_id(handle), (uint32_t)feature, 0, 0, 0, NULL, 0);
    free(r.bytes);
    return r.ok && r.value;
}

static void get_features(const char *operation, const void *handle, WGPUSupportedFeatures *features)
{
    if (!features) return;
    *features = (WGPUSupportedFeatures)WGPU_SUPPORTED_FEATURES_INIT;
    WGPUFeatureName *names = malloc(LAST_FEATURE * sizeof(*names));
    if (!names) return;
    for (uint32_t name = 1; name <= LAST_FEATURE; ++name)
        if (has_feature(operation, handle, (WGPUFeatureName)name)) names[features->featureCount++] = (WGPUFeatureName)name;
    features->features = names;
}

WGPUBool wgpuAdapterHasFeature(WGPUAdapter a, WGPUFeatureName feature)
{
    return has_feature("adapter_has_feature", a, feature);
}

void wgpuAdapterGetFeatures(WGPUAdapter a, WGPUSupportedFeatures *features)
{
    get_features("adapter_has_feature", a, features);
}

void wgpuSupportedFeaturesFreeMembers(WGPUSupportedFeatures features) { free((void *)features.features); }
void wgpuSupportedWGSLLanguageFeaturesFreeMembers(WGPUSupportedWGSLLanguageFeatures features) { (void)features; }

static abi_reply request_device(uint32_t adapter, const WGPUDeviceDescriptor *desc)
{
    if (!desc) return rpc_call("device", adapter, 0, 0, 0, 0, NULL, 0);
    abi_reply invalid = {0};
    if (desc->nextInChain || desc->defaultQueue.nextInChain ||
        (desc->requiredLimits && desc->requiredLimits->nextInChain) ||
        (desc->requiredFeatureCount && !desc->requiredFeatures)) return invalid;
    size_t label = string_view_len(desc->label);
    size_t queue = string_view_len(desc->defaultQueue.label);
    uint64_t limits[32];
    size_t limit_size = desc->requiredLimits ? sizeof(limits) : 0;
    if (desc->requiredFeatureCount > (ABI_MAX_PAYLOAD - limit_size) / sizeof(uint32_t)) return invalid;
    size_t feature_size = desc->requiredFeatureCount * sizeof(uint32_t);
    size_t size = limit_size + feature_size;
    if (label > ABI_MAX_PAYLOAD - size || queue > ABI_MAX_PAYLOAD - size - label) return invalid;
    size += label + queue;
    unsigned char *data = size ? malloc(size) : NULL;
    if (size && !data) return invalid;
    if (desc->requiredLimits) {
        size_t i = 0;
#define WRITE_LIMIT(name, type) limits[i++] = desc->requiredLimits->name;
        ABI_LIMIT_FIELDS(WRITE_LIMIT)
#undef WRITE_LIMIT
        memcpy(data, limits, limit_size);
    }
    for (size_t i = 0; i < desc->requiredFeatureCount; i++) {
        uint32_t feature = (uint32_t)desc->requiredFeatures[i];
        memcpy(data + limit_size + i * sizeof(feature), &feature, sizeof(feature));
    }
    if (label) memcpy(data + limit_size + feature_size, desc->label.data, label);
    if (queue) memcpy(data + size - queue, desc->defaultQueue.label.data, queue);
    abi_reply reply = rpc_call("device", adapter, (uint32_t)desc->requiredFeatureCount, label, queue,
                               desc->requiredLimits != NULL, data, size);
    free(data);
    return reply;
}

WGPUFuture wgpuAdapterRequestDevice(WGPUAdapter a, const WGPUDeviceDescriptor *desc,
                                    WGPURequestDeviceCallbackInfo cb)
{
    abi_reply reply = request_device(obj_id(a), desc);
    uint32_t device_id = reply.ok ? reply.value : 0;
    WGPUUncapturedErrorCallbackInfo uncaptured = desc ? desc->uncapturedErrorCallbackInfo : (WGPUUncapturedErrorCallbackInfo){0};
    WGPUDeviceLostCallbackInfo lost = desc ? desc->deviceLostCallbackInfo : (WGPUDeviceLostCallbackInfo){0};
    WGPURequestDeviceStatus st = device_id ? WGPURequestDeviceStatus_Success : WGPURequestDeviceStatus_Error;
    if (cb.mode == WGPUCallbackMode_AllowSpontaneous || cb.mode == 0) {
        WGPUDevice device = wrap_device(device_id, uncaptured, lost);
        WGPUStringView message = reply.length ? (WGPUStringView){(char *)reply.bytes, reply.length} : EMPTY_STR;
        if (cb.callback)
            cb.callback(st, device, message, cb.userdata1, cb.userdata2);
        free(reply.bytes);
        return (WGPUFuture){++g_next_future};
    }
    abi_future *f = alloc_future(FUTURE_DEVICE, cb.mode, 0);
    if (!f) {
        free(reply.bytes);
        if (device_id) rpc_simple("release", device_id, 0, 0, 0, 0);
        return WGPU_FUTURE_INIT;
    }
    f->completed = 1;
    f->status = (int)st;
    f->result_id = device_id;
    if (reply.length) {
        f->message = calloc(reply.length + 1, 1);
        if (f->message) memcpy(f->message, reply.bytes, reply.length);
    }
    free(reply.bytes);
    f->cb.device = cb;
    f->uncaptured = uncaptured;
    f->lost = lost;
    return (WGPUFuture){f->id};
}

void wgpuDeviceAddRef(WGPUDevice d) { add_ref(d); }
void wgpuDeviceRelease(WGPUDevice d) { release_obj(d); }

void wgpuDeviceDestroy(WGPUDevice d)
{
    if (!d)
        return;
    rpc_simple("device_destroy", obj_id(d), 0, 0, 0, 0);
    abi_device *device = (abi_device *)d;
    if (device->destroyed) return;
    device->destroyed = true;
    if (device->lost.callback) {
        WGPUDeviceLostCallbackInfo cb = device->lost;
        cb.callback(&d, WGPUDeviceLostReason_Destroyed, EMPTY_STR, cb.userdata1, cb.userdata2);
    }
}

WGPUQueue wgpuDeviceGetQueue(WGPUDevice d) { return (WGPUQueue)wrap_object(rpc_simple("queue", obj_id(d), 0, 0, 0, 0), 4); }
WGPUStatus wgpuDeviceGetLimits(WGPUDevice d, WGPULimits *limits)
{
    return d ? read_limits_from_rpc("device_limits", obj_id(d), limits) : WGPUStatus_Error;
}
void wgpuDeviceGetFeatures(WGPUDevice d, WGPUSupportedFeatures *features)
{
    get_features("device_has_feature", d, features);
}
WGPUBool wgpuDeviceHasFeature(WGPUDevice d, WGPUFeatureName feature)
{
    return has_feature("device_has_feature", d, feature);
}
static uint32_t label_call(const char *operation, const void *handle, WGPUStringView label)
{
    if (!handle) return 0;
    abi_reply r = rpc_call(operation, obj_id(handle), 0, 0, 0, 0, label.data, string_view_len(label));
    free(r.bytes);
    return r.ok ? r.value : 0;
}

void wgpuDeviceSetLabel(WGPUDevice d, WGPUStringView label) { label_call("set_label", d, label); }
void wgpuDeviceTick(WGPUDevice d) { (void)d; drain_uncaptured_errors(); }

void wgpuDeviceSetUncapturedErrorCallback(WGPUDevice d, WGPUUncapturedErrorCallback callback, void *userdata)
{
    if (d) ((abi_device *)d)->uncaptured = (WGPUUncapturedErrorCallbackInfo){.callback = callback, .userdata1 = userdata};
}

void wgpuDeviceSetDeviceLostCallback(WGPUDevice d, WGPUDeviceLostCallback callback, void *userdata)
{
    if (d) ((abi_device *)d)->lost = (WGPUDeviceLostCallbackInfo){.callback = callback, .userdata1 = userdata};
}

void wgpuDevicePushErrorScope(WGPUDevice d, WGPUErrorFilter filter)
{
    if (!d)
        return;
    rpc_simple("push_scope", obj_id(d), 0, (uint64_t)filter, 0, 0);
}

WGPUFuture wgpuDevicePopErrorScope(WGPUDevice d, WGPUPopErrorScopeCallbackInfo cb)
{
    if (!d)
        return WGPU_FUTURE_INIT;
    uint32_t token = rpc_simple("pop_scope", obj_id(d), 0, 0, 0, 0);
    abi_future *f = alloc_future(FUTURE_POP_SCOPE, cb.mode, token);
    if (!f)
        return WGPU_FUTURE_INIT;
    f->cb.pop_scope = cb;
    if (cb.mode == WGPUCallbackMode_AllowSpontaneous) {
        poll_pending_futures(0, &token, 1, 5000000000ULL);
        fire_future(f);
    }
    return (WGPUFuture){f->id};
}

WGPUSampler wgpuDeviceCreateSampler(WGPUDevice device, const WGPUSamplerDescriptor *desc)
{
    if (!device || (desc && desc->nextInChain)) return NULL;
    WGPUSamplerDescriptor defaults = WGPU_SAMPLER_DESCRIPTOR_INIT;
    if (!desc) desc = &defaults;
    uint32_t values[10] = {desc->addressModeU, desc->addressModeV, desc->addressModeW, desc->magFilter,
        desc->minFilter, desc->mipmapFilter, desc->compare, desc->maxAnisotropy, 0, 0};
    memcpy(&values[8], &desc->lodMinClamp, sizeof(float));
    memcpy(&values[9], &desc->lodMaxClamp, sizeof(float));
    size_t label_size = string_view_len(desc->label);
    if (label_size > ABI_MAX_PAYLOAD - sizeof(values)) return NULL;
    unsigned char *bytes = malloc(sizeof(values) + label_size);
    if (!bytes) return NULL;
    memcpy(bytes, values, sizeof(values));
    if (label_size) memcpy(bytes + sizeof(values), desc->label.data, label_size);
    abi_reply r = rpc_call("sampler", obj_id(device), 0, 0, 0, 0, bytes, sizeof(values) + label_size);
    free(bytes);
    free(r.bytes);
    return (WGPUSampler)wrap_object(r.ok ? r.value : 0, 14);
}

void wgpuSamplerAddRef(WGPUSampler s) { add_ref(s); }
void wgpuSamplerRelease(WGPUSampler s) { release_obj(s); }
void wgpuSamplerSetLabel(WGPUSampler s, WGPUStringView label)
{
    label_call("set_label", s, label);
}

WGPUBuffer wgpuDeviceCreateBuffer(WGPUDevice d, const WGPUBufferDescriptor *desc)
{
    if (!d || !desc)
        return NULL;
    uint32_t id = rpc_simple("buffer", obj_id(d), 0, desc->size, desc->usage, !!desc->mappedAtCreation);
    abi_object *o = wrap_object(id, 5);
    if (o) {
        o->size = desc->size;
        o->usage = desc->usage;
        o->writable = !!desc->mappedAtCreation;
        o->length = desc->mappedAtCreation ? (size_t)desc->size : 0;
        o->map_state = desc->mappedAtCreation ? WGPUBufferMapState_Mapped : WGPUBufferMapState_Unmapped;
    }
    return (WGPUBuffer)o;
}

void wgpuBufferDestroy(WGPUBuffer b)
{
    if (!b)
        return;
    abi_object *o = (abi_object *)b;
    rpc_simple("buffer_destroy", o->id, 0, 0, 0, 0);
    free(o->range);
    o->range = NULL;
    o->dirty = false;
    o->map_request = 0;
    o->map_state = WGPUBufferMapState_Unmapped;
}
void wgpuBufferAddRef(WGPUBuffer b) { add_ref(b); }
void wgpuBufferRelease(WGPUBuffer b) { release_obj(b); }
uint64_t wgpuBufferGetSize(WGPUBuffer b) { return b ? ((const abi_object *)b)->size : 0; }
WGPUBufferUsage wgpuBufferGetUsage(WGPUBuffer b) { return b ? ((const abi_object *)b)->usage : 0; }
WGPUBufferMapState wgpuBufferGetMapState(WGPUBuffer b) { return b ? ((const abi_object *)b)->map_state : WGPUBufferMapState_Unmapped; }
void wgpuBufferSetLabel(WGPUBuffer b, WGPUStringView label) { label_call("set_label", b, label); }

WGPUFuture wgpuBufferMapAsync(WGPUBuffer b, WGPUMapMode mode, size_t off, size_t size,
                              WGPUBufferMapCallbackInfo cb)
{
    if (!b)
        return WGPU_FUTURE_INIT;
    abi_object *o = (abi_object *)b;
    abi_future *f = alloc_future(FUTURE_MAP, cb.mode, 0);
    if (!f) return WGPU_FUTURE_INIT;
    /* Omitted size is converted in JS so an out-of-bounds offset is reported
     * on the device validation timeline along with the rejected promise. */
    f->token = rpc_simple("map", o->id, (uint32_t)mode, off, size == WGPU_WHOLE_MAP_SIZE ? 0 : size,
                          size == WGPU_WHOLE_MAP_SIZE);
    f->cb.map = cb;
    if (!f->token) {
        f->completed = 1;
        f->status = WGPUMapAsyncStatus_CallbackCancelled;
    } else if (o->map_state == WGPUBufferMapState_Unmapped) {
        o->map_state = WGPUBufferMapState_Pending;
        o->map_request = f->id;
        o->writable = mode == WGPUMapMode_Write;
        o->begin = off;
        o->length = size == WGPU_WHOLE_MAP_SIZE && off <= o->size ? (size_t)(o->size - off) : size;
        f->target = o;
        add_ref(o);
    }
    return (WGPUFuture){f->id};
}

/* Native pointers remain stable until unmap. Keep one aligned mirror of the
 * active mapping and transfer it in bounded RPC frames. JS admits every
 * requested range using native WebGPU overlap and access rules. */
static bool load_mapped_bytes(abi_object *o)
{
    if (o->range) return true;
    void *storage = NULL;
    if (posix_memalign(&storage, 16, o->length ? o->length : 16) != 0) return false;
    unsigned char *bytes = storage;
    size_t pos = 0;
    do {
        size_t length = o->length - pos < ABI_MAX_PAYLOAD ? o->length - pos : ABI_MAX_PAYLOAD;
        abi_reply r = rpc_call("range_read", o->id, 0, pos, length, 0, NULL, 0);
        bool ok = r.ok && r.value == 1 && r.length == length;
        if (ok && length) memcpy(bytes + pos, r.bytes, length);
        free(r.bytes);
        if (!ok) { free(bytes); return false; }
        pos += length;
    } while (pos < o->length);
    o->range = bytes;
    return true;
}

static void *buffer_range(WGPUBuffer b, size_t off, size_t size, bool writable, bool persistent)
{
    abi_object *o = (abi_object *)b;
    if (!o || o->map_state != WGPUBufferMapState_Mapped || (writable && !o->writable) ||
        off < o->begin || off > o->size) return NULL;
    if (size == WGPU_WHOLE_MAP_SIZE) {
        if (!persistent || o->size - off > SIZE_MAX) return NULL;
        size = (size_t)(o->size - off);
    }
    size_t relative = off - o->begin;
    if (relative > o->length || size > o->length - relative || !load_mapped_bytes(o)) return NULL;
    uint32_t access = (writable ? 1u : 0u) | (persistent ? 2u : 0u);
    if (!rpc_simple("range_admit", o->id, access, off, size, 0)) return NULL;
    if (writable && size) o->dirty = true;
    return o->range + relative;
}

void *wgpuBufferGetMappedRange(WGPUBuffer b, size_t offset, size_t size)
{
    return buffer_range(b, offset, size, true, true);
}

const void *wgpuBufferGetConstMappedRange(WGPUBuffer b, size_t offset, size_t size)
{
    return buffer_range(b, offset, size, false, true);
}

WGPUStatus wgpuBufferReadMappedRange(WGPUBuffer b, size_t offset, void *data, size_t size)
{
    if (!data && size) return WGPUStatus_Error;
    const void *source = buffer_range(b, offset, size, false, false);
    if (!source) return WGPUStatus_Error;
    if (size) memmove(data, source, size);
    return WGPUStatus_Success;
}

WGPUStatus wgpuBufferWriteMappedRange(WGPUBuffer b, size_t offset, const void *data, size_t size)
{
    if (!data && size) return WGPUStatus_Error;
    void *dest = buffer_range(b, offset, size, true, false);
    if (!dest) return WGPUStatus_Error;
    if (size) memmove(dest, data, size);
    return WGPUStatus_Success;
}

void wgpuBufferUnmap(WGPUBuffer b)
{
    if (!b) return;
    abi_object *o = (abi_object *)b;
    bool commit = o->dirty;
    for (size_t pos = 0; commit && pos < o->length;) {
        size_t length = o->length - pos < ABI_MAX_PAYLOAD ? o->length - pos : ABI_MAX_PAYLOAD;
        abi_reply r = rpc_call("range_upload", o->id, 0, pos, 0, 0, o->range + pos, length);
        commit = r.ok && r.value == 1;
        free(r.bytes);
        pos += length;
    }
    rpc_simple("unmap", o->id, commit, 0, 0, 0);
    free(o->range);
    o->range = NULL;
    o->dirty = false;
    o->begin = 0;
    o->length = 0;
    o->writable = 0;
    o->map_request = 0;
    o->map_state = WGPUBufferMapState_Unmapped;
}

void wgpuQueueAddRef(WGPUQueue q) { add_ref(q); }
void wgpuQueueRelease(WGPUQueue q) { release_obj(q); }
void wgpuQueueSetLabel(WGPUQueue q, WGPUStringView label) { label_call("set_label", q, label); }

void wgpuQueueWriteBuffer(WGPUQueue q, WGPUBuffer b, uint64_t off, const void *data, size_t n)
{
    if (!q || !b)
        return;
    abi_reply r = rpc_call("write", obj_id(q), obj_id(b), off, 0, 0, data, n);
    free(r.bytes);
}

void wgpuQueueSubmit(WGPUQueue q, size_t count, const WGPUCommandBuffer *commands)
{
    if (!q || (count > 0 && !commands))
        return;
    uint32_t *ids = count ? (uint32_t *)malloc(count * sizeof(uint32_t)) : NULL;
    if (count && !ids)
        return;
    for (size_t i = 0; i < count; ++i)
        ids[i] = obj_id(commands[i]);
    abi_reply r = rpc_call("submit", obj_id(q), (uint32_t)count, 0, 0, 0, ids, count * sizeof(uint32_t));
    free(r.bytes);
    free(ids);
}

WGPUFuture wgpuQueueOnSubmittedWorkDone(WGPUQueue q, WGPUQueueWorkDoneCallbackInfo cb)
{
    if (!q)
        return WGPU_FUTURE_INIT;
    uint32_t token = rpc_simple("workdone", obj_id(q), 0, 0, 0, 0);
    abi_future *f = alloc_future(FUTURE_WORK_DONE, cb.mode, token);
    if (!f)
        return WGPU_FUTURE_INIT;
    f->cb.work_done = cb;
    return (WGPUFuture){f->id};
}

WGPUCommandEncoder wgpuDeviceCreateCommandEncoder(WGPUDevice d, const WGPUCommandEncoderDescriptor *desc)
{
    if (desc && desc->nextInChain) return NULL;
    WGPUStringView label = desc ? desc->label : (WGPUStringView)WGPU_STRING_VIEW_INIT;
    return (WGPUCommandEncoder)wrap_object(label_call("encoder", d, label), 6);
}
void wgpuCommandEncoderAddRef(WGPUCommandEncoder e) { add_ref(e); }
void wgpuCommandEncoderRelease(WGPUCommandEncoder e) { release_obj(e); }
void wgpuCommandEncoderSetLabel(WGPUCommandEncoder handle, WGPUStringView label) { label_call("set_label", handle, label); }

void wgpuCommandEncoderCopyBufferToBuffer(WGPUCommandEncoder e, WGPUBuffer src, uint64_t so, WGPUBuffer dst,
                                          uint64_t to, uint64_t size)
{
    if (!e || !src || !dst)
        return;
    abi_reply r = rpc_call("copy", obj_id(e), obj_id(src), obj_id(dst), so, to, &size, sizeof(size));
    free(r.bytes);
}

void wgpuCommandEncoderClearBuffer(WGPUCommandEncoder e, WGPUBuffer b, uint64_t offset, uint64_t size)
{
    if (!e || !b)
        return;
    uint64_t actual = (size == WGPU_WHOLE_SIZE) ? (((const abi_object *)b)->size - offset) : size;
    rpc_simple("clear", obj_id(e), obj_id(b), offset, actual, 0);
}

void wgpuCommandEncoderPushDebugGroup(WGPUCommandEncoder e, WGPUStringView groupLabel)
{
    if (!e)
        return;
    size_t len = string_view_len(groupLabel);
    abi_reply r = rpc_call("enc_dbg_push", obj_id(e), 0, 0, 0, 0, groupLabel.data, len);
    free(r.bytes);
}

void wgpuCommandEncoderPopDebugGroup(WGPUCommandEncoder e)
{
    if (e)
        rpc_simple("enc_dbg_pop", obj_id(e), 0, 0, 0, 0);
}

void wgpuCommandEncoderInsertDebugMarker(WGPUCommandEncoder e, WGPUStringView markerLabel)
{
    if (!e)
        return;
    size_t len = string_view_len(markerLabel);
    abi_reply r = rpc_call("enc_dbg_mark", obj_id(e), 0, 0, 0, 0, markerLabel.data, len);
    free(r.bytes);
}

WGPUCommandBuffer wgpuCommandEncoderFinish(WGPUCommandEncoder e, const WGPUCommandBufferDescriptor *desc)
{
    if (desc && desc->nextInChain) return NULL;
    WGPUStringView label = desc ? desc->label : (WGPUStringView)WGPU_STRING_VIEW_INIT;
    return (WGPUCommandBuffer)wrap_object(label_call("finish", e, label), 7);
}
void wgpuCommandBufferAddRef(WGPUCommandBuffer b) { add_ref(b); }
void wgpuCommandBufferRelease(WGPUCommandBuffer b) { release_obj(b); }
void wgpuCommandBufferSetLabel(WGPUCommandBuffer handle, WGPUStringView label) { label_call("set_label", handle, label); }

WGPUComputePassEncoder wgpuCommandEncoderBeginComputePass(WGPUCommandEncoder e, const WGPUComputePassDescriptor *desc)
{
    if (!e) return NULL;
    if (desc && (desc->nextInChain || desc->timestampWrites)) {
        set_last_error("unsupported_timestamp_writes");
        return NULL;
    }
    WGPUStringView label = desc ? desc->label : (WGPUStringView)WGPU_STRING_VIEW_INIT;
    abi_reply r = rpc_call("comp_begin", obj_id(e), 0, 0, 0, 0, label.data, string_view_len(label));
    uint32_t id = r.ok ? r.value : 0;
    free(r.bytes);
    return (WGPUComputePassEncoder)wrap_object(id, 8);
}
void wgpuComputePassEncoderAddRef(WGPUComputePassEncoder p) { add_ref(p); }
void wgpuComputePassEncoderRelease(WGPUComputePassEncoder p) { release_obj(p); }

void wgpuComputePassEncoderSetPipeline(WGPUComputePassEncoder p, WGPUComputePipeline pipeline)
{
    if (p && pipeline)
        rpc_simple("comp_pipeline", obj_id(p), obj_id(pipeline), 0, 0, 0);
}

void wgpuComputePassEncoderSetBindGroup(WGPUComputePassEncoder p, uint32_t groupIndex, WGPUBindGroup group,
                                       size_t dynamicOffsetCount, const uint32_t *dynamicOffsets)
{
    if (!p)
        return;
    abi_reply r = rpc_call("comp_bind", obj_id(p), obj_id(group), groupIndex, 0, 0,
                           dynamicOffsets, dynamicOffsetCount * sizeof(uint32_t));
    free(r.bytes);
}

void wgpuComputePassEncoderDispatchWorkgroups(WGPUComputePassEncoder p, uint32_t x, uint32_t y, uint32_t z)
{
    if (p)
        rpc_simple("comp_dispatch", obj_id(p), 0, x, y, z);
}

void wgpuComputePassEncoderPushDebugGroup(WGPUComputePassEncoder p, WGPUStringView groupLabel)
{
    if (!p)
        return;
    size_t len = string_view_len(groupLabel);
    abi_reply r = rpc_call("comp_dbg_push", obj_id(p), 0, 0, 0, 0, groupLabel.data, len);
    free(r.bytes);
}

void wgpuComputePassEncoderPopDebugGroup(WGPUComputePassEncoder p)
{
    if (p)
        rpc_simple("comp_dbg_pop", obj_id(p), 0, 0, 0, 0);
}

void wgpuComputePassEncoderInsertDebugMarker(WGPUComputePassEncoder p, WGPUStringView markerLabel)
{
    if (!p)
        return;
    size_t len = string_view_len(markerLabel);
    abi_reply r = rpc_call("comp_dbg_mark", obj_id(p), 0, 0, 0, 0, markerLabel.data, len);
    free(r.bytes);
}

void wgpuComputePassEncoderEnd(WGPUComputePassEncoder p)
{
    if (p)
        rpc_simple("comp_end", obj_id(p), 0, 0, 0, 0);
}

WGPUShaderModule wgpuDeviceCreateShaderModule(WGPUDevice d, const WGPUShaderModuleDescriptor *desc)
{
    if (!d || !desc)
        return NULL;
    const WGPUShaderSourceWGSL *wgsl = NULL;
    for (const WGPUChainedStruct *c = desc->nextInChain; c; c = c->next) {
        if (c->sType == WGPUSType_ShaderSourceWGSL) {
            wgsl = (const WGPUShaderSourceWGSL *)c;
            break;
        }
    }
    if (!wgsl)
        return NULL;
    size_t len = string_view_len(wgsl->code);
    abi_reply r = rpc_call("shader", obj_id(d), 0, 0, 0, 0, wgsl->code.data, len);
    uint32_t id = r.ok ? r.value : 0;
    free(r.bytes);
    return (WGPUShaderModule)wrap_object(id, 9);
}
void wgpuShaderModuleAddRef(WGPUShaderModule m) { add_ref(m); }
void wgpuShaderModuleRelease(WGPUShaderModule m) { release_obj(m); }

WGPUFuture wgpuShaderModuleGetCompilationInfo(WGPUShaderModule m, WGPUCompilationInfoCallbackInfo cb)
{
    if (!m)
        return WGPU_FUTURE_INIT;
    uint32_t token = rpc_simple("shader_info", obj_id(m), 0, 0, 0, 0);
    abi_future *f = alloc_future(FUTURE_COMPILATION_INFO, cb.mode, token);
    if (!f)
        return WGPU_FUTURE_INIT;
    f->cb.compilation_info = cb;
    return (WGPUFuture){f->id};
}

/* The bridge carries buffer bindings only. Anything else is refused here, never read as a buffer. */
static bool is_buffer_layout_entry(const WGPUBindGroupLayoutEntry *entry)
{
    return !entry->nextInChain && !entry->buffer.nextInChain && entry->bindingArraySize <= 1 &&
           entry->buffer.type != WGPUBufferBindingType_BindingNotUsed &&
           entry->sampler.type == WGPUSamplerBindingType_BindingNotUsed &&
           entry->texture.sampleType == WGPUTextureSampleType_BindingNotUsed &&
           entry->storageTexture.access == WGPUStorageTextureAccess_BindingNotUsed;
}

static bool is_buffer_entry(const WGPUBindGroupEntry *entry)
{
    return !entry->nextInChain && entry->buffer && !entry->sampler && !entry->textureView;
}

WGPUBindGroupLayout wgpuDeviceCreateBindGroupLayout(WGPUDevice d, const WGPUBindGroupLayoutDescriptor *desc)
{
    if (!d || !desc)
        return NULL;
    size_t count = desc->entryCount;
    size_t rec_size = 24;
    unsigned char *buf = count ? (unsigned char *)malloc(count * rec_size) : NULL;
    if (count && !buf)
        return NULL;
    for (size_t i = 0; i < count; ++i) {
        const WGPUBindGroupLayoutEntry *e = &desc->entries[i];
        if (!is_buffer_layout_entry(e)) {
            free(buf);
            set_last_error("unsupported_binding_kind");
            return NULL;
        }
        uint32_t binding = e->binding;
        uint32_t visibility = (uint32_t)e->visibility;
        uint32_t buf_type = (uint32_t)e->buffer.type;
        uint32_t dyn = !!e->buffer.hasDynamicOffset;
        uint64_t min_size = e->buffer.minBindingSize;
        unsigned char *p = buf + i * rec_size;
        memcpy(p, &binding, 4);
        memcpy(p + 4, &visibility, 4);
        memcpy(p + 8, &buf_type, 4);
        memcpy(p + 12, &dyn, 4);
        memcpy(p + 16, &min_size, 8);
    }
    abi_reply r = rpc_call("bgl", obj_id(d), (uint32_t)count, 0, 0, 0, buf, count * rec_size);
    free(buf);
    uint32_t id = r.ok ? r.value : 0;
    free(r.bytes);
    return (WGPUBindGroupLayout)wrap_object(id, 11);
}
void wgpuBindGroupLayoutAddRef(WGPUBindGroupLayout l) { add_ref(l); }
void wgpuBindGroupLayoutRelease(WGPUBindGroupLayout l) { release_obj(l); }

WGPUPipelineLayout wgpuDeviceCreatePipelineLayout(WGPUDevice d, const WGPUPipelineLayoutDescriptor *desc)
{
    if (!d || !desc)
        return NULL;
    size_t count = desc->bindGroupLayoutCount;
    uint32_t *ids = count ? (uint32_t *)malloc(count * sizeof(uint32_t)) : NULL;
    if (count && !ids)
        return NULL;
    for (size_t i = 0; i < count; ++i)
        ids[i] = obj_id(desc->bindGroupLayouts[i]);
    abi_reply r = rpc_call("pl", obj_id(d), (uint32_t)count, 0, 0, 0, ids, count * sizeof(uint32_t));
    free(ids);
    uint32_t id = r.ok ? r.value : 0;
    free(r.bytes);
    return (WGPUPipelineLayout)wrap_object(id, 12);
}
void wgpuPipelineLayoutAddRef(WGPUPipelineLayout l) { add_ref(l); }
void wgpuPipelineLayoutRelease(WGPUPipelineLayout l) { release_obj(l); }

static abi_reply request_compute_pipeline(const char *operation, WGPUDevice device,
                                         const WGPUComputePipelineDescriptor *desc)
{
    abi_reply invalid = {0};
    const WGPUComputeState *stage = &desc->compute;
    if (desc->nextInChain || stage->nextInChain || (stage->constantCount && !stage->constants)) return invalid;
    size_t name_size = string_view_len(stage->entryPoint);
    size_t size = name_size;
    if (size > ABI_MAX_PAYLOAD || stage->constantCount > (ABI_MAX_PAYLOAD - size) / 12) return invalid;
    for (size_t i = 0; i < stage->constantCount; ++i) {
        const WGPUConstantEntry *entry = &stage->constants[i];
        size_t key_size = string_view_len(entry->key);
        if (entry->nextInChain || !entry->key.data || ABI_MAX_PAYLOAD - size < 12 ||
            key_size > ABI_MAX_PAYLOAD - size - 12) return invalid;
        size += 12 + key_size;
    }
    unsigned char *payload = size ? malloc(size) : NULL;
    if (size && !payload) return invalid;
    if (name_size) memcpy(payload, stage->entryPoint.data, name_size);
    size_t offset = name_size;
    for (size_t i = 0; i < stage->constantCount; ++i) {
        const WGPUConstantEntry *entry = &stage->constants[i];
        uint32_t key_size = (uint32_t)string_view_len(entry->key);
        memcpy(payload + offset, &key_size, 4);
        memcpy(payload + offset + 4, &entry->value, 8);
        memcpy(payload + offset + 12, entry->key.data, key_size);
        offset += 12 + key_size;
    }
    abi_reply reply = rpc_call(operation, obj_id(device), obj_id(stage->module), obj_id(desc->layout),
                               name_size, stage->entryPoint.data != NULL, payload, size);
    free(payload);
    return reply;
}

WGPUComputePipeline wgpuDeviceCreateComputePipeline(WGPUDevice d, const WGPUComputePipelineDescriptor *desc)
{
    if (!d || !desc || !desc->compute.module)
        return NULL;
    abi_reply r = request_compute_pipeline("cpipeline", d, desc);
    uint32_t id = r.ok ? r.value : 0;
    free(r.bytes);
    return (WGPUComputePipeline)wrap_object(id, 10);
}

WGPUFuture wgpuDeviceCreateComputePipelineAsync(WGPUDevice d, const WGPUComputePipelineDescriptor *desc,
                                              WGPUCreateComputePipelineAsyncCallbackInfo cb)
{
    if (!d || !desc || !desc->compute.module)
        return WGPU_FUTURE_INIT;
    abi_reply r = request_compute_pipeline("cpipeline_async", d, desc);
    uint32_t token = r.ok ? r.value : 0;
    free(r.bytes);
    abi_future *f = alloc_future(FUTURE_PIPELINE_ASYNC, cb.mode, token);
    if (!f)
        return WGPU_FUTURE_INIT;
    f->cb.pipeline = cb;
    return (WGPUFuture){f->id};
}

WGPUBindGroupLayout wgpuComputePipelineGetBindGroupLayout(WGPUComputePipeline p, uint32_t groupIndex)
{
    return p ? (WGPUBindGroupLayout)wrap_object(rpc_simple("cpipeline_bgl", obj_id(p), groupIndex, 0, 0, 0), 11) : NULL;
}
void wgpuComputePipelineAddRef(WGPUComputePipeline p) { add_ref(p); }
void wgpuComputePipelineRelease(WGPUComputePipeline p) { release_obj(p); }

WGPUBindGroup wgpuDeviceCreateBindGroup(WGPUDevice d, const WGPUBindGroupDescriptor *desc)
{
    if (!d || !desc || !desc->layout)
        return NULL;
    size_t count = desc->entryCount;
    size_t rec_size = 24;
    unsigned char *buf = count ? (unsigned char *)malloc(count * rec_size) : NULL;
    if (count && !buf)
        return NULL;
    for (size_t i = 0; i < count; ++i) {
        const WGPUBindGroupEntry *e = &desc->entries[i];
        if (!is_buffer_entry(e)) {
            free(buf);
            set_last_error("unsupported_binding_kind");
            return NULL;
        }
        uint32_t binding = e->binding;
        uint32_t buf_id = obj_id(e->buffer);
        uint64_t off = e->offset;
        uint64_t sz = e->size;
        unsigned char *p = buf + i * rec_size;
        memcpy(p, &binding, 4);
        memcpy(p + 4, &buf_id, 4);
        memcpy(p + 8, &off, 8);
        memcpy(p + 16, &sz, 8);
    }
    abi_reply r = rpc_call("bindgroup", obj_id(d), obj_id(desc->layout), count, 0, 0, buf, count * rec_size);
    free(buf);
    uint32_t id = r.ok ? r.value : 0;
    free(r.bytes);
    return (WGPUBindGroup)wrap_object(id, 13);
}
void wgpuBindGroupAddRef(WGPUBindGroup g) { add_ref(g); }
void wgpuBindGroupRelease(WGPUBindGroup g) { release_obj(g); }

/* === Dynamic proc lookup === */

typedef struct abi_proc_entry {
    const char *name;
    WGPUProc proc;
} abi_proc_entry;

static const abi_proc_entry ABI_PROCEDURES[] = {
    {"wgpuAdapterAddRef", (WGPUProc)wgpuAdapterAddRef},
    {"wgpuAdapterGetFeatures", (WGPUProc)wgpuAdapterGetFeatures},
    {"wgpuAdapterGetInfo", (WGPUProc)wgpuAdapterGetInfo},
    {"wgpuAdapterGetLimits", (WGPUProc)wgpuAdapterGetLimits},
    {"wgpuAdapterHasFeature", (WGPUProc)wgpuAdapterHasFeature},
    {"wgpuAdapterInfoFreeMembers", (WGPUProc)wgpuAdapterInfoFreeMembers},
    {"wgpuAdapterRelease", (WGPUProc)wgpuAdapterRelease},
    {"wgpuAdapterRequestDevice", (WGPUProc)wgpuAdapterRequestDevice},
    {"wgpuBindGroupAddRef", (WGPUProc)wgpuBindGroupAddRef},
    {"wgpuBindGroupLayoutAddRef", (WGPUProc)wgpuBindGroupLayoutAddRef},
    {"wgpuBindGroupLayoutRelease", (WGPUProc)wgpuBindGroupLayoutRelease},
    {"wgpuBindGroupRelease", (WGPUProc)wgpuBindGroupRelease},
    {"wgpuBufferAddRef", (WGPUProc)wgpuBufferAddRef},
    {"wgpuBufferDestroy", (WGPUProc)wgpuBufferDestroy},
    {"wgpuBufferGetConstMappedRange", (WGPUProc)wgpuBufferGetConstMappedRange},
    {"wgpuBufferGetMapState", (WGPUProc)wgpuBufferGetMapState},
    {"wgpuBufferGetMappedRange", (WGPUProc)wgpuBufferGetMappedRange},
    {"wgpuBufferGetSize", (WGPUProc)wgpuBufferGetSize},
    {"wgpuBufferGetUsage", (WGPUProc)wgpuBufferGetUsage},
    {"wgpuBufferMapAsync", (WGPUProc)wgpuBufferMapAsync},
    {"wgpuBufferReadMappedRange", (WGPUProc)wgpuBufferReadMappedRange},
    {"wgpuBufferWriteMappedRange", (WGPUProc)wgpuBufferWriteMappedRange},
    {"wgpuBufferRelease", (WGPUProc)wgpuBufferRelease},
    {"wgpuBufferSetLabel", (WGPUProc)wgpuBufferSetLabel},
    {"wgpuBufferUnmap", (WGPUProc)wgpuBufferUnmap},
    {"wgpuCommandBufferAddRef", (WGPUProc)wgpuCommandBufferAddRef},
    {"wgpuCommandBufferRelease", (WGPUProc)wgpuCommandBufferRelease},
    {"wgpuCommandBufferSetLabel", (WGPUProc)wgpuCommandBufferSetLabel},
    {"wgpuCommandEncoderAddRef", (WGPUProc)wgpuCommandEncoderAddRef},
    {"wgpuCommandEncoderBeginComputePass", (WGPUProc)wgpuCommandEncoderBeginComputePass},
    {"wgpuCommandEncoderClearBuffer", (WGPUProc)wgpuCommandEncoderClearBuffer},
    {"wgpuCommandEncoderCopyBufferToBuffer", (WGPUProc)wgpuCommandEncoderCopyBufferToBuffer},
    {"wgpuCommandEncoderFinish", (WGPUProc)wgpuCommandEncoderFinish},
    {"wgpuCommandEncoderInsertDebugMarker", (WGPUProc)wgpuCommandEncoderInsertDebugMarker},
    {"wgpuCommandEncoderPopDebugGroup", (WGPUProc)wgpuCommandEncoderPopDebugGroup},
    {"wgpuCommandEncoderPushDebugGroup", (WGPUProc)wgpuCommandEncoderPushDebugGroup},
    {"wgpuCommandEncoderRelease", (WGPUProc)wgpuCommandEncoderRelease},
    {"wgpuCommandEncoderSetLabel", (WGPUProc)wgpuCommandEncoderSetLabel},
    {"wgpuComputePassEncoderAddRef", (WGPUProc)wgpuComputePassEncoderAddRef},
    {"wgpuComputePassEncoderDispatchWorkgroups", (WGPUProc)wgpuComputePassEncoderDispatchWorkgroups},
    {"wgpuComputePassEncoderEnd", (WGPUProc)wgpuComputePassEncoderEnd},
    {"wgpuComputePassEncoderInsertDebugMarker", (WGPUProc)wgpuComputePassEncoderInsertDebugMarker},
    {"wgpuComputePassEncoderPopDebugGroup", (WGPUProc)wgpuComputePassEncoderPopDebugGroup},
    {"wgpuComputePassEncoderPushDebugGroup", (WGPUProc)wgpuComputePassEncoderPushDebugGroup},
    {"wgpuComputePassEncoderRelease", (WGPUProc)wgpuComputePassEncoderRelease},
    {"wgpuComputePassEncoderSetBindGroup", (WGPUProc)wgpuComputePassEncoderSetBindGroup},
    {"wgpuComputePassEncoderSetPipeline", (WGPUProc)wgpuComputePassEncoderSetPipeline},
    {"wgpuComputePipelineAddRef", (WGPUProc)wgpuComputePipelineAddRef},
    {"wgpuComputePipelineGetBindGroupLayout", (WGPUProc)wgpuComputePipelineGetBindGroupLayout},
    {"wgpuComputePipelineRelease", (WGPUProc)wgpuComputePipelineRelease},
    {"wgpuCreateInstance", (WGPUProc)wgpuCreateInstance},
    {"wgpuDeviceAddRef", (WGPUProc)wgpuDeviceAddRef},
    {"wgpuDeviceCreateBindGroup", (WGPUProc)wgpuDeviceCreateBindGroup},
    {"wgpuDeviceCreateBindGroupLayout", (WGPUProc)wgpuDeviceCreateBindGroupLayout},
    {"wgpuDeviceCreateBuffer", (WGPUProc)wgpuDeviceCreateBuffer},
    {"wgpuDeviceCreateCommandEncoder", (WGPUProc)wgpuDeviceCreateCommandEncoder},
    {"wgpuDeviceCreateComputePipeline", (WGPUProc)wgpuDeviceCreateComputePipeline},
    {"wgpuDeviceCreateComputePipelineAsync", (WGPUProc)wgpuDeviceCreateComputePipelineAsync},
    {"wgpuDeviceCreatePipelineLayout", (WGPUProc)wgpuDeviceCreatePipelineLayout},
    {"wgpuDeviceCreateSampler", (WGPUProc)wgpuDeviceCreateSampler},
    {"wgpuDeviceCreateShaderModule", (WGPUProc)wgpuDeviceCreateShaderModule},
    {"wgpuDeviceDestroy", (WGPUProc)wgpuDeviceDestroy},
    {"wgpuDeviceGetFeatures", (WGPUProc)wgpuDeviceGetFeatures},
    {"wgpuDeviceGetLimits", (WGPUProc)wgpuDeviceGetLimits},
    {"wgpuDeviceGetQueue", (WGPUProc)wgpuDeviceGetQueue},
    {"wgpuDeviceHasFeature", (WGPUProc)wgpuDeviceHasFeature},
    {"wgpuDevicePopErrorScope", (WGPUProc)wgpuDevicePopErrorScope},
    {"wgpuDevicePushErrorScope", (WGPUProc)wgpuDevicePushErrorScope},
    {"wgpuDeviceRelease", (WGPUProc)wgpuDeviceRelease},
    {"wgpuDeviceSetDeviceLostCallback", (WGPUProc)wgpuDeviceSetDeviceLostCallback},
    {"wgpuDeviceSetLabel", (WGPUProc)wgpuDeviceSetLabel},
    {"wgpuDeviceSetUncapturedErrorCallback", (WGPUProc)wgpuDeviceSetUncapturedErrorCallback},
    {"wgpuDeviceTick", (WGPUProc)wgpuDeviceTick},
    {"wgpuGetProcAddress", (WGPUProc)wgpuGetProcAddress},
    {"wgpuInstanceAddRef", (WGPUProc)wgpuInstanceAddRef},
    {"wgpuInstanceProcessEvents", (WGPUProc)wgpuInstanceProcessEvents},
    {"wgpuInstanceRelease", (WGPUProc)wgpuInstanceRelease},
    {"wgpuInstanceRequestAdapter", (WGPUProc)wgpuInstanceRequestAdapter},
    {"wgpuInstanceWaitAny", (WGPUProc)wgpuInstanceWaitAny},
    {"wgpuPipelineLayoutAddRef", (WGPUProc)wgpuPipelineLayoutAddRef},
    {"wgpuPipelineLayoutRelease", (WGPUProc)wgpuPipelineLayoutRelease},
    {"wgpuQueueAddRef", (WGPUProc)wgpuQueueAddRef},
    {"wgpuQueueOnSubmittedWorkDone", (WGPUProc)wgpuQueueOnSubmittedWorkDone},
    {"wgpuQueueRelease", (WGPUProc)wgpuQueueRelease},
    {"wgpuQueueSetLabel", (WGPUProc)wgpuQueueSetLabel},
    {"wgpuQueueSubmit", (WGPUProc)wgpuQueueSubmit},
    {"wgpuQueueWriteBuffer", (WGPUProc)wgpuQueueWriteBuffer},
    {"wgpuSamplerAddRef", (WGPUProc)wgpuSamplerAddRef},
    {"wgpuSamplerRelease", (WGPUProc)wgpuSamplerRelease},
    {"wgpuSamplerSetLabel", (WGPUProc)wgpuSamplerSetLabel},
    {"wgpuShaderModuleAddRef", (WGPUProc)wgpuShaderModuleAddRef},
    {"wgpuShaderModuleGetCompilationInfo", (WGPUProc)wgpuShaderModuleGetCompilationInfo},
    {"wgpuShaderModuleRelease", (WGPUProc)wgpuShaderModuleRelease},
    {"wgpuSupportedFeaturesFreeMembers", (WGPUProc)wgpuSupportedFeaturesFreeMembers},
    {"wgpuSupportedWGSLLanguageFeaturesFreeMembers", (WGPUProc)wgpuSupportedWGSLLanguageFeaturesFreeMembers},
};

WGPUProc wgpuGetProcAddress(WGPUStringView procName)
{
    size_t len = string_view_len(procName);
    if (!procName.data || len == 0)
        return NULL;
    for (size_t i = 0; i < sizeof(ABI_PROCEDURES) / sizeof(ABI_PROCEDURES[0]); ++i) {
        if (strlen(ABI_PROCEDURES[i].name) == len && memcmp(ABI_PROCEDURES[i].name, procName.data, len) == 0)
            return ABI_PROCEDURES[i].proc;
    }
    return NULL;
}
