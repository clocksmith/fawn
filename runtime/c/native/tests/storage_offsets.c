/* SPDX-License-Identifier: MIT
 * Storage bindings at the smallest offsets the adapter reports: read-only and
 * read-write, as bind group offsets and as dynamic offsets. Every word of the
 * written buffer is checked, so a binding at the wrong place always shows. */
#include "consumer.h"
#include <string.h>

#define SMALLEST_ALIGNMENT 32u /* The lowest value WebGPU lets an implementation report. */

enum { STEPS = 3, ROW_WORDS = 4, ROW_BYTES = 16, WORDS_PER_STEP_LIMIT = 256 / 4,
    WORDS = (STEPS + 1) * WORDS_PER_STEP_LIMIT, BYTES = WORDS * 4 };

static const char code[] =
    "@group(0) @binding(0) var<storage, read> source: array<vec4u>;"
    "@group(0) @binding(1) var<storage, read_write> target_rows: array<vec4u>;"
    "@compute @workgroup_size(1) fn main() {"
    "target_rows[0] = source[0] + target_rows[0] * arrayLength(&source) * arrayLength(&target_rows); }";

static uint32_t source_word(uint32_t index) { return index * 7 + 1; }
static uint32_t target_word(uint32_t index) { return index * 1000 + 3; }

static WGPUBindGroupLayout dynamic_layout(state *s)
{
    WGPUBindGroupLayoutEntry entries[2] = {
        {.binding=0,.visibility=WGPUShaderStage_Compute,
            .buffer={.type=WGPUBufferBindingType_ReadOnlyStorage,.hasDynamicOffset=true}},
        {.binding=1,.visibility=WGPUShaderStage_Compute,
            .buffer={.type=WGPUBufferBindingType_Storage,.hasDynamicOffset=true}}};
    WGPUBindGroupLayout layout = wgpuDeviceCreateBindGroupLayout(s->device,
        &(WGPUBindGroupLayoutDescriptor){.entryCount=2,.entries=entries});
    assert(layout);
    return layout;
}
static WGPUComputePipeline dynamic_pipeline(state *s, WGPUBindGroupLayout layout)
{
    WGPUShaderSourceWGSL wgsl = WGPU_SHADER_SOURCE_WGSL_INIT;
    wgsl.code = (WGPUStringView){code, WGPU_STRLEN};
    WGPUShaderModule module = wgpuDeviceCreateShaderModule(s->device,
        &(WGPUShaderModuleDescriptor){.nextInChain=&wgsl.chain});
    WGPUPipelineLayout pipeline_layout = wgpuDeviceCreatePipelineLayout(s->device,
        &(WGPUPipelineLayoutDescriptor){.bindGroupLayoutCount=1,.bindGroupLayouts=&layout});
    WGPUComputePipelineDescriptor descriptor = WGPU_COMPUTE_PIPELINE_DESCRIPTOR_INIT;
    descriptor.layout = pipeline_layout;
    descriptor.compute.module = module;
    WGPUComputePipeline result = wgpuDeviceCreateComputePipeline(s->device, &descriptor);
    assert(module && pipeline_layout && result);
    wgpuPipelineLayoutRelease(pipeline_layout);
    wgpuShaderModuleRelease(module);
    return result;
}

static void run(state *s, uint32_t offset, bool dynamic, WGPUComputePipeline compute, WGPUBindGroupLayout layout)
{
    uint32_t source_values[WORDS], target_values[WORDS];
    for (uint32_t i = 0; i < WORDS; ++i) {
        source_values[i] = source_word(i);
        target_values[i] = target_word(i);
    }
    const WGPUBufferUsage storage = WGPUBufferUsage_Storage | WGPUBufferUsage_CopySrc | WGPUBufferUsage_CopyDst;
    WGPUBuffer source = buffer(s, BYTES, storage), target = buffer(s, BYTES, storage);
    WGPUBuffer staging = buffer(s, BYTES, WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst);
    wgpuQueueWriteBuffer(s->queue, source, 0, source_values, BYTES);
    wgpuQueueWriteBuffer(s->queue, target, 0, target_values, BYTES);

    const uint32_t bound_offset = dynamic ? 0 : offset;
    const uint32_t dynamic_offsets[2] = {offset, offset};
    const WGPUBindGroupEntry entries[2] = {
        {.binding=0,.buffer=source,.offset=bound_offset,.size=ROW_BYTES},
        {.binding=1,.buffer=target,.offset=bound_offset,.size=ROW_BYTES}};
    WGPUBindGroup bound = wgpuDeviceCreateBindGroup(s->device,
        &(WGPUBindGroupDescriptor){.layout=layout,.entryCount=2,.entries=entries});
    assert(bound);
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    WGPUComputePassEncoder pass = wgpuCommandEncoderBeginComputePass(encoder, NULL);
    wgpuComputePassEncoderSetPipeline(pass, compute);
    wgpuComputePassEncoderSetBindGroup(pass, 0, bound, dynamic ? 2 : 0, dynamic ? dynamic_offsets : NULL);
    wgpuComputePassEncoderDispatchWorkgroups(pass, 1, 1, 1);
    wgpuComputePassEncoderEnd(pass);
    wgpuComputePassEncoderRelease(pass);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, target, 0, staging, 0, BYTES);
    submit(s, encoder);

    const uint32_t *found = map(s, staging, BYTES), first = offset / 4;
    for (uint32_t i = 0; i < WORDS; ++i) {
        const bool written = i >= first && i < first + ROW_WORDS;
        const uint32_t expected = target_word(i) + (written ? source_word(i) : 0);
        if (found[i] != expected) fprintf(stderr, "offset %u, %s: word %u is %u, expected %u\n", offset,
            dynamic ? "dynamic" : "static", i, found[i], expected);
        assert(found[i] == expected);
    }
    wgpuBufferUnmap(staging);
    wgpuBindGroupRelease(bound);
    wgpuBufferRelease(staging);
    wgpuBufferRelease(target);
    wgpuBufferRelease(source);
}

int main(void)
{
    consumer_line_output();
    state s = {0};
    consumer_init(&s);
    WGPULimits limits = WGPU_LIMITS_INIT;
    assert(wgpuAdapterGetLimits(s.adapter, &limits) == WGPUStatus_Success);
    const uint32_t alignment = limits.minStorageBufferOffsetAlignment;
    assert(alignment >= SMALLEST_ALIGNMENT && alignment <= 256);
#if defined(_WIN32) || defined(__APPLE__)
    assert(alignment == SMALLEST_ALIGNMENT); /* Neither D3D12 nor Metal needs more. */
#endif
    consumer_finish(&s);
    s = (state){0};
    WGPULimits required = WGPU_LIMITS_INIT;
    required.minStorageBufferOffsetAlignment = alignment;
    consumer_init_device(&s, NULL, 0, &required);

    WGPUComputePipeline fixed = pipeline(&s, code);
    WGPUBindGroupLayout fixed_layout = wgpuComputePipelineGetBindGroupLayout(fixed, 0), layout = dynamic_layout(&s);
    WGPUComputePipeline moving = dynamic_pipeline(&s, layout);
    for (uint32_t step = 1; step <= STEPS; ++step) {
        run(&s, step * alignment, false, fixed, fixed_layout);
        run(&s, step * alignment, true, moving, layout);
    }
    wgpuComputePipelineRelease(moving);
    wgpuComputePipelineRelease(fixed);
    wgpuBindGroupLayoutRelease(layout);
    wgpuBindGroupLayoutRelease(fixed_layout);
    consumer_finish(&s);
    printf("PASS storage offsets %u, %u and %u: read-only and read-write, static and dynamic %s\n",
        alignment, 2 * alignment, 3 * alignment, adapter_class_scope());
    return EXIT_SUCCESS;
}
