/* SPDX-License-Identifier: MIT
 * Multiply-adds of f16 values from uniform buffers and immediate data. Mesa's Intel
 * driver takes the wrong half of a word for a 16-bit load at an odd half, so this
 * says most with DOE_C_TEST_ADAPTER=physical on such a GPU. */
#include "consumer.h"

#define OUTPUT "@group(0) @binding(0) var<storage, read_write> out: array<f32>;"
#define DOT "@compute @workgroup_size(1) fn main() { out[0] = f32(dot(h, vec3h(1, 10, 100))); }"
#define HALVES "enable f16; requires immediate_address_space;" \
    "struct Halves { a: f16, b: f16, c: f16, v: vec3h, d: f16, m: mat2x3h, e: f16 }" \
    OUTPUT \
    "fn pick(h: Halves) -> f16 { return h.v.y * 10 + h.m[0].y; }"
#define SUMS "@compute @workgroup_size(1) fn main() {" \
    "out[0] = f32(h.a + h.b * 10 + h.c * 100); out[1] = f32(dot(h.v, vec3h(1, 10, 100)));" \
    "out[2] = f32(dot(h.m[1], vec3h(1, 10, 100))); out[3] = f32((h.m * vec2h(1, 10)).y);" \
    "out[4] = f32(h.d * 10 + h.e); out[5] = f32(h.v[u32(h.a)] * 10 + 1); out[6] = f32(pick(h)); }"

enum { SUM_COUNT = 7, OUTPUT_BYTES = 32 };
/* 1, 2, 3 ... as binary16; the members of Halves start at 0, 2, 4, 8, 14, 16 and 32. */
static const uint16_t halves[20] = {
    0x3c00, 0x4000, 0x4200, 0x4400, 0x4500, 0x4600, 0x4700, 0x4800, 0x4880, 0x4900,
    0x4980, 0x4a00, 0x4a80, 0x4b00, 0x4b80, 0x4c00, 0x4c40, 0x4c80, 0x4cc0, 0x4d00};
static const float sums[SUM_COUNT] = {321, 765, 1653, 150, 97, 61, 70};

static void run(state *s, const char *code, uint64_t uniform_bytes, bool immediate, size_t count)
{
    WGPUComputePipeline program = pipeline(s, code);
    WGPUBuffer output = buffer(s, OUTPUT_BYTES, WGPUBufferUsage_Storage | WGPUBufferUsage_CopySrc);
    WGPUBuffer readback = buffer(s, OUTPUT_BYTES, WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead);
    WGPUBuffer uniform = buffer(s, sizeof(halves), WGPUBufferUsage_Uniform | WGPUBufferUsage_CopyDst);
    wgpuQueueWriteBuffer(s->queue, uniform, 0, halves, sizeof(halves));
    const WGPUBindGroupEntry entries[] = {{.binding = 0, .buffer = output, .size = OUTPUT_BYTES},
        {.binding = 1, .buffer = uniform, .size = uniform_bytes}};
    WGPUBindGroup bindings = group(s, program, entries, immediate ? 1 : 2);
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    WGPUComputePassEncoder pass = wgpuCommandEncoderBeginComputePass(encoder, NULL);
    wgpuComputePassEncoderSetPipeline(pass, program);
    wgpuComputePassEncoderSetBindGroup(pass, 0, bindings, 0, NULL);
    if (immediate) wgpuComputePassEncoderSetImmediates(pass, 0, halves, sizeof(halves));
    wgpuComputePassEncoderDispatchWorkgroups(pass, 1, 1, 1);
    wgpuComputePassEncoderEnd(pass);
    wgpuComputePassEncoderRelease(pass);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, output, 0, readback, 0, OUTPUT_BYTES);
    submit(s, encoder);
    work_done(s);
    const float *actual = map(s, readback, OUTPUT_BYTES);
    for (size_t i = 0; i < count; ++i) {
        if (actual[i] == sums[i]) continue;
        fprintf(stderr, "%s sum %zu: %g, expected %g\n", immediate ? "immediate" : "uniform", i,
            (double)actual[i], (double)sums[i]);
        abort();
    }
    wgpuBufferUnmap(readback);
    wgpuBindGroupRelease(bindings);
    wgpuBufferRelease(uniform);
    wgpuBufferRelease(readback);
    wgpuBufferRelease(output);
    wgpuComputePipelineRelease(program);
}

int main(void)
{
    state s = {0};
    const WGPUFeatureName feature = WGPUFeatureName_ShaderF16;
    consumer_init_features(&s, &feature, 1);
    run(&s, HALVES "@group(0) @binding(1) var<uniform> h: Halves;" SUMS, sizeof(halves), false, SUM_COUNT);
    run(&s, HALVES "var<immediate> h: Halves;" SUMS, sizeof(halves), true, SUM_COUNT);
    /* Three halves end inside a word, and the binding ends there too. */
    run(&s, "enable f16; struct Three { a: f16, b: f16, c: f16 }" OUTPUT
        "@group(0) @binding(1) var<uniform> h: Three;"
        "@compute @workgroup_size(1) fn main() { out[0] = f32(h.a + h.b * 10 + h.c * 100); }", 6, false, 1);
    run(&s, "enable f16;" OUTPUT "@group(0) @binding(1) var<uniform> h: vec3h;" DOT, 6, false, 1);
    run(&s, "enable f16; requires immediate_address_space;" OUTPUT "var<immediate> h: vec3h;" DOT, 6, true, 1);
    consumer_finish(&s);
    printf("PASS multiply-adds of f16 from uniform buffers and immediate data %s\n", adapter_class_scope());
    return 0;
}
