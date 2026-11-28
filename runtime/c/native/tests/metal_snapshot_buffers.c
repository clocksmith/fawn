/* SPDX-License-Identifier: MIT */
#include "consumer.h"
#include "doe_native_snapshot.h"

enum { BUFFER_COUNT = 3, WORD_COUNT = 4 };

static void verify(state *s, WGPUComputePipeline reader, const WGPUBuffer *buffers,
    uint32_t expected[BUFFER_COUNT][WORD_COUNT])
{
    WGPUBuffer output = buffer(s, BUFFER_COUNT * WORD_COUNT * sizeof(uint32_t),
        WGPUBufferUsage_Storage | WGPUBufferUsage_CopySrc);
    WGPUBuffer readback = buffer(s, wgpuBufferGetSize(output), WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead);
    WGPUBindGroupEntry entries[] = {
        {.binding=0,.buffer=buffers[0],.size=WGPU_WHOLE_SIZE},
        {.binding=1,.buffer=buffers[1],.size=WGPU_WHOLE_SIZE},
        {.binding=2,.buffer=buffers[2],.size=WGPU_WHOLE_SIZE},
        {.binding=3,.buffer=output,.size=WGPU_WHOLE_SIZE}
    };
    WGPUBindGroup bindings = group(s, reader, entries, sizeof(entries) / sizeof(entries[0]));
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    dispatch(encoder, reader, bindings);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, output, 0, readback, 0, wgpuBufferGetSize(output));
    submit(s, encoder);
    const size_t size = BUFFER_COUNT * sizeof(expected[0]);
    assert(!memcmp(map(s, readback, size), expected, size));
    wgpuBufferUnmap(readback);
    wgpuBindGroupRelease(bindings);
    wgpuBufferRelease(readback);
    wgpuBufferRelease(output);
    work_done(s);
}

static void refuse(state *s, WGPUBuffer live, WGPUBuffer bad)
{
    WGPUBuffer sources[] = {live, bad};
    WGPUBuffer out[] = {live, live};
    assert(!doeNativeSnapshotCloneMetalBuffers(s->device, 2, sources, out));
    assert(out[0] == live && out[1] == live);
}

int main(void)
{
    consumer_line_output();
    state s = {0};
    consumer_init(&s);
    const WGPUBufferUsage usage = WGPUBufferUsage_CopyDst | WGPUBufferUsage_Storage;
    uint32_t original[BUFFER_COUNT][WORD_COUNT] = {{1, 2, 3, 4}, {5, 6, 7, 8}, {9, 10, 11, 12}};
    uint32_t child[BUFFER_COUNT][WORD_COUNT];
    memcpy(child, original, sizeof(child));
    WGPUBuffer sources[BUFFER_COUNT];
    WGPUBuffer clones[BUFFER_COUNT] = {0};
    for (size_t i = 0; i < BUFFER_COUNT; ++i) {
        sources[i] = buffer(&s, sizeof(original[i]), usage);
        wgpuQueueWriteBuffer(s.queue, sources[i], 0, original[i], sizeof(original[i]));
    }
    WGPUBufferDescriptor mapped_descriptor = {.size=16,.usage=usage,.mappedAtCreation=WGPU_TRUE};
    WGPUBuffer mapped_source = wgpuDeviceCreateBuffer(s.device, &mapped_descriptor);
    assert(mapped_source);
    refuse(&s, sources[0], mapped_source);
    wgpuBufferUnmap(mapped_source);
    wgpuBufferRelease(mapped_source);
    WGPUBuffer destroyed = buffer(&s, 16, usage);
    wgpuBufferDestroy(destroyed);
    refuse(&s, sources[0], destroyed);
    wgpuBufferRelease(destroyed);
    refuse(&s, sources[0], NULL);
    work_done(&s);

    assert(doeNativeSnapshotCloneMetalBuffers(s.device, BUFFER_COUNT, sources, clones));
    work_done(&s);
    for (size_t i = 0; i < BUFFER_COUNT; ++i) {
        assert(clones[i] && clones[i] != sources[i]);
        assert(wgpuBufferGetSize(clones[i]) == sizeof(original[i]));
        assert(wgpuBufferGetUsage(clones[i]) == usage);
    }

    WGPUComputePipeline reader = pipeline(&s,
        "@group(0) @binding(0) var<storage,read> a: array<u32>;"
        "@group(0) @binding(1) var<storage,read> b: array<u32>;"
        "@group(0) @binding(2) var<storage,read> c: array<u32>;"
        "@group(0) @binding(3) var<storage,read_write> out: array<u32>;"
        "@compute @workgroup_size(4) fn main(@builtin(local_invocation_index) i:u32) {"
        "out[i] = a[i]; out[4u+i] = b[i]; out[8u+i] = c[i]; }");
    verify(&s, reader, sources, original);
    verify(&s, reader, clones, child);

    WGPUComputePipeline update = pipeline(&s,
        "@group(0) @binding(0) var<storage,read_write> values: array<u32>;"
        "@compute @workgroup_size(4) fn main(@builtin(local_invocation_index) i:u32) { values[i] += 10u; }");
    WGPUBindGroupEntry entry = {.binding=0,.buffer=clones[0],.size=WGPU_WHOLE_SIZE};
    WGPUBindGroup binding = group(&s, update, &entry, 1);
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s.device, NULL);
    dispatch(encoder, update, binding);
    submit(&s, encoder);
    for (size_t i = 0; i < WORD_COUNT; ++i) child[0][i] += 10;
    verify(&s, reader, clones, child);
    verify(&s, reader, sources, original);

    original[1][0] = 42;
    wgpuQueueWriteBuffer(s.queue, sources[1], 0, original[1], sizeof(original[1][0]));
    verify(&s, reader, sources, original);
    verify(&s, reader, clones, child);
    wgpuBindGroupRelease(binding);
    wgpuComputePipelineRelease(update);
    wgpuComputePipelineRelease(reader);
    for (size_t i = 0; i < BUFFER_COUNT; ++i) {
        wgpuBufferRelease(sources[i]);
        wgpuBufferRelease(clones[i]);
    }
    consumer_finish(&s);
    printf("PASS Metal buffer capture: exact GPU readback, independent source and child writes, atomic refusal %s\n",
        adapter_class_scope());
    return 0;
}
