/* SPDX-License-Identifier: MIT
 * Load one model tensor on two devices in the same process. Each arm uses a
 * fresh process. Verify actual Metal contents before and after device release. */
#import <Metal/Metal.h>
#include <CommonCrypto/CommonDigest.h>
#include "shared_weights_fixture.h"

int main(int argc, char **argv)
{
    if (argc != 4 || (strcmp(argv[3], "on") && strcmp(argv[3], "off"))) {
        fprintf(stderr, "usage: model-tensor TENSOR_FILE SHA256 on|off\n");
        return 2;
    }
    const bool sharing = !strcmp(argv[3], "on");
    NSData *tensor = [NSData dataWithContentsOfFile:[NSString stringWithUTF8String:argv[1]]];
    const size_t size = tensor.length;
    if (!tensor || size < 65536 || size > (128u << 20) || size % 4) {
        fprintf(stderr, "expected one 4-byte-aligned tensor between 64 KiB and 128 MiB\n");
        return 2;
    }
    uint8_t hash[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(tensor.bytes, (CC_LONG)size, hash);
    char digest[65];
    for (size_t i = 0; i < sizeof(hash); i++) snprintf(digest + i * 2, 3, "%02x", hash[i]);
    if (strcmp(digest, argv[2])) {
        fprintf(stderr, "tensor digest differs: %s\n", digest);
        return 2;
    }

    state devices[2] = {0};
    WGPUBuffer buffers[2];
    uintptr_t allocations[2];
    consumer_init(&devices[0]);
    consumer_init(&devices[1]);
    doeNativeShareListedUploads(sharing ? hash : NULL, sharing ? 1 : 0);
    const uint64_t before = footprint();
    for (size_t i = 0; i < 2; i++) {
        buffers[i] = buffer(&devices[i], size,
            WGPUBufferUsage_Storage | WGPUBufferUsage_CopySrc | WGPUBufferUsage_CopyDst);
        wgpuQueueWriteBuffer(devices[i].queue, buffers[i], 0, tensor.bytes, size);
        work_done(&devices[i]);
        allocations[i] = doeNativeMetalBufferAllocation(buffers[i]);
        id<MTLBuffer> actual = (id<MTLBuffer>)allocations[i];
        assert(actual && actual.length == size && !memcmp(tensor.bytes, actual.contents, size));
    }
    const int64_t delta = (int64_t)footprint() - (int64_t)before;
    assert((allocations[0] == allocations[1]) == sharing);
    wgpuBufferRelease(buffers[0]);
    consumer_finish(&devices[0]);
    id<MTLBuffer> remaining = (id<MTLBuffer>)doeNativeMetalBufferAllocation(buffers[1]);
    assert(remaining && !memcmp(tensor.bytes, remaining.contents, size));
    wgpuBufferRelease(buffers[1]);
    consumer_finish(&devices[1]);
    printf("sharing=%s tensor_bytes=%zu footprint_delta=%lld allocations=%d exact_readbacks=3 sha256=%s\n",
        argv[3], size, (long long)delta, sharing ? 1 : 2, digest);
    return 0;
}
