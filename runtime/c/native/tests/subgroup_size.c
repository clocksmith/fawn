/* SPDX-License-Identifier: MIT
 * subgroup_size is the size of the subgroup that runs, in compute and fragment
 * stages, and lies in the range that the adapter tells. A driver may choose
 * another size for each shader, as Mesa's Intel driver does, so this says most
 * with DOE_C_TEST_ADAPTER=physical on such a GPU. */
#include "consumer.h"

/* most[s] is the largest number of members seen in a subgroup that says size s. */
#define MOST "enable subgroups; @group(0) @binding(0) var<storage, read_write> most: array<atomic<u32>, 129>;"
enum { LARGEST = 128, WORDS = LARGEST + 1, BYTES = WORDS * 4, TARGET = 64 };

typedef struct range { uint32_t least, most; } range;

static range adapter_range(WGPUDevice device)
{
    WGPUAdapterInfo info = WGPU_ADAPTER_INFO_INIT;
    assert(wgpuDeviceGetAdapterInfo(device, &info) == WGPUStatus_Success);
    const range result = {info.subgroupMinSize, info.subgroupMaxSize};
    wgpuAdapterInfoFreeMembers(info);
    assert(result.least >= 4 && result.least <= result.most && result.most <= LARGEST);
    return result;
}

static void check(state *s, WGPUCommandEncoder encoder, WGPUBuffer output, range told, const char *stage)
{
    WGPUBuffer readback = buffer(s, BYTES, WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, output, 0, readback, 0, BYTES);
    submit(s, encoder);
    const uint32_t *most = map(s, readback, BYTES);
    bool full = false;
    for (uint32_t size = 0; size < WORDS; ++size) {
        if (!most[size]) continue;
        printf("%s: size %u with up to %u members\n", stage, size, most[size]);
        assert(size >= told.least && size <= told.most && most[size] <= size);
        full |= most[size] == size;
    }
    assert(full); /* The work fills whole subgroups. */
    wgpuBufferUnmap(readback);
    wgpuBufferRelease(readback);
}

static void compute_stage(state *s, range told)
{
    WGPUComputePipeline compute = pipeline(s, MOST
        "@compute @workgroup_size(128) fn main(@builtin(subgroup_size) size: u32) {"
        "atomicMax(&most[size], subgroupAdd(1u)); }");
    WGPUBuffer output = buffer(s, BYTES, WGPUBufferUsage_Storage | WGPUBufferUsage_CopySrc);
    const WGPUBindGroupEntry entry = {.binding = 0, .buffer = output, .size = BYTES};
    WGPUBindGroup bound = group(s, compute, &entry, 1);
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    dispatch(encoder, compute, bound);
    check(s, encoder, output, told, "compute");
    wgpuBindGroupRelease(bound);
    wgpuBufferRelease(output);
    wgpuComputePipelineRelease(compute);
}

static void fragment_stage(state *s, range told)
{
    WGPUShaderSourceWGSL source = WGPU_SHADER_SOURCE_WGSL_INIT;
    source.code = (WGPUStringView){MOST
        "@vertex fn corners(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {"
        "return vec4f(vec2f(vec2u(i & 1u, i >> 1u)) * 4 - 1, 0, 1); }"
        "@fragment fn colors(@builtin(subgroup_size) size: u32) -> @location(0) vec4f {"
        "atomicMax(&most[size], subgroupAdd(1u)); return vec4f(1); }", WGPU_STRLEN};
    const WGPUShaderModuleDescriptor code = {.nextInChain = &source.chain};
    WGPUShaderModule module = wgpuDeviceCreateShaderModule(s->device, &code);
    const WGPUColorTargetState color = {.format = WGPUTextureFormat_RGBA8Unorm, .writeMask = WGPUColorWriteMask_All};
    const WGPUFragmentState fragment = {.module = module, .targetCount = 1, .targets = &color};
    WGPURenderPipelineDescriptor descriptor = WGPU_RENDER_PIPELINE_DESCRIPTOR_INIT;
    descriptor.vertex.module = module;
    descriptor.fragment = &fragment;
    WGPURenderPipeline render = wgpuDeviceCreateRenderPipeline(s->device, &descriptor);
    assert(render);
    WGPUBuffer output = buffer(s, BYTES, WGPUBufferUsage_Storage | WGPUBufferUsage_CopySrc);
    const WGPUBindGroupEntry entry = {.binding = 0, .buffer = output, .size = BYTES};
    WGPUBindGroupLayout layout = wgpuRenderPipelineGetBindGroupLayout(render, 0);
    const WGPUBindGroupDescriptor bindings = {.layout = layout, .entryCount = 1, .entries = &entry};
    WGPUBindGroup bound = wgpuDeviceCreateBindGroup(s->device, &bindings);
    const WGPUTextureDescriptor image = {.usage = WGPUTextureUsage_RenderAttachment, .dimension = WGPUTextureDimension_2D,
        .size = {TARGET, TARGET, 1}, .format = WGPUTextureFormat_RGBA8Unorm, .mipLevelCount = 1, .sampleCount = 1};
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
    check(s, encoder, output, told, "fragment");
    wgpuTextureViewRelease(view);
    wgpuTextureRelease(target);
    wgpuBindGroupRelease(bound);
    wgpuBindGroupLayoutRelease(layout);
    wgpuBufferRelease(output);
    wgpuRenderPipelineRelease(render);
    wgpuShaderModuleRelease(module);
}

int main(void)
{
    state s = {0};
    const WGPUFeatureName subgroups = WGPUFeatureName_Subgroups;
    consumer_init_features(&s, &subgroups, 1);
    const range told = adapter_range(s.device);
    compute_stage(&s, told);
    fragment_stage(&s, told);
    printf("PASS subgroup_size in compute and fragment stages, from %u to %u %s\n", told.least, told.most,
        adapter_class_scope());
    consumer_finish(&s);
    return 0;
}
