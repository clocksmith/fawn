/* SPDX-License-Identifier: MIT */
#include "consumer.h"
#include "fawn-command-batch.h"

#include <stdlib.h>

enum {
    pipeline_id = 1,
    group_id,
    output_id,
    indirect_id,
    readback_id,
};

typedef struct resource_table {
    WGPUDevice device;
    WGPUComputePipeline compute;
    WGPUBindGroup bindings;
    WGPUBuffer output;
    WGPUBuffer indirect;
    WGPUBuffer readback;
    unsigned lookups;
} resource_table;

static void *resolve(void *context, WGPUDevice device, FawnBatchResourceKind kind, uint32_t id)
{
    resource_table *table = context;
    ++table->lookups;
    if (device != table->device) return NULL;
    switch (kind) {
    case FawnBatchComputePipeline:
        return id == pipeline_id ? table->compute : NULL;
    case FawnBatchBindGroup:
        return id == group_id ? table->bindings : NULL;
    case FawnBatchBuffer:
        if (id == output_id) return table->output;
        if (id == indirect_id) return table->indirect;
        if (id == readback_id) return table->readback;
        return NULL;
    }
    return NULL;
}

static const FawnBatchProcs native = {
    .create_encoder = wgpuDeviceCreateCommandEncoder,
    .begin_compute = wgpuCommandEncoderBeginComputePass,
    .end_compute = wgpuComputePassEncoderEnd,
    .release_compute = wgpuComputePassEncoderRelease,
    .set_pipeline = wgpuComputePassEncoderSetPipeline,
    .set_bind_group = wgpuComputePassEncoderSetBindGroup,
    .dispatch = wgpuComputePassEncoderDispatchWorkgroups,
    .dispatch_indirect = wgpuComputePassEncoderDispatchWorkgroupsIndirect,
    .copy_buffer = wgpuCommandEncoderCopyBufferToBuffer,
    .clear_buffer = wgpuCommandEncoderClearBuffer,
    .buffer_size = wgpuBufferGetSize,
    .finish = wgpuCommandEncoderFinish,
    .release_encoder = wgpuCommandEncoderRelease,
};

static WGPUCommandEncoder unexpected_encoder(WGPUDevice device,
    const WGPUCommandEncoderDescriptor *descriptor)
{
    (void)device;
    (void)descriptor;
    abort();
}

static void check_refusal(const uint8_t *packet, size_t size, state *s, resource_table *table,
    WGPUCommandBuffer sentinel, FawnBatchStatus expected)
{
    const unsigned before = table->lookups;
    FawnBatchProcs guard = native;
    guard.create_encoder = unexpected_encoder;
    WGPUCommandBuffer out = sentinel;
    assert(fawnEncodeCommandBatch(packet, size, s->device, &guard, resolve, table, &out) == expected);
    assert(out == sentinel);
    if (expected != FawnBatchUnknownResource) assert(table->lookups == before);
}

int main(int argc, char **argv)
{
    assert(argc == 2);
    consumer_line_output();
    uint8_t packet[2048];
    FILE *file = fopen(argv[1], "rb");
    assert(file);
    const size_t size = fread(packet, 1, sizeof(packet), file);
    assert(size > 32 && feof(file) && !ferror(file));
    assert(fclose(file) == 0);

    state s = {0};
    consumer_init(&s);
    resource_table table = {.device = s.device};
    table.output = buffer(&s, 16,
        WGPUBufferUsage_Storage | WGPUBufferUsage_CopySrc | WGPUBufferUsage_CopyDst);
    table.readback = buffer(&s, 16, WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead);
    table.indirect = buffer(&s, 16, WGPUBufferUsage_CopyDst | WGPUBufferUsage_Indirect);
    const uint32_t counts[] = {0, 4, 1, 1};
    wgpuQueueWriteBuffer(s.queue, table.indirect, 0, counts, sizeof(counts));
    table.compute = pipeline(&s,
        "@group(0) @binding(0) var<storage, read_write> out: array<u32>;"
        "@compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id: vec3u) {"
        "out[id.x] = out[id.x] + (2u * id.x + 3u); }");
    const WGPUBindGroupEntry entry = {.binding = 0, .buffer = table.output, .size = 16};
    table.bindings = group(&s, table.compute, &entry, 1);

    WGPUCommandBuffer out = NULL;
    assert(fawnEncodeCommandBatch(packet, size, s.device, &native, resolve, &table, &out)
        == FawnBatchSuccess);
    assert(out);
    wgpuQueueSubmit(s.queue, 1, &out);
    const uint32_t expected[] = {6, 10, 14, 0};
    assert(memcmp(map(&s, table.readback, 16), expected, sizeof(expected)) == 0);
    wgpuBufferUnmap(table.readback);
    printf("PASS JavaScript packet: dispatch, indirect dispatch, clear and copy matched %s\n",
        adapter_class_scope());

    for (size_t cut = 0; cut < size; ++cut) {
        check_refusal(packet, cut, &s, &table, out, FawnBatchInvalidPacket);
    }
    ++packet[4];
    check_refusal(packet, size, &s, &table, out, FawnBatchUnsupportedVersion);
    --packet[4];

    /* The final little-endian size presence field is three words from the end. */
    packet[size - 12] = 2;
    check_refusal(packet, size, &s, &table, out, FawnBatchInvalidPacket);
    packet[size - 12] = 0;
    /* Corrupt a multibyte encoder label. */
    const uint8_t initial = packet[20];
    packet[20] = 0xff;
    check_refusal(packet, size, &s, &table, out, FawnBatchInvalidPacket);
    packet[20] = initial;
    WGPUDevice owner = table.device;
    table.device = NULL;
    check_refusal(packet, size, &s, &table, out, FawnBatchUnknownResource);
    table.device = owner;
    WGPUComputePipeline compute = table.compute;
    table.compute = NULL;
    check_refusal(packet, size, &s, &table, out, FawnBatchUnknownResource);
    puts("PASS malformed or foreign packets cannot create an encoder or publish a handle");

    wgpuComputePipelineRelease(compute);
    wgpuCommandBufferRelease(out);
    wgpuBindGroupRelease(table.bindings);
    wgpuBufferRelease(table.readback);
    wgpuBufferRelease(table.indirect);
    wgpuBufferRelease(table.output);
    consumer_finish(&s);
}
