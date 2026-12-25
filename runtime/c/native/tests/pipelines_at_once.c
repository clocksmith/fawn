/* SPDX-License-Identifier: MIT
 * wgpuDeviceCreateComputePipelineAsync creates pipelines on other threads. The
 * caller may change and release everything it passed as soon as a call returns,
 * destroy or release the device meanwhile, and end the process. */
#include "doe_platform.h"
#include "../include/doe_native_exit.h"
#include "consumer.h"
#include <stdatomic.h>

enum { MANY = 48, FEW = 16, WORDS = 64, FACTOR = 1000 };

typedef struct answer {
    WGPUComputePipeline pipeline;
    WGPUCreatePipelineAsyncStatus status;
    size_t message;
    atomic_uint calls;
} answer;

static void answered(WGPUCreatePipelineAsyncStatus status, WGPUComputePipeline pipeline,
    WGPUStringView message, void *userdata, void *unused)
{
    (void)unused;
    answer *value = userdata;
    value->pipeline = pipeline;
    value->status = status;
    value->message = message.length;
    atomic_fetch_add(&value->calls, 1);
}

static WGPUShaderModule module(state *s, const char *code)
{
    WGPUShaderSourceWGSL source = WGPU_SHADER_SOURCE_WGSL_INIT;
    source.code = (WGPUStringView){code, WGPU_STRLEN};
    WGPUShaderModuleDescriptor descriptor = {.nextInChain = &source.chain};
    WGPUShaderModule result = wgpuDeviceCreateShaderModule(s->device, &descriptor);
    assert(result);
    return result;
}

/* The entry point adds the constant to its number. Nothing of the descriptor outlives the call. */
static WGPUFuture start(state *s, WGPUPipelineLayout layout, uint32_t number, const char *constant,
    WGPUCallbackMode mode, answer *value)
{
    char code[256], entry[16], key[16], label[16];
    snprintf(entry, sizeof(entry), "entry%u", number);
    snprintf(key, sizeof(key), "%s", constant);
    snprintf(label, sizeof(label), "pipeline %u", number);
    snprintf(code, sizeof(code), "override factor: u32 = 0;\n"
        "@group(0) @binding(0) var<storage, read_write> words: array<u32>;\n"
        "@compute @workgroup_size(1) fn %s() { words[%u] = %u + factor; }\n", entry, number, number);
    WGPUShaderModule shader = module(s, code);
    WGPUConstantEntry factor = {.key = {key, WGPU_STRLEN}, .value = FACTOR};
    WGPUComputePipelineDescriptor descriptor = WGPU_COMPUTE_PIPELINE_DESCRIPTOR_INIT;
    descriptor.label = (WGPUStringView){label, strlen(label)};
    descriptor.layout = layout;
    descriptor.compute.module = shader;
    descriptor.compute.entryPoint = (WGPUStringView){entry, WGPU_STRLEN};
    descriptor.compute.constants = &factor;
    descriptor.compute.constantCount = 1;
    WGPUCreateComputePipelineAsyncCallbackInfo callback = {.mode = mode, .callback = value ? answered : NULL, .userdata1 = value};
    const WGPUFuture future = wgpuDeviceCreateComputePipelineAsync(s->device, &descriptor, callback);
    assert(future.id);
    wgpuShaderModuleRelease(shader);
    memset(code, '?', sizeof(code));
    memset(entry, '?', sizeof(entry));
    memset(key, '?', sizeof(key));
    memset(label, '?', sizeof(label));
    memset(&descriptor, 0xa5, sizeof(descriptor));
    memset(&factor, 0xa5, sizeof(factor));
    return future;
}

static void await(state *s, WGPUFuture future, WGPUCallbackMode mode, const answer *value)
{
    if (mode == WGPUCallbackMode_WaitAnyOnly) wait_future(s, future);
    for (unsigned tries = 0; !atomic_load(&value->calls); ++tries) {
        assert(tries < 20000);
        if (mode == WGPUCallbackMode_AllowProcessEvents) wgpuInstanceProcessEvents(s->instance);
        assert(doe_sleep_for(UINT64_C(1000000)).status == DOE_HOST_OK);
    }
    assert(atomic_load(&value->calls) == 1);
}

static void many(state *s)
{
    static const WGPUCallbackMode modes[] = {WGPUCallbackMode_WaitAnyOnly, WGPUCallbackMode_AllowProcessEvents,
        WGPUCallbackMode_AllowSpontaneous};
    static answer answers[MANY + 1];
    WGPUFuture futures[MANY + 1];
    const uint64_t bytes = WORDS * sizeof(uint32_t);
    WGPUBindGroupLayoutEntry entry = WGPU_BIND_GROUP_LAYOUT_ENTRY_INIT;
    entry.visibility = WGPUShaderStage_Compute;
    entry.buffer.type = WGPUBufferBindingType_Storage;
    WGPUBindGroupLayoutDescriptor group_layout = {.entryCount = 1, .entries = &entry};
    WGPUBindGroupLayout groups = wgpuDeviceCreateBindGroupLayout(s->device, &group_layout);
    WGPUPipelineLayoutDescriptor shape = {.bindGroupLayoutCount = 1, .bindGroupLayouts = &groups};
    WGPUPipelineLayout layout = wgpuDeviceCreatePipelineLayout(s->device, &shape);
    for (uint32_t i = 0; i < MANY; ++i) futures[i] = start(s, layout, i, "factor", modes[i % 3], &answers[i]);
    futures[MANY] = start(s, layout, MANY, "missing", modes[0], &answers[MANY]);
    wgpuPipelineLayoutRelease(layout);

    WGPUBuffer words = buffer(s, bytes, WGPUBufferUsage_Storage | WGPUBufferUsage_CopySrc);
    WGPUBuffer readback = buffer(s, bytes, WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst);
    const WGPUBindGroupEntry binding = {.buffer = words, .size = bytes};
    const WGPUBindGroupDescriptor bound = {.layout = groups, .entryCount = 1, .entries = &binding};
    WGPUBindGroup group = wgpuDeviceCreateBindGroup(s->device, &bound);
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    for (uint32_t i = 0; i < MANY; ++i) {
        await(s, futures[i], modes[i % 3], &answers[i]);
        assert(answers[i].status == WGPUCreatePipelineAsyncStatus_Success && answers[i].pipeline && !answers[i].message);
        dispatch(encoder, answers[i].pipeline, group);
        wgpuComputePipelineRelease(answers[i].pipeline);
    }
    await(s, futures[MANY], modes[0], &answers[MANY]);
    assert(answers[MANY].status == WGPUCreatePipelineAsyncStatus_ValidationError &&
        !answers[MANY].pipeline && answers[MANY].message);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, words, 0, readback, 0, bytes);
    submit(s, encoder);
    const WGPUBufferMapCallbackInfo map = {.mode = WGPUCallbackMode_WaitAnyOnly, .callback = mapped, .userdata1 = s};
    wait_future(s, wgpuBufferMapAsync(readback, WGPUMapMode_Read, 0, bytes, map));
    const uint32_t *values = wgpuBufferGetConstMappedRange(readback, 0, bytes);
    for (uint32_t i = 0; i < MANY; ++i) assert(values[i] == i + FACTOR);
    for (uint32_t i = MANY; i < WORDS; ++i) assert(!values[i]);
    wgpuBufferUnmap(readback);
    wgpuBufferRelease(readback);
    wgpuBufferRelease(words);
    wgpuBindGroupRelease(group);
    wgpuBindGroupLayoutRelease(groups);
    assert(!s->errors);
    puts("PASS many pipelines: each is its own, in every callback mode, and a wrong one is only its callback's");
}

/* What cannot be copied is refused in the call. */
static void refused(state *s)
{
    answer value = {0};
    WGPUCreateComputePipelineAsyncCallbackInfo callback = {.mode = WGPUCallbackMode_WaitAnyOnly, .callback = answered, .userdata1 = &value};
    WGPUChainedStruct chain = {.sType = (WGPUSType)0x7fffffff};
    WGPUComputePipelineDescriptor descriptor = WGPU_COMPUTE_PIPELINE_DESCRIPTOR_INIT;
    descriptor.nextInChain = &chain;
    const WGPUFuture chained = wgpuDeviceCreateComputePipelineAsync(s->device, &descriptor, callback);
    await(s, chained, callback.mode, &value);
    assert(value.status == WGPUCreatePipelineAsyncStatus_ValidationError && !value.pipeline);
    atomic_store(&value.calls, 0);
    const WGPUFuture nothing = wgpuDeviceCreateComputePipelineAsync(s->device, NULL, callback);
    await(s, nothing, callback.mode, &value);
    assert(value.status == WGPUCreatePipelineAsyncStatus_ValidationError && !value.pipeline && !s->errors);
    puts("PASS refused descriptors");
}

static void destroyed(void)
{
    state s = {0};
    consumer_init(&s);
    static answer answers[FEW];
    WGPUFuture futures[FEW];
    for (uint32_t i = 0; i < FEW; ++i)
        futures[i] = start(&s, NULL, i, "factor", WGPUCallbackMode_WaitAnyOnly, &answers[i]);
    wgpuDeviceDestroy(s.device);
    for (uint32_t i = 0; i < FEW; ++i) {
        await(&s, futures[i], WGPUCallbackMode_WaitAnyOnly, &answers[i]);
        assert(answers[i].status == WGPUCreatePipelineAsyncStatus_Success && answers[i].pipeline);
        wgpuComputePipelineRelease(answers[i].pipeline);
    }
    consumer_finish(&s);
    puts("PASS device destroyed: every callback gets a pipeline, and no error comes");
}

static void released(void)
{
    state s = {0};
    consumer_init(&s);
    static answer answers[FEW];
    for (uint32_t i = 0; i < FEW; ++i) {
        (void)start(&s, NULL, i, "factor", WGPUCallbackMode_AllowSpontaneous, &answers[i]);
        (void)start(&s, NULL, FEW + i, "factor", WGPUCallbackMode_AllowSpontaneous, NULL);
    }
    consumer_finish(&s);
    for (uint32_t i = 0; i < FEW; ++i) {
        await(&s, (WGPUFuture){0}, WGPUCallbackMode_AllowSpontaneous, &answers[i]);
        assert(answers[i].status == WGPUCreatePipelineAsyncStatus_Success && answers[i].pipeline);
        wgpuComputePipelineRelease(answers[i].pipeline);
    }
    puts("PASS device released: every callback comes, also the one that nobody wants");
}

int main(void)
{
    state s = {0};
    consumer_init(&s);
    many(&s);
    refused(&s);
    consumer_finish(&s);
    destroyed();
    released();
    assert(doeNativeWaitSubmittedWork(UINT64_C(10000000000)));

    /* The process ends while threads compile and others have not begun. */
    static state last;
    static answer answers[MANY];
    consumer_init(&last);
    for (uint32_t i = 0; i < MANY; ++i)
        (void)start(&last, NULL, i, "factor", WGPUCallbackMode_AllowSpontaneous, &answers[i]);
    assert(doeNativeWaitSubmittedWork(UINT64_C(10000000000)));
    puts("PASS the end of the process");
    return 0;
}
