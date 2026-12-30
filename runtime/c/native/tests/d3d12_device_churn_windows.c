/* SPDX-License-Identifier: MIT
 * Devices destroyed while other threads request pipelines. Two of three devices have an
 * embedder's blob store, whose pipelines are created in the requesting call. The third
 * has none, so its pipelines are created on Doe's own threads. No blob callback runs once
 * a destruction has returned, every accepted request is answered once and before its
 * device is released, and nothing hangs. */
#include "consumer.h"
#include "doe_native_device_policy.h"
#include "doe_native_pipeline_cache.h"
#include <stdlib.h>
#include <windows.h>

enum { THREADS = 4, REQUESTS = 6, STORED = 4096, HANG_SECONDS = 60, ANSWER_MS = 30000 };
#define DESTROYED (1L << 30) /* Joins the number of running blob callbacks in one word. */

typedef struct entry {
    uint8_t key[32];
    void *value;
    size_t size;
} entry;
typedef struct request {
    DWORD thread; /* That asked. */
    LONG accepted, answers;
} request;
typedef struct cycle {
    WGPUDevice device;
    HANDLE begin;
    bool timed;
    unsigned number;
    LONG started, callbacks, released;
    request requests[THREADS][REQUESTS];
} cycle;
typedef struct worker {
    cycle *cycle;
    unsigned index;
} worker;

/* One store for all cycles, so that later devices find the repeated shaders. */
static SRWLOCK stored_lock = SRWLOCK_INIT;
static entry stored[STORED];
static size_t stored_count;
static LONG hits, misses, stores, late_blobs, blobs_at_return, background, late_answers, errors, progress;

static LONG read_now(LONG *value) { return InterlockedCompareExchange(value, 0, 0); }
static unsigned noise(unsigned value)
{
    value = value * 1103515245u + 12345u;
    value ^= value >> 13;
    return value * 2654435761u >> 8;
}

static void blob_begin(cycle *c)
{
    if (InterlockedIncrement(&c->callbacks) & DESTROYED) InterlockedIncrement(&late_blobs);
}
static const entry *find(const void *key)
{
    for (size_t i = stored_count; i; --i)
        if (!memcmp(stored[i - 1].key, key, sizeof(stored->key))) return &stored[i - 1];
    return NULL;
}
static void blob_load(void *userdata, const void *key, size_t key_size,
    DoeNativePipelineBlobReceive receive, void *receiver)
{
    cycle *c = userdata;
    const uint8_t *bytes = key;
    assert(key_size == sizeof(stored->key));
    blob_begin(c);
    /* Some loads are slow, so that a destruction meets them. */
    if (noise(bytes[3] + c->number) % 3 == 0) Sleep(noise(bytes[5] + c->number) % 6);
    AcquireSRWLockShared(&stored_lock);
    const entry *found = find(key);
    if (found) receive(receiver, found->value, found->size);
    ReleaseSRWLockShared(&stored_lock);
    InterlockedIncrement(found ? &hits : &misses);
    InterlockedDecrement(&c->callbacks);
}
static void blob_store(void *userdata, const void *key, size_t key_size, const void *value, size_t size)
{
    cycle *c = userdata;
    assert(key_size == sizeof(stored->key) && value && size);
    blob_begin(c);
    AcquireSRWLockExclusive(&stored_lock);
    if (stored_count < STORED && !find(key)) {
        entry *added = &stored[stored_count++];
        memcpy(added->key, key, key_size);
        added->value = malloc(size);
        assert(added->value);
        memcpy(added->value, value, size);
        added->size = size;
    }
    ReleaseSRWLockExclusive(&stored_lock);
    InterlockedIncrement(&stores);
    InterlockedDecrement(&c->callbacks);
}

static void uncaptured(WGPUDevice const *device, WGPUErrorType type, WGPUStringView message,
    void *userdata, void *unused)
{
    (void)device; (void)type; (void)userdata; (void)unused;
    InterlockedIncrement(&errors);
    fprintf(stderr, "native error: %.*s\n", (int)message.length, message.data);
}
static void answer(cycle *c, request *r, WGPUCreatePipelineAsyncStatus status)
{
    /* A pipeline of a destroyed device is still an object, not an error. */
    assert(status == WGPUCreatePipelineAsyncStatus_Success);
    if (read_now(&c->released)) InterlockedIncrement(&late_answers);
    if (GetCurrentThreadId() != r->thread) InterlockedIncrement(&background);
    InterlockedIncrement(&r->answers);
}
static void rendered(WGPUCreatePipelineAsyncStatus status, WGPURenderPipeline made,
    WGPUStringView message, void *r, void *c)
{
    (void)message;
    if (made) wgpuRenderPipelineRelease(made);
    answer(c, r, status);
}
static void computed(WGPUCreatePipelineAsyncStatus status, WGPUComputePipeline made,
    WGPUStringView message, void *r, void *c)
{
    (void)message;
    if (made) wgpuComputePipelineRelease(made);
    answer(c, r, status);
}

static WGPUFuture create_render(cycle *c, request *r, unsigned value)
{
    char code[256];
    snprintf(code, sizeof(code),
        "@vertex fn vs(@builtin(vertex_index) i : u32) -> @builtin(position) vec4f {\n"
        "  return vec4f(f32(i), %u.0, 0.0, 1.0);\n}\n"
        "@fragment fn fs() -> @location(0) vec4f { return vec4f(%u.0, 0.0, 0.0, 1.0); }\n", value, value);
    WGPUShaderSourceWGSL source = WGPU_SHADER_SOURCE_WGSL_INIT;
    source.code = (WGPUStringView){code, WGPU_STRLEN};
    const WGPUShaderModuleDescriptor shader = {.nextInChain = &source.chain};
    WGPUShaderModule module = wgpuDeviceCreateShaderModule(c->device, &shader);
    if (!module) return (WGPUFuture){0};
    WGPUColorTargetState target = WGPU_COLOR_TARGET_STATE_INIT;
    target.format = WGPUTextureFormat_RGBA8Unorm;
    WGPUFragmentState fragment = WGPU_FRAGMENT_STATE_INIT;
    fragment.module = module;
    fragment.targetCount = 1;
    fragment.targets = &target;
    WGPURenderPipelineDescriptor descriptor = WGPU_RENDER_PIPELINE_DESCRIPTOR_INIT;
    descriptor.vertex.module = module;
    descriptor.fragment = &fragment;
    const WGPUCreateRenderPipelineAsyncCallbackInfo callback = {.mode = WGPUCallbackMode_AllowSpontaneous,
        .callback = rendered, .userdata1 = r, .userdata2 = c};
    const WGPUFuture future = wgpuDeviceCreateRenderPipelineAsync(c->device, &descriptor, callback);
    wgpuShaderModuleRelease(module);
    return future;
}
static WGPUFuture create_compute(cycle *c, request *r, unsigned value)
{
    char code[256];
    snprintf(code, sizeof(code),
        "@group(0) @binding(0) var<storage, read_write> v : array<u32>;\n"
        "@compute @workgroup_size(1) fn main(@builtin(global_invocation_id) p : vec3u) {\n"
        "  v[p.x] = v[p.x] * %uu + 1u;\n}\n", value);
    WGPUShaderSourceWGSL source = WGPU_SHADER_SOURCE_WGSL_INIT;
    source.code = (WGPUStringView){code, WGPU_STRLEN};
    const WGPUShaderModuleDescriptor shader = {.nextInChain = &source.chain};
    WGPUShaderModule module = wgpuDeviceCreateShaderModule(c->device, &shader);
    if (!module) return (WGPUFuture){0};
    WGPUComputePipelineDescriptor descriptor = WGPU_COMPUTE_PIPELINE_DESCRIPTOR_INIT;
    descriptor.compute.module = module;
    const WGPUCreateComputePipelineAsyncCallbackInfo callback = {.mode = WGPUCallbackMode_AllowSpontaneous,
        .callback = computed, .userdata1 = r, .userdata2 = c};
    const WGPUFuture future = wgpuDeviceCreateComputePipelineAsync(c->device, &descriptor, callback);
    wgpuShaderModuleRelease(module);
    return future;
}

static DWORD WINAPI create(void *opaque)
{
    const worker *w = opaque;
    cycle *c = w->cycle;
    WaitForSingleObject(c->begin, INFINITE);
    if (!w->index && c->timed) { /* Compiles a kernel of Doe's own. */
        const WGPUQuerySetDescriptor descriptor = {.type = WGPUQueryType_Timestamp, .count = 2};
        WGPUQuerySet set = wgpuDeviceCreateQuerySet(c->device, &descriptor);
        if (set) wgpuQuerySetRelease(set);
    }
    for (unsigned i = 0; i < REQUESTS; ++i) {
        /* Even requests repeat in every cycle; odd ones are new shaders. */
        const unsigned same = w->index * 10u + i + 1u;
        const unsigned value = i % 2 ? 1000000u + c->number * 100u + same : same;
        request *r = &c->requests[w->index][i];
        r->thread = GetCurrentThreadId();
        const WGPUFuture future = (w->index + i / 2) % 2 ? create_render(c, r, value) : create_compute(c, r, value);
        if (future.id) InterlockedExchange(&r->accepted, 1);
        InterlockedIncrement(&c->started);
    }
    return 0;
}
static DWORD WINAPI destroy(void *opaque)
{
    cycle *c = opaque;
    wgpuDeviceDestroy(c->device);
    /* One step, so that a callback is seen here or sees the mark itself. */
    if (InterlockedOr(&c->callbacks, DESTROYED) & (DESTROYED - 1)) InterlockedIncrement(&blobs_at_return);
    return 0;
}
static DWORD WINAPI watch(void *unused)
{
    (void)unused;
    LONG seen = -1;
    for (unsigned same = 0; same < HANG_SECONDS; ++same) {
        Sleep(1000);
        const LONG now = read_now(&progress);
        if (now != seen) same = 0;
        seen = now;
    }
    fprintf(stderr, "no progress in cycle %ld\n", seen);
    ExitProcess(4);
}

/* Accepted requests without an answer. */
static unsigned open_requests(cycle *c)
{
    unsigned open = 0;
    for (size_t i = 0; i < THREADS; ++i)
        for (size_t j = 0; j < REQUESTS; ++j)
            open += read_now(&c->requests[i][j].accepted) && !read_now(&c->requests[i][j].answers);
    return open;
}
static void open_device(state *s, cycle *c)
{
    static const WGPUFeatureName timestamp = WGPUFeatureName_TimestampQuery;
    s->instance = wgpuCreateInstance(NULL);
    WGPURequestAdapterOptions options = WGPU_REQUEST_ADAPTER_OPTIONS_INIT;
    adapter_class_options(&options);
    const WGPURequestAdapterCallbackInfo adapter = {.mode = WGPUCallbackMode_AllowSpontaneous,
        .callback = adapter_reply, .userdata1 = s};
    assert(wgpuInstanceRequestAdapter(s->instance, &options, adapter).id && s->adapter);
    if (!c->number) adapter_class_require(s->adapter);
    c->timed = wgpuAdapterHasFeature(s->adapter, timestamp);
    WGPUDeviceDescriptor descriptor = WGPU_DEVICE_DESCRIPTOR_INIT;
    descriptor.requiredFeatureCount = c->timed;
    descriptor.requiredFeatures = &timestamp;
    descriptor.uncapturedErrorCallbackInfo = (WGPUUncapturedErrorCallbackInfo){.callback = uncaptured};
    const WGPURequestDeviceCallbackInfo device = {.mode = WGPUCallbackMode_AllowSpontaneous,
        .callback = device_reply, .userdata1 = s};
    assert(wgpuAdapterRequestDevice(s->adapter, &descriptor, device).id && s->device);
    c->device = s->device;
    /* As in a browser: otherwise the folder of compiled shaders may answer first. */
    assert(doeNativeDeviceDisablePersistentCache(s->device) == WGPUStatus_Success);
    if (c->number % 3 == 2) return;
    const DoeNativePipelineBlobStore value = {.userdata = c, .load = blob_load, .store = blob_store};
    DoeNativePipelineCacheInfo info;
    assert(doeNativeDeviceConfigurePipelineBlobStore(s->device, DOE_NATIVE_PIPELINE_CACHE_ABI_VERSION,
        &value, sizeof(value), &info, sizeof(info)) == DOE_NATIVE_PIPELINE_CACHE_OK && info.enabled);
}

/* Whether the destruction met unfinished work. */
static bool run(unsigned number)
{
    /* Never freed: a callback that comes too late is counted and does not crash. */
    cycle *c = calloc(1, sizeof(*c));
    assert(c);
    c->number = number;
    c->begin = CreateEventW(NULL, TRUE, FALSE, NULL);
    assert(c->begin);
    state s = {0};
    open_device(&s, c);
    HANDLE threads[THREADS];
    worker workers[THREADS];
    for (unsigned i = 0; i < THREADS; ++i) {
        workers[i] = (worker){c, i};
        threads[i] = CreateThread(NULL, 0, create, &workers[i], 0, NULL);
        assert(threads[i]);
    }
    SetEvent(c->begin);
    /* The moment of destruction differs from cycle to cycle. */
    const LONG target = (LONG)(noise(number) % (THREADS * (REQUESTS - 1)));
    while (read_now(&c->started) < target) Sleep(0);
    if (noise(number + 7) % 2) Sleep(noise(number + 9) % 12);
    const bool busy = open_requests(c) || read_now(&c->callbacks);
    HANDLE second = number % 2 ? CreateThread(NULL, 0, destroy, c, 0, NULL) : NULL;
    assert(second || number % 2 == 0);
    destroy(c);
    if (second) {
        assert(WaitForSingleObject(second, INFINITE) == WAIT_OBJECT_0);
        CloseHandle(second);
    }
    assert(WaitForMultipleObjects(THREADS, threads, TRUE, INFINITE) == WAIT_OBJECT_0);
    const ULONGLONG limit = GetTickCount64() + ANSWER_MS;
    while (open_requests(c) && GetTickCount64() < limit) {
        wgpuInstanceProcessEvents(s.instance);
        Sleep(1);
    }
    InterlockedExchange(&c->released, 1);
    wgpuDeviceRelease(s.device);
    wgpuAdapterRelease(s.adapter);
    wgpuInstanceRelease(s.instance);
    for (size_t i = 0; i < THREADS; ++i) {
        CloseHandle(threads[i]);
        for (size_t j = 0; j < REQUESTS; ++j)
            assert(read_now(&c->requests[i][j].answers) == read_now(&c->requests[i][j].accepted));
    }
    CloseHandle(c->begin);
    return busy;
}

int main(int argc, char **argv)
{
    const bool warp = argc >= 2 && !strcmp(argv[1], "--warp");
    const int cycles = argc == 3 ? atoi(argv[2]) : 60;
    if (argc < 2 || argc > 3 || (!warp && strcmp(argv[1], "--physical")) || cycles < 10) {
        fputs("usage: d3d12_device_churn_windows.exe --warp|--physical [cycles, at least 10]\n", stderr);
        return 2;
    }
    consumer_line_output();
    assert(_putenv_s("DOE_C_TEST_BACKEND", "d3d12") == 0);
    assert(_putenv_s("DOE_C_TEST_ADAPTER", warp ? "software" : "physical") == 0);
    HANDLE watcher = CreateThread(NULL, 0, watch, NULL, 0, NULL);
    assert(watcher);
    CloseHandle(watcher);
    int busy = 0;
    DWORD first_handles = 0, handles = 0;
    for (int i = 0; i < cycles; ++i) {
        busy += run((unsigned)i);
        InterlockedIncrement(&progress);
        assert(GetProcessHandleCount(GetCurrentProcess(), &handles));
        if (i == cycles / 5) first_handles = handles;
    }
    printf("%d devices, %d destroyed with work running; blobs: %ld hits, %ld misses, %ld stores, "
        "%ld late, %ld running after destruction; %ld answers from other threads, %ld late answers, "
        "%ld errors; handles %lu, then %lu\n", cycles, busy, hits, misses, stores, late_blobs, blobs_at_return,
        background, late_answers, errors, first_handles, handles);
    assert(!late_blobs && !blobs_at_return && !late_answers && !errors);
    assert(hits && misses && stores && background && busy > cycles / 4); /* The run met what it is for. */
    assert(handles < first_handles + (DWORD)cycles / 4 + 16);
    printf("PASS D3D12 devices destroyed during pipeline creation; %s\n", adapter_class_scope());
    return 0;
}
