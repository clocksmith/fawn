/* SPDX-License-Identifier: MIT
 * Submissions that share one recording (doeNativeQueueBundle). A hook at
 * vkQueueSubmit counts what reaches the driver, and a wrapper can make accepted
 * work look unfinished, so each rule is checked without a race:
 * - a caller that did not ask for it, and an idle queue, submit at once;
 * - checks, errors and single use stay in wgpuQueueSubmit;
 * - results are those of separate submissions, with queue writes in between;
 * - whatever waits for work or asks about it submits the open recording first;
 * - a recording takes as much work as fits the time that finished work took, and
 *   little that nobody has timed; large destroyed memory does not wait in it;
 * - without any call the library submits it once the queue has run dry;
 * - a refused or failed recording ends all of its members and loses the device,
 *   and so does each host allocation that fails while submissions share one. */
#include "../src/internal.h"
#include "../src/pending.h"
#include "../src/queue_bundle.h"
#include "../../backends/vulkan/src/internal.h" /* The driver's entry points. */
#include "../include/doe_native_exit.h"
#include "../include/doe_native_queue.h"
#include "consumer.h"
#include <errno.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

static atomic_bool unfinished, refuse, fail_copy, fail_work;
static atomic_uint submits, recordings, closed;
static _Atomic(native_device *) current;
static _Thread_local unsigned allocations, fail_at; /* The worker's allocations never fail. */
static VkResult (*driver_submit)(VkQueue, uint32_t, const VkSubmitInfo *, VkFence);

static VkResult counted_submit(VkQueue queue, uint32_t count, const VkSubmitInfo *info, VkFence fence)
{
    if (atomic_exchange(&refuse, false)) return -1; /* VK_ERROR_OUT_OF_HOST_MEMORY: nothing was submitted. */
    atomic_fetch_add(&submits, 1);
    for (uint32_t i = 0; i < count; ++i) atomic_fetch_add(&recordings, info[i].commandBufferCount);
    return driver_submit(queue, count, info, fence);
}
static void nap(long ns)
{
    struct timespec delay = {.tv_sec = 0, .tv_nsec = ns};
    while (nanosleep(&delay, &delay) && errno == EINTR) {}
}
doe_vk_status __real_doe_vk_commands_poll(doe_vk_commands *, doe_vk_error *);
doe_vk_status __wrap_doe_vk_commands_poll(doe_vk_commands *commands, doe_vk_error *error)
{
    if (atomic_load(&unfinished) && doe_vk_commands_in_flight(commands)) return DOE_VK_PENDING;
    doe_vk_status status = __real_doe_vk_commands_poll(commands, error);
    if (status != DOE_VK_OK || !atomic_exchange(&fail_work, false)) return status;
    if (error) *error = (doe_vk_error){DOE_VK_NATIVE_FAILURE, -900, "injected work"};
    return DOE_VK_NATIVE_FAILURE;
}
doe_vk_status __real_doe_vk_commands_block(const doe_vk_commands *, uint64_t);
doe_vk_status __wrap_doe_vk_commands_block(const doe_vk_commands *commands, uint64_t timeout)
{
    if (!atomic_load(&unfinished)) return __real_doe_vk_commands_block(commands, timeout);
    nap(1000000);
    return DOE_VK_PENDING;
}
doe_vk_status __real_doe_vk_commands_copy(doe_vk_commands *, doe_vk_buffer *, uint64_t, doe_vk_buffer *, uint64_t, uint64_t);
doe_vk_status __wrap_doe_vk_commands_copy(doe_vk_commands *commands, doe_vk_buffer *source, uint64_t from,
    doe_vk_buffer *destination, uint64_t to, uint64_t size)
{
    if (atomic_exchange(&fail_copy, false)) return DOE_VK_OUT_OF_MEMORY;
    return __real_doe_vk_commands_copy(commands, source, from, destination, to, size);
}
void __real_native_buffer_close(native_buffer *);
void __wrap_native_buffer_close(native_buffer *payload)
{
    /* The worker may still close what the test before this one had. */
    const bool counts = payload->device == atomic_load(&current);
    __real_native_buffer_close(payload);
    if (counts) atomic_fetch_add(&closed, 1);
}

static bool fails(void) { return fail_at && ++allocations == fail_at; }
void *__real_malloc(size_t);
void *__real_calloc(size_t, size_t);
void *__real_realloc(void *, size_t);
void *__wrap_malloc(size_t size) { return fails() ? NULL : __real_malloc(size); }
void *__wrap_calloc(size_t count, size_t size) { return fails() ? NULL : __real_calloc(count, size); }
void *__wrap_realloc(void *old, size_t size) { return fails() ? NULL : __real_realloc(old, size); }

static native_device *begin(state *s, uint32_t limit)
{
    *s = (state){0};
    consumer_init(s);
    native_device *device = (native_device *)s->device;
    atomic_store(&current, device);
    doe_vk_context *context = device->backend.value.vulkan.context;
    native_lock(device);
    driver_submit = context->vk.vkQueueSubmit;
    context->vk.vkQueueSubmit = counted_submit;
    native_unlock(device);
    assert(doeNativeQueueBundle(s->queue, limit));
    atomic_store(&submits, 0);
    atomic_store(&recordings, 0);
    return device;
}
/* Exercise both vendors on one Vulkan driver. Change only the queue policy
 * in the native view of the caps and leave the real memory policy alone. */
static native_device *begin_profile(state *s, uint32_t limit, uint32_t vendor)
{
    native_device *device = begin(s, 0);
    native_lock(device);
    doe_vk_caps *caps = &device->backend.value.vulkan.caps;
    const uint32_t selected = doe_vk_resource_profile_select(vendor, &device->backend.value.vulkan.context->memory);
    const uint32_t mask = DOE_VK_RESOURCE_SHORT_BUNDLES;
    caps->resource_profile = (caps->resource_profile & ~mask) | (selected & mask);
    native_unlock(device);
    assert(doeNativeQueueBundle(s->queue, limit));
    return device;
}
/* What finished work took per item; 0: none has finished yet. */
static void took(native_device *device, uint64_t ns)
{
    native_lock(device);
    device->bundle.item_ns = ns;
    native_unlock(device);
}
/* Submissions in the open recording; each here has one command buffer. */
static unsigned waiting(native_device *device)
{
    native_lock(device);
    unsigned count = device->bundle.open ? (unsigned)device->bundle.open->count : 0;
    native_unlock(device);
    return count;
}
static WGPUBuffer plain(state *s)
{
    return buffer(s, 16, WGPUBufferUsage_CopySrc | WGPUBufferUsage_CopyDst);
}
static WGPUBuffer readable(state *s)
{
    return buffer(s, 16, WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead);
}
static WGPUCommandBuffer copy(state *s, WGPUBuffer source, WGPUBuffer destination)
{
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, source, 0, destination, 0, 16);
    WGPUCommandBuffer commands = wgpuCommandEncoderFinish(encoder, NULL);
    wgpuCommandEncoderRelease(encoder);
    assert(commands);
    return commands;
}
static void submit_copy(state *s, WGPUBuffer source, WGPUBuffer destination)
{
    WGPUCommandBuffer commands = copy(s, source, destination);
    wgpuQueueSubmit(s->queue, 1, &commands);
    wgpuCommandBufferRelease(commands);
}
static void write_word(state *s, WGPUBuffer destination, uint32_t value)
{
    wgpuQueueWriteBuffer(s->queue, destination, 0, (const uint32_t[4]){value, value + 1, value + 2, value + 3}, 16);
}
static void expect(state *s, WGPUBuffer source, uint32_t value)
{
    assert(!memcmp(map(s, source, 16), (const uint32_t[4]){value, value + 1, value + 2, value + 3}, 16));
    wgpuBufferUnmap(source);
}
/* Accepted work that looks unfinished, so the next submissions wait. */
static void occupy(state *s, native_device *device, WGPUBuffer source, WGPUBuffer destination)
{
    atomic_store(&unfinished, true);
    atomic_store(&submits, 0);
    submit_copy(s, source, destination);
    assert(atomic_load(&submits) == 1 && !waiting(device)); /* An idle queue gets it at once. */
    took(device, 1); /* Work is short, however slow this host is. */
}

static void a_plain_caller_submits_at_once(void)
{
    state s;
    native_device *device = begin(&s, 0);
    WGPUBuffer source = plain(&s), destination = plain(&s);
    atomic_store(&unfinished, true);
    for (unsigned i = 1; i <= 3; ++i) {
        submit_copy(&s, source, destination);
        assert(atomic_load(&submits) == i && atomic_load(&recordings) == i && !waiting(device));
    }
    atomic_store(&unfinished, false);
    wgpuBufferRelease(source);
    wgpuBufferRelease(destination);
    consumer_finish(&s);
}

/* Check the actual dependency between two public submissions, even on a
 * driver that executes copies in order when the barrier is missing. */
static doe_vk_functions saved;
static VkCommandBuffer observed;
static VkBuffer produced;
static unsigned copies;
static bool ordered;

static void observe_barrier(VkCommandBuffer command, VkFlags src, VkFlags dst, VkFlags flags,
    uint32_t count, const void *memory, uint32_t buffers, const void *buffer_info, uint32_t images, const void *image_info)
{
    const VkMemoryBarrier *barrier = memory;
    if (command == observed && (src & VK_PIPELINE_STAGE_ALL_COMMANDS_BIT) && (dst & VK_PIPELINE_STAGE_ALL_COMMANDS_BIT) &&
        count == 1 && (barrier->srcAccessMask & VK_ACCESS_MEMORY_WRITE_BIT) &&
        (barrier->dstAccessMask & VK_ACCESS_MEMORY_READ_BIT)) ordered = true;
    saved.vkCmdPipelineBarrier(command, src, dst, flags, count, memory, buffers, buffer_info, images, image_info);
}
static void observe_copy(VkCommandBuffer command, VkBuffer src, VkBuffer dst, uint32_t count, const VkBufferCopy *regions)
{
    if (!copies) {
        observed = command;
        produced = dst;
    } else assert(command == observed && src == produced && ordered);
    ++copies;
    saved.vkCmdCopyBuffer(command, src, dst, count, regions);
}
static void dependent_submissions(void)
{
    state s;
    native_device *device = begin(&s, 100);
    WGPUBuffer a = plain(&s), b = plain(&s), c = readable(&s);
    write_word(&s, a, 17);
    occupy(&s, device, a, b);
    native_lock(device);
    doe_vk_functions *vk = &device->backend.value.vulkan.context->vk;
    saved = *vk;
    vk->vkCmdPipelineBarrier = observe_barrier;
    vk->vkCmdCopyBuffer = observe_copy;
    native_unlock(device);
    submit_copy(&s, a, b);
    submit_copy(&s, b, c);
    assert(waiting(device) == 2 && atomic_load(&submits) == 1);
    atomic_store(&unfinished, false);
    work_done(&s);
    native_lock(device);
    vk->vkCmdPipelineBarrier = saved.vkCmdPipelineBarrier;
    vk->vkCmdCopyBuffer = saved.vkCmdCopyBuffer;
    assert(copies == 2 && atomic_load(&recordings) == 2);
    native_unlock(device);
    expect(&s, c, 17);
    wgpuBufferRelease(a);
    wgpuBufferRelease(b);
    wgpuBufferRelease(c);
    consumer_finish(&s);
}

/* One recording, but every copy reads what the queue held at its own place. */
static void results_keep_queue_order(void)
{
    state s;
    native_device *device = begin(&s, 100);
    WGPUBuffer source = plain(&s), chain = plain(&s), results[4];
    for (unsigned i = 0; i < 4; ++i) results[i] = readable(&s);
    write_word(&s, source, 100);
    occupy(&s, device, source, results[0]);
    write_word(&s, source, 200);
    submit_copy(&s, source, results[1]);
    submit_copy(&s, source, chain);
    write_word(&s, source, 300);
    submit_copy(&s, source, results[2]);
    write_word(&s, source, 400);
    submit_copy(&s, chain, results[3]);
    write_word(&s, chain, 500); /* After the last submission: it goes on its own. */
    assert(waiting(device) == 4 && atomic_load(&submits) == 1 && !s.errors);
    atomic_store(&unfinished, false);
    work_done(&s);
    assert(!waiting(device) && atomic_load(&submits) == 3 && atomic_load(&recordings) == 3);
    expect(&s, results[0], 100);
    expect(&s, results[1], 200);
    expect(&s, results[2], 300);
    expect(&s, results[3], 200);
    submit_copy(&s, chain, results[0]);
    submit_copy(&s, source, results[1]);
    expect(&s, results[0], 500);
    expect(&s, results[1], 400);
    for (unsigned i = 0; i < 4; ++i) wgpuBufferRelease(results[i]);
    wgpuBufferRelease(source);
    wgpuBufferRelease(chain);
    consumer_finish(&s);
}

/* The queue has run dry, so no work is pending, but the open recording still reads the buffer. */
static void a_direct_write_does_not_overtake(void)
{
    state s;
    native_device *device = begin(&s, 100);
    WGPUBuffer source = plain(&s), destination = plain(&s), results[2] = {readable(&s), readable(&s)};
    write_word(&s, source, 10);
    occupy(&s, device, source, destination);
    submit_copy(&s, source, results[0]);
    native_lock(device); /* Keeps the worker from submitting it. */
    atomic_store(&unfinished, false);
    for (unsigned i = 0; i < 500 && device->pending; ++i) {
        nap(10000000);
        native_progress_pending(device);
    }
    assert(!device->pending && waiting(device) == 1);
    device->bundle.item_ns = 1; /* This test is slow, not its work. */
    write_word(&s, source, 20);
    submit_copy(&s, source, results[1]);
    assert(waiting(device) == 2 && atomic_load(&submits) == 1);
    native_unlock(device);
    expect(&s, results[0], 10);
    expect(&s, results[1], 20);
    wgpuBufferRelease(source);
    wgpuBufferRelease(destination);
    wgpuBufferRelease(results[0]);
    wgpuBufferRelease(results[1]);
    consumer_finish(&s);
}

static void checks_stay_in_submit(void)
{
    state s;
    native_device *device = begin(&s, 100);
    WGPUBuffer source = plain(&s), destination = plain(&s), result = readable(&s), gone = plain(&s);
    write_word(&s, source, 7);
    WGPUCommandBuffer once = copy(&s, source, result), late = copy(&s, gone, result);
    occupy(&s, device, source, destination);
    wgpuDevicePushErrorScope(s.device, WGPUErrorFilter_Validation);
    wgpuQueueSubmit(s.queue, 1, &once);
    wgpuQueueSubmit(s.queue, 1, &once); /* A command buffer is used up by its submission, not by the hand-over. */
    assert(waiting(device) == 1);
    expect_validation(&s);
    wgpuBufferDestroy(gone);
    wgpuDevicePushErrorScope(s.device, WGPUErrorFilter_Validation);
    submit_copy(&s, source, destination);
    wgpuQueueSubmit(s.queue, 1, &late);
    assert(waiting(device) == 1); /* The refused one leaves the open recording as it was. */
    expect_validation(&s);
    atomic_store(&unfinished, false);
    expect(&s, result, 7);
    wgpuCommandBufferRelease(once);
    wgpuCommandBufferRelease(late);
    wgpuBufferRelease(source);
    wgpuBufferRelease(destination);
    wgpuBufferRelease(result);
    wgpuBufferRelease(gone);
    consumer_finish(&s);
}

static void limits_bound_a_recording(void)
{
    state s;
    native_device *device = begin_profile(&s, 3, 0x1002);
    WGPUBuffer source = plain(&s), destination = plain(&s);
    occupy(&s, device, source, destination);
    for (unsigned i = 1; i <= 6; ++i) {
        submit_copy(&s, source, destination);
        assert(waiting(device) == i % 3 && atomic_load(&submits) == 1 + i / 3);
    }
    /* So do 16 MiB of queue writes. */
    enum { LARGE = 9 << 20 };
    assert(doeNativeQueueBundle(s.queue, 100));
    WGPUBuffer large = buffer(&s, LARGE, WGPUBufferUsage_CopySrc | WGPUBufferUsage_CopyDst);
    void *bytes = calloc(1, LARGE);
    assert(bytes);
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s.device, NULL);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, large, 0, destination, 0, 16);
    submit(&s, encoder);
    assert(waiting(device) == 1 && atomic_load(&submits) == 3);
    wgpuQueueWriteBuffer(s.queue, large, 0, bytes, LARGE);
    submit_copy(&s, source, destination);
    assert(waiting(device) == 2 && atomic_load(&submits) == 3);
    wgpuQueueWriteBuffer(s.queue, large, 0, bytes, LARGE);
    submit_copy(&s, source, destination);
    assert(!waiting(device) && atomic_load(&submits) == 4);
    free(bytes);
    /* Ending it leaves nothing open. */
    submit_copy(&s, source, destination);
    assert(waiting(device) == 1);
    assert(doeNativeQueueBundle(s.queue, 1));
    assert(!waiting(device) && atomic_load(&submits) == 5);
    submit_copy(&s, source, destination);
    assert(!waiting(device) && atomic_load(&submits) == 6);
    atomic_store(&unfinished, false);
    wgpuBufferRelease(large);
    wgpuBufferRelease(source);
    wgpuBufferRelease(destination);
    consumer_finish(&s);
}

/* A program may split long work, because a driver ends a recording that runs for
 * too long. So what finished work took per item decides how much one may hold. */
static void time_bounds_a_recording(void)
{
    state s;
    native_device *device = begin_profile(&s, 104, 0x8086);
    WGPUBuffer source = plain(&s), destination = plain(&s);
    occupy(&s, device, source, destination);
    static const struct { uint64_t item_ns; unsigned most; } cases[] = {
        {0, 8}, {1, 104}, {500000, 100}, {1000000, 50}, {2000000, 25}, {2000001, 1}, {60000000, 1}, {UINT64_MAX, 1}};
    for (size_t i = 0; i < sizeof(cases) / sizeof(cases[0]); ++i) {
        took(device, cases[i].item_ns);
        atomic_store(&submits, 0);
        for (unsigned n = 1; n <= 2 * cases[i].most; ++n) {
            submit_copy(&s, source, destination);
            assert(waiting(device) == n % cases[i].most && atomic_load(&submits) == n / cases[i].most);
        }
    }
    atomic_store(&unfinished, false);
    work_done(&s);

    /* It rises at once to what the last work took per item, here 30 ms and more ... */
    struct timespec from, to;
    occupy(&s, device, source, destination);
    took(device, 1);
    nap(30000000);
    atomic_store(&unfinished, false);
    work_done(&s);
    native_lock(device);
    const uint64_t slow = device->bundle.item_ns;
    native_unlock(device);
    assert(slow >= 30000000);
    /* ... and falls by at most half each time. */
    submit_copy(&s, source, destination);
    work_done(&s);
    native_lock(device);
    assert(device->bundle.item_ns >= slow / 2);
    native_unlock(device);
    bool short_again = false; /* A busy host may need more than ten. */
    for (unsigned i = 0; i < 200 && !short_again; ++i) {
        submit_copy(&s, source, destination);
        work_done(&s);
        native_lock(device);
        short_again = device->bundle.item_ns < 10000000;
        native_unlock(device);
    }
    assert(short_again);
    /* 61 items share the time of theirs. */
    occupy(&s, device, source, destination);
    for (unsigned i = 1; i <= 60; ++i) submit_copy(&s, source, destination);
    assert(waiting(device) == 60);
    assert(doe_monotonic_now(&from).status == DOE_HOST_OK);
    native_lock(device);
    device->bundle.finished = from;
    device->bundle.item_ns = 1;
    native_unlock(device);
    doeNativeQueueHandOver(s.queue);
    nap(30000000);
    atomic_store(&unfinished, false);
    work_done(&s);
    assert(doe_monotonic_now(&to).status == DOE_HOST_OK);
    native_lock(device);
    const uint64_t elapsed = (uint64_t)(to.tv_sec - from.tv_sec) * 1000000000 + (uint64_t)to.tv_nsec - (uint64_t)from.tv_nsec;
    assert(device->bundle.item_ns >= 30000000 / 61 && device->bundle.item_ns <= elapsed / 61 + 1);
    native_unlock(device);
    wgpuBufferRelease(source);
    wgpuBufferRelease(destination);
    consumer_finish(&s);
}

static WGPUCommandBuffer dispatches(state *s, WGPUComputePipeline compute, unsigned count)
{
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    WGPUComputePassEncoder pass = wgpuCommandEncoderBeginComputePass(encoder, NULL);
    wgpuComputePassEncoderSetPipeline(pass, compute);
    for (unsigned i = 0; i < count; ++i) wgpuComputePassEncoderDispatchWorkgroups(pass, 1, 1, 1);
    wgpuComputePassEncoderEnd(pass);
    wgpuComputePassEncoderRelease(pass);
    WGPUCommandBuffer commands = wgpuCommandEncoderFinish(encoder, NULL);
    wgpuCommandEncoderRelease(encoder);
    assert(commands);
    return commands;
}
/* Three draws, and a render bundle of three that the pass runs twice. */
static WGPUCommandBuffer nine_draws(state *s)
{
    WGPUShaderSourceWGSL source = WGPU_SHADER_SOURCE_WGSL_INIT;
    source.code = (WGPUStringView){"@vertex fn v() -> @builtin(position) vec4f { return vec4f(); }"
        "@fragment fn f() -> @location(0) vec4f { return vec4f(); }", WGPU_STRLEN};
    WGPUShaderModuleDescriptor descriptor = {.nextInChain = &source.chain};
    WGPUShaderModule shader = wgpuDeviceCreateShaderModule(s->device, &descriptor);
    WGPUColorTargetState target = {.format = WGPUTextureFormat_RGBA8Unorm, .writeMask = WGPUColorWriteMask_All};
    WGPUFragmentState fragment = {.module = shader, .targetCount = 1, .targets = &target};
    WGPURenderPipelineDescriptor render = WGPU_RENDER_PIPELINE_DESCRIPTOR_INIT;
    render.vertex.module = shader;
    render.fragment = &fragment;
    WGPURenderPipeline draws = wgpuDeviceCreateRenderPipeline(s->device, &render);
    WGPURenderBundleEncoderDescriptor format = WGPU_RENDER_BUNDLE_ENCODER_DESCRIPTOR_INIT;
    format.colorFormatCount = 1;
    format.colorFormats = &target.format;
    WGPURenderBundleEncoder recorder = wgpuDeviceCreateRenderBundleEncoder(s->device, &format);
    wgpuRenderBundleEncoderSetPipeline(recorder, draws);
    for (unsigned i = 0; i < 3; ++i) wgpuRenderBundleEncoderDraw(recorder, 1, 1, 0, 0);
    WGPURenderBundle twice[2] = {wgpuRenderBundleEncoderFinish(recorder, NULL)};
    twice[1] = twice[0];
    WGPUTexture image = texture(s, target.format, WGPUTextureUsage_RenderAttachment, 1);
    WGPUTextureView view = wgpuTextureCreateView(image, NULL);
    WGPURenderPassColorAttachment color = WGPU_RENDER_PASS_COLOR_ATTACHMENT_INIT;
    color.view = view;
    color.loadOp = WGPULoadOp_Clear;
    color.storeOp = WGPUStoreOp_Store;
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    WGPURenderPassEncoder pass = wgpuCommandEncoderBeginRenderPass(encoder,
        &(WGPURenderPassDescriptor){.colorAttachmentCount = 1, .colorAttachments = &color});
    wgpuRenderPassEncoderSetPipeline(pass, draws);
    for (unsigned i = 0; i < 3; ++i) wgpuRenderPassEncoderDraw(pass, 1, 1, 0, 0);
    wgpuRenderPassEncoderExecuteBundles(pass, 2, twice);
    wgpuRenderPassEncoderEnd(pass);
    WGPUCommandBuffer commands = wgpuCommandEncoderFinish(encoder, NULL);
    assert(commands && !s->errors);
    wgpuRenderPassEncoderRelease(pass);
    wgpuCommandEncoderRelease(encoder);
    wgpuTextureViewRelease(view);
    wgpuTextureRelease(image);
    wgpuRenderBundleRelease(twice[0]);
    wgpuRenderBundleEncoderRelease(recorder);
    wgpuRenderPipelineRelease(draws);
    wgpuShaderModuleRelease(shader);
    return commands;
}
/* Its work items, and what they count against the limit. */
static uint64_t work_of(native_device *device, WGPUCommandBuffer *commands, size_t count, uint64_t *weight)
{
    native_pending pending = {.resources = (doe_resource_commands **)commands, .count = count};
    native_lock(device);
    native_bundle_weigh(device, &pending);
    native_unlock(device);
    if (weight) *weight = pending.weight;
    return pending.work;
}
/* The limits count dispatches and draws. A submission stays whole. */
static void work_items_are_counted(void)
{
    state s;
    native_device *device = begin(&s, 100);
    WGPUBuffer source = plain(&s), destination = plain(&s);
    WGPUComputePipeline compute = pipeline(&s, "@compute @workgroup_size(1) fn main() {}");
    WGPUCommandBuffer proof = dispatches(&s, compute, 1);
    wgpuQueueSubmit(s.queue, 1, &proof);
    wgpuCommandBufferRelease(proof);
    work_done(&s);
    assert(doeNativeQueueBundle(s.queue, 10));
    occupy(&s, device, source, destination);
    static const struct { unsigned items, waiting, submits; } steps[] = {
        {4, 1, 1}, {4, 2, 1}, /* 8 of 10 */
        {4, 1, 2}, /* would be 12: the two go first */
        {6, 0, 3}, /* full */
        {3, 1, 3}, {10, 0, 5}, /* too much for company: the open one, then this one */
        {25, 0, 6}, {9, 1, 6}, {1, 0, 7}};
    for (size_t i = 0; i < sizeof(steps) / sizeof(steps[0]); ++i) {
        WGPUCommandBuffer commands = dispatches(&s, compute, steps[i].items);
        assert(work_of(device, &commands, 1, NULL) == steps[i].items);
        wgpuQueueSubmit(s.queue, 1, &commands);
        assert(waiting(device) == steps[i].waiting && atomic_load(&submits) == steps[i].submits);
        wgpuCommandBufferRelease(commands);
    }
    /* At 0.5 ms each, more than 4 items keep the GPU busy long enough: they do
     * not wait for others, and nothing waits any longer once they have joined. */
    took(device, 500000);
    atomic_store(&submits, 0);
    static const struct { unsigned items, waiting, submits; } busy[] = {{4, 1, 0}, {4, 2, 0}, {5, 0, 1}, {5, 0, 2}, {4, 1, 2}};
    assert(doeNativeQueueBundle(s.queue, 100));
    for (size_t i = 0; i < sizeof(busy) / sizeof(busy[0]); ++i) {
        WGPUCommandBuffer commands = dispatches(&s, compute, busy[i].items);
        wgpuQueueSubmit(s.queue, 1, &commands);
        assert(waiting(device) == busy[i].waiting && atomic_load(&submits) == busy[i].submits);
        wgpuCommandBufferRelease(commands);
    }
    WGPUCommandBuffer several[3] = {dispatches(&s, compute, 2), copy(&s, source, destination), dispatches(&s, compute, 5)};
    assert(work_of(device, several, 3, NULL) == 7 && work_of(device, &several[1], 1, NULL) == 1);
    WGPUCommandBuffer drawn = nine_draws(&s);
    assert(work_of(device, &drawn, 1, NULL) == 9);
    wgpuCommandBufferRelease(drawn);
    for (unsigned i = 0; i < 3; ++i) wgpuCommandBufferRelease(several[i]);
    atomic_store(&unfinished, false);
    wgpuComputePipelineRelease(compute);
    wgpuBufferRelease(source);
    wgpuBufferRelease(destination);
    consumer_finish(&s);
}

static WGPUCommandBuffer dispatch_groups(state *s, WGPUComputePipeline compute, uint32_t x, uint32_t y, WGPUBuffer indirect)
{
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    WGPUComputePassEncoder pass = wgpuCommandEncoderBeginComputePass(encoder, NULL);
    wgpuComputePassEncoderSetPipeline(pass, compute);
    if (indirect) wgpuComputePassEncoderDispatchWorkgroupsIndirect(pass, indirect, 0);
    else wgpuComputePassEncoderDispatchWorkgroups(pass, x, y, 1);
    wgpuComputePassEncoderEnd(pass);
    wgpuComputePassEncoderRelease(pass);
    WGPUCommandBuffer commands = wgpuCommandEncoderFinish(encoder, NULL);
    wgpuCommandEncoderRelease(encoder);
    assert(commands);
    return commands;
}
/* With the Node caller's request of 128, short recordings hold 16 proven
 * dispatches. Both profiles hand over after 8 unproven dispatches. */
static void unproven_work_is_bounded(uint32_t vendor, unsigned limit)
{
    state s;
    native_device *device = begin_profile(&s, 128, vendor);
    WGPUBuffer source = plain(&s), destination = plain(&s);
    WGPUBuffer indirect = buffer(&s, 12, WGPUBufferUsage_Indirect | WGPUBufferUsage_CopyDst);
    wgpuQueueWriteBuffer(s.queue, indirect, 0, (const uint32_t[3]){1, 1, 1}, 12);
    WGPUComputePipeline first = pipeline(&s, "@compute @workgroup_size(1) fn main() {}");
    WGPUComputePipeline second = pipeline(&s, "@compute @workgroup_size(2) fn main() {}");
    const struct { WGPUComputePipeline pipeline; uint32_t x, y; bool indirect; unsigned most; } steps[] = {
        {first, 1, 1, false, 8}, {first, 1, 1, false, limit}, {first, 2, 2, false, limit}, /* four times as much */
        {first, 17, 1, false, 8}, {first, 17, 4, false, limit}, {first, 1, 1, false, limit}, {first, 1, 1, true, limit},
        {second, 1, 1, true, 8}, {second, 1, 1, true, limit}, {second, 2, 2, false, limit}, {second, 0, 1, false, limit},
        {second, 17, 1, false, 8}};
    for (size_t i = 0; i < sizeof(steps) / sizeof(steps[0]); ++i) {
        WGPUCommandBuffer commands = dispatch_groups(&s, steps[i].pipeline, steps[i].x, steps[i].y, steps[i].indirect ? indirect : NULL);
        uint64_t weight = 0;
        occupy(&s, device, source, destination);
        assert(work_of(device, &commands, 1, &weight) == 1 && weight == limit / steps[i].most);
        wgpuCommandBufferRelease(commands);
        /* It proves nothing while it runs, so a second recording is no longer. */
        for (unsigned n = 1; n <= 2 * steps[i].most; ++n) {
            commands = dispatch_groups(&s, steps[i].pipeline, steps[i].x, steps[i].y, steps[i].indirect ? indirect : NULL);
            wgpuQueueSubmit(s.queue, 1, &commands);
            wgpuCommandBufferRelease(commands);
            assert(waiting(device) == n % steps[i].most && atomic_load(&submits) == 1 + n / steps[i].most);
        }
        atomic_store(&unfinished, false);
        work_done(&s);
    }
    assert(!s.errors);
    /* Seven unproven items fit by count but would exceed the weight limit. */
    WGPUComputePipeline third = pipeline(&s, "@compute @workgroup_size(3) fn main() {}");
    WGPUCommandBuffer many = dispatches(&s, first, limit - 7), seven = dispatches(&s, third, 7);
    WGPUCommandBuffer big = dispatch_groups(&s, third, 100, 1, NULL), little = dispatch_groups(&s, third, 1, 1, NULL);
    WGPUCommandBuffer again = dispatch_groups(&s, third, 100, 1, NULL);
    occupy(&s, device, source, destination);
    wgpuQueueSubmit(s.queue, 1, &many);
    assert(waiting(device) == 1 && atomic_load(&submits) == 1);
    wgpuQueueSubmit(s.queue, 1, &seven);
    assert(waiting(device) == 1 && atomic_load(&submits) == 2);
    native_lock(device);
    assert(device->bundle.open->work == 7 && device->bundle.open->weight == 7 * (limit / 8));
    native_unlock(device);
    /* Items, not what they count for, share the time that a recording took. */
    doeNativeQueueHandOver(s.queue);
    nap(30000000);
    atomic_store(&unfinished, false);
    work_done(&s);
    native_lock(device);
    assert(device->bundle.item_ns >= 30000000 / (1 + limit));
    native_unlock(device);
    occupy(&s, device, source, destination);
    WGPUCommandBuffer both[2] = {big, little};
    wgpuQueueSubmit(s.queue, 2, both);
    atomic_store(&unfinished, false);
    work_done(&s);
    uint64_t weight = 0;
    assert(work_of(device, &again, 1, &weight) == 1 && weight == 1); /* The largest counts, not the last. */
    wgpuCommandBufferRelease(many);
    wgpuCommandBufferRelease(seven);
    wgpuCommandBufferRelease(big);
    wgpuCommandBufferRelease(little);
    wgpuCommandBufferRelease(again);
    wgpuComputePipelineRelease(first);
    wgpuComputePipelineRelease(second);
    wgpuComputePipelineRelease(third);
    wgpuBufferRelease(source);
    wgpuBufferRelease(destination);
    wgpuBufferRelease(indirect);
    consumer_finish(&s);
}

/* A program that makes, uses and destroys large resources in one turn gets the
 * memory back as the work finishes, not when a whole recording has. */
static void large_destroyed_memory_does_not_wait(void)
{
    enum { MIB = 1 << 20 };
    state s;
    native_device *device = begin(&s, 100);
    WGPUBuffer source = plain(&s), destination = plain(&s), result = buffer(&s, 256, WGPUBufferUsage_CopyDst);
    WGPUBuffer small = buffer(&s, MIB - 4, WGPUBufferUsage_CopySrc), large = buffer(&s, MIB, WGPUBufferUsage_CopySrc);
    WGPUBuffer unused = buffer(&s, MIB, WGPUBufferUsage_CopySrc);
    WGPUTextureDescriptor size = WGPU_TEXTURE_DESCRIPTOR_INIT;
    size.format = WGPUTextureFormat_RGBA8Unorm;
    size.usage = WGPUTextureUsage_CopySrc;
    size.size = (WGPUExtent3D){16, 16, 1};
    WGPUTexture little = wgpuDeviceCreateTexture(s.device, &size);
    size.size = (WGPUExtent3D){512, 512, 1};
    WGPUTexture big = wgpuDeviceCreateTexture(s.device, &size);
    submit_copy(&s, source, destination); /* The new textures' memory is cleared with it. */
    work_done(&s);
    occupy(&s, device, source, destination);
    submit_copy(&s, small, destination);
    submit_copy(&s, large, destination);
    wgpuBufferDestroy(small);
    wgpuBufferDestroy(unused);
    assert(waiting(device) == 2 && atomic_load(&submits) == 1);
    wgpuBufferDestroy(large);
    assert(!waiting(device) && atomic_load(&submits) == 2);
    for (unsigned i = 0; i < 2; ++i) {
        WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s.device, NULL);
        texture_to_buffer(encoder, i ? big : little, result, 0, 1, 1);
        submit(&s, encoder);
    }
    wgpuTextureDestroy(little);
    assert(waiting(device) == 2 && atomic_load(&submits) == 2);
    wgpuTextureDestroy(big);
    assert(!waiting(device) && atomic_load(&submits) == 3 && !s.errors);
    atomic_store(&unfinished, false);
    wgpuTextureRelease(little);
    wgpuTextureRelease(big);
    for (unsigned i = 0; i < 6; ++i)
        wgpuBufferRelease((WGPUBuffer[]){source, destination, result, small, large, unused}[i]);
    consumer_finish(&s);
}

static void ignore_map(WGPUMapAsyncStatus status, WGPUStringView message, void *userdata, void *unused)
{
    (void)status; (void)message; (void)userdata; (void)unused;
}
static void ignore_done(WGPUQueueWorkDoneStatus status, WGPUStringView message, void *userdata, void *unused)
{
    (void)status; (void)message; (void)userdata; (void)unused;
}
static void ignore_scope(WGPUPopErrorScopeStatus status, WGPUErrorType type, WGPUStringView message,
    void *userdata, void *unused)
{
    (void)message; (void)userdata; (void)unused;
    assert(status == WGPUPopErrorScopeStatus_Success && type == WGPUErrorType_NoError);
}
static void observers_submit_first(void)
{
    enum { HAND_OVER, MAP, WORK_DONE, POP_SCOPE, PUSH_SCOPE, EXIT_WAIT, NEW_TEXTURE, DESTROY, OBSERVERS };
    for (unsigned observer = 0; observer < OBSERVERS; ++observer) {
        state s;
        native_device *device = begin(&s, 100);
        WGPUBuffer source = plain(&s), destination = plain(&s), result = readable(&s);
        wgpuDevicePushErrorScope(s.device, WGPUErrorFilter_OutOfMemory);
        occupy(&s, device, source, destination);
        submit_copy(&s, source, destination);
        submit_copy(&s, source, destination);
        assert(waiting(device) == 2 && (doeNativeQueueSyncInfo(s.queue) & DOE_NATIVE_QUEUE_SYNC_DEFERRED_SUBMISSIONS));
        assert(waiting(device) == 2 && atomic_load(&submits) == 1);
        WGPUTexture created = NULL;
        switch (observer) {
        case HAND_OVER: doeNativeQueueHandOver(s.queue); break;
        case MAP: (void)wgpuBufferMapAsync(result, WGPUMapMode_Read, 0, 16, (WGPUBufferMapCallbackInfo){
            .mode = WGPUCallbackMode_AllowSpontaneous, .callback = ignore_map}); break;
        case WORK_DONE: (void)wgpuQueueOnSubmittedWorkDone(s.queue, (WGPUQueueWorkDoneCallbackInfo){
            .mode = WGPUCallbackMode_AllowSpontaneous, .callback = ignore_done}); break;
        case POP_SCOPE: assert(wgpuDevicePopErrorScope(s.device, (WGPUPopErrorScopeCallbackInfo){
            .mode = WGPUCallbackMode_AllowSpontaneous, .callback = ignore_scope}).id); break;
        case PUSH_SCOPE: wgpuDevicePushErrorScope(s.device, WGPUErrorFilter_OutOfMemory); break;
        case EXIT_WAIT: assert(!doeNativeWaitSubmittedWork(0)); break;
        case NEW_TEXTURE: created = texture(&s, WGPUTextureFormat_RGBA8Unorm, WGPUTextureUsage_CopySrc, 1); break;
        case DESTROY: wgpuDeviceDestroy(s.device); break;
        }
        assert(!waiting(device) && atomic_load(&submits) == 2 && atomic_load(&recordings) == 2);
        atomic_store(&unfinished, false);
        if (created) wgpuTextureRelease(created);
        wgpuBufferRelease(source);
        wgpuBufferRelease(destination);
        wgpuBufferRelease(result);
        consumer_finish(&s);
    }
}

/* The program does something else, or has released everything it had. */
static void an_idle_queue_gets_it_without_a_call(void)
{
    for (unsigned released = 0; released < 2; ++released) {
        state s;
        native_device *device = begin(&s, 100);
        WGPUBuffer source = plain(&s), destination = plain(&s);
        occupy(&s, device, source, destination);
        submit_copy(&s, source, destination);
        nap(20000000);
        assert(waiting(device) == 1 && atomic_load(&submits) == 1); /* It may wait as long as the queue works. */
        atomic_store(&closed, 0);
        wgpuBufferRelease(source);
        wgpuBufferRelease(destination);
        assert(!atomic_load(&closed));
        atomic_store(&unfinished, false);
        if (released) consumer_finish(&s);
        for (unsigned i = 0; i < 500 && atomic_load(&closed) != 2; ++i) nap(10000000);
        assert(atomic_load(&submits) == 2 && atomic_load(&closed) == 2);
        if (!released) consumer_finish(&s);
    }
}

static void count_loss(WGPUDevice const *device, WGPUDeviceLostReason reason, WGPUStringView message,
    void *userdata, void *unused)
{
    (void)device; (void)message; (void)unused;
    assert(reason == WGPUDeviceLostReason_Unknown);
    ++*(unsigned *)userdata;
}
static void count_done(WGPUQueueWorkDoneStatus status, WGPUStringView message, void *userdata, void *unused)
{
    (void)message; (void)unused;
    ++((unsigned *)userdata)[status == WGPUQueueWorkDoneStatus_Success];
}
static void out_of_memory(WGPUPopErrorScopeStatus status, WGPUErrorType type, WGPUStringView message,
    void *userdata, void *unused)
{
    (void)message; (void)unused;
    assert(status == WGPUPopErrorScopeStatus_Success && type == WGPUErrorType_OutOfMemory);
    ++*(unsigned *)userdata;
}
/* The driver refuses the recording, or a member cannot be recorded. Either way
 * the error reaches the open scope, the device is lost once, work that the queue
 * already had still finishes, and nothing keeps the members' buffers. */
static void a_failed_recording_ends_every_member(bool recording)
{
    state s;
    native_device *device = begin(&s, 100);
    unsigned losses = 0, scoped = 0, done[2] = {0};
    wgpuDeviceSetDeviceLostCallback(s.device, count_loss, &losses, NULL);
    WGPUBuffer source = plain(&s), destination = plain(&s), members[3] = {plain(&s), plain(&s), plain(&s)};
    wgpuDevicePushErrorScope(s.device, WGPUErrorFilter_OutOfMemory);
    occupy(&s, device, source, destination);
    submit_copy(&s, source, members[0]);
    submit_copy(&s, source, members[1]);
    atomic_store(recording ? &fail_copy : &refuse, true);
    submit_copy(&s, source, members[2]);
    if (recording) assert(!waiting(device) && losses == 1);
    else {
        assert(waiting(device) == 3 && !losses);
        doeNativeQueueHandOver(s.queue);
    }
    assert(!waiting(device) && losses == 1 && atomic_load(&submits) == 1 && !s.errors);
    assert(wgpuDevicePopErrorScope(s.device, (WGPUPopErrorScopeCallbackInfo){
        .mode = WGPUCallbackMode_AllowSpontaneous, .callback = out_of_memory, .userdata1 = &scoped}).id);
    assert(scoped == 1);
    WGPUFuture work = wgpuQueueOnSubmittedWorkDone(s.queue, (WGPUQueueWorkDoneCallbackInfo){
        .mode = WGPUCallbackMode_WaitAnyOnly, .callback = count_done, .userdata1 = done});
    submit_copy(&s, source, destination); /* A lost device takes nothing more. */
    assert(atomic_load(&submits) == 1 && !waiting(device));
    atomic_store(&unfinished, false);
    wait_future(&s, work);
    assert(done[0] == 1 && !done[1]);
    atomic_store(&closed, 0);
    for (unsigned i = 0; i < 3; ++i) wgpuBufferRelease(members[i]);
    for (unsigned i = 0; i < 500 && atomic_load(&closed) != 3; ++i) nap(10000000);
    assert(atomic_load(&closed) == 3 && losses == 1);
    wgpuBufferRelease(source);
    wgpuBufferRelease(destination);
    consumer_finish(&s);
}

/* Nobody calls: the worker's hand-over is refused. It loses the device, and a later wait fails. */
static void a_refusal_without_a_call_is_kept(void)
{
    state s;
    native_device *device = begin(&s, 100);
    unsigned losses = 0, done[2] = {0};
    wgpuDeviceSetDeviceLostCallback(s.device, count_loss, &losses, NULL);
    WGPUBuffer source = plain(&s), destination = plain(&s);
    occupy(&s, device, source, destination);
    submit_copy(&s, source, destination);
    atomic_store(&refuse, true);
    atomic_store(&unfinished, false);
    for (unsigned i = 0; i < 500 && waiting(device); ++i) nap(10000000);
    assert(!waiting(device) && atomic_load(&submits) == 1);
    wait_future(&s, wgpuQueueOnSubmittedWorkDone(s.queue, (WGPUQueueWorkDoneCallbackInfo){
        .mode = WGPUCallbackMode_WaitAnyOnly, .callback = count_done, .userdata1 = done}));
    assert(done[0] == 1 && !done[1] && losses == 1 && !s.errors);
    wgpuBufferRelease(source);
    wgpuBufferRelease(destination);
    consumer_finish(&s);
}

/* Each allocation of the shared path fails once. Either the device is lost, or
 * every result is right; and the wait fails if accepted work never ran. */
static void any_failed_allocation_is_settled(void)
{
    unsigned lost = 0, index = 1;
    for (bool reached = true; reached; ++index) {
        state s;
        native_device *device = begin(&s, 100);
        unsigned losses = 0, done[2] = {0};
        wgpuDeviceSetDeviceLostCallback(s.device, count_loss, &losses, NULL);
        WGPUBuffer source = plain(&s), destination = plain(&s), results[2] = {readable(&s), readable(&s)};
        write_word(&s, source, 1);
        WGPUCommandBuffer commands[4];
        for (unsigned i = 0; i < 4; ++i) commands[i] = copy(&s, source, i < 2 ? results[i] : destination);
        occupy(&s, device, source, destination);
        allocations = 0;
        fail_at = index;
        wgpuQueueSubmit(s.queue, 1, &commands[0]);
        const bool accepted = !s.errors && !losses;
        write_word(&s, source, 2);
        wgpuQueueSubmit(s.queue, 3, &commands[1]);
        doeNativeQueueHandOver(s.queue);
        reached = allocations >= fail_at;
        fail_at = 0;
        assert(!waiting(device));
        atomic_store(&unfinished, false);
        wait_future(&s, wgpuQueueOnSubmittedWorkDone(s.queue, (WGPUQueueWorkDoneCallbackInfo){
            .mode = WGPUCallbackMode_WaitAnyOnly, .callback = count_done, .userdata1 = done}));
        assert(done[0] + done[1] == 1 && (done[0] || !accepted || atomic_load(&submits) > 1));
        if (losses) ++lost;
        else if (!s.errors) {
            expect(&s, results[0], 1);
            expect(&s, results[1], 2);
        }
        assert(losses || !done[0] || s.errors);
        assert(reached || (!losses && !s.errors));
        s.errors = 0;
        wgpuDeviceSetDeviceLostCallback(s.device, NULL, NULL, NULL); /* The release destroys it. */
        for (unsigned i = 0; i < 4; ++i) wgpuCommandBufferRelease(commands[i]);
        wgpuBufferRelease(source);
        wgpuBufferRelease(destination);
        wgpuBufferRelease(results[0]);
        wgpuBufferRelease(results[1]);
        consumer_finish(&s);
    }
    assert(lost > 3);
    printf("%u allocations failed in turn, %u of them lost the device\n", index - 2, lost);
}

static void names_the_work(WGPUQueueWorkDoneStatus status, WGPUStringView message, void *userdata, void *unused)
{
    (void)unused;
    char text[256] = {0};
    memcpy(text, message.data, message.length < 255 ? message.length : 255);
    assert(status == WGPUQueueWorkDoneStatus_Error && strstr(text, "injected work"));
    ++*(unsigned *)userdata;
}
/* Earlier work fails, and the worker meets that failure when it submits the open
 * recording. Nobody has seen it yet, so the next wait names it. */
static void an_earlier_failure_is_not_swallowed(void)
{
    state s;
    native_device *device = begin(&s, 100);
    unsigned named = 0;
    WGPUBuffer source = plain(&s), destination = plain(&s);
    occupy(&s, device, source, destination);
    submit_copy(&s, source, destination);
    atomic_store(&fail_work, true);
    atomic_store(&unfinished, false);
    for (unsigned i = 0; i < 500 && waiting(device); ++i) nap(10000000);
    assert(!waiting(device) && atomic_load(&submits) == 2 && !atomic_load(&fail_work));
    wait_future(&s, wgpuQueueOnSubmittedWorkDone(s.queue, (WGPUQueueWorkDoneCallbackInfo){
        .mode = WGPUCallbackMode_WaitAnyOnly, .callback = names_the_work, .userdata1 = &named}));
    assert(named == 1);
    wgpuBufferRelease(source);
    wgpuBufferRelease(destination);
    consumer_finish(&s);
}

static void a_lost_device_ends_the_open_recording(void)
{
    state s;
    native_device *device = begin(&s, 100);
    WGPUBuffer source = plain(&s), destination = plain(&s);
    unsigned losses = 0;
    wgpuDeviceSetDeviceLostCallback(s.device, count_loss, &losses, NULL);
    occupy(&s, device, source, destination);
    submit_copy(&s, source, destination);
    native_lock(device);
    device->backend.value.vulkan.context->lost = true;
    native_unlock(device);
    atomic_store(&closed, 0);
    wgpuBufferRelease(source);
    wgpuBufferRelease(destination);
    atomic_store(&unfinished, false);
    doeNativeQueueHandOver(s.queue);
    assert(!waiting(device) && atomic_load(&submits) == 1 && losses == 1);
    for (unsigned i = 0; i < 500 && atomic_load(&closed) != 2; ++i) nap(10000000);
    assert(atomic_load(&closed) == 2);
    s.errors = 0; /* The hand-over may name the loss. */
    consumer_finish(&s);
}

int main(void)
{
    a_plain_caller_submits_at_once();
    dependent_submissions();
    results_keep_queue_order();
    a_direct_write_does_not_overtake();
    checks_stay_in_submit();
    limits_bound_a_recording();
    time_bounds_a_recording();
    work_items_are_counted();
    unproven_work_is_bounded(0x8086, 128);
    unproven_work_is_bounded(0x1002, 16);
    large_destroyed_memory_does_not_wait();
    observers_submit_first();
    an_idle_queue_gets_it_without_a_call();
    a_failed_recording_ends_every_member(false);
    a_failed_recording_ends_every_member(true);
    any_failed_allocation_is_settled();
    a_refusal_without_a_call_is_kept();
    an_earlier_failure_is_not_swallowed();
    a_lost_device_ends_the_open_recording();
    printf("PASS queue bundle: a plain caller and an idle queue submit at once, shared recordings keep queue order and the checks of each submit, counts and times bound them, large memory does not wait, every wait and question submits them first and so does the library when the queue runs dry, and a refused, failed or lost recording ends all of its members %s\n",
        adapter_class_scope());
    return doeNativeWaitSubmittedWork(UINT64_C(5000000000)) ? 0 : 1; /* Workers may still close devices. */
}
