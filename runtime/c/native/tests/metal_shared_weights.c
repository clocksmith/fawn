/* SPDX-License-Identifier: MIT */
/* Two independent Metal devices use one native allocation of read-only
 * "weights" while each keeps a private writable state buffer. Checks that the
 * allocation is one, that sharing adds no memory where a second upload adds
 * the full size, that both devices compute correctly from it, that every write
 * path is refused on both devices, and that destroying one device leaves the
 * other computing. */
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

static uint32_t weight_word(uint32_t i)
{
    uint32_t x = i * 2246822519u + 3266489917u;
    x ^= x >> 15; x *= 2654435761u; x ^= x >> 13;
    return x;
}

static uint64_t footprint(void)
{
    task_vm_info_data_t info;
    mach_msg_type_number_t count = TASK_VM_INFO_COUNT;
    assert(task_info(mach_task_self(), TASK_VM_INFO, (task_info_t)&info, &count) == KERN_SUCCESS);
    return info.phys_footprint;
}

static WGPUBuffer upload_weights(state *s, uint32_t *chunk)
{
    WGPUBuffer weights = buffer(s, WEIGHT_BYTES, WGPUBufferUsage_Storage | WGPUBufferUsage_CopyDst);
    for (uint32_t base = 0; base < WEIGHT_WORDS; base += CHUNK_WORDS) {
        for (uint32_t i = 0; i < CHUNK_WORDS; i++) chunk[i] = weight_word(base + i);
        wgpuQueueWriteBuffer(s->queue, weights, (uint64_t)base * 4u, chunk, (size_t)CHUNK_WORDS * 4u);
    }
    work_done(s);
    return weights;
}

static void seed_state(uint32_t *words, uint32_t seed)
{
    for (uint32_t i = 0; i < STATE_WORDS; i++) words[i] = seed ^ (i * 40503u);
}

static void reference_step(uint32_t *words)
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

static void workspace_open(workspace *w, state *s, WGPUBuffer weights, uint32_t seed)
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

static void run_groups(state *s, WGPUComputePipeline step, WGPUBindGroup bind, uint32_t groups)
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
static void workspace_step(workspace *w)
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

static void workspace_close(workspace *w)
{
    wgpuBindGroupRelease(w->group);
    wgpuComputePipelineRelease(w->step);
    wgpuBufferRelease(w->state_buffer);
}

/* Every way to change a sealed buffer must be a validation error. */
static void expect_writes_refused(state *s, WGPUBuffer weights)
{
    const uint32_t word = 0xdeadbeefu;
    assert(!(wgpuBufferGetUsage(weights) & WGPUBufferUsage_CopyDst));

    wgpuDevicePushErrorScope(s->device, WGPUErrorFilter_Validation);
    wgpuQueueWriteBuffer(s->queue, weights, 0, &word, sizeof(word));
    expect_validation(s);

    WGPUBuffer scratch = buffer(s, 16, WGPUBufferUsage_CopySrc | WGPUBufferUsage_CopyDst);
    wgpuDevicePushErrorScope(s->device, WGPUErrorFilter_Validation);
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, scratch, 0, weights, 0, 16);
    finish_invalid(encoder);
    wgpuCommandEncoderRelease(encoder);
    expect_validation(s);

    wgpuDevicePushErrorScope(s->device, WGPUErrorFilter_Validation);
    encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    wgpuCommandEncoderClearBuffer(encoder, weights, 0, 16);
    finish_invalid(encoder);
    wgpuCommandEncoderRelease(encoder);
    expect_validation(s);
    wgpuBufferRelease(scratch);

    /* A writable storage binding: the group may form, the dispatch may not. */
    WGPUComputePipeline writer = pipeline(s, WRITER_WGSL);
    wgpuDevicePushErrorScope(s->device, WGPUErrorFilter_Validation);
    WGPUBindGroupLayout layout = wgpuComputePipelineGetBindGroupLayout(writer, 0);
    const WGPUBindGroupEntry entry = {.binding=0,.buffer=weights,.size=WEIGHT_BYTES};
    WGPUBindGroupDescriptor descriptor = {.layout=layout,.entryCount=1,.entries=&entry};
    WGPUBindGroup bind = wgpuDeviceCreateBindGroup(s->device, &descriptor);
    wgpuBindGroupLayoutRelease(layout);
    encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    WGPUComputePassEncoder pass = wgpuCommandEncoderBeginComputePass(encoder, NULL);
    wgpuComputePassEncoderSetPipeline(pass, writer);
    if (bind) wgpuComputePassEncoderSetBindGroup(pass, 0, bind, 0, NULL);
    wgpuComputePassEncoderDispatchWorkgroups(pass, 1, 1, 1);
    wgpuComputePassEncoderEnd(pass);
    wgpuComputePassEncoderRelease(pass);
    finish_invalid(encoder);
    wgpuCommandEncoderRelease(encoder);
    expect_validation(s);
    if (bind) wgpuBindGroupRelease(bind);
    wgpuComputePipelineRelease(writer);
    work_done(s);
}

static double mib(uint64_t bytes) { return (double)bytes / (1024.0 * 1024.0); }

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
    /* Metal returns a released allocation asynchronously; poll for it. */
    uint64_t after_release = footprint();
    for (int tries = 0; tries < 100 && after_release + WEIGHT_BYTES / 2 > after_loss; tries++) {
        const struct timespec pause = {0, 100000000};
        nanosleep(&pause, NULL);
        after_release = footprint();
    }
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
