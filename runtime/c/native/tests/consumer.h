/* SPDX-License-Identifier: MIT
 * Public-ABI software consumer helpers shared by focused image/admission checks. */
#ifndef DOE_NATIVE_TEST_CONSUMER_H
#define DOE_NATIVE_TEST_CONSUMER_H
#include "adapter_class.h"
#include "webgpu.h"
#include <assert.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>

/* Flush each PASS/diagnostic line before a later abort can lose it. glibc and
 * Darwin line-buffer with a NULL buffer of size 0; the Windows UCRT has no line
 * buffering (_IOLBF means full) and rejects size 0 for _IOLBF/_IOFBF through its
 * invalid-parameter handler, which fast-fails the process with 0xC0000409 before
 * any output, so Windows clients run unbuffered instead. */
static inline void consumer_line_output(void)
{
    static bool done;
    if (done) return; /* Only the first call may come before any output. */
    done = true;
#if defined(_WIN32)
    setvbuf(stdout, NULL, _IONBF, 0);
#else
    setvbuf(stdout, NULL, _IOLBF, 0);
#endif
}

typedef struct state {
    WGPUInstance instance;
    WGPUAdapter adapter;
    WGPUDevice device;
    WGPUQueue queue;
    unsigned errors, mapped, validation_errors;
    WGPUErrorType last_error; /* Type of the latest uncaptured error. */
} state;
static inline void adapter_reply(WGPURequestAdapterStatus status, WGPUAdapter adapter,
    WGPUStringView message, void *userdata, void *unused)
{
    (void)message; (void)unused;
    assert(status == WGPURequestAdapterStatus_Success);
    ((state *)userdata)->adapter = adapter;
}
static inline void device_reply(WGPURequestDeviceStatus status, WGPUDevice device,
    WGPUStringView message, void *userdata, void *unused)
{
    (void)message; (void)unused;
    assert(status == WGPURequestDeviceStatus_Success);
    ((state *)userdata)->device = device;
}
static inline void error_reply(WGPUDevice const *device, WGPUErrorType type, WGPUStringView message,
    void *userdata, void *unused)
{
    (void)device; (void)unused;
    ++((state *)userdata)->errors;
    ((state *)userdata)->last_error = type;
    fprintf(stderr, "native error: %.*s\n", (int)message.length, message.data);
}
/* Requests a device with exactly these optional features (count may be 0)
 * and, when limits is not NULL, these required limits. */
static inline void consumer_init_device(state *s, const WGPUFeatureName *features, size_t count,
    const WGPULimits *limits)
{
    consumer_line_output(); /* An abort must not lose the lines before it. */
    s->instance = wgpuCreateInstance(NULL);
    WGPURequestAdapterOptions options = WGPU_REQUEST_ADAPTER_OPTIONS_INIT;
    adapter_class_options(&options);
    WGPURequestAdapterCallbackInfo adapter = {.mode=WGPUCallbackMode_AllowSpontaneous,.callback=adapter_reply,.userdata1=s};
    assert(wgpuInstanceRequestAdapter(s->instance,&options,adapter).id && s->adapter);
    adapter_class_require(s->adapter);
    WGPUDeviceDescriptor descriptor = WGPU_DEVICE_DESCRIPTOR_INIT;
    descriptor.requiredFeatureCount = count;
    descriptor.requiredFeatures = features;
    descriptor.requiredLimits = limits;
    descriptor.uncapturedErrorCallbackInfo = (WGPUUncapturedErrorCallbackInfo){.callback=error_reply,.userdata1=s};
    WGPURequestDeviceCallbackInfo device = {.mode=WGPUCallbackMode_AllowSpontaneous,.callback=device_reply,.userdata1=s};
    assert(wgpuAdapterRequestDevice(s->adapter,&descriptor,device).id && s->device);
    s->queue = wgpuDeviceGetQueue(s->device);
}
static inline void consumer_init_features(state *s, const WGPUFeatureName *features, size_t count)
{
    consumer_init_device(s, features, count, NULL);
}
static inline void consumer_init(state *s)
{
    consumer_init_features(s, NULL, 0);
}
static inline void consumer_finish(state *s)
{
    assert(!s->errors);
    wgpuQueueRelease(s->queue);
    wgpuDeviceRelease(s->device);
    wgpuAdapterRelease(s->adapter);
    wgpuInstanceRelease(s->instance);
}
static inline void validation_reply(WGPUPopErrorScopeStatus status, WGPUErrorType type,
    WGPUStringView message, void *userdata, void *unused)
{
    (void)message; (void)unused;
    assert(status == WGPUPopErrorScopeStatus_Success && type == WGPUErrorType_Validation);
    ++((state *)userdata)->validation_errors;
}
static inline void expect_validation(state *s)
{
    unsigned before = s->validation_errors;
    WGPUPopErrorScopeCallbackInfo callback = {.mode=WGPUCallbackMode_AllowSpontaneous,
        .callback=validation_reply,.userdata1=s};
    assert(wgpuDevicePopErrorScope(s->device,callback).id);
    assert(s->validation_errors == before + 1);
}
static inline void mapped(WGPUMapAsyncStatus status, WGPUStringView message, void *userdata, void *unused)
{
    (void)message; (void)unused;
    assert(status == WGPUMapAsyncStatus_Success);
    ++((state *)userdata)->mapped;
}
static inline void work_done_reply(WGPUQueueWorkDoneStatus status, WGPUStringView message, void *userdata, void *unused)
{
    (void)message; (void)unused;
    assert(status == WGPUQueueWorkDoneStatus_Success);
    ++*(unsigned *)userdata;
}

/* 24-bit depth holds neither 0.25 nor 0.75, so a driver may return either neighbour. */
#define DEPTH24_STEP (1.0f / 16777216.0f)
static inline bool depth_near(float actual, float expected)
{
    return actual >= expected - DEPTH24_STEP && actual <= expected + DEPTH24_STEP;
}

/* Explicit test waits are distinct from asynchronous callback registration. */
static inline void wait_future(state *s, WGPUFuture future)
{
    assert(future.id);
    WGPUFutureWaitInfo wait = {.future=future};
    /* A software driver compiles shaders for this long on a slow computer. */
    const uint64_t limit_ns = UINT64_C(60000000000);
    assert(wgpuInstanceWaitAny(s->instance, 1, &wait, limit_ns) == WGPUWaitStatus_Success);
    assert(wait.completed);
}
/* Vulkan submissions run asynchronously; work done waits for all of them. */
static inline void work_done(state *s)
{
    unsigned done = 0;
    WGPUQueueWorkDoneCallbackInfo info = {.mode = WGPUCallbackMode_WaitAnyOnly,
        .callback = work_done_reply, .userdata1 = &done};
    wait_future(s, wgpuQueueOnSubmittedWorkDone(s->queue, info));
    assert(done == 1);
}
static inline void submit(state *s, WGPUCommandEncoder encoder)
{
    WGPUCommandBuffer commands = wgpuCommandEncoderFinish(encoder, NULL);
    assert(commands);
    wgpuCommandEncoderRelease(encoder);
    wgpuQueueSubmit(s->queue, 1, &commands);
    wgpuCommandBufferRelease(commands);
}
/* A failed Finish returns a WebGPU invalid command buffer; Finish itself reports
 * the validation error, and submitting the buffer would report another. */
static inline void finish_invalid(WGPUCommandEncoder encoder)
{
    WGPUCommandBuffer commands = wgpuCommandEncoderFinish(encoder, NULL);
    assert(commands);
    wgpuCommandBufferRelease(commands);
}
static inline WGPUBuffer buffer(state *s, uint64_t size, WGPUBufferUsage usage)
{
    WGPUBufferDescriptor descriptor = {.size=size,.usage=usage};
    WGPUBuffer result = wgpuDeviceCreateBuffer(s->device, &descriptor);
    assert(result);
    return result;
}
static inline WGPUTexture texture(state *s, WGPUTextureFormat format, WGPUTextureUsage usage, uint32_t mips)
{
    WGPUTextureDescriptor descriptor = WGPU_TEXTURE_DESCRIPTOR_INIT;
    descriptor.format = format;
    descriptor.usage = usage;
    descriptor.size = (WGPUExtent3D){2,2,1};
    descriptor.mipLevelCount = mips;
    WGPUTexture result = wgpuDeviceCreateTexture(s->device, &descriptor);
    assert(result && wgpuTextureGetFormat(result) == format && wgpuTextureGetUsage(result) == usage);
    assert(wgpuTextureGetWidth(result) == 2 && wgpuTextureGetHeight(result) == 2);
    return result;
}
static inline WGPUComputePipeline pipeline(state *s, const char *code)
{
    WGPUShaderSourceWGSL source = WGPU_SHADER_SOURCE_WGSL_INIT;
    source.code = (WGPUStringView){code,WGPU_STRLEN};
    WGPUShaderModuleDescriptor shader_desc = {.nextInChain=&source.chain};
    WGPUShaderModule shader = wgpuDeviceCreateShaderModule(s->device, &shader_desc);
    assert(shader);
    WGPUComputePipelineDescriptor descriptor = WGPU_COMPUTE_PIPELINE_DESCRIPTOR_INIT;
    descriptor.compute.module = shader;
    WGPUComputePipeline result = wgpuDeviceCreateComputePipeline(s->device, &descriptor);
    wgpuShaderModuleRelease(shader);
    assert(result);
    return result;
}
static inline WGPUBindGroup group(state *s, WGPUComputePipeline pipeline, const WGPUBindGroupEntry *entries, size_t count)
{
    WGPUBindGroupLayout layout = wgpuComputePipelineGetBindGroupLayout(pipeline, 0);
    assert(layout);
    WGPUBindGroupDescriptor descriptor = {.layout=layout,.entryCount=count,.entries=entries};
    WGPUBindGroup result = wgpuDeviceCreateBindGroup(s->device, &descriptor);
    wgpuBindGroupLayoutRelease(layout);
    assert(result);
    return result;
}
static inline void dispatch(WGPUCommandEncoder encoder, WGPUComputePipeline pipeline, WGPUBindGroup group)
{
    WGPUComputePassEncoder pass = wgpuCommandEncoderBeginComputePass(encoder, NULL);
    assert(pass);
    wgpuComputePassEncoderSetPipeline(pass, pipeline);
    wgpuComputePassEncoderSetBindGroup(pass, 0, group, 0, NULL);
    wgpuComputePassEncoderDispatchWorkgroups(pass, 4, 1, 1);
    wgpuComputePassEncoderEnd(pass);
    wgpuComputePassEncoderRelease(pass);
}
static inline const void *map(state *s, WGPUBuffer buffer, size_t size)
{
    WGPUBufferMapCallbackInfo callback = {.mode=WGPUCallbackMode_WaitAnyOnly,.callback=mapped,.userdata1=s};
    WGPUFuture future = wgpuBufferMapAsync(buffer,WGPUMapMode_Read,0,size,callback);
    wait_future(s, future);
    const void *data = wgpuBufferGetConstMappedRange(buffer,0,size);
    assert(data);
    return data;
}
static inline void texture_to_buffer(WGPUCommandEncoder encoder, WGPUTexture texture, WGPUBuffer buffer,
    uint32_t mip, uint32_t width, uint32_t height)
{
    WGPUTexelCopyTextureInfo source = {.texture=texture,.mipLevel=mip};
    WGPUTexelCopyBufferInfo destination = {.buffer=buffer,.layout={.bytesPerRow=256,.rowsPerImage=height}};
    WGPUExtent3D size = {width,height,1};
    wgpuCommandEncoderCopyTextureToBuffer(encoder,&source,&destination,&size);
}
#endif
