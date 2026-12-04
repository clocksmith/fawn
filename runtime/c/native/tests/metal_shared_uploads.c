/* SPDX-License-Identifier: MIT */
/* Shared uploads: sharing happens at the upload, so a second copy of listed
 * weights is never resident. Two Metal devices each create a buffer and write
 * the same 96 MiB into it with one queue write, as two pages loading one
 * model do. With the bytes' hash listed, the second write joins the first
 * allocation: the footprint does not grow. Unlisted bytes are not shared. A
 * write while two share gives the writer a private copy; uploading the listed
 * bytes again rejoins; the sharing survives the first device; the last holder's
 * write is copied like any other, so a write costs the same shared or not. */
#include "shared_weights_fixture.h"
#include "../../common/include/doe_sha256.h"

static WGPUBuffer upload_whole(state *s, const uint32_t *words)
{
    WGPUBuffer weights = buffer(s, WEIGHT_BYTES,
        WGPUBufferUsage_Storage | WGPUBufferUsage_CopySrc | WGPUBufferUsage_CopyDst);
    wgpuQueueWriteBuffer(s->queue, weights, 0, words, WEIGHT_BYTES);
    return weights;
}

int main(void)
{
    consumer_line_output();
    uint32_t *words = malloc(WEIGHT_BYTES);
    assert(words);
    for (uint32_t i = 0; i < WEIGHT_WORDS; i++) words[i] = weight_word(i);
    uint8_t hash[32];
    doe_common_sha256((const unsigned char *)words, WEIGHT_BYTES, hash);
    state a = {0}, b = {0};
    consumer_init(&a);
    consumer_init(&b);

    /* Not listed yet: two uploads, two allocations. */
    WGPUBuffer unlisted_a = upload_whole(&a, words);
    WGPUBuffer unlisted_b = upload_whole(&b, words);
    assert(doeNativeMetalBufferAllocation(unlisted_a) != doeNativeMetalBufferAllocation(unlisted_b));
    wgpuBufferRelease(unlisted_a);
    wgpuBufferRelease(unlisted_b);
    work_done(&a);
    work_done(&b);

    doeNativeShareListedUploads(hash, 1);
    const uint64_t empty = footprint_at_most(0);
    WGPUBuffer weights_a = upload_whole(&a, words);
    const uint64_t one = footprint();
    WGPUBuffer weights_b = upload_whole(&b, words);
    const uint64_t two = footprint();
    uint64_t offered = 0, adopted = 0, bytes = 0;
    doeNativeSharedUploadCounts(&offered, &adopted, &bytes);
    assert(offered == 1 && adopted == 1 && bytes == WEIGHT_BYTES);
    const uintptr_t shared = doeNativeMetalBufferAllocation(weights_a);
    assert(shared && doeNativeMetalBufferAllocation(weights_b) == shared);
    assert(one > empty + WEIGHT_BYTES / 2);     /* The first upload costs its size. */
    assert(two < one + WEIGHT_BYTES / 8);       /* The second costs nothing like it. */

    /* Different bytes of the same size stay separate. */
    words[5] ^= 1u;
    WGPUBuffer other = upload_whole(&b, words);
    words[5] ^= 1u;
    assert(doeNativeMetalBufferAllocation(other) != shared);
    assert(first_word(&b, other) == weight_word(0));
    wgpuBufferRelease(other);

    workspace wa = {0}, wb = {0};
    workspace_open(&wa, &a, weights_a, 0x1234567u);
    workspace_open(&wb, &b, weights_b, 0x89abcdefu);
    for (int step = 0; step < STEPS; step++) {
        workspace_step(&wa);
        workspace_step(&wb);
    }

    /* Two share: B's write gives B a private copy and leaves A alone. */
    const uint32_t written = ~weight_word(0);
    wgpuQueueWriteBuffer(b.queue, weights_b, 0, &written, sizeof(written));
    assert(doeNativeMetalBufferAllocation(weights_b) != shared);
    assert(first_word(&b, weights_b) == written && first_word(&a, weights_a) == weight_word(0));
    workspace_step(&wa);
    /* Uploading the listed bytes again rejoins, and B's bind group follows. */
    wgpuQueueWriteBuffer(b.queue, weights_b, 0, words, WEIGHT_BYTES);
    assert(doeNativeMetalBufferAllocation(weights_b) == shared);
    workspace_step(&wb);

    /* The first uploader goes away entirely. */
    workspace_close(&wa);
    wgpuBufferRelease(weights_a);
    work_done(&a);
    wgpuQueueRelease(a.queue);
    wgpuDeviceRelease(a.device);
    wgpuAdapterRelease(a.adapter);
    wgpuInstanceRelease(a.instance);
    for (int step = 0; step < STEPS; step++) workspace_step(&wb);

    /* B is the last holder: its write still moves it to a copy. */
    wgpuQueueWriteBuffer(b.queue, weights_b, 0, &written, sizeof(written));
    assert(doeNativeMetalBufferAllocation(weights_b) != shared);
    assert(first_word(&b, weights_b) == written);

    printf("footprint MiB: before %.1f, one upload %.1f, second upload of the same listed bytes %.1f\n",
        mib(empty), mib(one), mib(two));
    assert(!b.errors);
    workspace_close(&wb);
    wgpuBufferRelease(weights_b);
    work_done(&b);
    wgpuQueueRelease(b.queue);
    wgpuDeviceRelease(b.device);
    wgpuAdapterRelease(b.adapter);
    wgpuInstanceRelease(b.instance);
    free(words);
    puts("metal shared uploads: the second upload of listed bytes joins the first allocation and survives the first device");
    return 0;
}
