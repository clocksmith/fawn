/* SPDX-License-Identifier: MIT
 * frexp and modf for every width, with negative inputs, the scalar forms of
 * length and distance, and ldexp up to the largest exponent of each type. Every
 * result here is exact. */
#include "consumer.h"
#include <math.h>
#include <string.h>

enum { WIDTHS = 4, VALUES = 4, RESULTS = 24, BYTES = RESULTS * 4 };
static const float inputs[VALUES] = {-11.5f, 0.75f, 6.0f, -0.25f};

static unsigned run(state *s, unsigned width, bool half)
{
    const char *leaf = half ? "f16" : "f32";
    const int largest = half ? 16 : 128; /* One above the exponent bias. */
    char type[16], integers[16], code[1200];
    if (width == 1) {
        snprintf(type, sizeof(type), "%s", leaf);
        snprintf(integers, sizeof(integers), "f32");
    } else {
        snprintf(type, sizeof(type), "vec%u<%s>", width, leaf);
        snprintf(integers, sizeof(integers), "vec%u<f32>", width);
    }
    /* Results in groups of four: fraction, exponent, fractional part, whole part. */
    const int length = snprintf(code, sizeof(code), "%s"
        "@group(0) @binding(0) var<storage, read> source: array<f32, 4>;"
        "@group(0) @binding(1) var<storage, read_write> results: array<f32, %u>;"
        "fn put(at: u32, values: %s) { var copy = array<f32, %u>(%s);"
        "for (var i = 0u; i < %uu; i++) { results[at * 4u + i] = copy[i]; } }"
        "@compute @workgroup_size(1) fn main() { let x = %s(%s);"
        "let parts = frexp(x); put(0u, %s(parts.fract)); put(1u, %s(parts.exp));"
        "var split = modf(x); put(2u, %s(split.fract)); put(3u, %s(split.whole));"
        "let a = %s(source[0]); let b = %s(source[2]);"
        "results[16] = f32(length(a)); results[17] = f32(distance(a, b));"
        "let zero = i32(source[1]); let c = %s(source[1]);"
        "results[18] = f32(ldexp(c, zero + %d)); results[19] = f32(ldexp(b, zero - 3)); }",
        half ? "enable f16;" : "", RESULTS, integers, width,
        width == 1 ? "values" : width == 2 ? "values.x, values.y" : width == 3 ? "values.x, values.y, values.z" :
            "values.x, values.y, values.z, values.w",
        width, type, width == 1 ? "source[0]" : width == 2 ? "vec2f(source[0], source[1])" :
            width == 3 ? "vec3f(source[0], source[1], source[2])" : "vec4f(source[0], source[1], source[2], source[3])",
        integers, integers, integers, integers, leaf, leaf, leaf, largest);
    assert(length > 0 && (size_t)length < sizeof(code));

    WGPUBuffer source = buffer(s, sizeof(inputs), WGPUBufferUsage_Storage | WGPUBufferUsage_CopyDst);
    WGPUBuffer results = buffer(s, BYTES, WGPUBufferUsage_Storage | WGPUBufferUsage_CopySrc);
    WGPUBuffer staging = buffer(s, BYTES, WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst);
    wgpuQueueWriteBuffer(s->queue, source, 0, inputs, sizeof(inputs));
    WGPUComputePipeline compute = pipeline(s, code);
    const WGPUBindGroupEntry entries[2] = {{.binding=0,.buffer=source,.size=sizeof(inputs)},
        {.binding=1,.buffer=results,.size=BYTES}};
    WGPUBindGroup bound = group(s, compute, entries, 2);
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    dispatch(encoder, compute, bound);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, results, 0, staging, 0, BYTES);
    submit(s, encoder);

    float expected[RESULTS] = {0};
    for (unsigned i = 0; i < width; ++i) {
        int exponent;
        expected[i] = frexpf(inputs[i], &exponent);
        expected[VALUES + i] = (float)exponent;
        expected[2 * VALUES + i] = modff(inputs[i], &expected[3 * VALUES + i]);
    }
    expected[16] = fabsf(inputs[0]);
    expected[17] = fabsf(inputs[0] - inputs[2]);
    expected[18] = ldexpf(inputs[1], largest);
    expected[19] = ldexpf(inputs[2], -3);
    const float *found = map(s, staging, BYTES);
    unsigned wrong = 0;
    for (unsigned i = 0; i < RESULTS; ++i)
        if (found[i] != expected[i] && ++wrong)
            fprintf(stderr, "%s, result %u: %g, expected %g\n", type, i, (double)found[i], (double)expected[i]);
    wgpuBufferUnmap(staging);
    wgpuBindGroupRelease(bound);
    wgpuComputePipelineRelease(compute);
    wgpuBufferRelease(staging);
    wgpuBufferRelease(results);
    wgpuBufferRelease(source);
    return wrong;
}

int main(void)
{
    consumer_line_output();
    state s = {0};
    const WGPUFeatureName half = WGPUFeatureName_ShaderF16;
    consumer_init(&s);
    const bool offered = wgpuAdapterHasFeature(s.adapter, half);
    consumer_finish(&s);
    s = (state){0};
    consumer_init_features(&s, &half, offered ? 1 : 0);
    unsigned wrong = 0;
    for (unsigned width = 1; width <= WIDTHS; ++width) {
        wrong += run(&s, width, false);
        if (offered) wrong += run(&s, width, true);
    }
    consumer_finish(&s);
    if (wrong) {
        fprintf(stderr, "FAIL float-decomposition: %u wrong results\n", wrong);
        return EXIT_FAILURE;
    }
    printf("PASS float-decomposition: frexp, modf, scalar length and distance, f32%s %s\n",
        offered ? " and f16" : " (no shader-f16 here)", adapter_class_scope());
    return EXIT_SUCCESS;
}
