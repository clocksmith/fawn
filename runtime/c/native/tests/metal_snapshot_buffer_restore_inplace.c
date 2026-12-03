/* SPDX-License-Identifier: MIT */
/* Native Metal 6-step bit-exact in-place restore proof for a live storage
 * buffer created with WGPUBufferUsage_Storage ONLY (no CopySrc / CopyDst). */
#include "consumer.h"
#include "doe_native_snapshot.h"
#include <stdio.h>

enum {
    WORDS = 256,
    BUF_BYTES = WORDS * sizeof(uint32_t),
    STEPS = 6,
};

static uint64_t fnv1a64(const void *data, size_t len)
{
    const uint8_t *p = (const uint8_t *)data;
    uint64_t h = 14695981039346656037ULL;
    for (size_t i = 0; i < len; i++) {
        h ^= (uint64_t)p[i];
        h *= 1099511628211ULL;
    }
    return h;
}

static uint64_t dump_buffer(state *s, WGPUComputePipeline dumper, WGPUBindGroup dump_bg,
    WGPUBuffer dump_buf, uint32_t out_words[WORDS])
{
    WGPUBuffer readback = buffer(s, BUF_BYTES, WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead);
    WGPUCommandEncoder enc = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    WGPUComputePassEncoder pass = wgpuCommandEncoderBeginComputePass(enc, NULL);
    wgpuComputePassEncoderSetPipeline(pass, dumper);
    wgpuComputePassEncoderSetBindGroup(pass, 0, dump_bg, 0, NULL);
    wgpuComputePassEncoderDispatchWorkgroups(pass, WORDS, 1, 1);
    wgpuComputePassEncoderEnd(pass);
    wgpuComputePassEncoderRelease(pass);
    wgpuCommandEncoderCopyBufferToBuffer(enc, dump_buf, 0, readback, 0, BUF_BYTES);
    submit(s, enc);
    const void *mapped = map(s, readback, BUF_BYTES);
    memcpy(out_words, mapped, BUF_BYTES);
    wgpuBufferUnmap(readback);
    wgpuBufferRelease(readback);
    work_done(s);
    return fnv1a64(out_words, BUF_BYTES);
}

static void run_step(state *s, WGPUComputePipeline step_a, WGPUBindGroup bg_a,
    WGPUComputePipeline step_b, WGPUBindGroup bg_b)
{
    WGPUCommandEncoder enc = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    WGPUComputePassEncoder p1 = wgpuCommandEncoderBeginComputePass(enc, NULL);
    wgpuComputePassEncoderSetPipeline(p1, step_a);
    wgpuComputePassEncoderSetBindGroup(p1, 0, bg_a, 0, NULL);
    wgpuComputePassEncoderDispatchWorkgroups(p1, WORDS, 1, 1);
    wgpuComputePassEncoderEnd(p1);
    wgpuComputePassEncoderRelease(p1);

    WGPUComputePassEncoder p2 = wgpuCommandEncoderBeginComputePass(enc, NULL);
    wgpuComputePassEncoderSetPipeline(p2, step_b);
    wgpuComputePassEncoderSetBindGroup(p2, 0, bg_b, 0, NULL);
    wgpuComputePassEncoderDispatchWorkgroups(p2, WORDS, 1, 1);
    wgpuComputePassEncoderEnd(p2);
    wgpuComputePassEncoderRelease(p2);
    submit(s, enc);
    work_done(s);
}

int main(void)
{
    consumer_line_output();
    state s = {0};
    consumer_init(&s);

    /* Live state buffer created with WGPUBufferUsage_Storage ONLY (no CopySrc / CopyDst). */
    WGPUBuffer live_buf = buffer(&s, BUF_BYTES, WGPUBufferUsage_Storage);
    WGPUBuffer scratch_buf = buffer(&s, BUF_BYTES, WGPUBufferUsage_Storage);
    assert(wgpuBufferGetUsage(live_buf) == WGPUBufferUsage_Storage);
    assert((wgpuBufferGetUsage(live_buf) & (WGPUBufferUsage_CopySrc | WGPUBufferUsage_CopyDst)) == 0);

    WGPUBuffer dump_buf = buffer(&s, BUF_BYTES, WGPUBufferUsage_Storage | WGPUBufferUsage_CopySrc);

    WGPUComputePipeline seed_pipe = pipeline(&s,
        "@group(0) @binding(0) var<storage, read_write> dst: array<u32>;"
        "@compute @workgroup_size(1) fn main(@builtin(global_invocation_id) gid: vec3u) {"
        "  let i = gid.x;"
        "  dst[i] = (i * 2654435761u) ^ 0x9e3779b9u;"
        "}");

    /* Step part A: read live_buf + neighbors, write deterministic mix into scratch_buf. */
    WGPUComputePipeline step_a = pipeline(&s,
        "@group(0) @binding(0) var<storage, read> src: array<u32>;"
        "@group(0) @binding(1) var<storage, read_write> dst: array<u32>;"
        "@compute @workgroup_size(1) fn main(@builtin(global_invocation_id) gid: vec3u) {"
        "  let i = gid.x;"
        "  let c = src[i];"
        "  let r = src[(i + 1u) & 255u];"
        "  let d = src[(i + 17u) & 255u];"
        "  dst[i] = ((c * 1664525u + r + (d >> 3u) + 1013904223u) ^ (c >> 13u));"
        "}");

    /* Step part B: copy scratch_buf back into live_buf via compute (no CopySrc/CopyDst). */
    WGPUComputePipeline step_b = pipeline(&s,
        "@group(0) @binding(0) var<storage, read> src: array<u32>;"
        "@group(0) @binding(1) var<storage, read_write> dst: array<u32>;"
        "@compute @workgroup_size(1) fn main(@builtin(global_invocation_id) gid: vec3u) {"
        "  dst[gid.x] = src[gid.x];"
        "}");

    /* Full buffer readback via compute shader so live_buf never needs CopySrc. */
    WGPUComputePipeline dump_pipe = pipeline(&s,
        "@group(0) @binding(0) var<storage, read> src: array<u32>;"
        "@group(0) @binding(1) var<storage, read_write> out: array<u32>;"
        "@compute @workgroup_size(1) fn main(@builtin(global_invocation_id) gid: vec3u) {"
        "  out[gid.x] = src[gid.x];"
        "}");

    /* Mutate 1 word in an arbitrary storage buffer (for Control 2: altered clone). */
    WGPUComputePipeline mutate_pipe = pipeline(&s,
        "@group(0) @binding(0) var<storage, read_write> dst: array<u32>;"
        "@compute @workgroup_size(1) fn main() {"
        "  dst[83u] = dst[83u] ^ 0xdeadbeefu;"
        "}");

    WGPUBindGroup seed_bg = group(&s, seed_pipe, (const WGPUBindGroupEntry[]){
        {.binding = 0, .buffer = live_buf, .size = BUF_BYTES}}, 1);
    WGPUBindGroup bg_a = group(&s, step_a, (const WGPUBindGroupEntry[]){
        {.binding = 0, .buffer = live_buf, .size = BUF_BYTES},
        {.binding = 1, .buffer = scratch_buf, .size = BUF_BYTES}}, 2);
    WGPUBindGroup bg_b = group(&s, step_b, (const WGPUBindGroupEntry[]){
        {.binding = 0, .buffer = scratch_buf, .size = BUF_BYTES},
        {.binding = 1, .buffer = live_buf, .size = BUF_BYTES}}, 2);
    WGPUBindGroup dump_bg = group(&s, dump_pipe, (const WGPUBindGroupEntry[]){
        {.binding = 0, .buffer = live_buf, .size = BUF_BYTES},
        {.binding = 1, .buffer = dump_buf, .size = BUF_BYTES}}, 2);

    /* Seed initial state into live_buf. */
    {
        WGPUCommandEncoder enc = wgpuDeviceCreateCommandEncoder(s.device, NULL);
        WGPUComputePassEncoder pass = wgpuCommandEncoderBeginComputePass(enc, NULL);
        wgpuComputePassEncoderSetPipeline(pass, seed_pipe);
        wgpuComputePassEncoderSetBindGroup(pass, 0, seed_bg, 0, NULL);
        wgpuComputePassEncoderDispatchWorkgroups(pass, WORDS, 1, 1);
        wgpuComputePassEncoderEnd(pass);
        wgpuComputePassEncoderRelease(pass);
        submit(&s, enc);
        work_done(&s);
    }

    uint32_t seed_words[WORDS];
    const uint64_t seed_hash = dump_buffer(&s, dump_pipe, dump_bg, dump_buf, seed_words);
    printf("seed=0x%016llx\n", (unsigned long long)seed_hash);

    /* Capture live_buf (Storage ONLY, no CopySrc/CopyDst) into two checkpoint clones. */
    WGPUBuffer ckpt_buf = NULL;
    WGPUBuffer altered_ckpt = NULL;
    assert(doeNativeSnapshotCloneMetalBuffers(s.device, 1, &live_buf, &ckpt_buf) == 1);
    work_done(&s);
    assert(doeNativeSnapshotCloneMetalBuffers(s.device, 1, &live_buf, &altered_ckpt) == 1);
    work_done(&s);
    assert(ckpt_buf && altered_ckpt && ckpt_buf != live_buf && altered_ckpt != live_buf);
    assert(wgpuBufferGetUsage(ckpt_buf) == WGPUBufferUsage_Storage);

    /* Advance 6 steps from initial state and record full-buffer hashes & bytes. */
    uint32_t orig_words[STEPS][WORDS];
    uint64_t orig_hashes[STEPS];
    for (int k = 0; k < STEPS; k++) {
        run_step(&s, step_a, bg_a, step_b, bg_b);
        orig_hashes[k] = dump_buffer(&s, dump_pipe, dump_bg, dump_buf, orig_words[k]);
        printf("baseline[%d]=0x%016llx\n", k, (unsigned long long)orig_hashes[k]);
    }

    /* Control 1 (skip restore): next 6 steps must diverge from orig_hashes[0..5]. */
    uint32_t skip_last_words[WORDS];
    uint64_t skip_last_hash = 0;
    for (int k = 0; k < STEPS; k++) {
        run_step(&s, step_a, bg_a, step_b, bg_b);
        skip_last_hash = dump_buffer(&s, dump_pipe, dump_bg, dump_buf, skip_last_words);
        printf("skip_restore[%d]=0x%016llx\n", k, (unsigned long long)skip_last_hash);
        assert(skip_last_hash != orig_hashes[k]);
    }

    /* Refusal controls: wrong size, duplicate destination, aliased src == dst,
     * cross-aliased src[0] == dst[1], null handle, count == 0, destroyed buffer.
     * All must return 0 and leave live_buf bit-for-bit untouched. */
    {
        WGPUBuffer wrong_size = buffer(&s, BUF_BYTES / 2, WGPUBufferUsage_Storage);
        WGPUBuffer destroyed = buffer(&s, BUF_BYTES, WGPUBufferUsage_Storage);
        wgpuBufferDestroy(destroyed);
        WGPUBuffer null_buf = NULL;

        assert(doeNativeSnapshotRestoreMetalBuffers(s.device, 0, &ckpt_buf, &live_buf) == 0);
        assert(doeNativeSnapshotRestoreMetalBuffers(s.device, 1, NULL, &live_buf) == 0);
        assert(doeNativeSnapshotRestoreMetalBuffers(s.device, 1, &ckpt_buf, NULL) == 0);
        assert(doeNativeSnapshotRestoreMetalBuffers(s.device, 1, &null_buf, &live_buf) == 0);
        assert(doeNativeSnapshotRestoreMetalBuffers(s.device, 1, &ckpt_buf, &null_buf) == 0);
        assert(doeNativeSnapshotRestoreMetalBuffers(s.device, 1, &wrong_size, &live_buf) == 0);
        assert(doeNativeSnapshotRestoreMetalBuffers(s.device, 1, &live_buf, &live_buf) == 0);
        assert(doeNativeSnapshotRestoreMetalBuffers(s.device, 1, &destroyed, &live_buf) == 0);
        assert(doeNativeSnapshotRestoreMetalBuffers(s.device, 1, &ckpt_buf, &destroyed) == 0);

        WGPUBuffer dup_src[2] = {ckpt_buf, altered_ckpt};
        WGPUBuffer dup_dst[2] = {live_buf, live_buf};
        assert(doeNativeSnapshotRestoreMetalBuffers(s.device, 2, dup_src, dup_dst) == 0);

        WGPUBuffer cross_src[2] = {ckpt_buf, scratch_buf};
        WGPUBuffer cross_dst[2] = {live_buf, ckpt_buf};
        assert(doeNativeSnapshotRestoreMetalBuffers(s.device, 2, cross_src, cross_dst) == 0);

        uint32_t after_refuse[WORDS];
        uint64_t after_refuse_hash = dump_buffer(&s, dump_pipe, dump_bg, dump_buf, after_refuse);
        printf("after_refusals=0x%016llx (expected=0x%016llx)\n",
               (unsigned long long)after_refuse_hash, (unsigned long long)skip_last_hash);
        assert(after_refuse_hash == skip_last_hash);
        assert(memcmp(after_refuse, skip_last_words, BUF_BYTES) == 0);

        wgpuBufferRelease(destroyed);
        wgpuBufferRelease(wrong_size);
    }

    /* Real restore: restore ckpt_buf in place into live_buf (still Storage ONLY),
     * then immediately submit step 0 on the same queue (proves queue ordering)
     * and verify all 6 steps repeat bit-for-bit. */
    assert(doeNativeSnapshotRestoreMetalBuffers(s.device, 1, &ckpt_buf, &live_buf) == 1);
    for (int k = 0; k < STEPS; k++) {
        uint32_t restored[WORDS];
        run_step(&s, step_a, bg_a, step_b, bg_b);
        uint64_t h = dump_buffer(&s, dump_pipe, dump_bg, dump_buf, restored);
        printf("restored[%d]=0x%016llx\n", k, (unsigned long long)h);
        assert(h == orig_hashes[k]);
        assert(memcmp(restored, orig_words[k], BUF_BYTES) == 0);
    }

    /* Control 2 (altered checkpoint): flip 1 word in altered_ckpt via compute pass,
     * restore in place, and verify all 6 steps diverge from orig_hashes[0..5]. */
    {
        WGPUBindGroup mut_bg = group(&s, mutate_pipe, (const WGPUBindGroupEntry[]){
            {.binding = 0, .buffer = altered_ckpt, .size = BUF_BYTES}}, 1);
        WGPUCommandEncoder enc = wgpuDeviceCreateCommandEncoder(s.device, NULL);
        WGPUComputePassEncoder pass = wgpuCommandEncoderBeginComputePass(enc, NULL);
        wgpuComputePassEncoderSetPipeline(pass, mutate_pipe);
        wgpuComputePassEncoderSetBindGroup(pass, 0, mut_bg, 0, NULL);
        wgpuComputePassEncoderDispatchWorkgroups(pass, 1, 1, 1);
        wgpuComputePassEncoderEnd(pass);
        wgpuComputePassEncoderRelease(pass);
        submit(&s, enc);
        work_done(&s);
        wgpuBindGroupRelease(mut_bg);

        assert(doeNativeSnapshotRestoreMetalBuffers(s.device, 1, &altered_ckpt, &live_buf) == 1);
        for (int k = 0; k < STEPS; k++) {
            uint32_t altered[WORDS];
            run_step(&s, step_a, bg_a, step_b, bg_b);
            uint64_t h = dump_buffer(&s, dump_pipe, dump_bg, dump_buf, altered);
            printf("altered_restore[%d]=0x%016llx\n", k, (unsigned long long)h);
            assert(h != orig_hashes[k]);
        }
    }

    printf("PASS: native Metal 6-step storage-only buffer in-place restore matched bit-for-bit "
           "(seed=0x%016llx step0=0x%016llx step5=0x%016llx; refusals, skip-restore, and altered-clone controls passed)\n",
           (unsigned long long)seed_hash, (unsigned long long)orig_hashes[0], (unsigned long long)orig_hashes[STEPS - 1]);

    wgpuBufferRelease(altered_ckpt);
    wgpuBufferRelease(ckpt_buf);
    wgpuBindGroupRelease(dump_bg);
    wgpuBindGroupRelease(bg_b);
    wgpuBindGroupRelease(bg_a);
    wgpuBindGroupRelease(seed_bg);
    wgpuComputePipelineRelease(mutate_pipe);
    wgpuComputePipelineRelease(dump_pipe);
    wgpuComputePipelineRelease(step_b);
    wgpuComputePipelineRelease(step_a);
    wgpuComputePipelineRelease(seed_pipe);
    wgpuBufferRelease(dump_buf);
    wgpuBufferRelease(scratch_buf);
    wgpuBufferRelease(live_buf);
    consumer_finish(&s);
    return 0;
}
