/* SPDX-License-Identifier: MIT */
/* Deterministic mutation fuzzing of the command-batch receiver without a GPU.
 * Each seed packet (written by the batch tests from the real JS emitter) is
 * mutated many times and decoded with stub procedures. Build with
 * -fsanitize=address,undefined: any read outside the packet copy, any argument
 * array the receiver passes beyond its stated count, and any undefined arithmetic
 * stops the run. The decoder's own span check traps on an unchecked word read.
 * Usage: fawn-command-batch-fuzz ITERATIONS SEED... */
#include "fawn-command-batch.h"

#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static unsigned char objects[16];
#define FAKE(type, slot) ((type)(void *)&objects[(slot)])
static volatile uint64_t sink;

static void touch(const void *data, size_t size)
{
    const unsigned char *bytes = data;
    for (size_t i = 0; i < size; ++i) sink += bytes[i];
}
static void touch_label(WGPUStringView label)
{
    if (label.data && label.length != WGPU_STRLEN) touch(label.data, label.length);
}

static WGPUCommandEncoder create_encoder(WGPUDevice device, const WGPUCommandEncoderDescriptor *desc)
{
    (void)device;
    if (desc) touch_label(desc->label);
    return FAKE(WGPUCommandEncoder, 1);
}
static WGPUComputePassEncoder begin_compute(WGPUCommandEncoder encoder, const WGPUComputePassDescriptor *desc)
{
    (void)encoder;
    if (desc) {
        touch_label(desc->label);
        if (desc->timestampWrites) touch(desc->timestampWrites, sizeof(*desc->timestampWrites));
    }
    return FAKE(WGPUComputePassEncoder, 2);
}
static void compute_void(WGPUComputePassEncoder pass) { (void)pass; }
static void set_compute_pipeline(WGPUComputePassEncoder pass, WGPUComputePipeline pipeline) { (void)pass; (void)pipeline; }
static void set_compute_group(WGPUComputePassEncoder pass, uint32_t index, WGPUBindGroup group, size_t count,
    const uint32_t *offsets)
{
    (void)pass; (void)index; (void)group;
    if (count) touch(offsets, count * sizeof(*offsets));
}
static void dispatch(WGPUComputePassEncoder pass, uint32_t x, uint32_t y, uint32_t z) { (void)pass; sink += x + y + z; }
static void dispatch_indirect(WGPUComputePassEncoder pass, WGPUBuffer buffer, uint64_t offset)
{
    (void)pass; (void)buffer; sink += offset;
}
static void copy_buffer(WGPUCommandEncoder encoder, WGPUBuffer source, uint64_t source_offset, WGPUBuffer destination,
    uint64_t destination_offset, uint64_t size)
{
    (void)encoder; (void)source; (void)destination; sink += source_offset + destination_offset + size;
}
static void clear_buffer(WGPUCommandEncoder encoder, WGPUBuffer buffer, uint64_t offset, uint64_t size)
{
    (void)encoder; (void)buffer; sink += offset + size;
}
static uint64_t buffer_size(WGPUBuffer buffer) { (void)buffer; return UINT64_C(1) << 20; }
static WGPUCommandBuffer finish(WGPUCommandEncoder encoder, const WGPUCommandBufferDescriptor *desc)
{
    (void)encoder;
    if (desc) touch_label(desc->label);
    return FAKE(WGPUCommandBuffer, 3);
}
static void encoder_release(WGPUCommandEncoder encoder) { (void)encoder; }
static void buffer_to_texture(WGPUCommandEncoder encoder, const WGPUTexelCopyBufferInfo *source,
    const WGPUTexelCopyTextureInfo *destination, const WGPUExtent3D *size)
{
    (void)encoder; touch(source, sizeof(*source)); touch(destination, sizeof(*destination)); touch(size, sizeof(*size));
}
static void texture_to_buffer(WGPUCommandEncoder encoder, const WGPUTexelCopyTextureInfo *source,
    const WGPUTexelCopyBufferInfo *destination, const WGPUExtent3D *size)
{
    (void)encoder; touch(source, sizeof(*source)); touch(destination, sizeof(*destination)); touch(size, sizeof(*size));
}
static void texture_to_texture(WGPUCommandEncoder encoder, const WGPUTexelCopyTextureInfo *source,
    const WGPUTexelCopyTextureInfo *destination, const WGPUExtent3D *size)
{
    (void)encoder; touch(source, sizeof(*source)); touch(destination, sizeof(*destination)); touch(size, sizeof(*size));
}
static void resolve_queries(WGPUCommandEncoder encoder, WGPUQuerySet set, uint32_t first, uint32_t count,
    WGPUBuffer destination, uint64_t offset)
{
    (void)encoder; (void)set; (void)destination; sink += first + count + offset;
}
static void write_timestamp(WGPUCommandEncoder encoder, WGPUQuerySet set, uint32_t index)
{
    (void)encoder; (void)set; sink += index;
}

static WGPURenderPassEncoder begin_render(WGPUCommandEncoder encoder, const WGPURenderPassDescriptor *desc)
{
    (void)encoder;
    touch_label(desc->label);
    if (desc->colorAttachmentCount) touch(desc->colorAttachments, desc->colorAttachmentCount * sizeof(*desc->colorAttachments));
    if (desc->depthStencilAttachment) touch(desc->depthStencilAttachment, sizeof(*desc->depthStencilAttachment));
    if (desc->timestampWrites) touch(desc->timestampWrites, sizeof(*desc->timestampWrites));
    return FAKE(WGPURenderPassEncoder, 4);
}
static void render_void(WGPURenderPassEncoder pass) { (void)pass; }
static void set_render_pipeline(WGPURenderPassEncoder pass, WGPURenderPipeline pipeline) { (void)pass; (void)pipeline; }
static void set_render_group(WGPURenderPassEncoder pass, uint32_t index, WGPUBindGroup group, size_t count,
    const uint32_t *offsets)
{
    (void)pass; (void)index; (void)group;
    if (count) touch(offsets, count * sizeof(*offsets));
}
static void draw(WGPURenderPassEncoder pass, uint32_t a, uint32_t b, uint32_t c, uint32_t d) { (void)pass; sink += a + b + c + d; }
static void scissor(WGPURenderPassEncoder pass, uint32_t a, uint32_t b, uint32_t c, uint32_t d) { (void)pass; sink += a + b + c + d; }
static void vertex_buffer(WGPURenderPassEncoder pass, uint32_t slot, WGPUBuffer buffer, uint64_t offset, uint64_t size)
{
    (void)pass; (void)buffer; sink += slot + offset + size;
}
static void index_buffer(WGPURenderPassEncoder pass, WGPUBuffer buffer, WGPUIndexFormat format, uint64_t offset, uint64_t size)
{
    (void)pass; (void)buffer; sink += (uint64_t)format + offset + size;
}
static void draw_indexed(WGPURenderPassEncoder pass, uint32_t a, uint32_t b, uint32_t c, int32_t d, uint32_t e)
{
    (void)pass; sink += a + b + c + (uint32_t)d + e;
}
static void draw_indirect(WGPURenderPassEncoder pass, WGPUBuffer buffer, uint64_t offset) { (void)pass; (void)buffer; sink += offset; }
static void viewport(WGPURenderPassEncoder pass, float a, float b, float c, float d, float e, float f)
{
    (void)pass; sink += (uint64_t)(a + b + c + d + e + f != 0);
}
static void blend(WGPURenderPassEncoder pass, const WGPUColor *color) { (void)pass; touch(color, sizeof(*color)); }
static void stencil(WGPURenderPassEncoder pass, uint32_t reference) { (void)pass; sink += reference; }
static void bundles(WGPURenderPassEncoder pass, size_t count, const WGPURenderBundle *list)
{
    (void)pass;
    if (count) touch(list, count * sizeof(*list));
}
static void begin_occlusion(WGPURenderPassEncoder pass, uint32_t index) { (void)pass; sink += index; }

static void command_label(WGPUCommandEncoder encoder, WGPUStringView label) { (void)encoder; touch_label(label); }
static void command_pop(WGPUCommandEncoder encoder) { (void)encoder; }
static void compute_label(WGPUComputePassEncoder pass, WGPUStringView label) { (void)pass; touch_label(label); }
static void render_label(WGPURenderPassEncoder pass, WGPUStringView label) { (void)pass; touch_label(label); }

/* Valid ids name objects of every kind; 0 and large ids are unknown. */
static void *resolve(void *context, WGPUDevice device, FawnBatchResourceKind kind, uint32_t id)
{
    (void)context; (void)device;
    return id >= 1 && id <= 64 ? (void *)&objects[5 + (unsigned)kind % 8] : NULL;
}

static uint64_t state = 0x9e3779b97f4a7c15u;
static uint64_t next(void)
{
    state ^= state << 13; state ^= state >> 7; state ^= state << 17;
    return state;
}

static void mutate(uint8_t *packet, size_t *length, size_t capacity)
{
    static const uint32_t interesting[] = {0, 1, 2, 3, 4, 7, 8, 16, 64, 65, 0x7f, 0xff, 0xffff, 0x10000,
        0x1fffff, 0x200000, 0x7fffffff, 0x80000000u, 0xfffffffeu, 0xffffffffu};
    const size_t words = *length / 4;
    switch (next() % 7) {
    case 0: if (*length) packet[next() % *length] ^= (uint8_t)(1u << (next() % 8)); break;
    case 1: if (*length) packet[next() % *length] = (uint8_t)next(); break;
    case 2:
        if (words) {
            uint32_t value = interesting[next() % (sizeof(interesting) / sizeof(interesting[0]))];
            if (next() % 4 == 0) value = (uint32_t)(words + next() % 3) - 1;
            memcpy(packet + 4 * (next() % words), &value, 4);
        }
        break;
    case 3: if (words) *length = 4 * (next() % words); break;
    case 4: if (*length) *length -= 1 + next() % (*length < 4 ? *length : 4); break;
    case 5:
        if (*length + 8 <= capacity) { uint64_t extra = next(); memcpy(packet + *length, &extra, 8); *length += 8; }
        break;
    default:
        if (words >= 2) {
            const size_t from = 4 * (next() % words), to = 4 * (next() % words);
            const size_t span = 4 * (1 + next() % 8);
            if (from + span <= *length && to + span <= *length) memmove(packet + to, packet + from, span);
        }
        break;
    }
}

int main(int argc, char **argv)
{
    if (argc < 3) { fprintf(stderr, "usage: %s ITERATIONS SEED...\n", argv[0]); return 2; }
    const unsigned long iterations = strtoul(argv[1], NULL, 10);
    const FawnBatchRenderProcs render = {
        .begin = begin_render, .end = render_void, .release = render_void, .set_pipeline = set_render_pipeline,
        .set_bind_group = set_render_group, .draw = draw, .set_scissor = scissor, .set_vertex_buffer = vertex_buffer,
        .set_index_buffer = index_buffer, .draw_indexed = draw_indexed, .draw_indirect = draw_indirect,
        .draw_indexed_indirect = draw_indirect, .set_viewport = viewport, .set_blend_constant = blend,
        .set_stencil_reference = stencil, .execute_bundles = bundles, .begin_occlusion = begin_occlusion,
        .end_occlusion = render_void,
    };
    const FawnBatchDebugProcs debug = {
        .command_insert = command_label, .command_push = command_label, .command_pop = command_pop,
        .compute_insert = compute_label, .compute_push = compute_label, .compute_pop = compute_void,
        .render_insert = render_label, .render_push = render_label, .render_pop = render_void,
    };
    const FawnBatchProcs procs = {
        .create_encoder = create_encoder, .begin_compute = begin_compute, .end_compute = compute_void,
        .release_compute = compute_void, .set_pipeline = set_compute_pipeline, .set_bind_group = set_compute_group,
        .dispatch = dispatch, .dispatch_indirect = dispatch_indirect, .copy_buffer = copy_buffer,
        .clear_buffer = clear_buffer, .buffer_size = buffer_size, .finish = finish, .release_encoder = encoder_release,
        .copy_buffer_to_texture = buffer_to_texture, .copy_texture_to_buffer = texture_to_buffer,
        .copy_texture_to_texture = texture_to_texture, .resolve_query_set = resolve_queries, .render = &render,
        .debug = &debug, .write_timestamp = write_timestamp,
    };
    unsigned long accepted = 0, rejected = 0, seeds_accepted = 0;
    for (int s = 2; s < argc; ++s) {
        FILE *file = fopen(argv[s], "rb");
        if (!file) { perror(argv[s]); return 2; }
        static uint8_t seed[1 << 20];
        const size_t seed_length = fread(seed, 1, sizeof(seed), file);
        fclose(file);
        WGPUCommandBuffer out = NULL;
        seeds_accepted += fawnEncodeCommandBatch(seed, seed_length, FAKE(WGPUDevice, 0), &procs, resolve, NULL, &out)
            == FawnBatchSuccess;
        const size_t capacity = seed_length + 4096;
        for (unsigned long i = 0; i < iterations; ++i) {
            /* Each mutant lives in its own exact-size allocation so ASan sees any read past its end. */
            uint8_t *work = malloc(capacity);
            if (!work) return 2;
            memcpy(work, seed, seed_length);
            size_t length = seed_length;
            for (uint64_t rounds = 1 + next() % 4; rounds; --rounds) mutate(work, &length, capacity);
            uint8_t *exact = malloc(length ? length : 1);
            if (!exact) return 2;
            memcpy(exact, work, length);
            free(work);
            out = NULL;
            if (fawnEncodeCommandBatch(exact, length, FAKE(WGPUDevice, 0), &procs, resolve, NULL, &out) == FawnBatchSuccess)
                ++accepted;
            else
                ++rejected;
            free(exact);
        }
    }
    printf("fawn-command-batch-fuzz: %d seeds (%lu decode cleanly), %lu mutants accepted, %lu rejected\n",
        argc - 2, seeds_accepted, accepted, rejected);
    return 0;
}
