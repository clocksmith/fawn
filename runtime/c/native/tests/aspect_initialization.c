/* SPDX-License-Identifier: MIT
 * The depth and the stencil aspect of a new texture both read as zero, on every
 * path that can read them: buffer copies, texture copies, texture loads and a
 * Load pass. Some mips and layers are written first, so the implementation has
 * to clear exactly the others. Earlier textures fill the memory with a canary. */
#include "consumer.h"

enum { MIPS = 5, LAYERS = 3, WRITTEN_LAYER = 1, SMALL_SIDE = 63, EVEN_SIDE = 64, MAX_SIDE = 64,
    ROW = 256, CANARY_STENCIL = 0xab, RECYCLED = 4 };
static const float CANARY_DEPTH = 0.6875f;

typedef enum read_path { READ_BUFFER_COPY, READ_TEXTURE_COPY, READ_LOAD, READ_PASS, READ_PATHS } read_path;
static const char *const path_names[READ_PATHS] = {"buffer copy", "texture copy", "textureLoad", "Load pass"};

typedef struct format_case {
    WGPUTextureFormat format;
    const char *name;
    bool depth, stencil, depth_copy; /* depth24plus has no depth copy. */
} format_case;
static const format_case formats[] = {
    {WGPUTextureFormat_Stencil8, "stencil8", false, true, false},
    {WGPUTextureFormat_Depth32Float, "depth32float", true, false, true},
    {WGPUTextureFormat_Depth24PlusStencil8, "depth24plus-stencil8", true, true, false},
    {WGPUTextureFormat_Depth32FloatStencil8, "depth32float-stencil8", true, true, true},
};

/* One texture of a run: its shape and the way it is read. */
typedef struct shape {
    const format_case *format;
    read_path path;
    uint32_t side, layers;
    bool stencil;
} shape;

static bool written(uint32_t mip, uint32_t layer)
{
    return layer == WRITTEN_LAYER || mip == 1 || mip == 4;
}
static uint32_t mip_side(uint32_t side, uint32_t mip)
{
    return side >> mip ? side >> mip : 1;
}
/* Usage decides how an implementation stores a texture, so ask for no more than the path needs. */
static WGPUTextureUsage path_usage(const shape *shape)
{
    const bool copies = shape->stencil || shape->format->depth_copy;
    return WGPUTextureUsage_RenderAttachment |
        (shape->path == READ_LOAD || !copies ? WGPUTextureUsage_TextureBinding : WGPUTextureUsage_CopySrc);
}
static WGPUTexture make(state *s, const format_case *format, uint32_t side, uint32_t layers, uint32_t mips,
    WGPUTextureUsage usage)
{
    WGPUTextureDescriptor descriptor = WGPU_TEXTURE_DESCRIPTOR_INIT;
    descriptor.format = format->format;
    descriptor.usage = usage;
    descriptor.size = (WGPUExtent3D){side, side, layers};
    descriptor.mipLevelCount = mips;
    WGPUTexture texture = wgpuDeviceCreateTexture(s->device, &descriptor);
    assert(texture);
    return texture;
}
static WGPUTextureView view(WGPUTexture texture, uint32_t mip, uint32_t layer, WGPUTextureAspect aspect,
    WGPUTextureViewDimension dimension)
{
    WGPUTextureViewDescriptor descriptor = WGPU_TEXTURE_VIEW_DESCRIPTOR_INIT;
    descriptor.dimension = dimension;
    descriptor.baseMipLevel = mip;
    descriptor.mipLevelCount = 1;
    descriptor.baseArrayLayer = layer;
    descriptor.arrayLayerCount = 1;
    descriptor.aspect = aspect;
    WGPUTextureView result = wgpuTextureCreateView(texture, &descriptor);
    assert(result);
    return result;
}
/* WebGPU also accepts a one-layer array view as an attachment. */
static void pass(state *s, const format_case *format, WGPUTexture texture, uint32_t mip, uint32_t layer, WGPULoadOp load)
{
    WGPURenderPassDepthStencilAttachment attachment = WGPU_RENDER_PASS_DEPTH_STENCIL_ATTACHMENT_INIT;
    attachment.view = view(texture, mip, layer, WGPUTextureAspect_All, WGPUTextureViewDimension_2DArray);
    if (format->depth) {
        attachment.depthLoadOp = load;
        attachment.depthStoreOp = WGPUStoreOp_Store;
        attachment.depthClearValue = CANARY_DEPTH;
    }
    if (format->stencil) {
        attachment.stencilLoadOp = load;
        attachment.stencilStoreOp = WGPUStoreOp_Store;
        attachment.stencilClearValue = CANARY_STENCIL;
    }
    WGPURenderPassDescriptor descriptor = {.depthStencilAttachment = &attachment};
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    WGPURenderPassEncoder render = wgpuCommandEncoderBeginRenderPass(encoder, &descriptor);
    wgpuRenderPassEncoderEnd(render);
    wgpuRenderPassEncoderRelease(render);
    submit(s, encoder);
    wgpuTextureViewRelease(attachment.view);
}
/* Freed textures full of the canary make it likely that a new one starts dirty. */
static void dirty_memory(state *s, const shape *shape)
{
    WGPUTexture old[RECYCLED];
    for (unsigned i = 0; i < RECYCLED; ++i) {
        old[i] = make(s, shape->format, shape->side, shape->layers, MIPS, path_usage(shape));
        for (uint32_t mip = 0; mip < MIPS; ++mip)
            for (uint32_t layer = 0; layer < shape->layers; ++layer) pass(s, shape->format, old[i], mip, layer, WGPULoadOp_Clear);
    }
    work_done(s);
    for (unsigned i = 0; i < RECYCLED; ++i) {
        wgpuTextureDestroy(old[i]);
        wgpuTextureRelease(old[i]);
    }
}

static WGPUBuffer copied(state *s, WGPUTexture texture, uint32_t mip, uint32_t layer, uint32_t side, WGPUTextureAspect aspect)
{
    WGPUBuffer readback = buffer(s, (uint64_t)ROW * MAX_SIDE, WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead);
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    const WGPUTexelCopyTextureInfo source = {.texture = texture, .mipLevel = mip, .origin = {0, 0, layer}, .aspect = aspect};
    const WGPUTexelCopyBufferInfo destination = {.buffer = readback, .layout = {.bytesPerRow = ROW, .rowsPerImage = side}};
    const WGPUExtent3D size = {side, side, 1};
    wgpuCommandEncoderCopyTextureToBuffer(encoder, &source, &destination, &size);
    submit(s, encoder);
    return readback;
}
/* Every texel as a float: both aspects through one comparison. */
static WGPUBuffer loaded(state *s, WGPUTexture texture, uint32_t mip, uint32_t layer, bool stencil)
{
    char code[512];
    const int length = snprintf(code, sizeof(code),
        "@group(0) @binding(0) var source: %s;"
        "@group(0) @binding(1) var<storage, read_write> texels: array<f32>;"
        "@compute @workgroup_size(1) fn main() { let size = textureDimensions(source);"
        "for (var y = 0u; y < size.y; y++) { for (var x = 0u; x < size.x; x++) {"
        "texels[y * %uu + x] = f32(textureLoad(source, vec2u(x, y), 0)%s); } } }",
        stencil ? "texture_2d<u32>" : "texture_depth_2d", ROW / 4, stencil ? ".x" : "");
    assert(length > 0 && (size_t)length < sizeof(code));
    WGPUComputePipeline compute = pipeline(s, code);
    WGPUBuffer texels = buffer(s, (uint64_t)ROW * MAX_SIDE, WGPUBufferUsage_Storage | WGPUBufferUsage_CopySrc);
    WGPUBuffer readback = buffer(s, (uint64_t)ROW * MAX_SIDE, WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead);
    WGPUTextureView source = view(texture, mip, layer, stencil ? WGPUTextureAspect_StencilOnly : WGPUTextureAspect_DepthOnly,
        WGPUTextureViewDimension_2D);
    const WGPUBindGroupEntry entries[2] = {{.binding = 0, .textureView = source},
        {.binding = 1, .buffer = texels, .size = (uint64_t)ROW * MAX_SIDE}};
    WGPUBindGroup bound = group(s, compute, entries, 2);
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    WGPUComputePassEncoder work = wgpuCommandEncoderBeginComputePass(encoder, NULL);
    wgpuComputePassEncoderSetPipeline(work, compute);
    wgpuComputePassEncoderSetBindGroup(work, 0, bound, 0, NULL);
    wgpuComputePassEncoderDispatchWorkgroups(work, 1, 1, 1);
    wgpuComputePassEncoderEnd(work);
    wgpuComputePassEncoderRelease(work);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, texels, 0, readback, 0, (uint64_t)ROW * MAX_SIDE);
    submit(s, encoder);
    wgpuBindGroupRelease(bound);
    wgpuTextureViewRelease(source);
    wgpuBufferRelease(texels);
    wgpuComputePipelineRelease(compute);
    return readback;
}

static unsigned compare(state *s, const shape *shape, uint32_t mip, uint32_t layer, WGPUBuffer readback, bool bytes)
{
    const uint32_t side = mip_side(shape->side, mip);
    const float expected = !written(mip, layer) ? 0 : shape->stencil ? (float)CANARY_STENCIL : CANARY_DEPTH;
    const unsigned char *data = map(s, readback, (size_t)ROW * MAX_SIDE);
    unsigned wrong = 0;
    float first = 0;
    for (uint32_t y = 0; y < side; ++y)
        for (uint32_t x = 0; x < side; ++x) {
            float value;
            if (bytes) value = data[y * ROW + x];
            else memcpy(&value, data + y * ROW + x * sizeof(value), sizeof(value));
            if (value != expected && !wrong++) first = value;
        }
    wgpuBufferUnmap(readback);
    wgpuBufferRelease(readback);
    if (wrong) fprintf(stderr, "%s %s, %s, %ux%u, mip %u layer %u of %u: %u of %u texels wrong, first %g, expected %g\n",
        shape->format->name, shape->stencil ? "stencil" : "depth", path_names[shape->path], shape->side, shape->side,
        mip, layer, shape->layers, wrong, side * side, (double)first, (double)expected);
    return wrong != 0;
}

static unsigned run(state *s, const shape *shape)
{
    const format_case *format = shape->format;
    dirty_memory(s, shape);
    WGPUTexture texture = make(s, format, shape->side, shape->layers, MIPS, path_usage(shape));
    for (uint32_t mip = 0; mip < MIPS; ++mip)
        for (uint32_t layer = 0; layer < shape->layers; ++layer)
            if (written(mip, layer)) pass(s, format, texture, mip, layer, WGPULoadOp_Clear);
    unsigned wrong = 0;
    const WGPUTextureAspect aspect = shape->stencil ? WGPUTextureAspect_StencilOnly : WGPUTextureAspect_DepthOnly;
    const bool load = !(path_usage(shape) & WGPUTextureUsage_CopySrc);
    for (uint32_t mip = 0; mip < MIPS; ++mip)
        for (uint32_t layer = 0; layer < shape->layers; ++layer) {
            const uint32_t extent = mip_side(shape->side, mip);
            WGPUTexture source = texture;
            uint32_t source_mip = mip, source_layer = layer;
            if (shape->path == READ_TEXTURE_COPY) {
                source = make(s, format, extent, 1, 1, WGPUTextureUsage_CopyDst | WGPUTextureUsage_CopySrc);
                source_mip = source_layer = 0;
                WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
                const WGPUTexelCopyTextureInfo from = {.texture = texture, .mipLevel = mip, .origin = {0, 0, layer}},
                    to = {.texture = source};
                const WGPUExtent3D size = {extent, extent, 1};
                wgpuCommandEncoderCopyTextureToTexture(encoder, &from, &to, &size);
                submit(s, encoder);
            } else if (shape->path == READ_PASS) {
                pass(s, format, texture, mip, layer, WGPULoadOp_Load);
            }
            WGPUBuffer readback = load ? loaded(s, source, source_mip, source_layer, shape->stencil) :
                copied(s, source, source_mip, source_layer, extent, aspect);
            wrong += compare(s, shape, mip, layer, readback, shape->stencil && !load);
            if (source != texture) wgpuTextureRelease(source);
        }
    wgpuTextureRelease(texture);
    return wrong;
}
/* Both sizes, as an array and as a single layer. */
static unsigned run_shapes(state *s, const format_case *format, read_path path, bool stencil, unsigned *checked)
{
    static const uint32_t sides[] = {SMALL_SIDE, EVEN_SIDE}, layers[] = {1, LAYERS};
    unsigned wrong = 0;
    for (unsigned side = 0; side < 2; ++side)
        for (unsigned layer = 0; layer < 2; ++layer, ++*checked)
            wrong += run(s, &(shape){format, path, sides[side], layers[layer], stencil});
    return wrong;
}

int main(void)
{
    consumer_line_output();
    state s = {0};
    consumer_init(&s);
    const WGPUFeatureName float_stencil = WGPUFeatureName_Depth32FloatStencil8;
    const bool offered = wgpuAdapterHasFeature(s.adapter, float_stencil);
    consumer_finish(&s);
    s = (state){0};
    consumer_init_features(&s, &float_stencil, offered ? 1 : 0);
    unsigned wrong = 0, checked = 0;
    for (size_t i = 0; i < sizeof(formats) / sizeof(*formats); ++i) {
        const format_case *format = &formats[i];
        if (format->format == WGPUTextureFormat_Depth32FloatStencil8 && !offered) continue;
        for (read_path path = 0; path < READ_PATHS; ++path)
            for (unsigned stencil = 0; stencil < 2; ++stencil) {
                if (stencil ? !format->stencil : !format->depth) continue;
                /* No buffer can hold depth24plus; a copy of it needs one more pass to be read. */
                if (path != READ_LOAD && path != READ_PASS && !stencil && !format->depth_copy) continue;
                wrong += run_shapes(&s, format, path, stencil != 0, &checked);
            }
    }
    work_done(&s);
    consumer_finish(&s);
    if (wrong) {
        fprintf(stderr, "FAIL aspect-initialization: %u wrong subresources\n", wrong);
        return EXIT_FAILURE;
    }
    printf("PASS aspect-initialization: %u textures of %u mips, 1 or %u layers%s %s\n", checked, MIPS, LAYERS,
        offered ? "" : ", without depth32float-stencil8", adapter_class_scope());
    return EXIT_SUCCESS;
}
