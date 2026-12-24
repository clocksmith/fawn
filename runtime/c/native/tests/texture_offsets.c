/* SPDX-License-Identifier: MIT
 * Copyright (c) 2026 Doe contributors
 * Constant texel offsets in every sampling and gathering builtin that takes one,
 * on each texture dimension that allows them: 2d, 2d_array, 3d, depth_2d and
 * depth_2d_array, in compute and fragment shaders. Each texel holds its own
 * coordinates, so a result names the texel that was read. Every call reads its
 * coordinates from its own structure, as the conformance suite's shaders do. */
#include "consumer.h"

enum { EDGE = 8, LAYERS = 4, LAYER = 1, X = 3, Y = 4, OFFSETS = 5, MAX_CASES = 128, TEXT = 65536,
    RESULT_BYTES = 16, DEPTH_STEP = 128, DEPTH_MAX = 65535 };
typedef enum shape { FLAT, ARRAY, VOLUME, DEPTH, DEPTH_ARRAY, SHAPES } shape;
typedef enum answer { TEXEL, GATHER_X, GATHER_Y, DEPTH_TEXEL, DEPTH_GATHER, COMPARE, COMPARE_GATHER } answer;
static const char *const shape_types[SHAPES] = {"texture_2d<f32>", "texture_2d_array<f32>", "texture_3d<f32>",
    "texture_depth_2d", "texture_depth_2d_array"};
/* In a call, C is the texture with sampler and coordinates, L the array layer, D the gradients and O the offset. */
typedef struct builtin { const char *before, *after; answer answer; uint32_t shapes; bool fragment; } builtin;
enum { COLOR = 1u << FLAT | 1u << ARRAY | 1u << VOLUME, COLOR_2D = 1u << FLAT | 1u << ARRAY,
    DEPTHS = 1u << DEPTH | 1u << DEPTH_ARRAY };
static const builtin builtins[] = {
    {"textureSampleLevel(", ", 0.0, ", TEXEL, COLOR, false},
    {"textureSampleGrad(", ", gradient, gradient, ", TEXEL, COLOR, false},
    {"textureGather(0, ", ", ", GATHER_X, COLOR_2D, false},
    {"textureGather(1, ", ", ", GATHER_Y, COLOR_2D, false},
    {"textureGather(", ", ", DEPTH_GATHER, DEPTHS, false},
    {"textureSampleLevel(", ", 0, ", DEPTH_TEXEL, DEPTHS, false},
    {"textureSampleCompareLevel(", ", args.reference, ", COMPARE, DEPTHS, false},
    {"textureGatherCompare(", ", args.reference, ", COMPARE_GATHER, DEPTHS, false},
    {"textureSample(", ", ", TEXEL, COLOR, true},
    {"textureSampleBias(", ", 0.0, ", TEXEL, COLOR, true},
    {"textureSample(", ", ", DEPTH_TEXEL, DEPTHS, true},
    {"textureSampleCompare(", ", args.reference, ", COMPARE, DEPTHS, true},
};
static const int offsets[OFFSETS][3] = {{0,0,0},{-8,7,-1},{7,-8,2},{-1,2,1},{3,-2,-8}};
typedef struct test_case { const builtin *builtin; shape shape; const int *offset; } test_case;
typedef struct arguments { float coordinates[4], reference, unused[3]; } arguments;
typedef struct fixture {
    WGPUTextureView views[SHAPES];
    WGPUSampler plain, compare;
    WGPUBindGroupLayout layout;
    WGPUPipelineLayout pipeline_layout;
} fixture;

static int clamped(int value, int count) { return value < 0 ? 0 : value >= count ? count - 1 : value; }
static uint32_t depth_bits(int x, int y, int layer) { return (uint32_t)(x + EDGE * (y + EDGE * layer) + 1) * DEPTH_STEP; }
static bool gathers(answer answer)
{
    return answer == GATHER_X || answer == GATHER_Y || answer == DEPTH_GATHER || answer == COMPARE_GATHER;
}

static WGPUTextureView textured(state *s, shape shape)
{
    const bool depth = shape == DEPTH || shape == DEPTH_ARRAY;
    const uint32_t layers = shape == FLAT || shape == DEPTH ? 1 : LAYERS;
    WGPUTextureDescriptor descriptor = WGPU_TEXTURE_DESCRIPTOR_INIT;
    descriptor.format = depth ? WGPUTextureFormat_Depth16Unorm : WGPUTextureFormat_RGBA8Unorm;
    descriptor.dimension = shape == VOLUME ? WGPUTextureDimension_3D : WGPUTextureDimension_2D;
    descriptor.size = (WGPUExtent3D){EDGE, EDGE, layers};
    descriptor.usage = WGPUTextureUsage_TextureBinding | WGPUTextureUsage_CopyDst;
    WGPUTexture texture = wgpuDeviceCreateTexture(s->device, &descriptor);
    assert(texture);
    for (uint32_t layer = 0; layer < layers; ++layer) {
        uint8_t color[EDGE][EDGE][4];
        uint16_t depths[EDGE][EDGE];
        for (int y = 0; y < EDGE; ++y) for (int x = 0; x < EDGE; ++x) {
            const uint8_t texel[4] = {(uint8_t)x, (uint8_t)y, (uint8_t)layer, 255};
            memcpy(color[y][x], texel, sizeof(texel));
            depths[y][x] = (uint16_t)depth_bits(x, y, (int)layer);
        }
        const WGPUTexelCopyTextureInfo target = {.texture=texture,.origin={0,0,layer},.aspect=WGPUTextureAspect_All};
        const WGPUTexelCopyBufferLayout source = {.bytesPerRow=EDGE * (depth ? 2 : 4),.rowsPerImage=EDGE};
        const WGPUExtent3D size = {EDGE, EDGE, 1};
        wgpuQueueWriteTexture(s->queue, &target, depth ? (const void *)depths : color,
            depth ? sizeof(depths) : sizeof(color), &source, &size);
    }
    WGPUTextureViewDescriptor view = WGPU_TEXTURE_VIEW_DESCRIPTOR_INIT;
    view.dimension = shape == VOLUME ? WGPUTextureViewDimension_3D :
        shape == ARRAY || shape == DEPTH_ARRAY ? WGPUTextureViewDimension_2DArray : WGPUTextureViewDimension_2D;
    WGPUTextureView result = wgpuTextureCreateView(texture, &view);
    assert(result);
    wgpuTextureRelease(texture);
    return result;
}

static void prepare(state *s, fixture *f)
{
    enum { PLAIN = SHAPES, COMPARISON, ARGUMENTS, OUTPUT, ENTRIES };
    WGPUBindGroupLayoutEntry entries[ENTRIES] = {0};
    for (uint32_t i = 0; i < ENTRIES; ++i) {
        entries[i].binding = i;
        entries[i].visibility = WGPUShaderStage_Compute | WGPUShaderStage_Fragment;
    }
    for (uint32_t i = 0; i < SHAPES; ++i) {
        f->views[i] = textured(s, (shape)i);
        entries[i].texture.sampleType = i >= DEPTH ? WGPUTextureSampleType_Depth : WGPUTextureSampleType_Float;
        entries[i].texture.viewDimension = i == VOLUME ? WGPUTextureViewDimension_3D :
            i == ARRAY || i == DEPTH_ARRAY ? WGPUTextureViewDimension_2DArray : WGPUTextureViewDimension_2D;
    }
    entries[PLAIN].sampler.type = WGPUSamplerBindingType_NonFiltering;
    entries[COMPARISON].sampler.type = WGPUSamplerBindingType_Comparison;
    entries[ARGUMENTS].buffer.type = WGPUBufferBindingType_Uniform;
    entries[OUTPUT].buffer.type = WGPUBufferBindingType_Storage;
    const WGPUBindGroupLayoutDescriptor layout = {.entryCount=ENTRIES,.entries=entries};
    f->layout = wgpuDeviceCreateBindGroupLayout(s->device, &layout);
    const WGPUPipelineLayoutDescriptor pipeline_layout = {.bindGroupLayoutCount=1,.bindGroupLayouts=&f->layout};
    f->pipeline_layout = wgpuDeviceCreatePipelineLayout(s->device, &pipeline_layout);
    WGPUSamplerDescriptor sampler = WGPU_SAMPLER_DESCRIPTOR_INIT; /* Nearest texel, clamped to the edge. */
    f->plain = wgpuDeviceCreateSampler(s->device, &sampler);
    sampler.compare = WGPUCompareFunction_Less;
    f->compare = wgpuDeviceCreateSampler(s->device, &sampler);
    assert(f->layout && f->pipeline_layout && f->plain && f->compare);
}

static size_t list_cases(uint32_t shapes, bool fragment, test_case *cases)
{
    size_t count = 0;
    for (size_t i = 0; i < sizeof(builtins) / sizeof(*builtins); ++i)
        for (uint32_t shape_index = 0; shape_index < SHAPES; ++shape_index)
            for (size_t offset = 0; offset < OFFSETS; ++offset) {
                if (builtins[i].fragment != fragment || (builtins[i].shapes & shapes & 1u << shape_index) == 0) continue;
                assert(count < MAX_CASES);
                cases[count++] = (test_case){&builtins[i], (shape)shape_index, offsets[offset]};
            }
    return count;
}

static void write_shader(char *text, const test_case *cases, size_t count, bool fragment)
{
    char *at = text, *const end = text + TEXT;
#define ADD(...) do { at += snprintf(at, (size_t)(end - at), __VA_ARGS__); assert(at < end); } while (0)
    /* Pixels of one quad run different calls. Every texture has a single level, so no result depends on derivatives. */
    if (fragment) ADD("diagnostic(off, derivative_uniformity);\n");
    for (uint32_t i = 0; i < SHAPES; ++i) ADD("@group(0) @binding(%u) var t%u: %s;\n", i, i, shape_types[i]);
    ADD("@group(0) @binding(%u) var plain: sampler;\n@group(0) @binding(%u) var compared: sampler_comparison;\n",
        SHAPES, SHAPES + 1);
    for (size_t i = 0; i < count; ++i)
        ADD("struct Arguments%zu { coordinates: vec3f, @align(16) reference: f32 }\n", i);
    ADD("struct All {\n");
    for (size_t i = 0; i < count; ++i) ADD("  a%zu: Arguments%zu,\n", i, i);
    ADD("}\n@group(0) @binding(%u) var<uniform> all: All;\n@group(0) @binding(%u) var<storage, read_write> results: "
        "array<vec4f>;\nfn answer(index: u32) -> vec4f { switch (index) {\n", SHAPES + 2, SHAPES + 3);
    for (size_t i = 0; i < count; ++i) {
        const test_case *c = &cases[i];
        const bool volume = c->shape == VOLUME, layered = c->shape == ARRAY || c->shape == DEPTH_ARRAY;
        const bool compares = c->builtin->answer == COMPARE || c->builtin->answer == COMPARE_GATHER;
        ADD("case %zu: { let args = all.a%zu; let gradient = vec%uf(); return %s%st%u, %s, args.coordinates.%s%s%s",
            i, i, volume ? 3u : 2u, c->builtin->answer == TEXEL || gathers(c->builtin->answer) ? "" : "vec4f(",
            c->builtin->before, (unsigned)c->shape, compares ? "compared" : "plain", volume ? "xyz" : "xy",
            layered ? ", 1" : "", c->builtin->after);
        if (volume) ADD("vec3i(%d, %d, %d))", c->offset[0], c->offset[1], c->offset[2]);
        else ADD("vec2i(%d, %d))", c->offset[0], c->offset[1]);
        ADD("%s; }\n", c->builtin->answer == TEXEL || gathers(c->builtin->answer) ? "" : ")");
    }
    ADD("default: { return vec4f(-1.0); } } }\n");
    if (fragment) ADD("@vertex fn vertex(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {"
        "return vec4f(array(vec2f(-1, 3), vec2f(3, -1), vec2f(-1, -1))[i], 0, 1); }\n"
        "@fragment fn main(@builtin(position) at: vec4f) -> @location(0) vec4f {"
        "results[u32(at.x)] = answer(u32(at.x)); return vec4f(); }\n");
    else ADD("@compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id: vec3u) {"
        "results[id.x] = answer(id.x); }\n");
#undef ADD
}

/* Half a depth step above or below the texel's value, so that the comparison tells it from its neighbors. */
static float reference_of(const test_case *c, size_t index)
{
    const int layer = c->shape == DEPTH_ARRAY ? LAYER : 0;
    const uint32_t bits = depth_bits(clamped(X + c->offset[0], EDGE), clamped(Y + c->offset[1], EDGE), layer);
    return ((float)bits + (index % 2 ? 0.5f : -0.5f) * DEPTH_STEP) / DEPTH_MAX;
}

static void expect(const test_case *c, size_t index, float reference, const float *found)
{
    static const int corners[4][2] = {{0,1},{1,1},{1,0},{0,0}}; /* The order of gathered texels. */
    const answer answer = c->builtin->answer;
    const int layer = c->shape == VOLUME ? clamped(LAYER + c->offset[2], LAYERS) :
        c->shape == ARRAY || c->shape == DEPTH_ARRAY ? LAYER : 0;
    for (int i = 0; i < 4; ++i) {
        const int x = clamped(X + c->offset[0] + (gathers(answer) ? corners[i][0] : 0), EDGE);
        const int y = clamped(Y + c->offset[1] + (gathers(answer) ? corners[i][1] : 0), EDGE);
        const float depth = (float)depth_bits(x, y, layer) / DEPTH_MAX;
        const float texel[4] = {(float)x / 255, (float)y / 255, (float)layer / 255, 1};
        const float value = answer == TEXEL ? texel[i] : answer == GATHER_X ? texel[0] : answer == GATHER_Y ? texel[1] :
            answer == DEPTH_TEXEL || answer == DEPTH_GATHER ? depth : reference < depth ? 1.0f : 0.0f;
        const float difference = found[i] - value;
        if (difference > -0.0005f && difference < 0.0005f) continue;
        fprintf(stderr, "%s%s... case %zu, offset %d %d %d, component %d: expected %f, found %f %f %f %f\n", c->builtin->before,
            shape_types[c->shape], index, c->offset[0], c->offset[1], c->offset[2], i, (double)value,
            (double)found[0], (double)found[1], (double)found[2], (double)found[3]);
        abort();
    }
}

static WGPUShaderModule module(state *s, const char *code)
{
    WGPUShaderSourceWGSL source = WGPU_SHADER_SOURCE_WGSL_INIT;
    source.code = (WGPUStringView){code, WGPU_STRLEN};
    const WGPUShaderModuleDescriptor descriptor = {.nextInChain = &source.chain};
    WGPUShaderModule result = wgpuDeviceCreateShaderModule(s->device, &descriptor);
    assert(result);
    return result;
}

static void draw(state *s, const fixture *f, WGPUShaderModule shader, WGPUBindGroup bound, size_t count,
    WGPUCommandEncoder encoder)
{
    WGPUTextureDescriptor descriptor = WGPU_TEXTURE_DESCRIPTOR_INIT;
    descriptor.format = WGPUTextureFormat_RGBA8Unorm;
    descriptor.size = (WGPUExtent3D){(uint32_t)count, 1, 1};
    descriptor.usage = WGPUTextureUsage_RenderAttachment;
    WGPUTexture target = wgpuDeviceCreateTexture(s->device, &descriptor);
    WGPUTextureView view = wgpuTextureCreateView(target, NULL);
    WGPUColorTargetState color = WGPU_COLOR_TARGET_STATE_INIT;
    color.format = descriptor.format;
    WGPUFragmentState fragment = WGPU_FRAGMENT_STATE_INIT;
    fragment.module = shader;
    fragment.targetCount = 1;
    fragment.targets = &color;
    WGPURenderPipelineDescriptor render = WGPU_RENDER_PIPELINE_DESCRIPTOR_INIT;
    render.layout = f->pipeline_layout;
    render.vertex.module = shader;
    render.fragment = &fragment;
    WGPURenderPipeline pipeline = wgpuDeviceCreateRenderPipeline(s->device, &render);
    assert(pipeline);
    WGPURenderPassColorAttachment attachment = WGPU_RENDER_PASS_COLOR_ATTACHMENT_INIT;
    attachment.view = view;
    attachment.loadOp = WGPULoadOp_Clear;
    attachment.storeOp = WGPUStoreOp_Store;
    const WGPURenderPassDescriptor pass_descriptor = {.colorAttachmentCount=1,.colorAttachments=&attachment};
    WGPURenderPassEncoder pass = wgpuCommandEncoderBeginRenderPass(encoder, &pass_descriptor);
    wgpuRenderPassEncoderSetPipeline(pass, pipeline);
    wgpuRenderPassEncoderSetBindGroup(pass, 0, bound, 0, NULL);
    wgpuRenderPassEncoderDraw(pass, 3, 1, 0, 0);
    wgpuRenderPassEncoderEnd(pass);
    wgpuRenderPassEncoderRelease(pass);
    wgpuRenderPipelineRelease(pipeline);
    wgpuTextureViewRelease(view);
    wgpuTextureRelease(target);
}

static void compute(state *s, const fixture *f, WGPUShaderModule shader, WGPUBindGroup bound, size_t count,
    WGPUCommandEncoder encoder)
{
    WGPUComputePipelineDescriptor descriptor = WGPU_COMPUTE_PIPELINE_DESCRIPTOR_INIT;
    descriptor.layout = f->pipeline_layout;
    descriptor.compute.module = shader;
    WGPUComputePipeline pipeline = wgpuDeviceCreateComputePipeline(s->device, &descriptor);
    assert(pipeline);
    WGPUComputePassEncoder pass = wgpuCommandEncoderBeginComputePass(encoder, NULL);
    wgpuComputePassEncoderSetPipeline(pass, pipeline);
    wgpuComputePassEncoderSetBindGroup(pass, 0, bound, 0, NULL);
    wgpuComputePassEncoderDispatchWorkgroups(pass, (uint32_t)count, 1, 1);
    wgpuComputePassEncoderEnd(pass);
    wgpuComputePassEncoderRelease(pass);
    wgpuComputePipelineRelease(pipeline);
}

static size_t run(state *s, const fixture *f, uint32_t shapes, bool fragment)
{
    static char text[TEXT];
    test_case cases[MAX_CASES];
    arguments values[MAX_CASES] = {0};
    const size_t count = list_cases(shapes, fragment, cases), bytes = count * RESULT_BYTES;
    write_shader(text, cases, count, fragment);
    for (size_t i = 0; i < count; ++i) {
        /* A gather reads the four texels around a corner; a sample reads the texel around its center. */
        const float inside = gathers(cases[i].builtin->answer) ? 1.0f : 0.5f;
        values[i] = (arguments){.coordinates={((float)X + inside) / EDGE, ((float)Y + inside) / EDGE,
            ((float)LAYER + 0.5f) / LAYERS},.reference=reference_of(&cases[i], i)};
    }
    WGPUBuffer uniform = buffer(s, sizeof(values), WGPUBufferUsage_Uniform | WGPUBufferUsage_CopyDst);
    WGPUBuffer output = buffer(s, bytes, WGPUBufferUsage_Storage | WGPUBufferUsage_CopySrc);
    WGPUBuffer readback = buffer(s, bytes, WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst);
    wgpuQueueWriteBuffer(s->queue, uniform, 0, values, sizeof(values));
    WGPUBindGroupEntry entries[SHAPES + 4] = {0};
    for (uint32_t i = 0; i < SHAPES; ++i) entries[i] = (WGPUBindGroupEntry){.binding=i,.textureView=f->views[i]};
    entries[SHAPES] = (WGPUBindGroupEntry){.binding=SHAPES,.sampler=f->plain};
    entries[SHAPES + 1] = (WGPUBindGroupEntry){.binding=SHAPES + 1,.sampler=f->compare};
    entries[SHAPES + 2] = (WGPUBindGroupEntry){.binding=SHAPES + 2,.buffer=uniform,.size=sizeof(values)};
    entries[SHAPES + 3] = (WGPUBindGroupEntry){.binding=SHAPES + 3,.buffer=output,.size=bytes};
    const WGPUBindGroupDescriptor descriptor = {.layout=f->layout,.entryCount=SHAPES + 4,.entries=entries};
    WGPUBindGroup bound = wgpuDeviceCreateBindGroup(s->device, &descriptor);
    assert(bound);
    WGPUShaderModule shader = module(s, text);
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    (fragment ? draw : compute)(s, f, shader, bound, count, encoder);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, output, 0, readback, 0, bytes);
    submit(s, encoder);
    const float *found = map(s, readback, bytes);
    for (size_t i = 0; i < count; ++i) expect(&cases[i], i, values[i].reference, found + 4 * i);
    wgpuShaderModuleRelease(shader);
    wgpuBindGroupRelease(bound);
    wgpuBufferRelease(uniform);
    wgpuBufferRelease(output);
    wgpuBufferRelease(readback);
    return count;
}

int main(void)
{
    state s = {0};
    fixture f = {0};
    consumer_init(&s);
    prepare(&s, &f);
    /* Two shaders each: software Vulkan returns zeros from about the 79th case of one switch on. */
    const size_t computed = run(&s, &f, COLOR, false) + run(&s, &f, DEPTHS, false);
    const size_t drawn = run(&s, &f, COLOR, true) + run(&s, &f, DEPTHS, true);
    for (size_t i = 0; i < SHAPES; ++i) wgpuTextureViewRelease(f.views[i]);
    wgpuSamplerRelease(f.plain);
    wgpuSamplerRelease(f.compare);
    wgpuPipelineLayoutRelease(f.pipeline_layout);
    wgpuBindGroupLayoutRelease(f.layout);
    printf("PASS texel offsets: %zu compute and %zu fragment calls of 8 sampling and gathering builtins over 2d, 2d-array, "
        "3d, depth-2d and depth-2d-array textures %s\n", computed, drawn, adapter_class_scope());
    consumer_finish(&s);
    return 0;
}
