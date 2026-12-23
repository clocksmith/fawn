/* SPDX-License-Identifier: MIT
 * Public-ABI ordering of small buffer copies around work that may still run.
 * Metal may run a small copy between idle buffers on the CPU; each sequence
 * below has different bytes if any copy overtakes, or is overtaken by, other
 * work. A physical run is developer evidence on the reported adapter only. */
#include "consumer.h"
#include "doe_native_queue.h"
#include <stdint.h>
#include <stdlib.h>

enum { WORDS = 1 << 16, BYTES = WORDS * 4, LARGE = 32 << 20, ROUNDS = 40 };

static const char *const ADD =
    "@group(0) @binding(0) var<storage, read_write> data: array<u32>;\n"
    "@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {\n"
    "  var x = data[id.x];\n"
    "  for (var i = 0u; i < 2000u; i++) { x = x * 1664525u + 1013904223u; }\n"
    "  data[id.x] = select(x, id.x + 7u, x == x);\n"
    "}\n";

static void copy(state *s, WGPUBuffer from, uint64_t from_offset, WGPUBuffer to, uint64_t to_offset, uint64_t size)
{
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, from, from_offset, to, to_offset, size);
    submit(s, encoder);
}

static void check(const uint32_t *got, uint32_t base, uint32_t count, const char *what)
{
    for (uint32_t i = 0; i < count; ++i) {
        if (got[i] == base + i) continue;
        fprintf(stderr, "%s word %u: got %u expected %u\n", what, i, got[i], base + i);
        abort();
    }
}

static void expect(state *s, WGPUBuffer source, WGPUBuffer readback, uint32_t base, const char *what)
{
    copy(s, source, 0, readback, 0, BYTES);
    check(map(s, readback, BYTES), base, WORDS, what);
    wgpuBufferUnmap(readback);
}

static void write(state *s, WGPUBuffer target, uint32_t *words, uint32_t base)
{
    for (uint32_t i = 0; i < WORDS; ++i) words[i] = base + i;
    wgpuQueueWriteBuffer(s->queue, target, 0, words, BYTES);
}

int main(void)
{
    state s = {0};
    consumer_init(&s);
    const WGPUBufferUsage rw = WGPUBufferUsage_CopySrc | WGPUBufferUsage_CopyDst;
    WGPUBuffer a = buffer(&s, BYTES, rw | WGPUBufferUsage_Storage), b = buffer(&s, BYTES, rw), c = buffer(&s, BYTES, rw);
    WGPUBuffer readback = buffer(&s, BYTES, WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst);
    WGPUBuffer large = buffer(&s, LARGE, rw), large_target = buffer(&s, LARGE, rw);
    uint32_t *words = malloc(BYTES);
    assert(words);
    WGPUComputePipeline add = pipeline(&s, ADD);
    WGPUBindGroupEntry entry = {.binding = 0, .buffer = a, .size = BYTES};
    WGPUBindGroup bound = group(&s, add, &entry, 1);

    /* Idle buffers: the copy is complete when submit returns on Metal. */
    write(&s, a, words, 1000);
    work_done(&s);
    copy(&s, a, 0, b, 0, BYTES);
    WGPUAdapterInfo info = WGPU_ADAPTER_INFO_INIT;
    assert(wgpuAdapterGetInfo(s.adapter, &info) == WGPUStatus_Success);
    const bool metal = info.backendType == WGPUBackendType_Metal;
    wgpuAdapterInfoFreeMembers(info);
    if (metal) assert(!(doeNativeQueueSyncInfo(s.queue) & DOE_NATIVE_QUEUE_SYNC_DEFERRED_SUBMISSIONS));
    expect(&s, b, readback, 1000, "idle copy");

    /* Copies in one command buffer, then across two in one submit, chain. */
    write(&s, a, words, 2000);
    WGPUCommandBuffer batch[2];
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s.device, NULL);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, a, 0, b, 0, BYTES);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, b, 0, c, 0, BYTES);
    batch[0] = wgpuCommandEncoderFinish(encoder, NULL);
    wgpuCommandEncoderRelease(encoder);
    encoder = wgpuDeviceCreateCommandEncoder(s.device, NULL);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, c, BYTES / 2, a, 0, BYTES / 2);
    batch[1] = wgpuCommandEncoderFinish(encoder, NULL);
    wgpuCommandEncoderRelease(encoder);
    wgpuQueueSubmit(s.queue, 2, batch);
    wgpuCommandBufferRelease(batch[0]); wgpuCommandBufferRelease(batch[1]);
    expect(&s, c, readback, 2000, "chained copy");
    copy(&s, a, 0, readback, 0, BYTES);
    const uint32_t *got = map(&s, readback, BYTES);
    check(got, 2000 + WORDS / 2, WORDS / 2, "second command buffer");
    check(got + WORDS / 2, 2000 + WORDS / 2, WORDS / 2, "untouched half");
    wgpuBufferUnmap(readback);

    for (uint32_t round = 0; round < ROUNDS; ++round) {
        /* The dispatch overwrites a with 7 + index. A copy out of a must wait
         * for it, and a later write or copy into a must not reach it. */
        write(&s, a, words, 5000 + round);
        write(&s, c, words, 9000 + round);
        encoder = wgpuDeviceCreateCommandEncoder(s.device, NULL);
        WGPUComputePassEncoder pass = wgpuCommandEncoderBeginComputePass(encoder, NULL);
        wgpuComputePassEncoderSetPipeline(pass, add);
        wgpuComputePassEncoderSetBindGroup(pass, 0, bound, 0, NULL);
        wgpuComputePassEncoderDispatchWorkgroups(pass, WORDS / 64, 1, 1);
        wgpuComputePassEncoderEnd(pass);
        wgpuComputePassEncoderRelease(pass);
        submit(&s, encoder);
        copy(&s, a, 0, b, 0, BYTES);        /* Reads the dispatch result. */
        copy(&s, c, 0, a, 0, BYTES);        /* Overwrites it afterwards. */
        copy(&s, c, 0, readback, 0, BYTES); /* Unrelated to the dispatch. */
        check(map(&s, readback, BYTES), 9000 + round, WORDS, "copy beside running work");
        wgpuBufferUnmap(readback);
        expect(&s, b, readback, 7, "copy out of a dispatch");
        expect(&s, a, readback, 9000 + round, "copy over a dispatch");
        /* A small copy into the source of a large running copy, and one out of
         * its destination, keep queue order. */
        write(&s, b, words, 100 + round);
        copy(&s, b, 0, large, LARGE - BYTES, BYTES);
        copy(&s, large, 0, large_target, 0, LARGE);
        copy(&s, c, 0, large, LARGE - BYTES, BYTES);
        copy(&s, large_target, LARGE - BYTES, readback, 0, BYTES);
        check(map(&s, readback, BYTES), 100 + round, WORDS, "copy around a large copy");
        wgpuBufferUnmap(readback);
        copy(&s, large, LARGE - BYTES, readback, 0, BYTES);
        check(map(&s, readback, BYTES), 9000 + round, WORDS, "late copy into a large source");
        wgpuBufferUnmap(readback);
    }
    /* An invalid copy is still refused and leaves the destination unchanged. */
    write(&s, b, words, 300);
    wgpuDevicePushErrorScope(s.device, WGPUErrorFilter_Validation);
    encoder = wgpuDeviceCreateCommandEncoder(s.device, NULL);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, a, 0, b, 4, BYTES);
    WGPUCommandBuffer invalid = wgpuCommandEncoderFinish(encoder, NULL);
    if (invalid) wgpuQueueSubmit(s.queue, 1, &invalid);
    if (invalid) wgpuCommandBufferRelease(invalid);
    wgpuCommandEncoderRelease(encoder);
    expect_validation(&s);
    expect(&s, b, readback, 300, "refused copy");

    assert(!s.errors);
    free(words);
    wgpuBindGroupRelease(bound); wgpuComputePipelineRelease(add);
    wgpuBufferRelease(a); wgpuBufferRelease(b); wgpuBufferRelease(c);
    wgpuBufferRelease(readback); wgpuBufferRelease(large); wgpuBufferRelease(large_target);
    consumer_finish(&s);
    printf("PASS public copy ordering: idle, chained, beside, out of and over running dispatches, around large copies, refused copy%s\n",
        metal ? "; the idle copy left no deferred Metal submission" : "");
    return 0;
}
