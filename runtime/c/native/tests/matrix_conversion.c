/* SPDX-License-Identifier: MIT
 * Whole-matrix conversion between f32 and f16, every shape, from storage,
 * uniform and function memory. The values are exact in both types. */
#include "consumer.h"
#include <string.h>

enum { SMALLEST = 2, LARGEST = 4, WORDS = 16, BYTES = WORDS * 4, EXIT_SKIPPED = 77 };

static const char *const spaces[] = {"storage, read", "uniform"};

/* Exact for the small quarters used here: every one is a normal half. */
static uint16_t half_bits(float value)
{
    uint32_t bits;
    memcpy(&bits, &value, sizeof(bits));
    const uint32_t exponent = ((bits >> 23) & 0xff) - 127 + 15;
    assert(value != 0 && exponent > 0 && exponent < 31 && !(bits & 0x1fff));
    return (uint16_t)((bits >> 16 & 0x8000) | exponent << 10 | (bits >> 13 & 0x3ff));
}
static float element(unsigned column, unsigned row)
{
    const float value = (float)(column * LARGEST + row) + 1.25f;
    return (column + row) % 2 ? -value : value;
}
static void put(unsigned char *bytes, unsigned rows, unsigned column, unsigned row, bool half)
{
    const unsigned scalar = half ? 2 : 4, stride = (rows == 2 ? 2 : 4) * scalar;
    unsigned char *at = bytes + column * stride + row * scalar;
    const float value = element(column, row);
    const uint16_t narrow = half_bits(value);
    if (half) memcpy(at, &narrow, sizeof(narrow));
    else memcpy(at, &value, sizeof(value));
}

static unsigned run(state *s, unsigned columns, unsigned rows, bool from_half, const char *space)
{
    const char *from = from_half ? "f16" : "f32", *to = from_half ? "f32" : "f16";
    char code[1024];
    const int length = snprintf(code, sizeof(code), "enable f16;"
        "alias From = mat%ux%u<%s>; alias To = mat%ux%u<%s>;"
        "@group(0) @binding(0) var<%s> source: From;"
        "@group(0) @binding(1) var<storage, read_write> results: array<To, 3>;"
        "fn convert(m: From) -> To { return To(m); }"
        "@compute @workgroup_size(1) fn main() { var copy = source; let value = source;"
        "results[0] = To(source); results[1] = To(copy); results[2] = convert(value); }",
        columns, rows, from, columns, rows, to, space);
    assert(length > 0 && (size_t)length < sizeof(code));

    unsigned char input[BYTES] = {0}, expected[BYTES] = {0}, written[BYTES] = {0};
    for (unsigned column = 0; column < columns; ++column)
        for (unsigned row = 0; row < rows; ++row) {
            put(input, rows, column, row, from_half);
            put(expected, rows, column, row, !from_half);
            const unsigned scalar = from_half ? 4 : 2, stride = (rows == 2 ? 2 : 4) * scalar;
            memset(written + column * stride + row * scalar, 1, scalar); /* The rest is padding. */
        }
    const uint64_t input_bytes = columns * (rows == 2 ? 2 : 4) * (from_half ? 2 : 4);
    const uint64_t result_bytes = columns * (rows == 2 ? 2 : 4) * (from_half ? 4 : 2);
    const WGPUBufferUsage read = strcmp(space, "uniform") ? WGPUBufferUsage_Storage : WGPUBufferUsage_Uniform;
    WGPUBuffer source = buffer(s, input_bytes, read | WGPUBufferUsage_CopyDst);
    WGPUBuffer results = buffer(s, 3 * result_bytes, WGPUBufferUsage_Storage | WGPUBufferUsage_CopySrc);
    WGPUBuffer staging = buffer(s, 3 * result_bytes, WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst);
    wgpuQueueWriteBuffer(s->queue, source, 0, input, input_bytes);
    WGPUComputePipeline compute = pipeline(s, code);
    const WGPUBindGroupEntry entries[2] = {{.binding=0,.buffer=source,.size=input_bytes},
        {.binding=1,.buffer=results,.size=3 * result_bytes}};
    WGPUBindGroup bound = group(s, compute, entries, 2);
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    WGPUComputePassEncoder pass = wgpuCommandEncoderBeginComputePass(encoder, NULL);
    wgpuComputePassEncoderSetPipeline(pass, compute);
    wgpuComputePassEncoderSetBindGroup(pass, 0, bound, 0, NULL);
    wgpuComputePassEncoderDispatchWorkgroups(pass, 1, 1, 1);
    wgpuComputePassEncoderEnd(pass);
    wgpuComputePassEncoderRelease(pass);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, results, 0, staging, 0, 3 * result_bytes);
    submit(s, encoder);

    const unsigned char *found = map(s, staging, 3 * result_bytes);
    unsigned wrong = 0;
    for (unsigned copy = 0; copy < 3; ++copy)
        for (unsigned byte = 0; byte < result_bytes; ++byte)
            if (written[byte] && found[copy * result_bytes + byte] != expected[byte]) {
                fprintf(stderr, "mat%ux%u %s to %s from %s: copy %u byte %u is %u, expected %u\n", columns, rows,
                    from, to, space, copy, byte, found[copy * result_bytes + byte], expected[byte]);
                ++wrong;
                break;
            }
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
    consumer_init(&s);
    const WGPUFeatureName half = WGPUFeatureName_ShaderF16;
    const bool offered = wgpuAdapterHasFeature(s.adapter, half);
    consumer_finish(&s);
    if (!offered) {
        puts("SKIP matrix-conversion: this adapter has no shader-f16");
        return EXIT_SKIPPED;
    }
    s = (state){0};
    consumer_init_features(&s, &half, 1);
    unsigned wrong = 0;
    for (unsigned columns = SMALLEST; columns <= LARGEST; ++columns)
        for (unsigned rows = SMALLEST; rows <= LARGEST; ++rows)
            for (size_t space = 0; space < sizeof(spaces) / sizeof(*spaces); ++space)
                for (unsigned from_half = 0; from_half < 2; ++from_half)
                    wrong += run(&s, columns, rows, from_half != 0, spaces[space]);
    consumer_finish(&s);
    if (wrong) {
        fprintf(stderr, "FAIL matrix-conversion: %u wrong matrices\n", wrong);
        return EXIT_FAILURE;
    }
    printf("PASS matrix-conversion: f32 to f16 and back, 9 shapes %s\n", adapter_class_scope());
    return EXIT_SUCCESS;
}
