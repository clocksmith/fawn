/* SPDX-License-Identifier: MIT
 * wgpuDeviceCreateRenderPipelineAsync creates pipelines on other threads from a
 * copy of the whole descriptor, which the caller overwrites here after each call. */
#include "doe_platform.h"
#include "../include/doe_native_exit.h"
#include "consumer.h"
#include <stdatomic.h>

enum { MANY = 48, FEW = 16, ROW_BYTES = 256, CLEARED = 100, FACTOR = 101 };

typedef struct answer {
    WGPURenderPipeline pipeline;
    WGPUCreatePipelineAsyncStatus status;
    size_t message;
    atomic_uint calls;
} answer;

static void answered(WGPUCreatePipelineAsyncStatus status, WGPURenderPipeline pipeline,
    WGPUStringView message, void *userdata, void *unused)
{
    (void)unused;
    answer *value = userdata;
    value->pipeline = pipeline;
    value->status = status;
    value->message = message.length;
    atomic_fetch_add(&value->calls, 1);
}

/* Draws column `number` at depth 0.5 and adds the number and the factor to red. */
static WGPUFuture start(state *s, uint32_t number, const char *constant, WGPUCallbackMode mode, answer *value)
{
    char code[768], names[2][16], keys[2][16], label[16];
    snprintf(names[0], sizeof(names[0]), "vertex%u", number);
    snprintf(names[1], sizeof(names[1]), "fragment%u", number);
    snprintf(keys[0], sizeof(keys[0]), "columns");
    snprintf(keys[1], sizeof(keys[1]), "%s", constant);
    snprintf(label, sizeof(label), "pipeline %u", number);
    snprintf(code, sizeof(code), "override columns: f32 = 1; override factor: f32 = 0;\n"
        "@vertex fn %s(@location(0) corner: vec2f, @location(1) depth: f32) -> @builtin(position) vec4f {\n"
        "  return vec4f((%u + corner.x) / columns * 2 - 1, corner.y * 2 - 1, depth, 1); }\n"
        "@fragment fn %s() -> @location(0) vec4f { return vec4f((%u + factor) / 255, 0, 0, 0); }\n",
        names[0], number, names[1], number);
    WGPUShaderSourceWGSL source = WGPU_SHADER_SOURCE_WGSL_INIT;
    source.code = (WGPUStringView){code, WGPU_STRLEN};
    WGPUShaderModule shader = wgpuDeviceCreateShaderModule(s->device,
        &(WGPUShaderModuleDescriptor){.nextInChain = &source.chain});
    assert(shader);
    WGPUConstantEntry constants[2] = {{.key = {keys[0], WGPU_STRLEN}, .value = MANY},
        {.key = {keys[1], WGPU_STRLEN}, .value = FACTOR}};
    WGPUVertexAttribute attributes[2] = {{.format = WGPUVertexFormat_Float32x2},
        {.format = WGPUVertexFormat_Float32, .offset = 2 * sizeof(float), .shaderLocation = 1}};
    WGPUVertexBufferLayout layout = {.stepMode = WGPUVertexStepMode_Vertex, .arrayStride = 3 * sizeof(float),
        .attributeCount = 2, .attributes = attributes};
    const WGPUBlendComponent add = {WGPUBlendOperation_Add, WGPUBlendFactor_One, WGPUBlendFactor_One};
    WGPUBlendState blend = {add, add};
    WGPUColorTargetState target = {.format = WGPUTextureFormat_RGBA8Unorm, .blend = &blend, .writeMask = WGPUColorWriteMask_All};
    WGPUFragmentState fragment = {.module = shader, .entryPoint = {names[1], WGPU_STRLEN},
        .constantCount = 1, .constants = &constants[1], .targetCount = 1, .targets = &target};
    WGPUDepthStencilState depth = WGPU_DEPTH_STENCIL_STATE_INIT;
    depth.format = WGPUTextureFormat_Depth32Float;
    depth.depthWriteEnabled = WGPUOptionalBool_True;
    depth.depthCompare = WGPUCompareFunction_Less;
    WGPURenderPipelineDescriptor descriptor = WGPU_RENDER_PIPELINE_DESCRIPTOR_INIT;
    descriptor.label = (WGPUStringView){label, strlen(label)};
    descriptor.vertex = (WGPUVertexState){.module = shader, .entryPoint = {names[0], WGPU_STRLEN},
        .constantCount = 1, .constants = &constants[0], .bufferCount = 1, .buffers = &layout};
    descriptor.primitive.topology = WGPUPrimitiveTopology_TriangleStrip;
    descriptor.depthStencil = &depth;
    descriptor.fragment = &fragment;
    WGPUCreateRenderPipelineAsyncCallbackInfo callback = {.mode = mode, .callback = value ? answered : NULL, .userdata1 = value};
    const WGPUFuture future = wgpuDeviceCreateRenderPipelineAsync(s->device, &descriptor, callback);
    assert(future.id);
    wgpuShaderModuleRelease(shader);
    memset(code, '?', sizeof(code));
    memset(names, '?', sizeof(names));
    memset(keys, '?', sizeof(keys));
    memset(label, '?', sizeof(label));
    memset(constants, 0xa5, sizeof(constants));
    memset(attributes, 0xa5, sizeof(attributes));
    memset(&layout, 0xa5, sizeof(layout));
    memset(&blend, 0xa5, sizeof(blend));
    memset(&target, 0xa5, sizeof(target));
    memset(&fragment, 0xa5, sizeof(fragment));
    memset(&depth, 0xa5, sizeof(depth));
    memset(&descriptor, 0xa5, sizeof(descriptor));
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

static WGPUTexture row(state *s, WGPUTextureFormat format, WGPUTextureUsage usage)
{
    const WGPUTextureDescriptor descriptor = {.usage = usage, .dimension = WGPUTextureDimension_2D,
        .size = {MANY, 1, 1}, .format = format, .mipLevelCount = 1, .sampleCount = 1};
    WGPUTexture result = wgpuDeviceCreateTexture(s->device, &descriptor);
    assert(result);
    return result;
}

static void many(state *s)
{
    static const WGPUCallbackMode modes[] = {WGPUCallbackMode_WaitAnyOnly, WGPUCallbackMode_AllowProcessEvents,
        WGPUCallbackMode_AllowSpontaneous};
    static answer answers[MANY + 1];
    WGPUFuture futures[MANY + 1];
    for (uint32_t i = 0; i < MANY; ++i) futures[i] = start(s, i, "factor", modes[i % 3], &answers[i]);
    futures[MANY] = start(s, MANY, "missing", modes[0], &answers[MANY]);

    /* The second quad lies behind the first, so depth testing drops it. */
    static const float corners[] = {0, 0, 0.5f, 1, 0, 0.5f, 0, 1, 0.5f, 1, 1, 0.5f,
        0, 0, 0.75f, 1, 0, 0.75f, 0, 1, 0.75f, 1, 1, 0.75f};
    WGPUBuffer vertices = buffer(s, sizeof(corners), WGPUBufferUsage_Vertex | WGPUBufferUsage_CopyDst);
    wgpuQueueWriteBuffer(s->queue, vertices, 0, corners, sizeof(corners));
    WGPUTexture color = row(s, WGPUTextureFormat_RGBA8Unorm, WGPUTextureUsage_RenderAttachment | WGPUTextureUsage_CopySrc);
    WGPUTexture depth = row(s, WGPUTextureFormat_Depth32Float, WGPUTextureUsage_RenderAttachment);
    WGPUTextureView views[2] = {wgpuTextureCreateView(color, NULL), wgpuTextureCreateView(depth, NULL)};
    WGPURenderPassColorAttachment attachment = WGPU_RENDER_PASS_COLOR_ATTACHMENT_INIT;
    attachment.view = views[0];
    attachment.loadOp = WGPULoadOp_Clear;
    attachment.storeOp = WGPUStoreOp_Store;
    attachment.clearValue = (WGPUColor){CLEARED / 255.0, 0, 0, 1};
    WGPURenderPassDepthStencilAttachment nearest = WGPU_RENDER_PASS_DEPTH_STENCIL_ATTACHMENT_INIT;
    nearest.view = views[1];
    nearest.depthLoadOp = WGPULoadOp_Clear;
    nearest.depthStoreOp = WGPUStoreOp_Discard;
    nearest.depthClearValue = 1;
    const WGPURenderPassDescriptor target = {.colorAttachmentCount = 1, .colorAttachments = &attachment,
        .depthStencilAttachment = &nearest};
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    WGPURenderPassEncoder pass = wgpuCommandEncoderBeginRenderPass(encoder, &target);
    wgpuRenderPassEncoderSetVertexBuffer(pass, 0, vertices, 0, sizeof(corners));
    for (uint32_t i = 0; i < MANY; ++i) {
        await(s, futures[i], modes[i % 3], &answers[i]);
        assert(answers[i].status == WGPUCreatePipelineAsyncStatus_Success && answers[i].pipeline && !answers[i].message);
        wgpuRenderPassEncoderSetPipeline(pass, answers[i].pipeline);
        wgpuRenderPassEncoderDraw(pass, 4, 1, 0, 0);
        wgpuRenderPassEncoderDraw(pass, 4, 1, 4, 0);
        wgpuRenderPipelineRelease(answers[i].pipeline);
    }
    await(s, futures[MANY], modes[0], &answers[MANY]);
    assert(answers[MANY].status == WGPUCreatePipelineAsyncStatus_ValidationError &&
        !answers[MANY].pipeline && answers[MANY].message);
    wgpuRenderPassEncoderEnd(pass);
    wgpuRenderPassEncoderRelease(pass);
    WGPUBuffer readback = buffer(s, ROW_BYTES, WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst);
    const WGPUTexelCopyTextureInfo from = {.texture = color, .aspect = WGPUTextureAspect_All};
    const WGPUTexelCopyBufferInfo to = {.layout = {.bytesPerRow = ROW_BYTES, .rowsPerImage = 1}, .buffer = readback};
    wgpuCommandEncoderCopyTextureToBuffer(encoder, &from, &to, &(WGPUExtent3D){MANY, 1, 1});
    submit(s, encoder);
    const WGPUBufferMapCallbackInfo map = {.mode = WGPUCallbackMode_WaitAnyOnly, .callback = mapped, .userdata1 = s};
    wait_future(s, wgpuBufferMapAsync(readback, WGPUMapMode_Read, 0, ROW_BYTES, map));
    const uint8_t *texels = wgpuBufferGetConstMappedRange(readback, 0, ROW_BYTES);
    for (uint32_t i = 0; i < MANY; ++i) assert(texels[4 * i] == CLEARED + i + FACTOR && texels[4 * i + 3] == 255);
    wgpuBufferUnmap(readback);
    wgpuBufferRelease(readback);
    for (size_t i = 0; i < 2; ++i) wgpuTextureViewRelease(views[i]);
    wgpuTextureRelease(color);
    wgpuTextureRelease(depth);
    wgpuBufferRelease(vertices);
    assert(!s->errors);
    puts("PASS many render pipelines: vertex layout, constants, blending and depth come from the copy");
}

/* What cannot be copied is refused in the call, whatever its counts say. */
static void refused(state *s)
{
    const WGPURenderPipelineDescriptor empty = WGPU_RENDER_PIPELINE_DESCRIPTOR_INIT;
    WGPURenderPipelineDescriptor descriptors[3];
    WGPUChainedStruct chain = {.sType = (WGPUSType)0x7fffffff};
    const WGPUVertexBufferLayout layout = {.attributeCount = SIZE_MAX, .attributes = (const WGPUVertexAttribute *)&chain};
    for (size_t i = 0; i < 3; ++i) descriptors[i] = empty;
    descriptors[0].nextInChain = &chain;
    descriptors[1].vertex.bufferCount = SIZE_MAX;
    descriptors[1].vertex.buffers = &layout;
    descriptors[2].vertex.bufferCount = 1;
    descriptors[2].vertex.buffers = &layout;
    for (size_t i = 0; i < 4; ++i) {
        answer value = {0};
        WGPUCreateRenderPipelineAsyncCallbackInfo callback = {.mode = WGPUCallbackMode_WaitAnyOnly, .callback = answered, .userdata1 = &value};
        const WGPUFuture future = wgpuDeviceCreateRenderPipelineAsync(s->device, i < 3 ? &descriptors[i] : NULL, callback);
        await(s, future, callback.mode, &value);
        assert(value.status == WGPUCreatePipelineAsyncStatus_ValidationError && !value.pipeline && !s->errors);
    }
    puts("PASS refused render descriptors");
}

static void ended(bool destroy)
{
    state s = {0};
    consumer_init(&s);
    static answer answers[2][FEW];
    for (uint32_t i = 0; i < FEW; ++i) {
        (void)start(&s, i, "factor", WGPUCallbackMode_AllowSpontaneous, &answers[destroy][i]);
        (void)start(&s, FEW + i, "factor", WGPUCallbackMode_AllowSpontaneous, NULL);
    }
    if (destroy) wgpuDeviceDestroy(s.device);
    consumer_finish(&s);
    for (uint32_t i = 0; i < FEW; ++i) {
        await(&s, (WGPUFuture){0}, WGPUCallbackMode_AllowSpontaneous, &answers[destroy][i]);
        assert(answers[destroy][i].status == WGPUCreatePipelineAsyncStatus_Success && answers[destroy][i].pipeline);
        wgpuRenderPipelineRelease(answers[destroy][i].pipeline);
    }
    printf("PASS device %s: every callback gets a render pipeline\n", destroy ? "destroyed" : "released");
}

int main(void)
{
    state s = {0};
    consumer_init(&s);
    many(&s);
    refused(&s);
    consumer_finish(&s);
    ended(false);
    ended(true);
    assert(doeNativeWaitSubmittedWork(UINT64_C(10000000000)));
    return 0;
}
