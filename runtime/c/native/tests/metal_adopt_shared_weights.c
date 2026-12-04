/* SPDX-License-Identifier: MIT */
/* The browser case: two independent Metal devices have each already uploaded
 * the same "weights" and built bind groups on their own copy. The second
 * device then gives up its copy for the first device's allocation, in place.
 * Checks that the second copy's memory is returned, that the bind groups made
 * before the swap keep computing correctly, that buffers with different bytes
 * are refused, that every write path is refused afterwards, and that
 * destroying the first device leaves the second computing. */
#include "shared_weights_fixture.h"

enum { SMALL_BYTES = 64 * 1024 };

int main(void)
{
    consumer_line_output();
    uint32_t *chunk = malloc((size_t)CHUNK_WORDS * 4u);
    assert(chunk);
    state a = {0}, b = {0};
    consumer_init(&a);
    consumer_init(&b);
    assert(a.device != b.device && a.instance != b.instance);

    const uint64_t base = footprint();
    WGPUBuffer weights_a = upload_weights(&a, chunk);
    const uint64_t after_a = footprint();
    WGPUBuffer weights_b = upload_weights(&b, chunk);
    const uint64_t after_b = footprint();
    const uintptr_t own_allocation_b = doeNativeMetalBufferAllocation(weights_b);
    assert(own_allocation_b && own_allocation_b != doeNativeMetalBufferAllocation(weights_a));

    /* Both sessions are running on their own copies before anything is shared. */
    workspace wa = {0}, wb = {0};
    workspace_open(&wa, &a, weights_a, 0x1234567u);
    workspace_open(&wb, &b, weights_b, 0x89abcdefu);
    for (int step = 0; step < STEPS; step++) {
        workspace_step(&wa);
        workspace_step(&wb);
    }

    /* Different bytes are refused and leave the destination writable; the same
     * pair is accepted once its bytes agree. */
    uint32_t *small = malloc(SMALL_BYTES);
    assert(small);
    for (uint32_t i = 0; i < SMALL_BYTES / 4; i++) small[i] = weight_word(i);
    WGPUBuffer small_a = buffer(&a, SMALL_BYTES, WGPUBufferUsage_Storage | WGPUBufferUsage_CopyDst);
    WGPUBuffer small_b = buffer(&b, SMALL_BYTES, WGPUBufferUsage_Storage | WGPUBufferUsage_CopyDst);
    wgpuQueueWriteBuffer(a.queue, small_a, 0, small, SMALL_BYTES);
    small[SMALL_BYTES / 4 - 1] ^= 1u;
    wgpuQueueWriteBuffer(b.queue, small_b, 0, small, SMALL_BYTES);
    work_done(&a);
    work_done(&b);
    const uintptr_t small_own = doeNativeMetalBufferAllocation(small_b);
    assert(!doeNativeAdoptSharedMetalBuffers(a.device, b.device, 1, &small_a, &small_b));
    assert(doeNativeMetalBufferAllocation(small_b) == small_own);
    assert(wgpuBufferGetUsage(small_a) & wgpuBufferGetUsage(small_b) & WGPUBufferUsage_CopyDst);
    small[SMALL_BYTES / 4 - 1] ^= 1u;
    wgpuQueueWriteBuffer(b.queue, small_b, 0, small, SMALL_BYTES); /* Still writable: not sealed. */
    work_done(&b);
    assert(!b.errors);

    /* Other refusals: one device, sizes that differ, a pair refused inside a
     * list, a repeated destination. None changes anything. */
    assert(!doeNativeAdoptSharedMetalBuffers(b.device, b.device, 1, &weights_b, &weights_b));
    assert(!doeNativeAdoptSharedMetalBuffers(a.device, b.device, 1, &small_a, &weights_b));
    const WGPUBuffer mixed_sources[] = {weights_a, small_a};
    const WGPUBuffer mixed_destinations[] = {weights_b, weights_b};
    assert(!doeNativeAdoptSharedMetalBuffers(a.device, b.device, 2, mixed_sources, mixed_destinations));
    assert(doeNativeMetalBufferAllocation(weights_b) == own_allocation_b);
    assert(wgpuBufferGetUsage(weights_a) & wgpuBufferGetUsage(weights_b) & WGPUBufferUsage_CopyDst);

    /* Refused while the destination device has submitted work outstanding,
     * whether or not that work names the buffer; accepted once it is done. */
    enum { BUSY_STEPS = 16 };
    WGPUBuffer other_state = buffer(&b, STATE_BYTES, WGPUBufferUsage_Storage | WGPUBufferUsage_CopyDst);
    wgpuQueueWriteBuffer(b.queue, other_state, 0, wb.expected, STATE_BYTES);
    const WGPUBindGroupEntry other_entries[] = {
        {.binding=0,.buffer=small_b,.size=SMALL_BYTES},
        {.binding=1,.buffer=other_state,.size=STATE_BYTES}};
    WGPUBindGroup other = group(&b, wb.step, other_entries, 2);
    work_done(&b);
    for (int step = 0; step < BUSY_STEPS; step++) run_groups(&b, wb.step, other, STATE_WORDS / 64);
    assert(!doeNativeAdoptSharedMetalBuffers(a.device, b.device, 1, &weights_a, &weights_b));
    work_done(&b);
    wgpuBindGroupRelease(other);
    wgpuBufferRelease(other_state);
    for (int step = 0; step < BUSY_STEPS; step++) {
        run_groups(&b, wb.step, wb.group, STATE_WORDS / 64);
        reference_step(wb.expected);
    }
    assert(!doeNativeAdoptSharedMetalBuffers(a.device, b.device, 1, &weights_a, &weights_b));
    assert(doeNativeMetalBufferAllocation(weights_b) == own_allocation_b);
    assert(wgpuBufferGetUsage(weights_b) & WGPUBufferUsage_CopyDst);
    work_done(&b);

    /* Adopt both pairs at once. */
    const WGPUBuffer sources[] = {weights_a, small_a};
    const WGPUBuffer destinations[] = {weights_b, small_b};
    assert(doeNativeAdoptSharedMetalBuffers(a.device, b.device, 2, sources, destinations));
    assert(doeNativeMetalBufferAllocation(weights_b) == doeNativeMetalBufferAllocation(weights_a));
    assert(doeNativeMetalBufferAllocation(small_b) == doeNativeMetalBufferAllocation(small_a));
    assert(wgpuBufferGetSize(weights_b) == WEIGHT_BYTES);
    /* A second adoption of the same pair is refused: it is already one allocation. */
    assert(!doeNativeAdoptSharedMetalBuffers(a.device, b.device, 1, &weights_a, &weights_b));
    const uint64_t after_adopt = footprint_at_most(after_a + WEIGHT_BYTES / 8); /* Waits for a full return. */
    assert(after_adopt <= after_a + WEIGHT_BYTES / 4); /* The second copy's memory came back. */

    /* The bind groups made before the swap keep computing from the shared allocation. */
    for (int step = 0; step < STEPS; step++) {
        workspace_step(&wa);
        workspace_step(&wb);
    }
    assert(memcmp(wa.expected, wb.expected, STATE_BYTES)); /* Private states differ. */
    expect_writes_refused(&a, weights_a);
    expect_writes_refused(&b, weights_b);
    workspace_step(&wa);
    workspace_step(&wb);

    /* Lose the first device; the second keeps the allocation and its work. */
    const uintptr_t allocation = doeNativeMetalBufferAllocation(weights_b);
    workspace_close(&wa);
    wgpuBufferRelease(small_a);
    wgpuBufferRelease(weights_a);
    wgpuDeviceDestroy(a.device);
    for (int step = 0; step < STEPS; step++) workspace_step(&wb);
    assert(doeNativeMetalBufferAllocation(weights_b) == allocation);
    const uint64_t after_loss = footprint();

    workspace_close(&wb);
    wgpuBufferRelease(small_b);
    wgpuBufferRelease(weights_b);
    work_done(&b);
    const uint64_t after_release = footprint_at_most(after_loss - WEIGHT_BYTES / 2);
    assert(after_release + WEIGHT_BYTES / 2 <= after_loss);

    printf("weights %.1f MiB\n", mib(WEIGHT_BYTES));
    printf("footprint MiB: base %.1f, device A loaded %.1f, device B loaded its own copy %.1f, "
        "B adopted A's allocation %.1f, A destroyed and B still computing %.1f, last owner released %.1f\n",
        mib(base), mib(after_a), mib(after_b), mib(after_adopt), mib(after_loss), mib(after_release));
    printf("second copy cost %.1f MiB, returned by adopting %.1f MiB\n",
        mib(after_b) - mib(after_a), mib(after_b) - mib(after_adopt));
    assert(after_b > after_a + WEIGHT_BYTES / 2);

    assert(!b.errors);
    wgpuQueueRelease(b.queue);
    wgpuDeviceRelease(b.device);
    wgpuAdapterRelease(b.adapter);
    wgpuInstanceRelease(b.instance);
    wgpuQueueRelease(a.queue);
    wgpuDeviceRelease(a.device);
    wgpuAdapterRelease(a.adapter);
    wgpuInstanceRelease(a.instance);
    free(small);
    free(chunk);
    puts("metal adopt shared weights: second copy returned in place, earlier bind groups still correct, "
        "different bytes refused, writes refused, survives device loss");
    return 0;
}
