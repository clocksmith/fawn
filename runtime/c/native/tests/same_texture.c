/* SPDX-License-Identifier: MIT
 * WebGPU usage scopes are per subresource, so one pass may read some mips and
 * layers of a texture while it renders others: a color and a depth mip chain
 * where each level is made from the level above, one array layer from another,
 * a storage write and a multisample resolve beside a read. Every texel is read
 * back exactly. An overlap in one pass is a validation error at finish. */
#include "consumer.h"

enum { SIZE = 8, LEVELS = 4, LAYERS = 3, ROW = 256, TEXEL = 4, SLOT = ROW * SIZE };

static const char SHADER[] =
    "@group(0) @binding(0) var source: texture_2d<f32>;\n"
    "@group(0) @binding(1) var above: texture_depth_2d;\n"
    "@group(0) @binding(2) var beside: texture_storage_2d<rgba32float, write>;\n"
    "@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {\n"
    "  var p = array(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));\n"
    "  return vec4f(p[i], 0.5, 1.0);\n}\n"
    "@fragment fn average(@builtin(position) at: vec4f) -> @location(0) vec4f {\n"
    "  let t = vec2i(at.xy) * 2;\n"
    "  return (textureLoad(source, t, 0) + textureLoad(source, t + vec2i(1, 0), 0) +\n"
    "    textureLoad(source, t + vec2i(0, 1), 0) + textureLoad(source, t + vec2i(1, 1), 0)) / 4.0;\n}\n"
    "@fragment fn increment(@builtin(position) at: vec4f) -> @location(0) vec4f {\n"
    "  return textureLoad(source, vec2i(at.xy), 0) + 1.0;\n}\n"
    "@fragment fn store(@builtin(position) at: vec4f) -> @location(0) vec4f {\n"
    "  let t = vec2i(at.xy);\n"
    "  if (all(t < vec2i(4))) { textureStore(beside, t, vec4f(f32(t.x), f32(t.y), 5.0, 1.0)); }\n"
    "  return vec4f(9.0);\n}\n"
    "@fragment fn ramp(@builtin(position) at: vec4f) -> @builtin(frag_depth) f32 {\n"
    "  return (floor(at.x) + 8.0 * floor(at.y)) / 64.0;\n}\n"
    "@fragment fn furthest(@builtin(position) at: vec4f) -> @builtin(frag_depth) f32 {\n"
    "  let t = vec2i(at.xy) * 2;\n"
    "  return max(max(textureLoad(above, t, 0), textureLoad(above, t + vec2i(1, 0), 0)),\n"
    "    max(textureLoad(above, t + vec2i(0, 1), 0), textureLoad(above, t + vec2i(1, 1), 0)));\n}\n";

static uint32_t extent_of(uint32_t level) { return (uint32_t)SIZE >> level; }

typedef struct fixture {
    state s;
    WGPUShaderModule module;
    WGPUBuffer readback;
} fixture;

static WGPUTexture texture_of(fixture *f, WGPUTextureFormat format, WGPUTextureUsage usage, uint32_t size,
    uint32_t layers, uint32_t levels, uint32_t samples)
{
    WGPUTextureDescriptor descriptor = WGPU_TEXTURE_DESCRIPTOR_INIT;
    descriptor.format = format;
    descriptor.usage = usage;
    descriptor.size = (WGPUExtent3D){size, size, layers};
    descriptor.mipLevelCount = levels;
    descriptor.sampleCount = samples;
    WGPUTexture texture = wgpuDeviceCreateTexture(f->s.device, &descriptor);
    assert(texture);
    return texture;
}

static WGPUTextureView view_of(WGPUTexture texture, uint32_t level, uint32_t levels, uint32_t layer)
{
    WGPUTextureViewDescriptor descriptor = WGPU_TEXTURE_VIEW_DESCRIPTOR_INIT;
    descriptor.dimension = WGPUTextureViewDimension_2D;
    descriptor.baseMipLevel = level;
    descriptor.mipLevelCount = levels;
    descriptor.baseArrayLayer = layer;
    descriptor.arrayLayerCount = 1;
    WGPUTextureView view = wgpuTextureCreateView(texture, &descriptor);
    assert(view);
    return view;
}

/* color Undefined is a depth-only pipeline writing frag_depth. */
static WGPURenderPipeline pipeline_of(fixture *f, const char *entry, WGPUTextureFormat color, uint32_t samples)
{
    WGPUColorTargetState target = {.format = color, .writeMask = WGPUColorWriteMask_All};
    const bool depth_only = color == WGPUTextureFormat_Undefined;
    WGPUFragmentState fragment = {.module = f->module, .entryPoint = {entry, WGPU_STRLEN},
        .targetCount = depth_only ? 0 : 1, .targets = depth_only ? NULL : &target};
    WGPUDepthStencilState depth = WGPU_DEPTH_STENCIL_STATE_INIT;
    depth.format = WGPUTextureFormat_Depth32Float;
    depth.depthWriteEnabled = WGPUOptionalBool_True;
    depth.depthCompare = WGPUCompareFunction_Always;
    WGPURenderPipelineDescriptor descriptor = WGPU_RENDER_PIPELINE_DESCRIPTOR_INIT;
    descriptor.vertex = (WGPUVertexState){.module = f->module, .entryPoint = {"vs", WGPU_STRLEN}};
    descriptor.fragment = &fragment;
    descriptor.depthStencil = depth_only ? &depth : NULL;
    descriptor.multisample.count = samples;
    WGPURenderPipeline pipeline = wgpuDeviceCreateRenderPipeline(f->s.device, &descriptor);
    assert(pipeline);
    return pipeline;
}

/* Takes the bound view; the group keeps it. */
static WGPUBindGroup group_of(fixture *f, WGPURenderPipeline pipeline, uint32_t binding, WGPUTextureView view)
{
    WGPUBindGroupLayout layout = wgpuRenderPipelineGetBindGroupLayout(pipeline, 0);
    WGPUBindGroupEntry entry = {.binding = binding, .textureView = view};
    WGPUBindGroupDescriptor descriptor = {.layout = layout, .entryCount = 1, .entries = &entry};
    WGPUBindGroup group = wgpuDeviceCreateBindGroup(f->s.device, &descriptor);
    assert(group);
    wgpuBindGroupLayoutRelease(layout);
    wgpuTextureViewRelease(view);
    return group;
}

typedef struct targets {
    WGPUTextureView color, resolve, depth;
} targets;

/* One full-target draw into the given views, which it takes with the group. */
static void draw(WGPUCommandEncoder encoder, WGPURenderPipeline pipeline, WGPUBindGroup group, targets to)
{
    WGPURenderPassColorAttachment color = WGPU_RENDER_PASS_COLOR_ATTACHMENT_INIT;
    color.view = to.color;
    color.resolveTarget = to.resolve;
    color.loadOp = WGPULoadOp_Clear;
    color.storeOp = WGPUStoreOp_Store;
    WGPURenderPassDepthStencilAttachment depth = WGPU_RENDER_PASS_DEPTH_STENCIL_ATTACHMENT_INIT;
    depth.view = to.depth;
    depth.depthLoadOp = WGPULoadOp_Clear;
    depth.depthStoreOp = WGPUStoreOp_Store;
    depth.depthClearValue = 1.0f;
    WGPURenderPassDescriptor descriptor = {.colorAttachmentCount = to.color ? 1 : 0,
        .colorAttachments = to.color ? &color : NULL, .depthStencilAttachment = to.depth ? &depth : NULL};
    WGPURenderPassEncoder pass = wgpuCommandEncoderBeginRenderPass(encoder, &descriptor);
    assert(pass);
    wgpuRenderPassEncoderSetPipeline(pass, pipeline);
    if (group) wgpuRenderPassEncoderSetBindGroup(pass, 0, group, 0, NULL);
    wgpuRenderPassEncoderDraw(pass, 3, 1, 0, 0);
    wgpuRenderPassEncoderEnd(pass);
    wgpuRenderPassEncoderRelease(pass);
    if (group) wgpuBindGroupRelease(group);
    if (to.color) wgpuTextureViewRelease(to.color);
    if (to.resolve) wgpuTextureViewRelease(to.resolve);
    if (to.depth) wgpuTextureViewRelease(to.depth);
}

/* Level 0, layer 0: texel (x, y) holds (x + 8y, x, y, 1). */
static void upload(fixture *f, WGPUTexture texture)
{
    float texels[SIZE * SIZE][TEXEL];
    for (uint32_t y = 0; y < SIZE; ++y) for (uint32_t x = 0; x < SIZE; ++x) {
        const float value[TEXEL] = {(float)(x + SIZE * y), (float)x, (float)y, 1.0f};
        memcpy(texels[y * SIZE + x], value, sizeof(value));
    }
    const WGPUTexelCopyTextureInfo to = {.texture = texture, .aspect = WGPUTextureAspect_All};
    const WGPUTexelCopyBufferLayout layout = {.bytesPerRow = SIZE * sizeof(texels[0]), .rowsPerImage = SIZE};
    const WGPUExtent3D size = {SIZE, SIZE, 1};
    wgpuQueueWriteTexture(f->s.queue, &to, texels, sizeof(texels), &layout, &size);
}

static void read_level(fixture *f, WGPUCommandEncoder encoder, WGPUTexture texture, uint32_t level, uint32_t layer,
    uint32_t slot)
{
    const WGPUTexelCopyTextureInfo from = {.texture = texture, .mipLevel = level, .origin = {0, 0, layer},
        .aspect = WGPUTextureAspect_All};
    const WGPUTexelCopyBufferInfo to = {.buffer = f->readback,
        .layout = {.offset = (uint64_t)slot * SLOT, .bytesPerRow = ROW, .rowsPerImage = SIZE}};
    const WGPUExtent3D size = {wgpuTextureGetWidth(texture) >> level, wgpuTextureGetHeight(texture) >> level, 1};
    wgpuCommandEncoderCopyTextureToBuffer(encoder, &from, &to, &size);
}

static const float *row_of(const void *bytes, uint32_t slot, uint32_t y)
{
    return (const float *)((const unsigned char *)bytes + (size_t)slot * SLOT + (size_t)y * ROW);
}

static const WGPUTextureUsage COLOR_USAGE = WGPUTextureUsage_CopyDst | WGPUTextureUsage_CopySrc |
    WGPUTextureUsage_TextureBinding | WGPUTextureUsage_RenderAttachment;

static void color_chain(fixture *f)
{
    WGPUTexture texture = texture_of(f, WGPUTextureFormat_RGBA32Float, COLOR_USAGE, SIZE, 1, LEVELS, 1);
    upload(f, texture);
    WGPURenderPipeline pipeline = pipeline_of(f, "average", WGPUTextureFormat_RGBA32Float, 1);
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(f->s.device, NULL);
    for (uint32_t level = 1; level < LEVELS; ++level)
        draw(encoder, pipeline, group_of(f, pipeline, 0, view_of(texture, level - 1, 1, 0)),
            (targets){.color = view_of(texture, level, 1, 0)});
    for (uint32_t level = 0; level < LEVELS; ++level) read_level(f, encoder, texture, level, 0, level);
    submit(&f->s, encoder);
    const void *bytes = map(&f->s, f->readback, LEVELS * SLOT);
    /* The mean of a linear ramp over a block is the value at its center. */
    for (uint32_t level = 0; level < LEVELS; ++level) for (uint32_t y = 0; y < extent_of(level); ++y)
        for (uint32_t x = 0; x < extent_of(level); ++x) {
            const float center = (float)((1u << level) - 1u) / 2.0f;
            const float at_x = (float)(x << level) + center, at_y = (float)(y << level) + center;
            const float *texel = row_of(bytes, level, y) + (size_t)x * TEXEL;
            assert(texel[0] == at_x + SIZE * at_y && texel[1] == at_x && texel[2] == at_y && texel[3] == 1.0f);
        }
    wgpuBufferUnmap(f->readback);
    wgpuRenderPipelineRelease(pipeline);
    wgpuTextureRelease(texture);
}

static void depth_chain(fixture *f)
{
    WGPUTexture texture = texture_of(f, WGPUTextureFormat_Depth32Float, WGPUTextureUsage_CopySrc |
        WGPUTextureUsage_TextureBinding | WGPUTextureUsage_RenderAttachment, SIZE, 1, LEVELS, 1);
    WGPURenderPipeline ramp = pipeline_of(f, "ramp", WGPUTextureFormat_Undefined, 1);
    WGPURenderPipeline furthest = pipeline_of(f, "furthest", WGPUTextureFormat_Undefined, 1);
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(f->s.device, NULL);
    draw(encoder, ramp, NULL, (targets){.depth = view_of(texture, 0, 1, 0)});
    for (uint32_t level = 1; level < LEVELS; ++level)
        draw(encoder, furthest, group_of(f, furthest, 1, view_of(texture, level - 1, 1, 0)),
            (targets){.depth = view_of(texture, level, 1, 0)});
    for (uint32_t level = 0; level < LEVELS; ++level) read_level(f, encoder, texture, level, 0, level);
    submit(&f->s, encoder);
    const void *bytes = map(&f->s, f->readback, LEVELS * SLOT);
    for (uint32_t level = 0; level < LEVELS; ++level) for (uint32_t y = 0; y < extent_of(level); ++y)
        for (uint32_t x = 0; x < extent_of(level); ++x) {
            const uint32_t last_x = ((x + 1) << level) - 1, last_y = ((y + 1) << level) - 1;
            assert(row_of(bytes, level, y)[x] == (float)(last_x + SIZE * last_y) / 64.0f);
        }
    wgpuBufferUnmap(f->readback);
    wgpuRenderPipelineRelease(furthest);
    wgpuRenderPipelineRelease(ramp);
    wgpuTextureRelease(texture);
}

static void layers(fixture *f)
{
    WGPUTexture texture = texture_of(f, WGPUTextureFormat_RGBA32Float, COLOR_USAGE, SIZE, LAYERS, 1, 1);
    upload(f, texture);
    WGPURenderPipeline pipeline = pipeline_of(f, "increment", WGPUTextureFormat_RGBA32Float, 1);
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(f->s.device, NULL);
    static const uint32_t order[LAYERS] = {0, 2, 1};
    for (uint32_t i = 1; i < LAYERS; ++i)
        draw(encoder, pipeline, group_of(f, pipeline, 0, view_of(texture, 0, 1, order[i - 1])),
            (targets){.color = view_of(texture, 0, 1, order[i])});
    for (uint32_t i = 0; i < LAYERS; ++i) read_level(f, encoder, texture, 0, order[i], i);
    submit(&f->s, encoder);
    const void *bytes = map(&f->s, f->readback, LAYERS * SLOT);
    for (uint32_t i = 0; i < LAYERS; ++i) for (uint32_t y = 0; y < SIZE; ++y) for (uint32_t x = 0; x < SIZE; ++x)
        assert(row_of(bytes, i, y)[x * TEXEL] == (float)(x + SIZE * y + i));
    wgpuBufferUnmap(f->readback);
    wgpuRenderPipelineRelease(pipeline);
    wgpuTextureRelease(texture);
}

/* The pass renders level 0 while its draw stores into level 1. */
static void storage_beside(fixture *f)
{
    WGPUTexture texture = texture_of(f, WGPUTextureFormat_RGBA32Float, WGPUTextureUsage_CopySrc |
        WGPUTextureUsage_StorageBinding | WGPUTextureUsage_RenderAttachment, SIZE, 1, 2, 1);
    WGPURenderPipeline pipeline = pipeline_of(f, "store", WGPUTextureFormat_RGBA32Float, 1);
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(f->s.device, NULL);
    draw(encoder, pipeline, group_of(f, pipeline, 2, view_of(texture, 1, 1, 0)),
        (targets){.color = view_of(texture, 0, 1, 0)});
    read_level(f, encoder, texture, 0, 0, 0);
    read_level(f, encoder, texture, 1, 0, 1);
    submit(&f->s, encoder);
    const void *bytes = map(&f->s, f->readback, 2 * SLOT);
    for (uint32_t y = 0; y < SIZE; ++y) for (uint32_t x = 0; x < SIZE; ++x)
        assert(row_of(bytes, 0, y)[x * TEXEL] == 9.0f);
    for (uint32_t y = 0; y < SIZE / 2; ++y) for (uint32_t x = 0; x < SIZE / 2; ++x) {
        const float *texel = row_of(bytes, 1, y) + (size_t)x * TEXEL;
        assert(texel[0] == (float)x && texel[1] == (float)y && texel[2] == 5.0f && texel[3] == 1.0f);
    }
    wgpuBufferUnmap(f->readback);
    wgpuRenderPipelineRelease(pipeline);
    wgpuTextureRelease(texture);
}

/* The pass samples level 0 and resolves its multisample target into level 1. */
static void resolve_beside(fixture *f)
{
    const WGPUTextureFormat format = WGPUTextureFormat_RGBA8Unorm;
    WGPUTexture texture = texture_of(f, format, COLOR_USAGE, SIZE, 1, 2, 1);
    unsigned char texels[SIZE * SIZE][4];
    for (uint32_t i = 0; i < SIZE * SIZE; ++i) {
        const unsigned char value[4] = {(unsigned char)(i % SIZE * 32u), (unsigned char)(i / SIZE * 32u), 51, 255};
        memcpy(texels[i], value, sizeof(value));
    }
    const WGPUTexelCopyTextureInfo to = {.texture = texture, .aspect = WGPUTextureAspect_All};
    const WGPUTexelCopyBufferLayout layout = {.bytesPerRow = SIZE * 4, .rowsPerImage = SIZE};
    const WGPUExtent3D size = {SIZE, SIZE, 1};
    wgpuQueueWriteTexture(f->s.queue, &to, texels, sizeof(texels), &layout, &size);
    WGPUTexture samples = texture_of(f, format, WGPUTextureUsage_RenderAttachment, SIZE / 2, 1, 1, 4);
    WGPURenderPipeline pipeline = pipeline_of(f, "average", format, 4);
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(f->s.device, NULL);
    draw(encoder, pipeline, group_of(f, pipeline, 0, view_of(texture, 0, 1, 0)),
        (targets){.color = view_of(samples, 0, 1, 0), .resolve = view_of(texture, 1, 1, 0)});
    read_level(f, encoder, texture, 1, 0, 0);
    submit(&f->s, encoder);
    const unsigned char *bytes = map(&f->s, f->readback, SLOT);
    for (uint32_t y = 0; y < SIZE / 2; ++y) for (uint32_t x = 0; x < SIZE / 2; ++x) {
        const unsigned char *texel = bytes + (size_t)y * ROW + (size_t)x * 4;
        assert(texel[0] == x * 64 + 16 && texel[1] == y * 64 + 16 && texel[2] == 51 && texel[3] == 255);
    }
    wgpuBufferUnmap(f->readback);
    wgpuRenderPipelineRelease(pipeline);
    wgpuTextureRelease(samples);
    wgpuTextureRelease(texture);
}

static void refused(fixture *f, WGPURenderPipeline pipeline, WGPUBindGroup group, targets to)
{
    wgpuDevicePushErrorScope(f->s.device, WGPUErrorFilter_Validation);
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(f->s.device, NULL);
    draw(encoder, pipeline, group, to);
    finish_invalid(encoder);
    wgpuCommandEncoderRelease(encoder);
    expect_validation(&f->s);
}

/* Reading an attached subresource is refused at finish, alone or in a wider view. */
static void overlaps(fixture *f)
{
    WGPUTexture color = texture_of(f, WGPUTextureFormat_RGBA32Float, COLOR_USAGE, SIZE, LAYERS, LEVELS, 1);
    WGPURenderPipeline average = pipeline_of(f, "average", WGPUTextureFormat_RGBA32Float, 1);
    refused(f, average, group_of(f, average, 0, view_of(color, 1, 1, 0)), (targets){.color = view_of(color, 1, 1, 0)});
    refused(f, average, group_of(f, average, 0, view_of(color, 0, 2, 0)), (targets){.color = view_of(color, 1, 1, 0)});
    refused(f, average, group_of(f, average, 0, view_of(color, 0, 1, 2)), (targets){.color = view_of(color, 0, 1, 2)});
    WGPUTexture depth = texture_of(f, WGPUTextureFormat_Depth32Float, WGPUTextureUsage_TextureBinding |
        WGPUTextureUsage_RenderAttachment, SIZE, 1, LEVELS, 1);
    WGPURenderPipeline furthest = pipeline_of(f, "furthest", WGPUTextureFormat_Undefined, 1);
    refused(f, furthest, group_of(f, furthest, 1, view_of(depth, 0, LEVELS, 0)),
        (targets){.depth = view_of(depth, 2, 1, 0)});
    wgpuRenderPipelineRelease(furthest);
    wgpuTextureRelease(depth);
    wgpuRenderPipelineRelease(average);
    wgpuTextureRelease(color);
}

int main(void)
{
    consumer_line_output();
    fixture f = {0};
    consumer_init(&f.s);
    WGPUShaderSourceWGSL source = WGPU_SHADER_SOURCE_WGSL_INIT;
    source.code = (WGPUStringView){SHADER, WGPU_STRLEN};
    const WGPUShaderModuleDescriptor descriptor = {.nextInChain = &source.chain};
    f.module = wgpuDeviceCreateShaderModule(f.s.device, &descriptor);
    assert(f.module);
    f.readback = buffer(&f.s, LEVELS * SLOT, WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead);
    overlaps(&f);
    color_chain(&f);
    depth_chain(&f);
    layers(&f);
    storage_beside(&f);
    resolve_beside(&f);
    overlaps(&f);
    work_done(&f.s);
    wgpuBufferRelease(f.readback);
    wgpuShaderModuleRelease(f.module);
    consumer_finish(&f.s);
    printf("PASS one texture read and rendered in one pass: %d-level color and depth mip chains, %d array layers, a "
        "storage write and a resolve beside a read, every texel exact; overlapping subresources are validation "
        "errors at finish %s\n", LEVELS, LAYERS, adapter_class_scope());
    return 0;
}
