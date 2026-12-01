/* SPDX-License-Identifier: MIT */
#include "consumer.h"
#include "fawn-command-batch.h"

#include <stdlib.h>

enum {
    view_id = 1, pipeline_id, group_id, texture_id, readback_id,
    depth_view_id, vertex_id, index_id, indirect_id, indexed_indirect_id,
    width = 4, height = 4, row_bytes = 256,
};

typedef struct render_fixture {
    WGPUDevice device;
    WGPUTextureView view;
    WGPURenderPipeline pipeline;
    WGPUBindGroup group;
    WGPUTexture texture;
    WGPUBuffer readback;
    WGPUTextureView depth;
    WGPUBuffer vertices;
    WGPUBuffer indices;
    WGPUBuffer indirect;
    WGPUBuffer indexed_indirect;
} render_fixture;

static void *resolve(void *context, WGPUDevice device, FawnBatchResourceKind kind, uint32_t id)
{
    const render_fixture *fixture = context;
    if (fixture->device != device) return NULL;
    switch (kind) {
    case FawnBatchTextureView:
        if (id == view_id) return fixture->view;
        return id == depth_view_id ? fixture->depth : NULL;
    case FawnBatchRenderPipeline:
        return id == pipeline_id ? fixture->pipeline : NULL;
    case FawnBatchBindGroup:
        return id == group_id ? fixture->group : NULL;
    case FawnBatchTexture:
        return id == texture_id ? fixture->texture : NULL;
    case FawnBatchBuffer:
        if (id == readback_id) return fixture->readback;
        if (id == vertex_id) return fixture->vertices;
        if (id == index_id) return fixture->indices;
        if (id == indirect_id) return fixture->indirect;
        return id == indexed_indirect_id ? fixture->indexed_indirect : NULL;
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
    .set_vertex_buffer = wgpuRenderPassEncoderSetVertexBuffer,
    .set_index_buffer = wgpuRenderPassEncoderSetIndexBuffer,
    .draw_indexed = wgpuRenderPassEncoderDrawIndexed,
    .draw_indirect = wgpuRenderPassEncoderDrawIndirect,
    .draw_indexed_indirect = wgpuRenderPassEncoderDrawIndexedIndirect,
    .set_viewport = wgpuRenderPassEncoderSetViewport,
    .set_blend_constant = wgpuRenderPassEncoderSetBlendConstant,
    .set_stencil_reference = wgpuRenderPassEncoderSetStencilReference,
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

static WGPURenderPipeline render_pipeline(WGPUDevice device, bool extended)
{
    const char source[] =
        "@group(0) @binding(0) var<uniform> paint: vec4f;"
        "@vertex fn vert(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {"
        "  let points = array(vec2f(-1,-1), vec2f(3,-1), vec2f(-1,3));"
        "  return vec4f(points[index], 0, 1);"
        "}"
        "@vertex fn bound(@location(0) point: vec2f) -> @builtin(position) vec4f {"
        "  return vec4f(point, 0.25, 1);"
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
    WGPUVertexAttribute attribute = WGPU_VERTEX_ATTRIBUTE_INIT;
    attribute.format = WGPUVertexFormat_Float32x2;
    WGPUVertexBufferLayout vertices = WGPU_VERTEX_BUFFER_LAYOUT_INIT;
    vertices.arrayStride = 2 * sizeof(float);
    vertices.stepMode = WGPUVertexStepMode_Vertex;
    vertices.attributeCount = 1;
    vertices.attributes = &attribute;
    WGPUBlendState blend = WGPU_BLEND_STATE_INIT;
    blend.color = (WGPUBlendComponent){.operation = WGPUBlendOperation_Add,
        .srcFactor = WGPUBlendFactor_Constant, .dstFactor = WGPUBlendFactor_OneMinusConstant};
    blend.alpha = (WGPUBlendComponent){.operation = WGPUBlendOperation_Add,
        .srcFactor = WGPUBlendFactor_One, .dstFactor = WGPUBlendFactor_Zero};
    WGPUDepthStencilState depth = WGPU_DEPTH_STENCIL_STATE_INIT;
    depth.format = WGPUTextureFormat_Depth24PlusStencil8;
    depth.depthWriteEnabled = WGPUOptionalBool_True;
    depth.depthCompare = WGPUCompareFunction_Less;
    depth.stencilFront.compare = WGPUCompareFunction_Equal;
    depth.stencilBack.compare = WGPUCompareFunction_Equal;
    if (extended) {
        descriptor.vertex.entryPoint = (WGPUStringView){"bound", WGPU_STRLEN};
        descriptor.vertex.bufferCount = 1;
        descriptor.vertex.buffers = &vertices;
        color.blend = &blend;
        descriptor.depthStencil = &depth;
    }
    WGPURenderPipeline pipeline = wgpuDeviceCreateRenderPipeline(device, &descriptor);
    wgpuShaderModuleRelease(shader);
    assert(pipeline);
    return pipeline;
}

static void extended_draws(WGPURenderPassEncoder pass, const render_fixture *fixture)
{
    wgpuRenderPassEncoderSetVertexBuffer(pass, 0, fixture->vertices, 8, 24);
    wgpuRenderPassEncoderSetIndexBuffer(pass, fixture->indices, WGPUIndexFormat_Uint16, 4, WGPU_WHOLE_SIZE);
    const WGPUColor blend = {1, 1, 1, 1};
    wgpuRenderPassEncoderSetBlendConstant(pass, &blend);
    wgpuRenderPassEncoderSetStencilReference(pass, 7);
    wgpuRenderPassEncoderSetViewport(pass, 0, 0, 2, 4, 0, 1);
    wgpuRenderPassEncoderSetScissorRect(pass, 0, 0, 4, 1);
    wgpuRenderPassEncoderDrawIndexed(pass, 3, 1, 0, -1, 0);
    wgpuRenderPassEncoderSetViewport(pass, 2, 0, 2, 4, 0, 1);
    wgpuRenderPassEncoderSetScissorRect(pass, 0, 1, 4, 1);
    wgpuRenderPassEncoderDrawIndirect(pass, fixture->indirect, 4);
    wgpuRenderPassEncoderSetViewport(pass, 0, 0, 4, 4, 0, 1);
    wgpuRenderPassEncoderSetScissorRect(pass, 0, 2, 4, 1);
    wgpuRenderPassEncoderDrawIndexedIndirect(pass, fixture->indexed_indirect, 4);
    wgpuRenderPassEncoderSetScissorRect(pass, 0, 3, 4, 1);
    wgpuRenderPassEncoderSetViewport(pass, 0, 0, 2, 4, 0, 1);
    wgpuRenderPassEncoderSetStencilReference(pass, 9);
    wgpuRenderPassEncoderDrawIndexed(pass, 3, 1, 0, -1, 0);
    wgpuRenderPassEncoderSetViewport(pass, 2, 0, 2, 4, 0.75, 1);
    wgpuRenderPassEncoderSetStencilReference(pass, 7);
    wgpuRenderPassEncoderDrawIndexed(pass, 3, 1, 0, -1, 0);
}

static void run_reference(state *s, const render_fixture *fixture, bool extended)
{
    WGPURenderPassColorAttachment attachment = WGPU_RENDER_PASS_COLOR_ATTACHMENT_INIT;
    attachment.view = fixture->view;
    attachment.loadOp = WGPULoadOp_Clear;
    attachment.storeOp = WGPUStoreOp_Store;
    attachment.clearValue = (WGPUColor){0, 0, 1, 1};
    WGPURenderPassDescriptor descriptor = WGPU_RENDER_PASS_DESCRIPTOR_INIT;
    descriptor.colorAttachmentCount = 1;
    descriptor.colorAttachments = &attachment;
    WGPURenderPassDepthStencilAttachment depth = WGPU_RENDER_PASS_DEPTH_STENCIL_ATTACHMENT_INIT;
    if (extended) {
        depth.view = fixture->depth;
        depth.depthLoadOp = WGPULoadOp_Clear;
        depth.depthStoreOp = WGPUStoreOp_Store;
        depth.depthClearValue = 0.5f;
        depth.stencilLoadOp = WGPULoadOp_Clear;
        depth.stencilStoreOp = WGPUStoreOp_Store;
        depth.stencilClearValue = 7;
        descriptor.depthStencilAttachment = &depth;
    }
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    WGPURenderPassEncoder pass = wgpuCommandEncoderBeginRenderPass(encoder, &descriptor);
    assert(pass);
    wgpuRenderPassEncoderSetPipeline(pass, fixture->pipeline);
    wgpuRenderPassEncoderSetBindGroup(pass, 0, fixture->group, 0, NULL);
    if (extended) extended_draws(pass, fixture);
    else {
        wgpuRenderPassEncoderSetScissorRect(pass, 1, 1, 2, 2);
        wgpuRenderPassEncoderDraw(pass, 3, 1, 0, 0);
    }
    wgpuRenderPassEncoderEnd(pass);
    wgpuRenderPassEncoderRelease(pass);
    if (!extended) {
        attachment.loadOp = WGPULoadOp_Load;
        pass = wgpuCommandEncoderBeginRenderPass(encoder, &descriptor);
        assert(pass);
        wgpuRenderPassEncoderEnd(pass);
        wgpuRenderPassEncoderRelease(pass);
    }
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

static WGPUTexture create_extended_resources(state *s, render_fixture *fixture)
{
    const float points[] = {89, 79, -1, -1, 3, -1, -1, 3};
    const uint16_t indices[] = {65000, 65000, 1, 2, 3, 65000};
    const uint32_t draw_args[] = {99, 3, 1, 0, 0};
    const uint32_t indexed_args[] = {99, 3, 1, 0, UINT32_MAX, 0};
    fixture->vertices = buffer(s, sizeof(points), WGPUBufferUsage_Vertex | WGPUBufferUsage_CopyDst);
    fixture->indices = buffer(s, sizeof(indices), WGPUBufferUsage_Index | WGPUBufferUsage_CopyDst);
    fixture->indirect = buffer(s, sizeof(draw_args), WGPUBufferUsage_Indirect | WGPUBufferUsage_CopyDst);
    fixture->indexed_indirect = buffer(s, sizeof(indexed_args), WGPUBufferUsage_Indirect | WGPUBufferUsage_CopyDst);
    wgpuQueueWriteBuffer(s->queue, fixture->vertices, 0, points, sizeof(points));
    wgpuQueueWriteBuffer(s->queue, fixture->indices, 0, indices, sizeof(indices));
    wgpuQueueWriteBuffer(s->queue, fixture->indirect, 0, draw_args, sizeof(draw_args));
    wgpuQueueWriteBuffer(s->queue, fixture->indexed_indirect, 0, indexed_args, sizeof(indexed_args));
    WGPUTextureDescriptor descriptor = WGPU_TEXTURE_DESCRIPTOR_INIT;
    descriptor.size = (WGPUExtent3D){width, height, 1};
    descriptor.format = WGPUTextureFormat_Depth24PlusStencil8;
    descriptor.usage = WGPUTextureUsage_RenderAttachment;
    WGPUTexture depth = wgpuDeviceCreateTexture(s->device, &descriptor);
    fixture->depth = wgpuTextureCreateView(depth, NULL);
    assert(fixture->depth);
    return depth;
}

int main(int argc, char **argv)
{
    assert(argc == 2 || (argc == 3 && strcmp(argv[2], "--extended") == 0));
    const bool extended = argc == 3;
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
        .pipeline = render_pipeline(s.device, extended), .texture = image,
        .readback = buffer(&s, row_bytes * height, WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead)};
    const WGPUTexture depth = extended ? create_extended_resources(&s, &fixture) : NULL;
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
    run_reference(&s, &fixture, extended);
    uint8_t reference[height][width][4];
    read_pixels(&s, ordinary, reference);
    assert(memcmp(reference, direct, sizeof(direct)) == 0);
    const uint8_t blue[] = {0, 0, 255, 255};
    const uint8_t red[] = {255, 0, 0, 255};
    for (size_t y = 0; y < height; ++y) {
        for (size_t x = 0; x < width; ++x) {
            const bool painted = extended
                ? (y == 0 && x < 2) || (y == 1 && x >= 2) || y == 2
                : x >= 1 && x <= 2 && y >= 1 && y <= 2;
            assert(memcmp(direct[y][x], painted ? red : blue, 4) == 0);
        }
    }
    assert(s.errors == 0);
    printf("PASS %s: %s and in-packet readback matched ordinary WebGPU and the independent 4x4 RGBA8 oracle\n",
        adapter_class_scope(), extended ? "indexed/indirect render state and depth/stencil" : "v2 draw");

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
    if (extended) {
        foreign = fixture;
        foreign.depth = NULL;
        guard.render = &render;
        assert(fawnEncodeCommandBatch(packet, length, s.device, &guard, resolve, &foreign, &held)
            == FawnBatchUnknownResource);
        assert(held == command);
        FawnBatchRenderProcs partial = render;
        partial.draw_indexed_indirect = NULL;
        guard.render = &partial;
        assert(fawnEncodeCommandBatch(packet, length, s.device, &guard, resolve, &fixture, &held)
            == FawnBatchProviderFailed);
        assert(held == command);
        puts("PASS depth attachment and indexed indirect requirements reject before encoding");
    }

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
    if (extended) {
        wgpuTextureViewRelease(fixture.depth);
        wgpuTextureRelease(depth);
        wgpuBufferRelease(fixture.indexed_indirect);
        wgpuBufferRelease(fixture.indirect);
        wgpuBufferRelease(fixture.indices);
        wgpuBufferRelease(fixture.vertices);
    }
    consumer_finish(&s);
}
