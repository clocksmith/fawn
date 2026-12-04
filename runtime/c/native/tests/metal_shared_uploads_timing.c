/* SPDX-License-Identifier: MIT */
/* What a page could time. Sharing by content changes how long two calls take,
 * and a page can measure both: the upload of listed bytes (no copy when another
 * device already holds them) and the first write to its own buffer afterwards
 * (a private copy when another device shares it). This prints the medians so
 * the size of the signal is a number. It asserts nothing about timing. */
#include "shared_weights_fixture.h"
#include "../../common/include/doe_sha256.h"

enum { ROUNDS = 15 };

static double now_ms(void)
{
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (double)t.tv_sec * 1e3 + (double)t.tv_nsec / 1e6;
}
static int by_value(const void *a, const void *b)
{
    const double x = *(const double *)a, y = *(const double *)b;
    return x < y ? -1 : x > y;
}
static void report(const char *label, double *ms)
{
    qsort(ms, ROUNDS, sizeof(*ms), by_value);
    printf("%-58s median %7.2f ms  (min %7.2f, max %7.2f)\n", label, ms[ROUNDS / 2], ms[0], ms[ROUNDS - 1]);
}
/* Upload: create, one whole write, wait for the queue. The page-visible span. */
static WGPUBuffer timed_upload(state *s, const uint32_t *words, double *ms)
{
    const double start = now_ms();
    WGPUBuffer weights = buffer(s, WEIGHT_BYTES,
        WGPUBufferUsage_Storage | WGPUBufferUsage_CopySrc | WGPUBufferUsage_CopyDst);
    wgpuQueueWriteBuffer(s->queue, weights, 0, words, WEIGHT_BYTES);
    work_done(s);
    *ms = now_ms() - start;
    return weights;
}
static double timed_small_write(state *s, WGPUBuffer weights, const uint32_t *words)
{
    const double start = now_ms();
    wgpuQueueWriteBuffer(s->queue, weights, 0, words, 4);
    work_done(s);
    return now_ms() - start;
}
static void drop(state *s, WGPUBuffer weights)
{
    wgpuBufferRelease(weights);
    work_done(s);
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
    double off[ROUNDS], alone[ROUNDS], held[ROUNDS], write_alone[ROUNDS], write_shared[ROUNDS], write_plain[ROUNDS];

    for (int round = 0; round < ROUNDS; round++) { /* Sharing off: the baseline upload and write. */
        WGPUBuffer w = timed_upload(&b, words, &off[round]);
        write_plain[round] = timed_small_write(&b, w, words);
        drop(&b, w);
    }
    doeNativeShareListedUploads(hash, 1);
    for (int round = 0; round < ROUNDS; round++) {
        /* Nobody else holds the bytes. */
        WGPUBuffer w = timed_upload(&b, words, &alone[round]);
        write_alone[round] = timed_small_write(&b, w, words);
        drop(&b, w);
        /* Device A holds them first. */
        double ignored;
        WGPUBuffer held_by_a = timed_upload(&a, words, &ignored);
        w = timed_upload(&b, words, &held[round]);
        assert(doeNativeMetalBufferAllocation(w) == doeNativeMetalBufferAllocation(held_by_a));
        write_shared[round] = timed_small_write(&b, w, words);
        drop(&b, w);
        drop(&a, held_by_a);
    }
    printf("96 MiB of listed bytes, %d rounds each\n", ROUNDS);
    report("upload, sharing off", off);
    report("upload, sharing on, no other device holds the bytes", alone);
    report("upload, sharing on, another device holds the bytes", held);
    report("first 4-byte write, sharing off", write_plain);
    report("first 4-byte write, sharing on, sole holder", write_alone);
    report("first 4-byte write, sharing on, another device shares", write_shared);
    assert(!a.errors && !b.errors);
    free(words);
    return 0;
}
