/* SPDX-License-Identifier: MIT
 * Many small submissions through the public ABI, against a model on the CPU.
 * Random writes, copies, clears, dispatches (direct and indirect, with their
 * workgroup counts read in the shader) and texture copies use the same few
 * resources one after the other. Submissions may share a recording
 * (doeNativeQueueBundle), and nothing in it may show that. A physical run is
 * developer evidence on the reported adapter only. */
#include "consumer.h"
#include "doe_native_queue.h"
#include <stdint.h>
#include <stdlib.h>

/* One row of the texture is one buffer: 256 bytes. */
enum { WORDS = 64, BYTES = WORDS * 4, BUFFERS = 4, GROUP = 16, STEPS = 160, ROUNDS = 24, SLOTS = 8 };

static const char *const MIX =
    "@group(0) @binding(0) var<storage, read_write> data: array<u32>;\n"
    "@group(0) @binding(1) var<storage, read> other: array<u32>;\n"
    "@compute @workgroup_size(16) fn main(@builtin(global_invocation_id) id: vec3u, @builtin(num_workgroups) groups: vec3u) {\n"
    "  data[id.x] = data[id.x] * 3u + other[arrayLength(&other) - 1u - id.x] + groups.x * 100u + groups.y * 10u + groups.z;\n"
    "}\n";

typedef struct world {
    state s;
    WGPUBuffer buffers[BUFFERS], readback, arguments;
    WGPUTexture image;
    WGPUComputePipeline mix;
    WGPUBindGroup groups[BUFFERS][BUFFERS]; /* [data][other] */
    WGPUCommandEncoder encoder; /* Not submitted yet, or NULL. */
    uint32_t words[BUFFERS][WORDS], read[WORDS], texels[WORDS], random;
} world;

static uint32_t below(world *w, uint32_t bound)
{
    w->random ^= w->random << 13;
    w->random ^= w->random >> 17;
    w->random ^= w->random << 5;
    return w->random % bound;
}

static WGPUCommandEncoder encoder(world *w)
{
    if (!w->encoder) w->encoder = wgpuDeviceCreateCommandEncoder(w->s.device, NULL);
    return w->encoder;
}

static void flush(world *w)
{
    if (w->encoder) submit(&w->s, w->encoder);
    w->encoder = NULL;
}

/* A part of a buffer, in words. */
static void range(world *w, uint32_t *at, uint32_t *count)
{
    *at = below(w, WORDS);
    *count = 1 + below(w, WORDS - *at);
}

static void write(world *w, uint32_t to)
{
    uint32_t at, count;
    range(w, &at, &count);
    flush(w);
    for (uint32_t i = 0; i < count; ++i) w->words[to][at + i] = below(w, UINT32_MAX);
    wgpuQueueWriteBuffer(w->s.queue, w->buffers[to], at * 4, &w->words[to][at], count * 4);
}

static void copy(world *w, uint32_t from, uint32_t to)
{
    uint32_t at, count;
    range(w, &at, &count);
    const uint32_t source = below(w, WORDS - count + 1);
    wgpuCommandEncoderCopyBufferToBuffer(encoder(w), w->buffers[from], source * 4, w->buffers[to], at * 4, count * 4);
    memcpy(&w->words[to][at], &w->words[from][source], count * 4);
}

static void clear(world *w, uint32_t to)
{
    uint32_t at, count;
    range(w, &at, &count);
    wgpuCommandEncoderClearBuffer(encoder(w), w->buffers[to], at * 4, count * 4);
    memset(&w->words[to][at], 0, count * 4);
}

static void run(world *w, uint32_t data, uint32_t other, bool indirect)
{
    const uint32_t groups = 1 + below(w, WORDS / GROUP), slot = below(w, SLOTS) * 3;
    if (indirect) {
        const uint32_t counts[3] = {groups, 1, 1};
        flush(w);
        wgpuQueueWriteBuffer(w->s.queue, w->arguments, slot * 4, counts, sizeof(counts));
    }
    WGPUComputePassEncoder pass = wgpuCommandEncoderBeginComputePass(encoder(w), NULL);
    wgpuComputePassEncoderSetPipeline(pass, w->mix);
    wgpuComputePassEncoderSetBindGroup(pass, 0, w->groups[data][other], 0, NULL);
    if (indirect) wgpuComputePassEncoderDispatchWorkgroupsIndirect(pass, w->arguments, slot * 4);
    else wgpuComputePassEncoderDispatchWorkgroups(pass, groups, 1, 1);
    wgpuComputePassEncoderEnd(pass);
    wgpuComputePassEncoderRelease(pass);
    for (uint32_t i = 0; i < groups * GROUP; ++i)
        w->words[data][i] = w->words[data][i] * 3 + w->words[other][WORDS - 1 - i] + groups * 100 + 11;
}

static void through_texture(world *w, uint32_t index, bool out)
{
    const WGPUTexelCopyTextureInfo image = {.texture = w->image};
    const WGPUTexelCopyBufferInfo words = {.buffer = w->buffers[index], .layout = {.bytesPerRow = BYTES, .rowsPerImage = 1}};
    const WGPUExtent3D size = {WORDS, 1, 1};
    if (out) wgpuCommandEncoderCopyTextureToBuffer(encoder(w), &image, &words, &size);
    else wgpuCommandEncoderCopyBufferToTexture(encoder(w), &words, &image, &size);
    memcpy(out ? w->words[index] : w->texels, out ? w->texels : w->words[index], BYTES);
}

/* A new buffer is zero where nothing wrote, and its memory may be used again at once. */
static void through_new_buffer(world *w, uint32_t from, uint32_t to)
{
    const uint32_t half = BYTES / 2;
    WGPUBuffer fresh = buffer(&w->s, BYTES, WGPUBufferUsage_CopySrc | WGPUBufferUsage_CopyDst);
    wgpuCommandEncoderCopyBufferToBuffer(encoder(w), w->buffers[from], 0, fresh, half, half);
    wgpuCommandEncoderCopyBufferToBuffer(encoder(w), fresh, 0, w->buffers[to], 0, BYTES);
    flush(w);
    if (below(w, 2)) wgpuBufferDestroy(fresh);
    wgpuBufferRelease(fresh);
    memcpy(&w->words[to][WORDS / 2], w->words[from], half);
    memset(w->words[to], 0, half);
}

static void check(world *w, const uint32_t *expected, uint32_t round, const char *what)
{
    const uint32_t *got = map(&w->s, w->readback, BYTES);
    for (uint32_t i = 0; i < WORDS; ++i) {
        if (got[i] == expected[i]) continue;
        fprintf(stderr, "round %u, %s, word %u: got %u expected %u\n", round, what, i, got[i], expected[i]);
        abort();
    }
    wgpuBufferUnmap(w->readback);
}

static void play(world *w, uint32_t round)
{
    for (uint32_t step = 0; step < STEPS; ++step) {
        const uint32_t a = below(w, BUFFERS), b = (a + 1 + below(w, BUFFERS - 1)) % BUFFERS;
        switch (below(w, 9)) {
        case 0: write(w, a); break;
        case 1: copy(w, a, b); break;
        case 2: clear(w, a); break;
        case 3: case 4: run(w, a, b, false); break;
        case 5: run(w, a, b, true); break;
        case 6: through_texture(w, a, below(w, 2)); break;
        case 7: through_new_buffer(w, a, b); break;
        default: /* The last of these counts, whatever shares a recording. */
            wgpuCommandEncoderCopyBufferToBuffer(encoder(w), w->buffers[a], 0, w->readback, 0, BYTES);
            memcpy(w->read, w->words[a], BYTES);
        }
        if (below(w, 4)) flush(w);
    }
    flush(w);
    check(w, w->read, round, "readback");
    for (uint32_t i = 0; i < BUFFERS; ++i) {
        wgpuCommandEncoderCopyBufferToBuffer(encoder(w), w->buffers[i], 0, w->readback, 0, BYTES);
        flush(w);
        check(w, w->words[i], round, "buffer");
        memcpy(w->read, w->words[i], BYTES);
    }
}

int main(void)
{
    static world w = {.random = 2463534242u};
    consumer_init(&w.s);
    WGPUAdapterInfo info = WGPU_ADAPTER_INFO_INIT;
    assert(wgpuAdapterGetInfo(w.s.adapter, &info) == WGPUStatus_Success);
    const bool shares = info.backendType == WGPUBackendType_Vulkan || info.backendType == WGPUBackendType_D3D12;
    printf("adapter: %.*s\n", (int)info.device.length, info.device.data);
    wgpuAdapterInfoFreeMembers(info);

    const WGPUBufferUsage both = WGPUBufferUsage_CopySrc | WGPUBufferUsage_CopyDst;
    w.mix = pipeline(&w.s, MIX);
    w.readback = buffer(&w.s, BYTES, WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst);
    w.arguments = buffer(&w.s, SLOTS * 12, WGPUBufferUsage_Indirect | WGPUBufferUsage_CopyDst);
    for (uint32_t i = 0; i < BUFFERS; ++i) w.buffers[i] = buffer(&w.s, BYTES, both | WGPUBufferUsage_Storage);
    for (uint32_t i = 0; i < BUFFERS * BUFFERS; ++i) {
        const uint32_t data = i / BUFFERS, other = i % BUFFERS;
        if (data == other) continue;
        const WGPUBindGroupEntry entries[2] = {{.binding = 0, .buffer = w.buffers[data], .size = BYTES},
            {.binding = 1, .buffer = w.buffers[other], .size = BYTES}};
        w.groups[data][other] = group(&w.s, w.mix, entries, 2);
    }
    WGPUTextureDescriptor row = WGPU_TEXTURE_DESCRIPTOR_INIT;
    row.format = WGPUTextureFormat_R32Uint;
    row.usage = WGPUTextureUsage_CopySrc | WGPUTextureUsage_CopyDst;
    row.size = (WGPUExtent3D){WORDS, 1, 1};
    w.image = wgpuDeviceCreateTexture(w.s.device, &row);

    static const uint32_t limits[] = {0, 128, 5};
    for (uint32_t round = 0; round < ROUNDS; ++round) {
        assert(doeNativeQueueBundle(w.s.queue, limits[round % 3]) == shares);
        play(&w, round);
    }
    assert(!w.s.errors);

    for (uint32_t i = 0; i < BUFFERS * BUFFERS; ++i)
        if (w.groups[i / BUFFERS][i % BUFFERS]) wgpuBindGroupRelease(w.groups[i / BUFFERS][i % BUFFERS]);
    for (uint32_t i = 0; i < BUFFERS; ++i) wgpuBufferRelease(w.buffers[i]);
    wgpuBufferRelease(w.arguments);
    wgpuBufferRelease(w.readback);
    wgpuTextureRelease(w.image);
    wgpuComputePipelineRelease(w.mix);
    consumer_finish(&w.s);
    printf("PASS %u random steps in small submissions%s: writes, copies, clears, direct and indirect dispatches and new buffers end as on the CPU\n",
        STEPS * ROUNDS, shares ? ", alone and sharing recordings" : "");
    return 0;
}
