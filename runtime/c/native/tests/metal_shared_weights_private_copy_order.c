/* SPDX-License-Identifier: MIT */
/* Private copy on write, ordering. The copy swaps the writer's allocation
 * while that device may hold commands that are recorded but not submitted, or
 * submitted and still running. Queue order must hold through the swap:
 *   1. a command buffer finished before a queue write and submitted after it
 *      reads the written bytes;
 *   2. in one command buffer, a pass before the writing pass reads the old
 *      bytes and a copy after it reads the new ones;
 *   3. steps submitted and not yet finished when the write arrives compute
 *      against the old bytes.
 * The other device computes against the reference throughout. */
#include "shared_weights_fixture.h"

enum { IN_FLIGHT = 24 };

static WGPUBuffer small_readback(state *s)
{
    return buffer(s, 16, WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead);
}
static uint32_t read_word(state *s, WGPUBuffer readback)
{
    uint32_t word;
    memcpy(&word, map(s, readback, 16), sizeof(word));
    wgpuBufferUnmap(readback);
    wgpuBufferRelease(readback);
    return word;
}
static void expect_state(workspace *w)
{
    state *s = w->s;
    WGPUBuffer readback = buffer(s, STATE_BYTES, WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead);
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, w->state_buffer, 0, readback, 0, STATE_BYTES);
    submit(s, encoder);
    assert(!memcmp(map(s, readback, STATE_BYTES), w->expected, STATE_BYTES));
    wgpuBufferUnmap(readback);
    wgpuBufferRelease(readback);
    work_done(s);
}
static void share(state *a, state *b, WGPUBuffer *weights_a, WGPUBuffer *weights_b)
{
    work_done(a);
    work_done(b);
    assert(doeNativeAdoptSharedMetalBuffers(a->device, b->device, 1, weights_a, weights_b));
    assert(doeNativeMetalBufferAllocation(*weights_a) == doeNativeMetalBufferAllocation(*weights_b));
}
static void restore(state *s, WGPUBuffer weights)
{
    uint32_t original[64];
    for (uint32_t i = 0; i < 64; i++) original[i] = weight_word(i);
    wgpuQueueWriteBuffer(s->queue, weights, 0, original, sizeof(original));
    work_done(s);
}

int main(void)
{
    consumer_line_output();
    uint32_t *chunk = malloc((size_t)CHUNK_WORDS * 4u);
    assert(chunk);
    state a = {0}, b = {0};
    consumer_init(&a);
    consumer_init(&b);
    WGPUBuffer weights_a = upload_weights(&a, chunk);
    WGPUBuffer weights_b = upload_weights(&b, chunk);
    workspace wa = {0}, wb = {0};
    workspace_open(&wa, &a, weights_a, 0x1234567u);
    workspace_open(&wb, &b, weights_b, 0x89abcdefu);
    workspace_step(&wa);
    workspace_step(&wb);
    const uint32_t original = weight_word(0), written = ~original;

    /* 1. Finished before the write, submitted after it. */
    share(&a, &b, &weights_a, &weights_b);
    const uintptr_t shared = doeNativeMetalBufferAllocation(weights_a);
    WGPUBuffer late = small_readback(&b);
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(b.device, NULL);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, weights_b, 0, late, 0, 16);
    WGPUCommandBuffer held = wgpuCommandEncoderFinish(encoder, NULL);
    assert(held);
    wgpuCommandEncoderRelease(encoder);
    wgpuQueueWriteBuffer(b.queue, weights_b, 0, &written, sizeof(written));
    assert(doeNativeMetalBufferAllocation(weights_b) != shared);
    wgpuQueueSubmit(b.queue, 1, &held);
    wgpuCommandBufferRelease(held);
    assert(read_word(&b, late) == written);
    assert(first_word(&a, weights_a) == original);
    workspace_step(&wa);
    restore(&b, weights_b);
    workspace_step(&wb);

    /* 2. One command buffer: read pass, writing pass, copy. */
    share(&a, &b, &weights_a, &weights_b);
    WGPUComputePipeline writer = pipeline(&b, WRITER_WGSL);
    const WGPUBindGroupEntry entry = {.binding=0,.buffer=weights_b,.size=WEIGHT_BYTES};
    WGPUBindGroup writer_group = group(&b, writer, &entry, 1);
    WGPUBuffer after = small_readback(&b);
    encoder = wgpuDeviceCreateCommandEncoder(b.device, NULL);
    WGPUComputePassEncoder pass = wgpuCommandEncoderBeginComputePass(encoder, NULL);
    wgpuComputePassEncoderSetPipeline(pass, wb.step);
    wgpuComputePassEncoderSetBindGroup(pass, 0, wb.group, 0, NULL);
    wgpuComputePassEncoderDispatchWorkgroups(pass, STATE_WORDS / 64, 1, 1);
    wgpuComputePassEncoderEnd(pass);
    wgpuComputePassEncoderRelease(pass);
    pass = wgpuCommandEncoderBeginComputePass(encoder, NULL);
    wgpuComputePassEncoderSetPipeline(pass, writer);
    wgpuComputePassEncoderSetBindGroup(pass, 0, writer_group, 0, NULL);
    wgpuComputePassEncoderDispatchWorkgroups(pass, 1, 1, 1);
    wgpuComputePassEncoderEnd(pass);
    wgpuComputePassEncoderRelease(pass);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, weights_b, 0, after, 0, 16);
    submit(&b, encoder);
    reference_step(wb.expected); /* The read pass ran against the old bytes. */
    assert(read_word(&b, after) == 0xdeadbeefu);
    expect_state(&wb);
    assert(doeNativeMetalBufferAllocation(weights_b) != doeNativeMetalBufferAllocation(weights_a));
    assert(first_word(&a, weights_a) == original);
    workspace_step(&wa);
    wgpuBindGroupRelease(writer_group);
    wgpuComputePipelineRelease(writer);
    restore(&b, weights_b);
    workspace_step(&wb);

    /* 3. The write arrives while earlier steps on both devices are still running. */
    share(&a, &b, &weights_a, &weights_b);
    for (int step = 0; step < IN_FLIGHT; step++) {
        run_groups(&b, wb.step, wb.group, STATE_WORDS / 64);
        reference_step(wb.expected);
        run_groups(&a, wa.step, wa.group, STATE_WORDS / 64);
        reference_step(wa.expected);
    }
    wgpuQueueWriteBuffer(b.queue, weights_b, 0, &written, sizeof(written));
    assert(doeNativeMetalBufferAllocation(weights_b) != doeNativeMetalBufferAllocation(weights_a));
    expect_state(&wb);
    expect_state(&wa);
    assert(first_word(&b, weights_b) == written);
    assert(first_word(&a, weights_a) == original);
    restore(&b, weights_b);
    workspace_step(&wb);
    workspace_step(&wa);

    assert(!a.errors && !b.errors);
    workspace_close(&wa);
    workspace_close(&wb);
    wgpuBufferRelease(weights_a);
    wgpuBufferRelease(weights_b);
    work_done(&a);
    work_done(&b);
    wgpuQueueRelease(b.queue);
    wgpuDeviceRelease(b.device);
    wgpuAdapterRelease(b.adapter);
    wgpuInstanceRelease(b.instance);
    wgpuQueueRelease(a.queue);
    wgpuDeviceRelease(a.device);
    wgpuAdapterRelease(a.adapter);
    wgpuInstanceRelease(a.instance);
    free(chunk);
    puts("metal shared weights private copy order: recorded and running commands keep queue order through the copy");
    return 0;
}
