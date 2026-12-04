/* SPDX-License-Identifier: MIT */
/* Two independent Metal devices use one native allocation of read-only
 * "weights" while each keeps a private writable state buffer. Checks that the
 * allocation is one, that sharing adds no memory where a second upload adds
 * the full size, that both devices compute correctly from it, that every write
 * path is refused on both devices, and that destroying one device leaves the
 * other computing. */
#include "shared_weights_fixture.h"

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

    /* Refusals leave nothing shared and nothing sealed. */
    WGPUBuffer shared_b = NULL;
    WGPUBuffer mappable = buffer(&a, 64, WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst);
    assert(!doeNativeShareMetalBuffers(a.device, a.device, 1, &weights_a, &shared_b));
    assert(!doeNativeShareMetalBuffers(a.device, b.device, 1, &mappable, &shared_b));
    const WGPUBuffer mixed[] = {weights_a, mappable};
    WGPUBuffer mixed_out[2] = {NULL, NULL};
    assert(!doeNativeShareMetalBuffers(a.device, b.device, 2, mixed, mixed_out));
    const WGPUBuffer twice[] = {weights_a, weights_a};
    assert(!doeNativeShareMetalBuffers(a.device, b.device, 2, twice, mixed_out));
    assert(!shared_b && !mixed_out[0] && !mixed_out[1]);
    assert(wgpuBufferGetUsage(weights_a) & WGPUBufferUsage_CopyDst);
    wgpuBufferRelease(mappable);

    /* Share: one allocation, no new memory. */
    assert(doeNativeShareMetalBuffers(a.device, b.device, 1, &weights_a, &shared_b) && shared_b);
    const uint64_t after_share = footprint();
    assert(doeNativeMetalBufferAllocation(weights_a) &&
        doeNativeMetalBufferAllocation(weights_a) == doeNativeMetalBufferAllocation(shared_b));
    assert(wgpuBufferGetSize(shared_b) == WEIGHT_BYTES);

    /* Control: the stock path, where the second device uploads its own copy. */
    WGPUBuffer copy_b = upload_weights(&b, chunk);
    const uint64_t after_copy = footprint();
    assert(doeNativeMetalBufferAllocation(copy_b) != doeNativeMetalBufferAllocation(weights_a));
    wgpuBufferRelease(copy_b);
    work_done(&b);

    workspace wa = {0}, wb = {0};
    workspace_open(&wa, &a, weights_a, 0x1234567u);
    workspace_open(&wb, &b, shared_b, 0x89abcdefu);
    for (int step = 0; step < STEPS; step++) {
        workspace_step(&wa);
        workspace_step(&wb);
    }
    assert(memcmp(wa.expected, wb.expected, STATE_BYTES)); /* Private states differ. */

    /* In-place restore is a write path of its own: refused into a sealed buffer. */
    WGPUBuffer restore_source = buffer(&b, WEIGHT_BYTES, WGPUBufferUsage_Storage);
    work_done(&b);
    assert(!doeNativeSnapshotRestoreMetalBuffers(b.device, 1, &restore_source, &shared_b));
    wgpuBufferRelease(restore_source);
    expect_writes_refused(&a, weights_a);
    expect_writes_refused(&b, shared_b);
    workspace_step(&wa); /* Contents unchanged after the refused writes. */
    workspace_step(&wb);

    /* Lose the source device; the other keeps the allocation and its work. */
    const uintptr_t allocation = doeNativeMetalBufferAllocation(shared_b);
    workspace_close(&wa);
    wgpuBufferRelease(weights_a);
    wgpuDeviceDestroy(a.device);
    for (int step = 0; step < STEPS; step++) workspace_step(&wb);
    assert(doeNativeMetalBufferAllocation(shared_b) == allocation);
    const uint64_t after_loss = footprint();

    workspace_close(&wb);
    wgpuBufferRelease(shared_b);
    work_done(&b);
    const uint64_t after_release = footprint_at_most(after_loss - WEIGHT_BYTES / 2);
    assert(after_release + WEIGHT_BYTES / 2 <= after_loss); /* The last owner's release frees it. */

    printf("weights %.1f MiB\n", mib(WEIGHT_BYTES));
    printf("footprint MiB: base %.1f, device A loaded %.1f, shared to B %.1f, "
        "B own copy %.1f, A destroyed and B still computing %.1f, last owner released %.1f\n",
        mib(base), mib(after_a), mib(after_share), mib(after_copy), mib(after_loss), mib(after_release));
    printf("added by sharing %.1f MiB, added by a second upload %.1f MiB\n",
        mib(after_share) - mib(after_a), mib(after_copy) - mib(after_share));
    /* Sharing must cost far less than a copy; the copy must cost about its size. */
    assert(after_share < after_a + WEIGHT_BYTES / 8);
    assert(after_copy > after_share + WEIGHT_BYTES / 2);

    assert(!b.errors);
    wgpuQueueRelease(b.queue);
    wgpuDeviceRelease(b.device);
    wgpuAdapterRelease(b.adapter);
    wgpuInstanceRelease(b.instance);
    wgpuQueueRelease(a.queue);
    wgpuDeviceRelease(a.device);
    wgpuAdapterRelease(a.adapter);
    wgpuInstanceRelease(a.instance);
    free(chunk);
    puts("metal shared weights: one allocation, two devices, writes refused, survives device loss");
    return 0;
}
