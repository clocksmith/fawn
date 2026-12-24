/* SPDX-License-Identifier: MIT
 * The position of a fragment is at the center of its pixel, also in a shader that
 * runs once per sample. Drivers differ in what they have at the sample instead
 * (position_flags in shader_modules.c), so run this on each of them. */
#include "consumer.h"
#include <math.h>

enum { SAMPLES = 4, TARGET = 4 };

/* One triangle that covers everything, with sloping depth and w. */
#define TRIANGLE "@group(0) @binding(0) var<storage, read_write> seen: array<vec4f, 4>;" \
    "@vertex fn corners(@builtin(vertex_index) i: u32) -> Corner {" \
    "let at = vec2f(vec2u(i & 1u, i >> 1u)) * 4 - 1;" \
    "return Corner(vec4f(at, 0.25 + at.x / 16 + at.y / 8, 1) / (1.5 + at.x / 8 + at.y / 4), 1); }"
#define KEEP "if all(vec2u(at.xy) == vec2u(1)) { seen[sample] = at; } return vec4f(1); }"

static void check(state *s, const char *name, const char *code, uint32_t written)
{
    WGPUShaderSourceWGSL source = WGPU_SHADER_SOURCE_WGSL_INIT;
    source.code = (WGPUStringView){code, WGPU_STRLEN};
    const WGPUShaderModuleDescriptor shader = {.nextInChain = &source.chain};
    WGPUShaderModule module = wgpuDeviceCreateShaderModule(s->device, &shader);
    const WGPUColorTargetState color = {.format = WGPUTextureFormat_RGBA8Unorm, .writeMask = WGPUColorWriteMask_All};
    const WGPUFragmentState fragment = {.module = module, .targetCount = 1, .targets = &color};
    WGPURenderPipelineDescriptor descriptor = WGPU_RENDER_PIPELINE_DESCRIPTOR_INIT;
    descriptor.vertex.module = module;
    descriptor.fragment = &fragment;
    descriptor.multisample.count = SAMPLES;
    WGPURenderPipeline render = wgpuDeviceCreateRenderPipeline(s->device, &descriptor);
    assert(render);
    const size_t bytes = SAMPLES * 4 * sizeof(float);
    WGPUBuffer output = buffer(s, bytes, WGPUBufferUsage_Storage | WGPUBufferUsage_CopySrc);
    WGPUBuffer readback = buffer(s, bytes, WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst);
    const WGPUBindGroupEntry entry = {.binding = 0, .buffer = output, .size = bytes};
    WGPUBindGroupLayout layout = wgpuRenderPipelineGetBindGroupLayout(render, 0);
    const WGPUBindGroupDescriptor bindings = {.layout = layout, .entryCount = 1, .entries = &entry};
    WGPUBindGroup bound = wgpuDeviceCreateBindGroup(s->device, &bindings);
    const WGPUTextureDescriptor image = {.usage = WGPUTextureUsage_RenderAttachment, .dimension = WGPUTextureDimension_2D,
        .size = {TARGET, TARGET, 1}, .format = WGPUTextureFormat_RGBA8Unorm, .mipLevelCount = 1, .sampleCount = SAMPLES};
    WGPUTexture target = wgpuDeviceCreateTexture(s->device, &image);
    WGPUTextureView view = wgpuTextureCreateView(target, NULL);
    const WGPURenderPassColorAttachment attachment = {.view = view, .depthSlice = WGPU_DEPTH_SLICE_UNDEFINED,
        .loadOp = WGPULoadOp_Clear, .storeOp = WGPUStoreOp_Store};
    const WGPURenderPassDescriptor drawing = {.colorAttachmentCount = 1, .colorAttachments = &attachment};
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    WGPURenderPassEncoder pass = wgpuCommandEncoderBeginRenderPass(encoder, &drawing);
    wgpuRenderPassEncoderSetPipeline(pass, render);
    wgpuRenderPassEncoderSetBindGroup(pass, 0, bound, 0, NULL);
    wgpuRenderPassEncoderDraw(pass, 3, 1, 0, 0);
    wgpuRenderPassEncoderEnd(pass);
    wgpuRenderPassEncoderRelease(pass);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, output, 0, readback, 0, bytes);
    submit(s, encoder);
    /* The center of pixel (1, 1) is at (-0.25, 0.25) in clip space. */
    const float want[4] = {1.5f, 1.5f, 0.265625f, 1.53125f};
    const float *seen = map(s, readback, bytes);
    for (uint32_t i = 0; i < written * 4; ++i) {
        if (fabsf(seen[i] - want[i % 4]) < 1e-5f) continue;
        fprintf(stderr, "%s, sample %u: %c is %g, expected %g\n", name, i / 4, "xyzw"[i % 4], (double)seen[i],
            (double)want[i % 4]);
        abort();
    }
    wgpuBufferUnmap(readback);
    wgpuTextureViewRelease(view);
    wgpuTextureRelease(target);
    wgpuBindGroupRelease(bound);
    wgpuBindGroupLayoutRelease(layout);
    wgpuBufferRelease(readback);
    wgpuBufferRelease(output);
    wgpuRenderPipelineRelease(render);
    wgpuShaderModuleRelease(module);
}

int main(void)
{
    state s = {0};
    consumer_init(&s);
#define CORNER(sampling) "struct Corner { @builtin(position) at: vec4f, @location(0) @interpolate(perspective, " sampling ") one: f32 }"
    check(&s, "sample_index", CORNER("center") TRIANGLE
        "@fragment fn colors(@builtin(position) at: vec4f, @builtin(sample_index) sample: u32) -> @location(0) vec4f {"
        KEEP, SAMPLES);
    /* The invocations of one pixel cannot tell their sample here, but all must agree. */
    check(&s, "an input per sample", CORNER("sample") TRIANGLE
        "@fragment fn colors(corner: Corner) -> @location(0) vec4f {"
        "let at = corner.at; let sample = u32(corner.one / 2);" KEEP, 1);
    check(&s, "once per pixel", CORNER("center") TRIANGLE
        "@fragment fn colors(@builtin(position) at: vec4f) -> @location(0) vec4f { let sample = 0u;" KEEP, 1);
    consumer_finish(&s);
    printf("PASS fragment positions at the pixel center, per sample and per pixel %s\n", adapter_class_scope());
    return 0;
}
