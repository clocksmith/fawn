/* SPDX-License-Identifier: MIT
 * Copyright (c) 2026 Doe contributors
 * subgroupBallot returns one bit for each invocation of the subgroup that
 * passed true, all four words of it. The expected masks come from the subgroup
 * ids that the same dispatch reports, so no subgroup size is assumed. */
#include "consumer.h"

enum { INVOCATIONS = 64, MASK_WORDS = 4, WORD_BITS = 32, EVERY = 3 };
typedef struct found {
    uint32_t size, id, count, first; /* `first` names the subgroup by its first invocation. */
    uint32_t everyone[MASK_WORDS], some[MASK_WORDS];
} found;
static const char *const code =
    "enable subgroups;\n"
    "struct Found { size: u32, id: u32, count: u32, first: u32, everyone: vec4u, some: vec4u }\n"
    "@group(0) @binding(0) var<storage, read_write> found: array<Found>;\n"
    "@compute @workgroup_size(64) fn main(@builtin(local_invocation_index) index: u32,\n"
    "    @builtin(subgroup_size) size: u32, @builtin(subgroup_invocation_id) id: u32) {\n"
    "  found[index] = Found(size, id, subgroupAdd(1u), subgroupBroadcastFirst(index),\n"
    "    subgroupBallot(true), subgroupBallot(index % 3 == 0));\n"
    "}\n";

static void expect(const found *all, uint32_t index)
{
    const found *own = &all[index];
    uint32_t everyone[MASK_WORDS] = {0}, some[MASK_WORDS] = {0}, count = 0;
    assert(own->id < own->size && own->size <= MASK_WORDS * WORD_BITS);
    for (uint32_t other = 0; other < INVOCATIONS; ++other) {
        if (all[other].first != own->first) continue;
        const uint32_t word = all[other].id / WORD_BITS, bit = 1u << all[other].id % WORD_BITS;
        ++count;
        everyone[word] |= bit;
        if (other % EVERY == 0) some[word] |= bit;
    }
    const bool right = own->count == count && !memcmp(own->everyone, everyone, sizeof(everyone)) &&
        !memcmp(own->some, some, sizeof(some));
    if (right) return;
    fprintf(stderr, "invocation %u of subgroup %u: %u active, masks %08x %08x and %08x %08x, expected %u, %08x %08x and "
        "%08x %08x\n", index, own->first, own->count, own->everyone[0], own->everyone[1], own->some[0], own->some[1],
        count, everyone[0], everyone[1], some[0], some[1]);
    abort();
}

int main(void)
{
    state s = {0};
    const WGPUFeatureName subgroups = WGPUFeatureName_Subgroups;
    consumer_init_features(&s, &subgroups, 1);
    const size_t bytes = INVOCATIONS * sizeof(found);
    WGPUBuffer output = buffer(&s, bytes, WGPUBufferUsage_Storage | WGPUBufferUsage_CopySrc);
    WGPUBuffer readback = buffer(&s, bytes, WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst);
    WGPUComputePipeline compute = pipeline(&s, code);
    const WGPUBindGroupEntry entry = {.binding=0,.buffer=output,.size=bytes};
    WGPUBindGroup bound = group(&s, compute, &entry, 1);
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s.device, NULL);
    WGPUComputePassEncoder pass = wgpuCommandEncoderBeginComputePass(encoder, NULL);
    wgpuComputePassEncoderSetPipeline(pass, compute);
    wgpuComputePassEncoderSetBindGroup(pass, 0, bound, 0, NULL);
    wgpuComputePassEncoderDispatchWorkgroups(pass, 1, 1, 1);
    wgpuComputePassEncoderEnd(pass);
    wgpuComputePassEncoderRelease(pass);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, output, 0, readback, 0, bytes);
    submit(&s, encoder);
    const found *all = map(&s, readback, bytes);
    for (uint32_t i = 0; i < INVOCATIONS; ++i) expect(all, i);
    printf("PASS subgroup masks: %u invocations in subgroups of %u, everyone and every third %s\n",
        (unsigned)INVOCATIONS, all[0].size, adapter_class_scope());
    wgpuBindGroupRelease(bound);
    wgpuComputePipelineRelease(compute);
    wgpuBufferRelease(output);
    wgpuBufferRelease(readback);
    consumer_finish(&s);
    return 0;
}
