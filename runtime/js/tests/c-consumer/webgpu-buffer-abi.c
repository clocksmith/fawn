/* Diagnostic frontend for the exact public webgpu.h calls used by
 * readback_placement.c. No GPU allocation, copy, mapping or validation is
 * implemented here; ordered typed requests go to the JavaScript provider. */
#include "webgpu.h"
#include <assert.h>
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

#ifdef NDEBUG
#error "The unchanged C consumer and its diagnostic bridge require assertions."
#endif

enum { MAX_BYTES = 65536 };
typedef struct {
    uint32_t id;
    size_t begin, length;
    unsigned char *range;
    int writable;
} object;
typedef struct {
    uint32_t value;
    size_t length;
    unsigned char *bytes;
} reply;
static _Thread_local FILE *input, *output;
static _Thread_local uint64_t next_future;
static _Thread_local struct {
    uint64_t id;
    uint32_t token;
    WGPUBufferMapCallbackInfo cb;
} pending;

void doe_js_begin(int fd) {
    input = fdopen(dup(fd), "r");
    output = fdopen(fd, "w");
    assert(input && output);
    next_future = 0;
    pending.id = 0;
}
void doe_js_end(void) {
    fclose(output);
    fclose(input);
}
static reply call(const char *op, uint32_t a, uint32_t b, uint64_t x, uint64_t y, uint64_t z, const void *bytes,
                  size_t length) {
    assert(length <= MAX_BYTES);
    fprintf(output, "%s %u %u %" PRIu64 " %" PRIu64 " %" PRIu64 " ", op, a, b, x, y, z);
    const unsigned char *src = bytes;
    for (size_t i = 0; i < length; i++)
        fprintf(output, "%02x", src[i]);
    fputc('\n', output);
    assert(!fflush(output));
    char line[MAX_BYTES * 2 + 48];
    if (!fgets(line, sizeof(line), input) || line[0] != '=' || !strchr(line, '\n')) {
        fprintf(stderr, "WebGPU JS bridge failed in %s\n", op);
        abort();
    }
    char *hex;
    unsigned long value = strtoul(line + 1, &hex, 10);
    assert(value <= UINT32_MAX && *hex == ' ');
    hex++;
    size_t digits = strcspn(hex, "\n");
    assert(!(digits % 2) && digits / 2 <= MAX_BYTES);
    reply r = {.value = (uint32_t)value, .length = digits / 2, .bytes = NULL};
    if (r.length) {
        r.bytes = malloc(r.length);
        assert(r.bytes);
    }
    for (size_t i = 0; i < r.length; i++) {
        char pair[3] = {hex[i * 2], hex[i * 2 + 1], 0};
        r.bytes[i] = (unsigned char)strtoul(pair, NULL, 16);
    }
    return r;
}
static uint32_t simple(const char *op, uint32_t a, uint32_t b, uint64_t x, uint64_t y, uint64_t z) {
    reply r = call(op, a, b, x, y, z, NULL, 0);
    assert(!r.length);
    return r.value;
}
static void *wrap(uint32_t id) {
    if (!id)
        return NULL;
    object *o = calloc(1, sizeof(*o));
    assert(o);
    o->id = id;
    return o;
}
static uint32_t id(const void *handle) {
    assert(handle);
    return ((const object *)handle)->id;
}
static void release(void *handle) {
    if (!handle)
        return;
    object *o = handle;
    simple("release", o->id, 0, 0, 0, 0);
    free(o->range);
    free(o);
}
static WGPUFuture future(void) { return (WGPUFuture){++next_future}; }
static const WGPUStringView empty = {"", 0};

WGPUInstance wgpuCreateInstance(const WGPUInstanceDescriptor *desc) {
    assert(!desc);
    return wrap(simple("instance", 0, 0, 0, 0, 0));
}
WGPUFuture wgpuInstanceRequestAdapter(WGPUInstance instance, const WGPURequestAdapterOptions *opts,
                                      WGPURequestAdapterCallbackInfo cb) {
    assert(opts && !opts->nextInChain && opts->backendType == WGPUBackendType_Vulkan &&
           opts->forceFallbackAdapter && cb.mode == WGPUCallbackMode_AllowSpontaneous && cb.callback);
    WGPUAdapter a = wrap(simple("adapter", id(instance), 0, !!opts->forceFallbackAdapter, 0, 0));
    cb.callback(a ? WGPURequestAdapterStatus_Success : WGPURequestAdapterStatus_Unavailable, a, empty,
                cb.userdata1, cb.userdata2);
    return future();
}
WGPUStatus wgpuAdapterGetInfo(WGPUAdapter a, WGPUAdapterInfo *info) {
    assert(info && !info->nextInChain);
    reply r = call("info", id(a), 0, 0, 0, 0, NULL, 0);
    assert(r.length >= 8 && r.value == 1);
    *info = (WGPUAdapterInfo)WGPU_ADAPTER_INFO_INIT;
    memcpy(&info->vendorID, r.bytes, 4);
    memcpy(&info->deviceID, r.bytes + 4, 4);
    size_t len = r.length - 8;
    char *name = malloc(len + 1);
    assert(name);
    memcpy(name, r.bytes + 8, len);
    name[len] = 0;
    info->device = (WGPUStringView){name, len};
    info->backendType = WGPUBackendType_Vulkan;
    info->adapterType = WGPUAdapterType_CPU;
    free(r.bytes);
    return WGPUStatus_Success;
}
void wgpuAdapterInfoFreeMembers(WGPUAdapterInfo info) { free((void *)info.device.data); }
WGPUFuture wgpuAdapterRequestDevice(WGPUAdapter a, const WGPUDeviceDescriptor *desc,
                                    WGPURequestDeviceCallbackInfo cb) {
    assert(desc && !desc->nextInChain && !desc->requiredFeatureCount && !desc->requiredLimits &&
           cb.mode == WGPUCallbackMode_AllowSpontaneous && cb.callback);
    WGPUDevice device = wrap(simple("device", id(a), 0, 0, 0, 0));
    cb.callback(device ? WGPURequestDeviceStatus_Success : WGPURequestDeviceStatus_Error, device, empty,
                cb.userdata1, cb.userdata2);
    return future();
}
WGPUQueue wgpuDeviceGetQueue(WGPUDevice d) { return wrap(simple("queue", id(d), 0, 0, 0, 0)); }
WGPUBuffer wgpuDeviceCreateBuffer(WGPUDevice d, const WGPUBufferDescriptor *desc) {
    assert(desc && !desc->nextInChain && desc->size <= MAX_BYTES);
    object *o = wrap(simple("buffer", id(d), 0, desc->size, desc->usage, !!desc->mappedAtCreation));
    if (o)
        o->writable = !!desc->mappedAtCreation;
    return (WGPUBuffer)o;
}
void wgpuQueueWriteBuffer(WGPUQueue q, WGPUBuffer b, uint64_t off, const void *data, size_t n) {
    reply r = call("write", id(q), id(b), off, 0, 0, data, n);
    assert(!r.length);
}
WGPUCommandEncoder wgpuDeviceCreateCommandEncoder(WGPUDevice d, const WGPUCommandEncoderDescriptor *desc) {
    assert(!desc);
    return wrap(simple("encoder", id(d), 0, 0, 0, 0));
}
void wgpuCommandEncoderCopyBufferToBuffer(WGPUCommandEncoder e, WGPUBuffer src, uint64_t so, WGPUBuffer dst,
                                          uint64_t to, uint64_t size) {
    reply r = call("copy", id(e), id(src), id(dst), so, to, &size, sizeof(size));
    assert(!r.length);
}
WGPUCommandBuffer wgpuCommandEncoderFinish(WGPUCommandEncoder e, const WGPUCommandBufferDescriptor *desc) {
    assert(!desc);
    return wrap(simple("finish", id(e), 0, 0, 0, 0));
}
void wgpuQueueSubmit(WGPUQueue q, size_t count, const WGPUCommandBuffer *commands) {
    assert(count == 1);
    simple("submit", id(q), id(commands[0]), 0, 0, 0);
}
WGPUFuture wgpuBufferMapAsync(WGPUBuffer b, WGPUMapMode mode, size_t off, size_t size,
                              WGPUBufferMapCallbackInfo cb) {
    assert(!pending.id && mode == WGPUMapMode_Read && size <= MAX_BYTES &&
           cb.mode == WGPUCallbackMode_WaitAnyOnly && cb.callback);
    WGPUFuture f = future();
    pending.id = f.id;
    pending.cb = cb;
    pending.token = simple("map", id(b), 0, off, size, 0);
    return f;
}
WGPUWaitStatus wgpuInstanceWaitAny(WGPUInstance instance, size_t count, WGPUFutureWaitInfo *futures,
                                   uint64_t timeoutNS) {
    if (count != 1 || futures[0].future.id != pending.id || !pending.id)
        return WGPUWaitStatus_Error;
    uint32_t ready = simple("wait", id(instance), pending.token, timeoutNS, 0, 0);
    futures[0].completed = ready ? WGPU_TRUE : WGPU_FALSE;
    if (!ready)
        return WGPUWaitStatus_TimedOut;
    WGPUBufferMapCallbackInfo cb = pending.cb;
    pending.id = 0;
    cb.callback(WGPUMapAsyncStatus_Success, empty, cb.userdata1, cb.userdata2);
    return WGPUWaitStatus_Success;
}
static void *range(WGPUBuffer b, size_t off, size_t size) {
    object *o = (object *)b;
    assert(!o->range && size <= MAX_BYTES);
    reply r = call("range", id(b), 0, off, size, 0, NULL, 0);
    assert(r.length == size);
    o->range = r.bytes;
    o->begin = off;
    o->length = size;
    return o->range;
}
void *wgpuBufferGetMappedRange(WGPUBuffer b, size_t offset, size_t size) { return range(b, offset, size); }
const void *wgpuBufferGetConstMappedRange(WGPUBuffer b, size_t offset, size_t size) {
    return range(b, offset, size);
}
void wgpuBufferUnmap(WGPUBuffer b) {
    object *o = (object *)b;
    reply r =
        call("unmap", id(b), 0, o->begin, 0, 0, o->writable ? o->range : NULL, o->writable ? o->length : 0);
    assert(!r.length);
    free(o->range);
    o->range = NULL;
    o->length = 0;
    o->writable = 0;
}
void wgpuBufferRelease(WGPUBuffer b) { release(b); }
void wgpuCommandEncoderRelease(WGPUCommandEncoder e) { release(e); }
void wgpuCommandBufferRelease(WGPUCommandBuffer b) { release(b); }
void wgpuQueueRelease(WGPUQueue q) { release(q); }
void wgpuDeviceRelease(WGPUDevice d) { release(d); }
void wgpuAdapterRelease(WGPUAdapter a) { release(a); }
void wgpuInstanceRelease(WGPUInstance i) { release(i); }
