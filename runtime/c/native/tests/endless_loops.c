/* SPDX-License-Identifier: MIT
 * Copyright (c) 2026 Doe contributors
 * A shader compiler may assume that every loop ends. Apple's drops
 * `while (i >= 4) {}`, concludes that i < 4 and removes the bounds check that
 * follows, so the store lands past the binding. Each endless loop here comes
 * before an access of a 4-word binding inside a larger buffer.
 * The endless loops run on Metal only, where the compiler also works out how a
 * counted one ends. Elsewhere they would run until the driver's timeout.
 * Loops that do end must give the same results with a counter, everywhere. */
#include "consumer.h"

enum { WORDS = 1024, BOUND = 4, OUTSIDE = 256, FILL = 0x5a5a5a5a, STORED = 7, INPUTS = 8, RESULTS = 6 };
typedef struct endless_case { const char *name, *functions, *loop; } endless_case;
static const endless_case endless[] = {
    {"while", "", "while (i >= 4u) {}"},
    {"for", "", "for (; i >= 4u; ) {}"},
    {"loop", "", "loop { if (i < 4u) { break; } }"},
    {"break if", "", "loop { continuing { break if i < 4u; } }"},
    {"called function", "fn settle(start: u32) -> u32 { var i = start; while (i >= 4u) {} return i; }\n", "i = settle(i);"},
    /* Its only return is in a loop. A counted loop could run off the end of the function, which is undefined, so the
     * compiler could ignore the counter again. Without the inner loop, Apple's compiler leaves a loop that runs. */
    {"return from a loop", "fn settle(i: u32) -> u32 { loop { while (i >= 4u) {} return i; } }\n", "i = settle(i);"},
};
static const char *const arrays[] = {"array<u32, 4>", "array<u32>"};

static void run(state *s, WGPUCommandEncoder encoder, const char *code, const WGPUBindGroupEntry *entries)
{
    WGPUComputePipeline compute = pipeline(s, code);
    WGPUBindGroup bound = group(s, compute, entries, 2);
    WGPUComputePassEncoder pass = wgpuCommandEncoderBeginComputePass(encoder, NULL);
    wgpuComputePassEncoderSetPipeline(pass, compute);
    wgpuComputePassEncoderSetBindGroup(pass, 0, bound, 0, NULL);
    wgpuComputePassEncoderDispatchWorkgroups(pass, 1, 1, 1);
    wgpuComputePassEncoderEnd(pass);
    wgpuComputePassEncoderRelease(pass);
    wgpuBindGroupRelease(bound);
    wgpuComputePipelineRelease(compute);
}
static void check_endless(state *s, const endless_case *test, const char *array, bool read)
{
    const size_t bytes = WORDS * sizeof(uint32_t);
    const WGPUBufferUsage usage = WGPUBufferUsage_Storage | WGPUBufferUsage_CopySrc | WGPUBufferUsage_CopyDst;
    WGPUBuffer data = buffer(s, bytes, usage), control = buffer(s, BOUND * sizeof(uint32_t), usage);
    WGPUBuffer data_copy = buffer(s, bytes, WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst);
    WGPUBuffer control_copy = buffer(s, BOUND * sizeof(uint32_t), WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst);
    uint32_t words[WORDS];
    for (uint32_t i = 0; i < WORDS; ++i) words[i] = i < BOUND ? 0 : (uint32_t)FILL;
    const uint32_t index[BOUND] = {OUTSIDE};
    wgpuQueueWriteBuffer(s->queue, data, 0, words, bytes);
    wgpuQueueWriteBuffer(s->queue, control, 0, index, sizeof(index));
    char code[1024];
    const int length = snprintf(code, sizeof(code), "@group(0) @binding(0) var<storage, read_write> data: %s;\n"
        "@group(0) @binding(1) var<storage, read_write> control: array<u32, 4>;\n%s"
        "@compute @workgroup_size(1) fn main() { var i = control[0]; %s %s }\n", array, test->functions, test->loop,
        read ? "control[1] = data[i];" : "data[i] = 7u;");
    assert(length > 0 && (size_t)length < sizeof(code));
    const WGPUBindGroupEntry entries[2] = {{.binding=0,.buffer=data,.size=BOUND * sizeof(uint32_t)},
        {.binding=1,.buffer=control,.size=BOUND * sizeof(uint32_t)}};
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    run(s, encoder, code, entries);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, data, 0, data_copy, 0, bytes);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, control, 0, control_copy, 0, sizeof(index));
    submit(s, encoder);
    const uint32_t *found = map(s, data_copy, bytes);
    for (uint32_t i = 0; i < WORDS; ++i) {
        if (i < BOUND ? found[i] == 0 || (!read && found[i] == STORED) : found[i] == (uint32_t)FILL) continue;
        fprintf(stderr, "%s, %s: word %u outside the 4 bound words is %08x\n", test->name, array, i, found[i]);
        abort();
    }
    const uint32_t *answer = map(s, control_copy, sizeof(index));
    if (read && answer[1] != 0) {
        fprintf(stderr, "%s, %s: read %08x from outside the 4 bound words\n", test->name, array, answer[1]);
        abort();
    }
    wgpuBufferRelease(data);
    wgpuBufferRelease(control);
    wgpuBufferRelease(data_copy);
    wgpuBufferRelease(control_copy);
}

/* Each result leaves its loop in another way: condition, break, return, break if, from a switch, and at a limit. */
static const char *const ending =
    "@group(0) @binding(0) var<storage, read_write> results: array<array<u32, 6>, 8>;\n"
    "@group(0) @binding(1) var<storage, read_write> inputs: array<u32, 8>;\n"
    "fn collatz(start: u32) -> u32 {\n"
    "  var n = start; var steps = 0u;\n"
    "  while (n != 1u) { if (n % 2u == 0u) { n /= 2u; } else { n = 3u * n + 1u; } steps++; }\n"
    "  return steps;\n"
    "}\n"
    "fn first_factor(n: u32) -> u32 {\n"
    "  var i = 2u;\n"
    "  loop { if (n % i == 0u) { return i; } if (i % 2u == 1u) { i += 2u; continue; } i++; }\n"
    "}\n"
    "fn root(n: u32) -> u32 {\n"
    "  var low = 0u; var high = n + 1u;\n"
    "  loop { if (high - low <= 1u) { break; } let middle = (low + high) / 2u;\n"
    "    if (middle * middle <= n) { low = middle; } else { high = middle; } }\n"
    "  return low;\n"
    "}\n"
    "fn bits(n: u32) -> u32 {\n"
    "  var rest = n; var count = 0u;\n"
    "  loop { count += rest & 1u; continuing { rest >>= 1u; break if rest == 0u; } }\n"
    "  return count;\n"
    "}\n"
    "fn digits(n: u32) -> u32 {\n"
    "  var rest = n; var sum = 0u;\n"
    "  while (rest != 0u) {\n"
    "    let digit = rest % 10u; rest /= 10u;\n"
    "    switch (digit) { case 3u: { continue; } case 5u: { break; } default: { sum += digit; } }\n"
    "    for (var i = 0u; i < digit; i++) { if (i == 4u) { break; } sum += 100u; }\n"
    "  }\n"
    "  return sum;\n"
    "}\n"
    "fn quarter(n: u32) -> u32 { var count = 0u; for (var i = 0u; i < n; i += 4u) { count++; } return count; }\n"
    "@compute @workgroup_size(1) fn main() {\n"
    "  for (var k = 0u; k < 8u; k++) {\n"
    "    let n = inputs[k];\n"
    "    results[k] = array(collatz(n), first_factor(n), root(n), bits(n), digits(n), quarter(n));\n"
    "  }\n"
    "}\n";
static void expected_results(uint32_t n, uint32_t *out)
{
    uint32_t steps = 0, factor = 2, root = 0, bits = 0, digits = 0;
    for (uint32_t value = n; value != 1; ++steps) value = value % 2 == 0 ? value / 2 : 3 * value + 1;
    while (n % factor != 0) ++factor;
    while ((root + 1) * (root + 1) <= n) ++root;
    for (uint32_t rest = n; rest != 0; rest >>= 1) bits += rest & 1;
    for (uint32_t rest = n; rest != 0; rest /= 10) {
        const uint32_t digit = rest % 10;
        if (digit == 3) continue;
        digits += (digit == 5 ? 0 : digit) + 100 * (digit < 4 ? digit : 4);
    }
    const uint32_t all[RESULTS] = {steps, factor, root, bits, digits, (n + 3) / 4};
    memcpy(out, all, sizeof(all));
}
static void check_ending(state *s)
{
    static const uint32_t inputs[INPUTS] = {2, 9, 27, 97, 1024, 3553, 5399, 9409};
    uint32_t expected[INPUTS][RESULTS];
    WGPUBuffer results = buffer(s, sizeof(expected), WGPUBufferUsage_Storage | WGPUBufferUsage_CopySrc);
    WGPUBuffer input = buffer(s, sizeof(inputs), WGPUBufferUsage_Storage | WGPUBufferUsage_CopyDst);
    WGPUBuffer readback = buffer(s, sizeof(expected), WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst);
    wgpuQueueWriteBuffer(s->queue, input, 0, inputs, sizeof(inputs));
    const WGPUBindGroupEntry entries[2] = {{.binding=0,.buffer=results,.size=sizeof(expected)},
        {.binding=1,.buffer=input,.size=sizeof(inputs)}};
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    run(s, encoder, ending, entries);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, results, 0, readback, 0, sizeof(expected));
    submit(s, encoder);
    const uint32_t *found = map(s, readback, sizeof(expected));
    for (uint32_t k = 0; k < INPUTS; ++k) {
        expected_results(inputs[k], expected[k]);
        for (uint32_t i = 0; i < RESULTS; ++i) {
            if (found[k * RESULTS + i] == expected[k][i]) continue;
            fprintf(stderr, "loop %u of input %u gives %u, expected %u\n", i, inputs[k], found[k * RESULTS + i],
                expected[k][i]);
            abort();
        }
    }
    wgpuBufferRelease(results);
    wgpuBufferRelease(input);
    wgpuBufferRelease(readback);
}

int main(void)
{
    state s = {0};
    consumer_init(&s);
    WGPUAdapterInfo info = {0};
    assert(wgpuAdapterGetInfo(s.adapter, &info) == WGPUStatus_Success);
    const bool metal = info.backendType == WGPUBackendType_Metal;
    wgpuAdapterInfoFreeMembers(info);
    check_ending(&s);
    unsigned count = 0;
    for (size_t i = 0; metal && i < sizeof(endless) / sizeof(endless[0]); ++i)
        for (size_t kind = 0; kind < sizeof(arrays) / sizeof(arrays[0]); ++kind)
            for (unsigned read = 0; read < 2; ++read, ++count) check_endless(&s, &endless[i], arrays[kind], read != 0);
    printf("PASS endless loops: %u stay in bounds%s, %u results of loops that end %s\n", count,
        metal ? "" : " (they run on Metal only)", (unsigned)(INPUTS * RESULTS), adapter_class_scope());
    consumer_finish(&s);
    return 0;
}
