/* SPDX-License-Identifier: MIT */
/* Private copy on write. Two Metal devices share one allocation of "weights"
 * after the second adopted the first's. A page that later writes its buffer,
 * which is valid WebGPU, must not get an error and must not change what the
 * other device reads: the writer gets its own allocation holding the write.
 * Checked for a write through a writable storage binding and for a queue
 * write, with the other device computing against the reference throughout. */
#include "shared_weights_fixture.h"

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
    assert(doeNativeAdoptSharedMetalBuffers(a.device, b.device, 1, &weights_a, &weights_b));
    const uint64_t shared = footprint_at_most(0); /* Lowest settled reading with one allocation. */
    workspace_step(&wa);
    workspace_step(&wb);

    /* B writes through a writable storage binding: B leaves, A keeps the shared allocation. */
    expect_private_copy_on_write(&b, weights_b, weights_a, &wa, true);
    const uint64_t after_copy = footprint();
    assert(after_copy > shared + WEIGHT_BYTES / 2); /* The private copy costs about its size. */
    for (int step = 0; step < STEPS; step++) {
        workspace_step(&wa);
        workspace_step(&wb); /* Bind groups made before the copy follow B's private allocation. */
    }

    /* Share again, then A writes through the queue. */
    assert(doeNativeAdoptSharedMetalBuffers(a.device, b.device, 1, &weights_a, &weights_b));
    expect_private_copy_on_write(&a, weights_a, weights_b, &wb, false);
    for (int step = 0; step < STEPS; step++) {
        workspace_step(&wa);
        workspace_step(&wb);
    }
    assert(memcmp(wa.expected, wb.expected, STATE_BYTES));

    printf("footprint MiB: one shared allocation %.1f, after one device wrote %.1f\n", mib(shared), mib(after_copy));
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
    puts("metal shared weights private copy: a write gives the writer its own allocation, the other device is unchanged");
    return 0;
}
