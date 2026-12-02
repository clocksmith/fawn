/* SPDX-License-Identifier: MIT */
/* Native Metal 6-step bit-exact in-place restore proof for a live texture
 * created WITHOUT CopySrc or CopyDst usage flags. */
#include "consumer.h"
#include "doe_native_snapshot.h"
#include <stdio.h>

enum {
    TEX_W = 16,
    TEX_H = 16,
    TEXELS = TEX_W * TEX_H,
    DUMP_BYTES = TEXELS * sizeof(uint32_t),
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

static WGPUTexture make_2d_tex(state *s, uint32_t w, uint32_t h, uint32_t mips,
    uint32_t samples, WGPUTextureFormat fmt, WGPUTextureUsage usage)
{
    WGPUTextureDescriptor desc = {
        .dimension = WGPUTextureDimension_2D,
        .size = {w, h, 1},
        .mipLevelCount = mips,
        .sampleCount = samples,
        .format = fmt,
        .usage = usage,
    };
    WGPUTexture t = wgpuDeviceCreateTexture(s->device, &desc);
    assert(t);
    return t;
}

static uint64_t dump_texture(state *s, WGPUComputePipeline dumper, WGPUBindGroup dump_bg,
    WGPUBuffer dump_buf, uint32_t out_pixels[TEXELS])
{
    WGPUBuffer readback = buffer(s, DUMP_BYTES, WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead);
    WGPUCommandEncoder enc = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    WGPUComputePassEncoder pass = wgpuCommandEncoderBeginComputePass(enc, NULL);
    wgpuComputePassEncoderSetPipeline(pass, dumper);
    wgpuComputePassEncoderSetBindGroup(pass, 0, dump_bg, 0, NULL);
    wgpuComputePassEncoderDispatchWorkgroups(pass, TEX_W, TEX_H, 1);
    wgpuComputePassEncoderEnd(pass);
    wgpuComputePassEncoderRelease(pass);
    wgpuCommandEncoderCopyBufferToBuffer(enc, dump_buf, 0, readback, 0, DUMP_BYTES);
    submit(s, enc);
    const void *mapped = map(s, readback, DUMP_BYTES);
    memcpy(out_pixels, mapped, DUMP_BYTES);
    wgpuBufferUnmap(readback);
    wgpuBufferRelease(readback);
    work_done(s);
    return fnv1a64(out_pixels, DUMP_BYTES);
}

static void run_step(state *s, WGPUComputePipeline step_a, WGPUBindGroup bg_a,
    WGPUComputePipeline step_b, WGPUBindGroup bg_b)
{
    WGPUCommandEncoder enc = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    WGPUComputePassEncoder p1 = wgpuCommandEncoderBeginComputePass(enc, NULL);
    wgpuComputePassEncoderSetPipeline(p1, step_a);
    wgpuComputePassEncoderSetBindGroup(p1, 0, bg_a, 0, NULL);
    wgpuComputePassEncoderDispatchWorkgroups(p1, TEX_W, TEX_H, 1);
    wgpuComputePassEncoderEnd(p1);
    wgpuComputePassEncoderRelease(p1);

    WGPUComputePassEncoder p2 = wgpuCommandEncoderBeginComputePass(enc, NULL);
    wgpuComputePassEncoderSetPipeline(p2, step_b);
    wgpuComputePassEncoderSetBindGroup(p2, 0, bg_b, 0, NULL);
    wgpuComputePassEncoderDispatchWorkgroups(p2, TEX_W, TEX_H, 1);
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

    /* Live state texture created WITHOUT CopySrc and WITHOUT CopyDst. */
    const WGPUTextureUsage no_copy_usage = WGPUTextureUsage_StorageBinding | WGPUTextureUsage_TextureBinding;
    WGPUTexture live_tex = make_2d_tex(&s, TEX_W, TEX_H, 1, 1, WGPUTextureFormat_R32Uint, no_copy_usage);
    WGPUTexture scratch_tex = make_2d_tex(&s, TEX_W, TEX_H, 1, 1, WGPUTextureFormat_R32Uint, no_copy_usage);
    assert((wgpuTextureGetUsage(live_tex) & (WGPUTextureUsage_CopySrc | WGPUTextureUsage_CopyDst)) == 0);

    WGPUTextureView live_view = wgpuTextureCreateView(live_tex, NULL);
    WGPUTextureView scratch_view = wgpuTextureCreateView(scratch_tex, NULL);
    WGPUBuffer dump_buf = buffer(&s, DUMP_BYTES, WGPUBufferUsage_Storage | WGPUBufferUsage_CopySrc);

    WGPUComputePipeline seed_pipe = pipeline(&s,
        "@group(0) @binding(0) var dst: texture_storage_2d<r32uint, write>;"
        "@compute @workgroup_size(1,1) fn main(@builtin(global_invocation_id) gid: vec3u) {"
        "  let v = ((gid.y * 16u + gid.x) * 2654435761u) ^ 0x9e3779b9u;"
        "  textureStore(dst, vec2i(gid.xy), vec4u(v, 0u, 0u, 0u));"
        "}");

    /* Step part A: read live_tex + neighbors, write deterministic mix into scratch_tex. */
    WGPUComputePipeline step_a = pipeline(&s,
        "@group(0) @binding(0) var src: texture_2d<u32>;"
        "@group(0) @binding(1) var dst: texture_storage_2d<r32uint, write>;"
        "@compute @workgroup_size(1,1) fn main(@builtin(global_invocation_id) gid: vec3u) {"
        "  let x = i32(gid.x); let y = i32(gid.y);"
        "  let c = textureLoad(src, vec2i(x, y), 0).x;"
        "  let r = textureLoad(src, vec2i((x + 1) & 15, y), 0).x;"
        "  let d = textureLoad(src, vec2i(x, (y + 1) & 15), 0).x;"
        "  let next = ((c * 1664525u + r + (d >> 3u) + 1013904223u) ^ (c >> 13u));"
        "  textureStore(dst, vec2i(x, y), vec4u(next, 0u, 0u, 0u));"
        "}");

    /* Step part B: copy scratch_tex back into live_tex via compute (no CopySrc/CopyDst). */
    WGPUComputePipeline step_b = pipeline(&s,
        "@group(0) @binding(0) var src: texture_2d<u32>;"
        "@group(0) @binding(1) var dst: texture_storage_2d<r32uint, write>;"
        "@compute @workgroup_size(1,1) fn main(@builtin(global_invocation_id) gid: vec3u) {"
        "  let p = vec2i(gid.xy);"
        "  let v = textureLoad(src, p, 0).x;"
        "  textureStore(dst, p, vec4u(v, 0u, 0u, 0u));"
        "}");

    /* Full texture readback via compute shader so live_tex never needs CopySrc. */
    WGPUComputePipeline dump_pipe = pipeline(&s,
        "@group(0) @binding(0) var src: texture_2d<u32>;"
        "@group(0) @binding(1) var<storage, read_write> out: array<u32>;"
        "@compute @workgroup_size(1,1) fn main(@builtin(global_invocation_id) gid: vec3u) {"
        "  out[gid.y * 16u + gid.x] = textureLoad(src, vec2i(gid.xy), 0).x;"
        "}");

    /* Mutate 1 pixel in an arbitrary storage texture (for Control B: altered clone). */
    WGPUComputePipeline mutate_pipe = pipeline(&s,
        "@group(0) @binding(0) var dst: texture_storage_2d<r32uint, write>;"
        "@compute @workgroup_size(1,1) fn main() {"
        "  textureStore(dst, vec2i(3, 5), vec4u(0xdeadbeefu, 0u, 0u, 0u));"
        "}");

    WGPUBindGroup seed_bg = group(&s, seed_pipe, (const WGPUBindGroupEntry[]){{.binding=0,.textureView=live_view}}, 1);
    WGPUBindGroup bg_a = group(&s, step_a, (const WGPUBindGroupEntry[]){
        {.binding=0,.textureView=live_view}, {.binding=1,.textureView=scratch_view}}, 2);
    WGPUBindGroup bg_b = group(&s, step_b, (const WGPUBindGroupEntry[]){
        {.binding=0,.textureView=scratch_view}, {.binding=1,.textureView=live_view}}, 2);
    WGPUBindGroup dump_bg = group(&s, dump_pipe, (const WGPUBindGroupEntry[]){
        {.binding=0,.textureView=live_view}, {.binding=1,.buffer=dump_buf,.size=DUMP_BYTES}}, 2);

    /* Seed initial state into live_tex. */
    {
        WGPUCommandEncoder enc = wgpuDeviceCreateCommandEncoder(s.device, NULL);
        WGPUComputePassEncoder pass = wgpuCommandEncoderBeginComputePass(enc, NULL);
        wgpuComputePassEncoderSetPipeline(pass, seed_pipe);
        wgpuComputePassEncoderSetBindGroup(pass, 0, seed_bg, 0, NULL);
        wgpuComputePassEncoderDispatchWorkgroups(pass, TEX_W, TEX_H, 1);
        wgpuComputePassEncoderEnd(pass);
        wgpuComputePassEncoderRelease(pass);
        submit(&s, enc);
        work_done(&s);
    }

    uint32_t seed_pixels[TEXELS];
    const uint64_t seed_hash = dump_texture(&s, dump_pipe, dump_bg, dump_buf, seed_pixels);

    /* Capture live_tex (created without CopySrc/CopyDst) into two checkpoint clones. */
    WGPUTexture ckpt_tex = NULL;
    WGPUTexture altered_ckpt = NULL;
    const DoeNativeMetalGraph cap_graph = {.textureCount = 1, .textures = &live_tex};
    DoeNativeMetalGraphOutput cap_out1 = {.textures = &ckpt_tex};
    DoeNativeMetalGraphOutput cap_out2 = {.textures = &altered_ckpt};
    assert(doeNativeSnapshotCloneMetalGraph(s.device, &cap_graph, &cap_out1) == 1);
    work_done(&s);
    assert(doeNativeSnapshotCloneMetalGraph(s.device, &cap_graph, &cap_out2) == 1);
    work_done(&s);
    assert(ckpt_tex && altered_ckpt && ckpt_tex != live_tex && altered_ckpt != live_tex);

    /* Condition 1: Refusals must fail cleanly and leave live_tex untouched. */
    {
        WGPUTexture wrong_fmt = make_2d_tex(&s, TEX_W, TEX_H, 1, 1, WGPUTextureFormat_RGBA8Unorm, no_copy_usage);
        WGPUTexture wrong_dim = make_2d_tex(&s, 8, 8, 1, 1, WGPUTextureFormat_R32Uint, no_copy_usage);
        WGPUTexture wrong_mip = make_2d_tex(&s, TEX_W, TEX_H, 2, 1, WGPUTextureFormat_R32Uint, WGPUTextureUsage_TextureBinding);
        WGPUTexture msaa_tex = make_2d_tex(&s, TEX_W, TEX_H, 1, 4, WGPUTextureFormat_RGBA8Unorm, WGPUTextureUsage_RenderAttachment);

        assert(doeNativeSnapshotRestoreMetalTextures(s.device, 1, &live_tex, &live_tex) == 0);
        assert(doeNativeSnapshotRestoreMetalTextures(s.device, 1, &wrong_fmt, &live_tex) == 0);
        assert(doeNativeSnapshotRestoreMetalTextures(s.device, 1, &wrong_dim, &live_tex) == 0);
        assert(doeNativeSnapshotRestoreMetalTextures(s.device, 1, &wrong_mip, &live_tex) == 0);
        assert(doeNativeSnapshotRestoreMetalTextures(s.device, 1, &msaa_tex, &live_tex) == 0);
        WGPUTexture dup_src[2] = {ckpt_tex, altered_ckpt};
        WGPUTexture dup_dst[2] = {live_tex, live_tex};
        assert(doeNativeSnapshotRestoreMetalTextures(s.device, 2, dup_src, dup_dst) == 0);

        uint32_t after_refuse[TEXELS];
        assert(dump_texture(&s, dump_pipe, dump_bg, dump_buf, after_refuse) == seed_hash);
        assert(memcmp(after_refuse, seed_pixels, DUMP_BYTES) == 0);

        wgpuTextureRelease(msaa_tex);
        wgpuTextureRelease(wrong_mip);
        wgpuTextureRelease(wrong_dim);
        wgpuTextureRelease(wrong_fmt);
    }

    /* Advance 6 steps from initial state and record full-texture hashes & bytes. */
    uint32_t orig_pixels[STEPS][TEXELS];
    uint64_t orig_hashes[STEPS];
    for (int k = 0; k < STEPS; k++) {
        run_step(&s, step_a, bg_a, step_b, bg_b);
        orig_hashes[k] = dump_texture(&s, dump_pipe, dump_bg, dump_buf, orig_pixels[k]);
    }

    /* Control A (skip restore): next 6 steps must differ from orig_hashes[0..5]. */
    for (int k = 0; k < STEPS; k++) {
        uint32_t tmp[TEXELS];
        run_step(&s, step_a, bg_a, step_b, bg_b);
        uint64_t h = dump_texture(&s, dump_pipe, dump_bg, dump_buf, tmp);
        assert(h != orig_hashes[k]);
    }

    /* In-place restore into the SAME live_tex (still without CopySrc/CopyDst),
     * then immediately submit step 0 on the same queue (proves queue ordering)
     * and verify all 6 steps repeat bit-for-bit. */
    assert(doeNativeSnapshotRestoreMetalTextures(s.device, 1, &ckpt_tex, &live_tex) == 1);
    for (int k = 0; k < STEPS; k++) {
        uint32_t restored[TEXELS];
        run_step(&s, step_a, bg_a, step_b, bg_b);
        uint64_t h = dump_texture(&s, dump_pipe, dump_bg, dump_buf, restored);
        assert(h == orig_hashes[k]);
        assert(memcmp(restored, orig_pixels[k], DUMP_BYTES) == 0);
    }

    /* Control B (deliberately altered clone): mutate 1 pixel in altered_ckpt,
     * restore in place, and verify all 6 steps mismatch orig_hashes[0..5]. */
    {
        WGPUTextureView alt_view = wgpuTextureCreateView(altered_ckpt, NULL);
        WGPUBindGroup mut_bg = group(&s, mutate_pipe, (const WGPUBindGroupEntry[]){{.binding=0,.textureView=alt_view}}, 1);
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
        wgpuTextureViewRelease(alt_view);

        assert(doeNativeSnapshotRestoreMetalTextures(s.device, 1, &altered_ckpt, &live_tex) == 1);
        for (int k = 0; k < STEPS; k++) {
            uint32_t altered[TEXELS];
            run_step(&s, step_a, bg_a, step_b, bg_b);
            uint64_t h = dump_texture(&s, dump_pipe, dump_bg, dump_buf, altered);
            assert(h != orig_hashes[k]);
        }
    }

    printf("PASS: native Metal 6-step no-copy-flag in-place restore matched bit-for-bit "
           "(seed=0x%016llx step0=0x%016llx step5=0x%016llx; refusals, skip-restore, and altered-clone controls passed)\n",
           (unsigned long long)seed_hash, (unsigned long long)orig_hashes[0], (unsigned long long)orig_hashes[STEPS - 1]);

    wgpuTextureRelease(altered_ckpt);
    wgpuTextureRelease(ckpt_tex);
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
    wgpuTextureViewRelease(scratch_view);
    wgpuTextureViewRelease(live_view);
    wgpuTextureRelease(scratch_tex);
    wgpuTextureRelease(live_tex);
    consumer_finish(&s);
    return 0;
}
