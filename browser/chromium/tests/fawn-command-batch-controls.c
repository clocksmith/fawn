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
    upload_id,
    texture_a_id,
    texture_b_id,
    query_set_id,
    query_result_id,
    image_result_id,
};

typedef struct resource_table {
    WGPUDevice device;
    WGPUComputePipeline compute;
    WGPUBindGroup bindings;
    WGPUBuffer output;
    WGPUBuffer indirect;
    WGPUBuffer readback;
    WGPUBuffer upload;
    WGPUTexture texture_a;
    WGPUTexture texture_b;
    WGPUQuerySet query_set;
    WGPUBuffer query_result;
    WGPUBuffer image_result;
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
        if (id == upload_id) return table->upload;
        if (id == query_result_id) return table->query_result;
        if (id == image_result_id) return table->image_result;
        return NULL;
    case FawnBatchTexture:
        if (id == texture_a_id) return table->texture_a;
        return id == texture_b_id ? table->texture_b : NULL;
    case FawnBatchRenderBundle:
    case FawnBatchRenderPipeline:
    case FawnBatchTextureView:
        return NULL;
    case FawnBatchQuerySet:
        return id == query_set_id ? table->query_set : NULL;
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
    .copy_buffer_to_texture = wgpuCommandEncoderCopyBufferToTexture,
    .copy_texture_to_buffer = wgpuCommandEncoderCopyTextureToBuffer,
    .copy_texture_to_texture = wgpuCommandEncoderCopyTextureToTexture,
    .resolve_query_set = wgpuCommandEncoderResolveQuerySet,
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

static size_t read_fixture(const char *path, uint8_t *packet, size_t capacity)
{
    FILE *file = fopen(path, "rb");
    assert(file);
    const size_t size = fread(packet, 1, capacity, file);
    assert(size > 32 && feof(file) && !ferror(file));
    assert(fclose(file) == 0);
    return size;
}

static void check_v1(uint8_t *packet, size_t size)
{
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

    FawnBatchProcs legacy = native;
    legacy.copy_buffer_to_texture = NULL;
    legacy.copy_texture_to_buffer = NULL;
    legacy.copy_texture_to_texture = NULL;
    legacy.resolve_query_set = NULL;
    WGPUCommandBuffer out = NULL;
    assert(fawnEncodeCommandBatch(packet, size, s.device, &legacy, resolve, &table, &out)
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
    packet[4] = 3;
    check_refusal(packet, size, &s, &table, out, FawnBatchUnsupportedVersion);
    packet[4] = 1;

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

static void check_v2(uint8_t *packet, size_t size)
{
    const WGPUFeatureName feature = WGPUFeatureName_TimestampQuery;
    state s = {0};
    consumer_init_features(&s, &feature, 1);
    resource_table table = {.device = s.device};
    table.output = buffer(&s, 16, WGPUBufferUsage_Storage | WGPUBufferUsage_CopySrc);
    table.readback = buffer(&s, 40, WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead);
    table.upload = buffer(&s, 272, WGPUBufferUsage_CopySrc | WGPUBufferUsage_CopyDst);
    table.image_result = buffer(&s, 272, WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead);
    table.query_result = buffer(&s, 272, WGPUBufferUsage_QueryResolve | WGPUBufferUsage_CopySrc);
    table.texture_a = texture(&s, WGPUTextureFormat_RGBA8Unorm,
        WGPUTextureUsage_CopyDst | WGPUTextureUsage_CopySrc, 1);
    table.texture_b = texture(&s, WGPUTextureFormat_RGBA8Unorm,
        WGPUTextureUsage_CopyDst | WGPUTextureUsage_CopySrc, 1);
    const WGPUQuerySetDescriptor query_desc = {.type = WGPUQueryType_Timestamp, .count = 3};
    table.query_set = wgpuDeviceCreateQuerySet(s.device, &query_desc);
    assert(table.query_set);

    uint8_t texels[272] = {0};
    const uint8_t first_row[] = {1, 2, 3, 4, 17, 19, 23, 29};
    const uint8_t second_row[] = {5, 6, 7, 8, 31, 37, 41, 43};
    memcpy(texels + 4, first_row, sizeof(first_row));
    memcpy(texels + 260, second_row, sizeof(second_row));
    wgpuQueueWriteBuffer(s.queue, table.upload, 0, texels, sizeof(texels));
    table.compute = pipeline(&s,
        "@group(0) @binding(0) var<storage, read_write> out: array<u32>;"
        "@compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id: vec3u) {"
        "out[id.x] = 3u * id.x + 5u; }");
    const WGPUBindGroupEntry entry = {.binding = 0, .buffer = table.output, .size = 16};
    table.bindings = group(&s, table.compute, &entry, 1);

    WGPUCommandBuffer out = NULL;
    assert(fawnEncodeCommandBatch(packet, size, s.device, &native, resolve, &table, &out)
        == FawnBatchSuccess);
    assert(out);
    wgpuQueueSubmit(s.queue, 1, &out);
    const uint8_t *image = map(&s, table.image_result, 272);
    const uint8_t pixel_one[] = {17, 19, 23, 29};
    const uint8_t pixel_two[] = {31, 37, 41, 43};
    assert(memcmp(image + 4, pixel_one, sizeof(pixel_one)) == 0);
    assert(memcmp(image + 260, pixel_two, sizeof(pixel_two)) == 0);
    wgpuBufferUnmap(table.image_result);
    const uint8_t *result = map(&s, table.readback, 40);
    uint64_t timestamps[3];
    memcpy(timestamps, result, sizeof(timestamps));
    assert(timestamps[0] != 0 && timestamps[1] > timestamps[0] && timestamps[2] >= timestamps[1]);
    const uint32_t expected[] = {5, 8, 11, 14};
    assert(memcmp(result + sizeof(timestamps), expected, sizeof(expected)) == 0);
    wgpuBufferUnmap(table.readback);
    printf("PASS v2 texture upload, texture-to-texture, download, timed passes and partial resolve %s\n",
        adapter_class_scope());

    for (size_t cut = 0; cut < size; ++cut) {
        check_refusal(packet, cut, &s, &table, out, FawnBatchInvalidPacket);
    }
    packet[4] = 1;
    check_refusal(packet, size, &s, &table, out, FawnBatchInvalidPacket);
    packet[4] = 2;
    /* Four header words, two empty labels, opcode and length, buffer info, texture aspect. */
    const size_t aspect_offset = (4 + 2 + 2 + 5 + 5) * sizeof(uint32_t);
    assert(packet[aspect_offset] == 1);
    packet[aspect_offset] = 4;
    check_refusal(packet, size, &s, &table, out, FawnBatchInvalidPacket);
    packet[aspect_offset] = 1;
    WGPUQuerySet queries = table.query_set;
    table.query_set = NULL;
    check_refusal(packet, size, &s, &table, out, FawnBatchUnknownResource);
    table.query_set = queries;
    FawnBatchProcs guard = native;
    guard.create_encoder = unexpected_encoder;
    guard.copy_texture_to_buffer = NULL;
    WGPUCommandBuffer unchanged = out;
    const unsigned before = table.lookups;
    assert(fawnEncodeCommandBatch(packet, size, s.device, &guard, resolve, &table, &unchanged)
        == FawnBatchProviderFailed);
    assert(unchanged == out && table.lookups == before);
    puts("PASS v2 rejects unsupported provider and malformed or unowned resources before encoding");

    wgpuCommandBufferRelease(out);
    wgpuBindGroupRelease(table.bindings);
    wgpuComputePipelineRelease(table.compute);
    wgpuQuerySetRelease(table.query_set);
    wgpuTextureRelease(table.texture_a);
    wgpuTextureRelease(table.texture_b);
    wgpuBufferRelease(table.query_result);
    wgpuBufferRelease(table.image_result);
    wgpuBufferRelease(table.upload);
    wgpuBufferRelease(table.readback);
    wgpuBufferRelease(table.output);
    consumer_finish(&s);
}

int main(int argc, char **argv)
{
    assert(argc == 2 || argc == 3);
    consumer_line_output();
    uint8_t packet[2048];
    size_t length = read_fixture(argv[1], packet, sizeof(packet));
    check_v1(packet, length);
    if (argc == 3) {
        length = read_fixture(argv[2], packet, sizeof(packet));
        check_v2(packet, length);
    }
}
