/* SPDX-License-Identifier: MIT
 * Compiled D3D12 shader code in the embedder's blob store. A device whose store has
 * it draws without the shader compiler: dxcompiler.dll is not even loaded. Damaged
 * values and values of another key are misses, and are compiled and stored again. */
#include "consumer.h"
#include "doe_native_device_policy.h"
#include "doe_native_pipeline_cache.h"
#include <stdlib.h>
#include <windows.h>

enum { LIMIT = 32, SIDE = 4 };
typedef struct entry {
    uint8_t key[32];
    uint8_t *value;
    size_t size;
} entry;
typedef struct store {
    SRWLOCK lock;
    WGPUDevice device;
    entry entries[LIMIT];
    size_t count;
    unsigned loads, hits, stores;
} store;

static DWORD WINAPI query(void *device)
{
    DoeNativePipelineCacheInfo info;
    return doeNativeDevicePipelineCacheInfo(device, DOE_NATIVE_PIPELINE_CACHE_ABI_VERSION, &info, sizeof(info));
}
/* No Doe lock is held during a callback. Another thread asks, because the thread
 * that has the device's lock may take it again. */
static void unlocked(const store *s)
{
    HANDLE thread = CreateThread(NULL, 0, query, s->device, 0, NULL);
    DWORD result = 1;
    assert(thread && WaitForSingleObject(thread, 10000) == WAIT_OBJECT_0);
    assert(GetExitCodeThread(thread, &result) && result == DOE_NATIVE_PIPELINE_CACHE_OK);
    CloseHandle(thread);
}
static entry *find(store *s, const void *key)
{
    for (size_t i = 0; i < s->count; ++i) if (!memcmp(s->entries[i].key, key, 32)) return &s->entries[i];
    return NULL;
}
static void blob_load(void *userdata, const void *key, size_t key_size,
    DoeNativePipelineBlobReceive receive, void *receiver)
{
    store *s = userdata;
    unlocked(s);
    assert(key_size == 32);
    AcquireSRWLockExclusive(&s->lock);
    ++s->loads;
    const entry *found = find(s, key);
    if (found) {
        ++s->hits;
        receive(receiver, found->value, found->size);
    }
    ReleaseSRWLockExclusive(&s->lock);
}
static void blob_store(void *userdata, const void *key, size_t key_size, const void *value, size_t size)
{
    store *s = userdata;
    unlocked(s);
    assert(key_size == 32 && value && size);
    AcquireSRWLockExclusive(&s->lock);
    entry *place = find(s, key);
    if (!place) {
        assert(s->count < LIMIT);
        place = &s->entries[s->count++];
        memcpy(place->key, key, 32);
    }
    free(place->value);
    place->value = malloc(size);
    assert(place->value);
    memcpy(place->value, value, size);
    place->size = size;
    ++s->stores;
    ReleaseSRWLockExclusive(&s->lock);
}

/* One red pixel per vertex shader covering the target; the fragment shader decides the color. */
static uint32_t draw(state *s)
{
    static const char *const code =
        "@vertex fn vs(@builtin(vertex_index) i : u32) -> @builtin(position) vec4f {\n"
        "  return vec4f(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0, 0.0, 1.0);\n}\n"
        "@fragment fn fs(@builtin(position) p : vec4f) -> @location(0) vec4f {\n"
        "  return vec4f(1.0, select(0.0, 1.0, p.x > 100.0), 0.2, 1.0);\n}\n";
    WGPUShaderSourceWGSL source = WGPU_SHADER_SOURCE_WGSL_INIT;
    source.code = (WGPUStringView){code, WGPU_STRLEN};
    WGPUShaderModuleDescriptor shader = {.nextInChain = &source.chain};
    WGPUShaderModule module = wgpuDeviceCreateShaderModule(s->device, &shader);
    assert(module);
    WGPUColorTargetState target = WGPU_COLOR_TARGET_STATE_INIT;
    target.format = WGPUTextureFormat_RGBA8Unorm;
    WGPUFragmentState fragment = WGPU_FRAGMENT_STATE_INIT;
    fragment.module = module;
    fragment.targetCount = 1;
    fragment.targets = &target;
    WGPURenderPipelineDescriptor descriptor = WGPU_RENDER_PIPELINE_DESCRIPTOR_INIT;
    descriptor.vertex.module = module;
    descriptor.fragment = &fragment;
    WGPURenderPipeline drawn = wgpuDeviceCreateRenderPipeline(s->device, &descriptor);
    assert(drawn);
    wgpuShaderModuleRelease(module);

    WGPUTextureDescriptor image = WGPU_TEXTURE_DESCRIPTOR_INIT;
    image.format = WGPUTextureFormat_RGBA8Unorm;
    image.usage = WGPUTextureUsage_RenderAttachment | WGPUTextureUsage_CopySrc;
    image.size = (WGPUExtent3D){SIDE, SIDE, 1};
    WGPUTexture color = wgpuDeviceCreateTexture(s->device, &image);
    WGPUTextureView view = wgpuTextureCreateView(color, NULL);
    WGPUBuffer readback = buffer(s, 256 * SIDE, WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst);
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    WGPURenderPassColorAttachment attachment = WGPU_RENDER_PASS_COLOR_ATTACHMENT_INIT;
    attachment.view = view;
    attachment.loadOp = WGPULoadOp_Clear;
    attachment.storeOp = WGPUStoreOp_Store;
    WGPURenderPassDescriptor desc = WGPU_RENDER_PASS_DESCRIPTOR_INIT;
    desc.colorAttachmentCount = 1;
    desc.colorAttachments = &attachment;
    WGPURenderPassEncoder pass = wgpuCommandEncoderBeginRenderPass(encoder, &desc);
    wgpuRenderPassEncoderSetPipeline(pass, drawn);
    wgpuRenderPassEncoderDraw(pass, 3, 1, 0, 0);
    wgpuRenderPassEncoderEnd(pass);
    wgpuRenderPassEncoderRelease(pass);
    texture_to_buffer(encoder, color, readback, 0, SIDE, SIDE);
    submit(s, encoder);
    const uint8_t *bytes = map(s, readback, 256 * SIDE);
    uint32_t pixel;
    memcpy(&pixel, bytes, sizeof(pixel));
    for (size_t y = 0; y < SIDE; ++y)
        for (size_t x = 0; x < SIDE; ++x) assert(!memcmp(bytes + 256 * y + 4 * x, &pixel, 4));
    wgpuBufferUnmap(readback);
    wgpuBufferRelease(readback);
    wgpuTextureViewRelease(view);
    wgpuTextureRelease(color);
    wgpuRenderPipelineRelease(drawn);
    return pixel;
}
/* The first timestamp set compiles a kernel of Doe's own. */
static void timestamps(state *s)
{
    if (!wgpuDeviceHasFeature(s->device, WGPUFeatureName_TimestampQuery)) return;
    const WGPUQuerySetDescriptor descriptor = {.type = WGPUQueryType_Timestamp, .count = 2};
    for (int i = 0; i < 2; ++i) {
        WGPUQuerySet set = wgpuDeviceCreateQuerySet(s->device, &descriptor);
        assert(set);
        wgpuQuerySetRelease(set);
    }
}
static bool compiler_loaded(void) { return GetModuleHandleW(L"dxcompiler.dll") != NULL; }

/* One device from start to end; whether it loaded the compiler. */
static bool run(store *blobs, unsigned *stored, const bool *timed)
{
    assert(!compiler_loaded());
    state s = {0};
    static const WGPUFeatureName timestamp = WGPUFeatureName_TimestampQuery;
    consumer_init_features(&s, &timestamp, *timed);
    /* As in a browser: otherwise the folder of compiled shaders may answer first. */
    assert(doeNativeDeviceDisablePersistentCache(s.device) == WGPUStatus_Success);
    blobs->device = s.device;
    DoeNativePipelineBlobStore value = {.userdata = blobs, .load = blob_load, .store = blob_store};
    DoeNativePipelineCacheInfo info;
    assert(doeNativeDeviceConfigurePipelineBlobStore(s.device, DOE_NATIVE_PIPELINE_CACHE_ABI_VERSION,
        &value, sizeof(value), &info, sizeof(info)) == DOE_NATIVE_PIPELINE_CACHE_OK && info.enabled);
    const unsigned before = blobs->stores;
    assert(draw(&s) == UINT32_C(0xff3300ff));
    timestamps(&s);
    assert(doeNativeDeviceFlushPipelineCache(s.device, DOE_NATIVE_PIPELINE_CACHE_ABI_VERSION,
        &info, sizeof(info)) == DOE_NATIVE_PIPELINE_CACHE_OK);
    *stored = blobs->stores - before;
    const bool loaded = compiler_loaded();
    consumer_finish(&s);
    return loaded;
}

int main(int argc, char **argv)
{
    const bool warp = argc == 2 && !strcmp(argv[1], "--warp");
    if (!warp && (argc != 2 || strcmp(argv[1], "--physical"))) {
        fputs("usage: d3d12_code_blob_windows.exe --warp|--physical\n", stderr);
        return 2;
    }
    assert(_putenv_s("DOE_C_TEST_BACKEND", "d3d12") == 0);
    assert(_putenv_s("DOE_C_TEST_ADAPTER", warp ? "software" : "physical") == 0);
    static store blobs = {.lock = SRWLOCK_INIT};
    unsigned stored = 0;
    state probe = {0};
    consumer_init(&probe);
    const bool timed = wgpuAdapterHasFeature(probe.adapter, WGPUFeatureName_TimestampQuery);
    consumer_finish(&probe);
    assert(run(&blobs, &stored, &timed));
    const size_t count = blobs.count;
    const unsigned first = stored;
    assert(count >= 3 && first == count); /* Two stages and the pipeline, at least. */

    assert(!run(&blobs, &stored, &timed));
    assert(!stored && blobs.count == count);

    for (size_t i = 0; i < count; ++i) blobs.entries[i].value[blobs.entries[i].size - 1] ^= 0x5a;
    assert(run(&blobs, &stored, &timed));
    assert(stored == first && blobs.count == count);
    assert(!run(&blobs, &stored, &timed));

    /* Every value moves to the next key. */
    const entry last = blobs.entries[count - 1];
    for (size_t i = count - 1; i; --i) {
        blobs.entries[i].value = blobs.entries[i - 1].value;
        blobs.entries[i].size = blobs.entries[i - 1].size;
    }
    blobs.entries[0].value = last.value;
    blobs.entries[0].size = last.size;
    assert(run(&blobs, &stored, &timed));
    assert(stored && blobs.count == count);
    assert(!run(&blobs, &stored, &timed));
    for (size_t i = 0; i < count; ++i) free(blobs.entries[i].value);
    printf("PASS D3D12 shader code blobs: %u values stored, a fresh device draws without the compiler, "
        "damaged and misplaced values are compiled again, no lock held in callbacks, timestamp kernel %s; %s\n",
        first, timed ? "included" : "not supported", adapter_class_scope());
    return 0;
}
