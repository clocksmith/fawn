/* SPDX-License-Identifier: MIT */
/* Shared by the shared-weights Metal tests: a 96 MiB read-only "weights"
 * buffer, a private state buffer per device, a CPU reference for each step,
 * and the check that every write path into a sealed buffer is refused. */
#ifndef DOE_TEST_SHARED_WEIGHTS_FIXTURE_H
#define DOE_TEST_SHARED_WEIGHTS_FIXTURE_H
#include "consumer.h"
#include "doe_native_snapshot.h"
#include <mach/mach.h>
#include <stdio.h>
#include <stdlib.h>
#include <time.h>

enum {
    WEIGHT_WORDS = 24u << 20, /* 96 MiB, under the default 128 MiB binding limit. */
    CHUNK_WORDS = 2u << 20,
    STATE_WORDS = 4096,
    STEPS = 8,
};
#define WEIGHT_BYTES ((uint64_t)WEIGHT_WORDS * 4u)
#define STATE_BYTES ((uint64_t)STATE_WORDS * 4u)

static const char STEP_WGSL[] =
    "@group(0) @binding(0) var<storage, read> w: array<u32>;\n"
    "@group(0) @binding(1) var<storage, read_write> st: array<u32>;\n"
    "@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {\n"
    "  let i = id.x;\n"
    "  if (i >= arrayLength(&st)) { return; }\n"
    "  let k = (st[i] ^ (i * 2654435761u)) % arrayLength(&w);\n"
    "  st[i] = st[i] * 1664525u + w[k] + 1013904223u;\n"
    "}\n";
static const char WRITER_WGSL[] =
    "@group(0) @binding(0) var<storage, read_write> w: array<u32>;\n"
    "@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3u) {\n"
    "  w[id.x] = 0xdeadbeefu;\n"
    "}\n";

static inline uint32_t weight_word(uint32_t i)
{
    uint32_t x = i * 2246822519u + 3266489917u;
    x ^= x >> 15; x *= 2654435761u; x ^= x >> 13;
    return x;
}

static inline uint64_t footprint(void)
{
    task_vm_info_data_t info;
    mach_msg_type_number_t count = TASK_VM_INFO_COUNT;
    assert(task_info(mach_task_self(), TASK_VM_INFO, (task_info_t)&info, &count) == KERN_SUCCESS);
    return info.phys_footprint;
}

static inline WGPUBuffer upload_weights(state *s, uint32_t *chunk)
{
    /* The usage a model runtime gives its weights. */
    WGPUBuffer weights = buffer(s, WEIGHT_BYTES,
        WGPUBufferUsage_Storage | WGPUBufferUsage_CopySrc | WGPUBufferUsage_CopyDst);
    for (uint32_t base = 0; base < WEIGHT_WORDS; base += CHUNK_WORDS) {
        for (uint32_t i = 0; i < CHUNK_WORDS; i++) chunk[i] = weight_word(base + i);
        wgpuQueueWriteBuffer(s->queue, weights, (uint64_t)base * 4u, chunk, (size_t)CHUNK_WORDS * 4u);
    }
    work_done(s);
    return weights;
}

static inline void seed_state(uint32_t *words, uint32_t seed)
{
    for (uint32_t i = 0; i < STATE_WORDS; i++) words[i] = seed ^ (i * 40503u);
}

static inline void reference_step(uint32_t *words)
{
    for (uint32_t i = 0; i < STATE_WORDS; i++) {
        uint32_t k = (words[i] ^ (i * 2654435761u)) % WEIGHT_WORDS;
        words[i] = words[i] * 1664525u + weight_word(k) + 1013904223u;
    }
}

typedef struct workspace {
    state *s;
    WGPUBuffer state_buffer;
    WGPUComputePipeline step;
    WGPUBindGroup group;
    uint32_t expected[STATE_WORDS];
} workspace;

static inline void workspace_open(workspace *w, state *s, WGPUBuffer weights, uint32_t seed)
{
    w->s = s;
    seed_state(w->expected, seed);
    w->state_buffer = buffer(s, STATE_BYTES,
        WGPUBufferUsage_Storage | WGPUBufferUsage_CopyDst | WGPUBufferUsage_CopySrc);
    wgpuQueueWriteBuffer(s->queue, w->state_buffer, 0, w->expected, STATE_BYTES);
    w->step = pipeline(s, STEP_WGSL);
    const WGPUBindGroupEntry entries[] = {
        {.binding=0,.buffer=weights,.size=WEIGHT_BYTES},
        {.binding=1,.buffer=w->state_buffer,.size=STATE_BYTES}};
    w->group = group(s, w->step, entries, 2);
}

static inline void run_groups(state *s, WGPUComputePipeline step, WGPUBindGroup bind, uint32_t groups)
{
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    WGPUComputePassEncoder pass = wgpuCommandEncoderBeginComputePass(encoder, NULL);
    wgpuComputePassEncoderSetPipeline(pass, step);
    wgpuComputePassEncoderSetBindGroup(pass, 0, bind, 0, NULL);
    wgpuComputePassEncoderDispatchWorkgroups(pass, groups, 1, 1);
    wgpuComputePassEncoderEnd(pass);
    wgpuComputePassEncoderRelease(pass);
    submit(s, encoder);
}

/* One step on the GPU and in the reference, then compare every word. */
static inline void workspace_step(workspace *w)
{
    state *s = w->s;
    run_groups(s, w->step, w->group, STATE_WORDS / 64);
    reference_step(w->expected);
    WGPUBuffer readback = buffer(s, STATE_BYTES, WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead);
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, w->state_buffer, 0, readback, 0, STATE_BYTES);
    submit(s, encoder);
    const void *data = map(s, readback, STATE_BYTES);
    assert(!memcmp(data, w->expected, STATE_BYTES));
    wgpuBufferUnmap(readback);
    wgpuBufferRelease(readback);
    work_done(s);
}

static inline void workspace_close(workspace *w)
{
    wgpuBindGroupRelease(w->group);
    wgpuComputePipelineRelease(w->step);
    wgpuBufferRelease(w->state_buffer);
}

static inline uint32_t first_word(state *s, WGPUBuffer weights)
{
    WGPUBuffer readback = buffer(s, 16, WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead);
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, weights, 0, readback, 0, 16);
    submit(s, encoder);
    uint32_t word;
    memcpy(&word, map(s, readback, 16), sizeof(word));
    wgpuBufferUnmap(readback);
    wgpuBufferRelease(readback);
    work_done(s);
    return word;
}

/* A write to a shared buffer is not an error: the writer gets a private copy
 * holding the write, and the other owner's contents and work are untouched.
 * The write arrives through the queue, or through a writable storage binding
 * (the path an unmodified model runtime took in the browser). The original
 * bytes are put back at the end so the writer's reference still applies. */
static inline void expect_private_copy_on_write(state *s, WGPUBuffer weights, WGPUBuffer other, workspace *other_work,
    bool by_storage_binding)
{
    uint32_t original[64];
    for (uint32_t i = 0; i < 64; i++) original[i] = weight_word(i);
    const uintptr_t shared = doeNativeMetalBufferAllocation(weights);
    assert(shared && shared == doeNativeMetalBufferAllocation(other));
    assert(!(wgpuBufferGetUsage(weights) & WGPUBufferUsage_CopyDst));
    const unsigned errors = s->errors;
    uint32_t written = ~original[0];

    if (!by_storage_binding) {
        wgpuQueueWriteBuffer(s->queue, weights, 0, &written, sizeof(written));
    } else {
        written = 0xdeadbeefu;
        WGPUComputePipeline writer = pipeline(s, WRITER_WGSL);
        const WGPUBindGroupEntry entry = {.binding=0,.buffer=weights,.size=WEIGHT_BYTES};
        WGPUBindGroup bind = group(s, writer, &entry, 1);
        run_groups(s, writer, bind, 1);
        wgpuBindGroupRelease(bind);
        wgpuComputePipelineRelease(writer);
    }
    work_done(s);
    assert(s->errors == errors);
    assert(doeNativeMetalBufferAllocation(weights) != shared); /* The writer left the shared allocation. */
    assert(doeNativeMetalBufferAllocation(other) == shared);
    assert(wgpuBufferGetUsage(weights) & WGPUBufferUsage_CopyDst);
    assert(first_word(s, weights) == written); /* The write landed in the private copy... */
    assert(first_word(other_work->s, other) == original[0]); /* ...and nowhere else. */
    workspace_step(other_work);

    wgpuQueueWriteBuffer(s->queue, weights, 0, original, sizeof(original));
    work_done(s);
    assert(s->errors == errors && first_word(s, weights) == original[0]);
}

static inline double mib(uint64_t bytes) { return (double)bytes / (1024.0 * 1024.0); }

/* Metal returns a released allocation asynchronously; wait until the footprint
 * is at most limit, for up to ten seconds. */
static inline uint64_t footprint_at_most(uint64_t limit)
{
    uint64_t now = footprint();
    for (int tries = 0; tries < 100 && now > limit; tries++) {
        const struct timespec pause = {0, 100000000};
        nanosleep(&pause, NULL);
        now = footprint();
    }
    return now;
}
#endif
