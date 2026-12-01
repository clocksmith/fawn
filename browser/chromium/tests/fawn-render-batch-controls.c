/* SPDX-License-Identifier: MIT */
#include "consumer.h"
#include "fawn-command-batch.h"

#include <stdlib.h>

enum { view_id = 1, pipeline_id, group_id, texture_id, readback_id, width = 4, height = 4, row_bytes = 256 };

typedef struct render_fixture {
    WGPUDevice device;
    WGPUTextureView view;
    WGPURenderPipeline pipeline;
    WGPUBindGroup group;
    WGPUTexture texture;
    WGPUBuffer readback;
} render_fixture;

static void *resolve(void *context, WGPUDevice device, FawnBatchResourceKind kind, uint32_t id)
{
    const render_fixture *fixture = context;
    if (fixture->device != device) return NULL;
    switch (kind) {
    case FawnBatchTextureView:
        return id == view_id ? fixture->view : NULL;
    case FawnBatchRenderPipeline:
        return id == pipeline_id ? fixture->pipeline : NULL;
    case FawnBatchBindGroup:
        return id == group_id ? fixture->group : NULL;
    case FawnBatchTexture:
        return id == texture_id ? fixture->texture : NULL;
    case FawnBatchBuffer:
        return id == readback_id ? fixture->readback : NULL;
    case FawnBatchComputePipeline:
    case FawnBatchQuerySet:
        return NULL;
    }
    return NULL;
}

static const FawnBatchRenderProcs render = {
    .begin = wgpuCommandEncoderBeginRenderPass,
    .end = wgpuRenderPassEncoderEnd,
    .release = wgpuRenderPassEncoderRelease,
    .set_pipeline = wgpuRenderPassEncoderSetPipeline,
    .set_bind_group = wgpuRenderPassEncoderSetBindGroup,
    .draw = wgpuRenderPassEncoderDraw,
    .set_scissor = wgpuRenderPassEncoderSetScissorRect,
};

static const FawnBatchProcs native = {
    .create_encoder = wgpuDeviceCreateCommandEncoder,
    .begin_compute = wgpuCommandEncoderBeginComputePass,
    .end_compute = wgpuComputePassEncoderEnd,
    .release_compute = wgpuComputePassEncoderRelease,
    .set_pipeline = wgpuComputePassEncoderSetPipeline,
    .set_bind_group = wgpuComputePassEncoderSetBindGroup,
    .dispatch = wgpuComputePassEncoderDispatchWorkgroups,
    .dispatch_indirect = wgpuComputePassEncoderDispatchWorkgroupsIndirect,
    .copy_buffer = wgpuCommandEncoderCopyBufferToBuffer,
    .clear_buffer = wgpuCommandEncoderClearBuffer,
    .buffer_size = wgpuBufferGetSize,
    .finish = wgpuCommandEncoderFinish,
    .release_encoder = wgpuCommandEncoderRelease,
    .copy_texture_to_buffer = wgpuCommandEncoderCopyTextureToBuffer,
    .render = &render,
};

static WGPURenderPipeline render_pipeline(WGPUDevice device)
{
    const char source[] =
        "@group(0) @binding(0) var<uniform> paint: vec4f;"
        "@vertex fn vert(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {"
        "  let points = array(vec2f(-1,-1), vec2f(3,-1), vec2f(-1,3));"
        "  return vec4f(points[index], 0, 1);"
        "}"
        "@fragment fn frag() -> @location(0) vec4f { return paint; }";
    WGPUShaderSourceWGSL wgsl = WGPU_SHADER_SOURCE_WGSL_INIT;
    wgsl.code = (WGPUStringView){source, sizeof(source) - 1};
    WGPUShaderModuleDescriptor shader_desc = WGPU_SHADER_MODULE_DESCRIPTOR_INIT;
    shader_desc.nextInChain = &wgsl.chain;
    WGPUShaderModule shader = wgpuDeviceCreateShaderModule(device, &shader_desc);
    assert(shader);

    WGPUColorTargetState color = WGPU_COLOR_TARGET_STATE_INIT;
    color.format = WGPUTextureFormat_RGBA8Unorm;
    WGPUFragmentState fragment = WGPU_FRAGMENT_STATE_INIT;
    fragment.module = shader;
    fragment.entryPoint = (WGPUStringView){"frag", WGPU_STRLEN};
    fragment.targetCount = 1;
    fragment.targets = &color;

    WGPURenderPipelineDescriptor descriptor = WGPU_RENDER_PIPELINE_DESCRIPTOR_INIT;
    descriptor.vertex.module = shader;
    descriptor.vertex.entryPoint = (WGPUStringView){"vert", WGPU_STRLEN};
    descriptor.primitive.topology = WGPUPrimitiveTopology_TriangleList;
    descriptor.fragment = &fragment;
    WGPURenderPipeline pipeline = wgpuDeviceCreateRenderPipeline(device, &descriptor);
    wgpuShaderModuleRelease(shader);
    assert(pipeline);
    return pipeline;
}

static void run_reference(state *s, const render_fixture *fixture)
{
    WGPURenderPassColorAttachment attachment = WGPU_RENDER_PASS_COLOR_ATTACHMENT_INIT;
    attachment.view = fixture->view;
    attachment.loadOp = WGPULoadOp_Clear;
    attachment.storeOp = WGPUStoreOp_Store;
    attachment.clearValue = (WGPUColor){0, 0, 1, 1};
    WGPURenderPassDescriptor descriptor = WGPU_RENDER_PASS_DESCRIPTOR_INIT;
    descriptor.colorAttachmentCount = 1;
    descriptor.colorAttachments = &attachment;
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    WGPURenderPassEncoder pass = wgpuCommandEncoderBeginRenderPass(encoder, &descriptor);
    assert(pass);
    wgpuRenderPassEncoderSetPipeline(pass, fixture->pipeline);
    wgpuRenderPassEncoderSetBindGroup(pass, 0, fixture->group, 0, NULL);
    wgpuRenderPassEncoderSetScissorRect(pass, 1, 1, 2, 2);
    wgpuRenderPassEncoderDraw(pass, 3, 1, 0, 0);
    wgpuRenderPassEncoderEnd(pass);
    wgpuRenderPassEncoderRelease(pass);
    attachment.loadOp = WGPULoadOp_Load;
    descriptor.colorAttachmentCount = 1;
    pass = wgpuCommandEncoderBeginRenderPass(encoder, &descriptor);
    assert(pass);
    wgpuRenderPassEncoderEnd(pass);
    wgpuRenderPassEncoderRelease(pass);
    WGPUCommandBuffer result = wgpuCommandEncoderFinish(encoder, NULL);
    assert(result);
    wgpuQueueSubmit(s->queue, 1, &result);
    wgpuCommandBufferRelease(result);
    wgpuCommandEncoderRelease(encoder);
}

static void read_buffer(state *s, WGPUBuffer buffer, uint8_t pixels[height][width][4])
{
    const uint8_t *mapped = map(s, buffer, row_bytes * height);
    for (size_t y = 0; y < height; ++y) memcpy(pixels[y], mapped + y * row_bytes, width * 4);
    wgpuBufferUnmap(buffer);
}

static void read_pixels(state *s, WGPUTexture texture, uint8_t pixels[height][width][4])
{
    WGPUBuffer readback = buffer(s, row_bytes * height, WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead);
    const WGPUTexelCopyTextureInfo source = {.texture = texture};
    const WGPUTexelCopyBufferInfo target = {.buffer = readback,
        .layout = {.bytesPerRow = row_bytes, .rowsPerImage = height}};
    const WGPUExtent3D size = {width, height, 1};
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    wgpuCommandEncoderCopyTextureToBuffer(encoder, &source, &target, &size);
    WGPUCommandBuffer result = wgpuCommandEncoderFinish(encoder, NULL);
    assert(result);
    wgpuQueueSubmit(s->queue, 1, &result);
    read_buffer(s, readback, pixels);
    wgpuCommandBufferRelease(result);
    wgpuCommandEncoderRelease(encoder);
    wgpuBufferRelease(readback);
}

static WGPUCommandEncoder unexpected_encoder(WGPUDevice device, const WGPUCommandEncoderDescriptor *descriptor)
{
    (void)device;
    (void)descriptor;
    abort();
}

int main(int argc, char **argv)
{
    assert(argc == 2);
    consumer_line_output();
    uint8_t packet[2048];
    FILE *file = fopen(argv[1], "rb");
    assert(file);
    const size_t length = fread(packet, 1, sizeof(packet), file);
    assert(length > 32 && feof(file) && !ferror(file));
    assert(fclose(file) == 0);

    state s = {0};
    consumer_init(&s);
    WGPUTextureDescriptor descriptor = WGPU_TEXTURE_DESCRIPTOR_INIT;
    descriptor.size = (WGPUExtent3D){width, height, 1};
    descriptor.format = WGPUTextureFormat_RGBA8Unorm;
    descriptor.usage = WGPUTextureUsage_RenderAttachment | WGPUTextureUsage_CopySrc;
    WGPUTexture image = wgpuDeviceCreateTexture(s.device, &descriptor);
    WGPUTexture ordinary = wgpuDeviceCreateTexture(s.device, &descriptor);
    render_fixture fixture = {.device = s.device, .view = wgpuTextureCreateView(image, NULL),
        .pipeline = render_pipeline(s.device), .texture = image,
        .readback = buffer(&s, row_bytes * height, WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead)};
    const float paints[] = {1, 0, 0, 1};
    WGPUBuffer uniform = buffer(&s, sizeof(paints), WGPUBufferUsage_Uniform | WGPUBufferUsage_CopyDst);
    wgpuQueueWriteBuffer(s.queue, uniform, 0, paints, sizeof(paints));
    WGPUBindGroupLayout layout = wgpuRenderPipelineGetBindGroupLayout(fixture.pipeline, 0);
    const WGPUBindGroupEntry binding = {.binding = 0, .buffer = uniform, .size = sizeof(paints)};
    WGPUBindGroupDescriptor group_desc = WGPU_BIND_GROUP_DESCRIPTOR_INIT;
    group_desc.layout = layout;
    group_desc.entryCount = 1;
    group_desc.entries = &binding;
    fixture.group = wgpuDeviceCreateBindGroup(s.device, &group_desc);
    assert(fixture.view && fixture.group);

    WGPUCommandBuffer command = NULL;
    assert(fawnEncodeCommandBatch(packet, length, s.device, &native, resolve, &fixture, &command)
        == FawnBatchSuccess);
    assert(command);
    wgpuQueueSubmit(s.queue, 1, &command);
    uint8_t direct[height][width][4];
    read_buffer(&s, fixture.readback, direct);

    WGPUTextureView original = fixture.view;
    fixture.view = wgpuTextureCreateView(ordinary, NULL);
    assert(fixture.view);
    run_reference(&s, &fixture);
    uint8_t reference[height][width][4];
    read_pixels(&s, ordinary, reference);
    assert(memcmp(reference, direct, sizeof(direct)) == 0);
    const uint8_t blue[] = {0, 0, 255, 255};
    const uint8_t red[] = {255, 0, 0, 255};
    for (size_t y = 0; y < height; ++y) {
        for (size_t x = 0; x < width; ++x) {
            const uint8_t *expected = x >= 1 && x <= 2 && y >= 1 && y <= 2 ? red : blue;
            assert(memcmp(direct[y][x], expected, 4) == 0);
        }
    }
    printf("PASS %s: v2 draw and in-packet texture copy matched ordinary WebGPU and independent 4x4 RGBA8 oracle\n",
        adapter_class_scope());

    FawnBatchProcs guard = native;
    guard.create_encoder = unexpected_encoder;
    render_fixture foreign = fixture;
    foreign.view = NULL;
    WGPUCommandBuffer held = command;
    assert(fawnEncodeCommandBatch(packet, length, s.device, &guard, resolve, &foreign, &held)
        == FawnBatchUnknownResource);
    assert(held == command);
    --packet[4];
    assert(fawnEncodeCommandBatch(packet, length, s.device, &guard, resolve, &fixture, &held)
        == FawnBatchInvalidPacket);
    assert(held == command);
    ++packet[4];
    guard.render = NULL;
    assert(fawnEncodeCommandBatch(packet, length, s.device, &guard, resolve, &fixture, &held)
        == FawnBatchProviderFailed);
    assert(held == command);
    puts("PASS unavailable render resource, v1 render opcode, and missing procs publish no command");

    wgpuCommandBufferRelease(command);
    wgpuBindGroupRelease(fixture.group);
    wgpuBindGroupLayoutRelease(layout);
    wgpuBufferRelease(fixture.readback);
    wgpuBufferRelease(uniform);
    wgpuRenderPipelineRelease(fixture.pipeline);
    wgpuTextureViewRelease(fixture.view);
    wgpuTextureViewRelease(original);
    wgpuTextureRelease(ordinary);
    wgpuTextureRelease(image);
    consumer_finish(&s);
}
