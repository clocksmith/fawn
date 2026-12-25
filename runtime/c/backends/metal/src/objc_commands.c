/* SPDX-License-Identifier: MIT */
#if defined(__APPLE__) && !defined(_DARWIN_C_SOURCE)
#define _DARWIN_C_SOURCE /* The relative timed wait and its clock. */
#endif
#include "objc_abi.h"
#include <string.h>
#if defined(__BLOCKS__)
#include <errno.h>
#include <pthread.h>
#include <stdatomic.h>
#include <time.h>

/* Completed handlers end timed waits through these. They belong to the process,
 * since a late handler may outlive the runtime that registered it. */
static pthread_mutex_t terminal_mutex = PTHREAD_MUTEX_INITIALIZER;
static pthread_cond_t terminal_changed = PTHREAD_COND_INITIALIZER;
static atomic_uint terminal_waiters;

static void terminal_notify(void)
{
    /* Metal set the terminal status before this. A waiter counts itself before
     * it reads that status, so one of the two sees the other. */
    if (!atomic_load(&terminal_waiters)) return;
    if (pthread_mutex_lock(&terminal_mutex) || pthread_cond_broadcast(&terminal_changed) ||
        pthread_mutex_unlock(&terminal_mutex)) abort();
}

static void terminal_wait(doe_mtl_objc *runtime, void *command, uint64_t timeout_ns)
{
    const uint64_t started = clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
    atomic_fetch_add(&terminal_waiters, 1);
    if (pthread_mutex_lock(&terminal_mutex)) abort();
    for (;;) {
        const size_t status = doe_mtl_objc_size(runtime, command, runtime->status);
        const uint64_t elapsed = clock_gettime_nsec_np(CLOCK_UPTIME_RAW) - started;
        if (status == 4 || status == 5 || elapsed >= timeout_ns) break;
        uint64_t left = timeout_ns - elapsed;
        if (left > UINT64_C(3600000000000)) left = UINT64_C(3600000000000);
        const struct timespec time = {(time_t)(left / UINT64_C(1000000000)), (long)(left % UINT64_C(1000000000))};
        const int result = pthread_cond_timedwait_relative_np(&terminal_changed, &terminal_mutex, &time);
        if (result && result != ETIMEDOUT) abort();
    }
    if (pthread_mutex_unlock(&terminal_mutex)) abort();
    atomic_fetch_sub(&terminal_waiters, 1);
}
#endif

doe_mtl_status doe_mtl_objc_command(void *userdata, void *queue, void **out,
    doe_mtl_error *error) {
    doe_mtl_objc *runtime = userdata;
    void *pool = doe_mtl_objc_pool(runtime);
    void *command;
    if (pool == NULL) return doe_mtl_fail(DOE_MTL_NATIVE_FAILURE, "autorelease pool", error);
    command = doe_mtl_objc_object(runtime, queue, runtime->new_command);
    if (command != NULL) command = doe_mtl_objc_object(runtime, command, runtime->retain);
    doe_mtl_objc_drain(runtime, pool);
    if (command == NULL)
        return doe_mtl_fail(DOE_MTL_NATIVE_FAILURE, "commandBufferWithUnretainedReferences", error);
    *out = command;
    return doe_mtl_fail(DOE_MTL_OK, "commandBufferWithUnretainedReferences", error);
}

doe_mtl_status doe_mtl_objc_copy(void *userdata, void *command,
    const doe_mtl_native_copy *copies, size_t count, doe_mtl_error *error) {
    doe_mtl_objc *runtime = userdata;
    void *pool = doe_mtl_objc_pool(runtime);
    void *encoder;
    if (pool == NULL) return doe_mtl_fail(DOE_MTL_NATIVE_FAILURE, "autorelease pool", error);
    encoder = doe_mtl_objc_object(runtime, command, runtime->blit_encoder);
    if (encoder == NULL) {
        doe_mtl_objc_drain(runtime, pool);
        return doe_mtl_fail(DOE_MTL_NATIVE_FAILURE, "blitCommandEncoder", error);
    }
    for (size_t i = 0; i < count; ++i)
        runtime->copy_call(encoder, runtime->copy_buffer, copies[i].source, copies[i].source_offset,
            copies[i].destination, copies[i].destination_offset, copies[i].size);
    doe_mtl_objc_void(runtime, encoder, runtime->end_encoding);
    doe_mtl_objc_drain(runtime, pool);
    return doe_mtl_fail(DOE_MTL_OK, "copyFromBuffer:sourceOffset:toBuffer:destinationOffset:size:", error);
}

doe_mtl_status doe_mtl_objc_fill(void *userdata, void *command, void *buffer,
    size_t offset, size_t length, uint8_t value, doe_mtl_error *error) {
    doe_mtl_objc *runtime = userdata;
    void *pool = doe_mtl_objc_pool(runtime);
    void *encoder;
    const doe_mtl_range_abi range = {offset, length};
    if (pool == NULL) return doe_mtl_fail(DOE_MTL_NATIVE_FAILURE, "autorelease pool", error);
    encoder = doe_mtl_objc_object(runtime, command, runtime->blit_encoder);
    if (encoder == NULL) {
        doe_mtl_objc_drain(runtime, pool);
        return doe_mtl_fail(DOE_MTL_NATIVE_FAILURE, "blitCommandEncoder", error);
    }
    runtime->fill_call(encoder, runtime->fill_buffer, buffer, range, value);
    doe_mtl_objc_void(runtime, encoder, runtime->end_encoding);
    doe_mtl_objc_drain(runtime, pool);
    return doe_mtl_fail(DOE_MTL_OK, "fillBuffer:range:value:", error);
}

_Static_assert(DOE_MTL_IMMEDIATE_OFFSET % 16 == 0 && DOE_MTL_IMMEDIATE_OFFSET >= DOE_MTL_BUFFER_SLOTS * 4,
    "immediate data follows every buffer size at a 16-byte boundary");
size_t doe_mtl_objc_size_table(const uint32_t sizes[DOE_MTL_BUFFER_SLOTS], uint32_t sizes_slot,
    const void *immediates, uint32_t immediate_size, uint32_t out[DOE_MTL_SIZE_TABLE_WORDS]) {
    memset(out, 0, DOE_MTL_SIZE_TABLE_WORDS * sizeof(uint32_t));
    memcpy(out, sizes, ((size_t)sizes_slot + 1) * sizeof(uint32_t));
    if (!immediate_size) return ((size_t)sizes_slot + 1) * sizeof(uint32_t);
    memcpy(out + DOE_MTL_IMMEDIATE_OFFSET / 4, immediates, immediate_size);
    return (size_t)DOE_MTL_IMMEDIATE_OFFSET + immediate_size;
}

static void bind_compute(doe_mtl_objc *runtime, void *encoder, void *pipeline,
    const doe_mtl_native_resources *resources, uint32_t sizes_slot) {
    uint32_t sizes[DOE_MTL_BUFFER_SLOTS] = {0}, table[DOE_MTL_SIZE_TABLE_WORDS];
    uint32_t i;
    runtime->set_object_call(encoder, runtime->set_pipeline, pipeline);
    for (i = 0; i < DOE_MTL_BUFFER_SLOTS; ++i) {
        /* Every dispatch opens a fresh encoder, whose bindings start empty.
         * Sparse MSL slots retain their identities; no prior binding survives. */
        if (resources->buffers[i].buffer != NULL)
            runtime->bind_buffer_call(encoder, runtime->set_buffer,
                resources->buffers[i].buffer, resources->buffers[i].offset, i);
        sizes[i] = resources->buffers[i].size;
    }
    /* Preflight admits immediates only with a size table to carry them. */
    if (sizes_slot != UINT32_MAX)
        runtime->bind_bytes_call(encoder, runtime->set_bytes, table, doe_mtl_objc_size_table(sizes,
            sizes_slot, resources->immediate_words, resources->immediate_size, table), sizes_slot);
    for (i = 0; i < resources->texture_count; ++i)
        runtime->bind_image_call(encoder, runtime->set_texture, resources->textures[i], i);
    for (i = 0; i < resources->sampler_count; ++i)
        runtime->bind_image_call(encoder, runtime->set_sampler, resources->samplers[i], i);
}

doe_mtl_status doe_mtl_objc_dispatch(void *userdata, void *command, void *pipeline,
    const doe_mtl_native_resources *resources, uint32_t sizes_slot,
    doe_mtl_dimensions groups, doe_mtl_dimensions workgroup, uint32_t repeat,
    const doe_mtl_native_timestamps *timestamps, doe_mtl_error *error) {
    doe_mtl_objc *runtime = userdata;
    void *pool = doe_mtl_objc_pool(runtime);
    void *encoder;
    uint32_t i;
    const doe_mtl_size grid = {groups.x, groups.y, groups.z};
    const doe_mtl_size group = {workgroup.x, workgroup.y, workgroup.z};
    if (pool == NULL) return doe_mtl_fail(DOE_MTL_NATIVE_FAILURE, "autorelease pool", error);
    if (timestamps != NULL && timestamps->begin == UINT32_MAX && timestamps->end != UINT32_MAX) {
        /* An unsampled compute encoder before an end-only encoder can leave
         * the end sample stale on Apple GPUs. Separate them with a real blit
         * boundary, as in Dawn's macOS 26 workaround (crbug.com/448394568).
         * No query value or availability is changed by this empty encoder. */
        void *boundary = doe_mtl_objc_object(runtime, command, runtime->blit_encoder);
        if (boundary == NULL) {
            doe_mtl_objc_drain(runtime, pool);
            return doe_mtl_fail(DOE_MTL_NATIVE_FAILURE, "end-only timestamp blitCommandEncoder", error);
        }
        doe_mtl_objc_void(runtime, boundary, runtime->end_encoding);
    }
    encoder = timestamps != NULL ? doe_mtl_objc_timed_compute(runtime, command, timestamps) :
        doe_mtl_objc_object(runtime, command, runtime->compute_encoder);
    if (encoder == NULL) {
        doe_mtl_objc_drain(runtime, pool);
        return doe_mtl_fail(DOE_MTL_NATIVE_FAILURE, timestamps != NULL ?
            "computeCommandEncoderWithDescriptor:" : "computeCommandEncoder", error);
    }
    bind_compute(runtime, encoder, pipeline, resources, sizes_slot);
    for (i = 0; i < repeat; ++i)
        runtime->dispatch_call(encoder, runtime->dispatch, grid, group);
    doe_mtl_objc_void(runtime, encoder, runtime->end_encoding);
    doe_mtl_objc_drain(runtime, pool);
    return doe_mtl_fail(DOE_MTL_OK, "dispatchThreadgroups:threadsPerThreadgroup:", error);
}

doe_mtl_status doe_mtl_objc_dispatch_batch(void *userdata, void *command,
    const doe_mtl_native_compute_dispatch *dispatches, size_t count, doe_mtl_error *error) {
    doe_mtl_objc *runtime = userdata;
    doe_mtl_objc_stage_state state = {0};
    const doe_mtl_objc_stage_selectors selectors = {runtime->set_buffer,
        runtime->set_bytes, runtime->set_texture, runtime->set_sampler};
    const doe_mtl_native_compute_dispatch *previous = NULL;
    void *current_pipeline = NULL, *pool, *encoder;
    size_t d;
    bool has_work = false;
    for (d = 0; d < count; ++d)
        if (dispatches[d].repeat != 0) { has_work = true; break; }
    if (!has_work) return doe_mtl_fail(DOE_MTL_OK, "empty dispatch", error);
    pool = doe_mtl_objc_pool(runtime);
    if (pool == NULL) return doe_mtl_fail(DOE_MTL_NATIVE_FAILURE, "autorelease pool", error);
    encoder = doe_mtl_objc_object(runtime, command, runtime->compute_encoder);
    if (encoder == NULL) {
        doe_mtl_objc_drain(runtime, pool);
        return doe_mtl_fail(DOE_MTL_NATIVE_FAILURE, "computeCommandEncoder", error);
    }
    for (d = 0; d < count; ++d) {
        const doe_mtl_native_compute_dispatch *step = &dispatches[d];
        const doe_mtl_size grid = {step->groups.x, step->groups.y, step->groups.z};
        const doe_mtl_size group = {step->workgroup.x, step->workgroup.y, step->workgroup.z};
        uint32_t r;
        if (step->repeat == 0) continue;
        if (step->pipeline != current_pipeline) {
            runtime->set_object_call(encoder, runtime->set_pipeline, step->pipeline);
            current_pipeline = step->pipeline;
        }
        if (!previous || step->sizes_slot != previous->sizes_slot ||
            !doe_mtl_render_bindings_same(&step->resources, &previous->resources))
            doe_mtl_objc_bind_stage(runtime, encoder, &step->resources, step->sizes_slot, selectors, &state);
        for (r = 0; r < step->repeat; ++r)
            runtime->dispatch_call(encoder, runtime->dispatch, grid, group);
        previous = step;
    }
    doe_mtl_objc_void(runtime, encoder, runtime->end_encoding);
    doe_mtl_objc_drain(runtime, pool);
    return doe_mtl_fail(DOE_MTL_OK, "dispatchThreadgroups:threadsPerThreadgroup:", error);
}

doe_mtl_status doe_mtl_objc_dispatch_indirect(void *userdata, void *command, void *pipeline,
    const doe_mtl_native_resources *resources, uint32_t sizes_slot,
    void *arguments, size_t offset, doe_mtl_dimensions workgroup, doe_mtl_error *error) {
    doe_mtl_objc *runtime = userdata;
    void *pool = doe_mtl_objc_pool(runtime);
    if (!pool) return doe_mtl_fail(DOE_MTL_NATIVE_FAILURE, "autorelease pool", error);
    void *encoder = doe_mtl_objc_object(runtime, command, runtime->compute_encoder);
    if (!encoder) {
        doe_mtl_objc_drain(runtime, pool);
        return doe_mtl_fail(DOE_MTL_NATIVE_FAILURE, "computeCommandEncoder", error);
    }
    bind_compute(runtime, encoder, pipeline, resources, sizes_slot);
    const doe_mtl_size group = {workgroup.x, workgroup.y, workgroup.z};
    runtime->dispatch_indirect_call(encoder, runtime->dispatch_indirect, arguments, offset, group);
    doe_mtl_objc_void(runtime, encoder, runtime->end_encoding);
    doe_mtl_objc_drain(runtime, pool);
    return doe_mtl_fail(DOE_MTL_OK,
        "dispatchThreadgroupsWithIndirectBuffer:indirectBufferOffset:threadsPerThreadgroup:", error);
}

void doe_mtl_objc_commit(void *userdata, void *command) {
    doe_mtl_objc *runtime = userdata;
    void *pool = doe_mtl_objc_pool(runtime);
    doe_mtl_objc_void(runtime, command, runtime->commit);
    doe_mtl_objc_drain(runtime, pool);
}

/* addCompletedHandler: copies the block before returning. Metal runs it once,
 * on its own completion thread, after the command completes or fails; it is
 * never run for a command that is not committed. The block captures only the
 * caller's notify/data; it never touches the command or our owners. It also
 * ends the timed waits of doe_mtl_objc_command_block. */
doe_mtl_status doe_mtl_objc_completed_handler(void *userdata, void *command,
    void (*notify)(void *), void *data, doe_mtl_error *error) {
#if defined(__BLOCKS__)
    doe_mtl_objc *runtime = userdata;
    typedef void (*handler_call)(void *, void *, void (^)(void *));
    void *pool = doe_mtl_objc_pool(runtime);
    if (pool == NULL) return doe_mtl_fail(DOE_MTL_NATIVE_FAILURE, "autorelease pool", error);
    ((handler_call)runtime->handler_message)(command, runtime->add_completed_handler,
        ^(void *buffer) { (void)buffer; notify(data); terminal_notify(); });
    doe_mtl_objc_drain(runtime, pool);
    return doe_mtl_fail(DOE_MTL_OK, "addCompletedHandler:", error);
#else
    (void)userdata; (void)command; (void)notify; (void)data;
    return doe_mtl_fail(DOE_MTL_UNSUPPORTED, "addCompletedHandler: requires block support", error);
#endif
}

size_t doe_mtl_objc_observe(void *userdata, void *command, bool wait, doe_mtl_error *error) {
    doe_mtl_objc *runtime = userdata;
    void *pool = doe_mtl_objc_pool(runtime);
    size_t status;
    (void)doe_mtl_fail(DOE_MTL_OK, "command completion", error);
    if (pool == NULL) return SIZE_MAX;
    status = doe_mtl_objc_size(runtime, command, runtime->status);
    /* Matches retained wait_result: never wait an uncommitted buffer. */
    if (wait && (status == 2 || status == 3)) {
        doe_mtl_objc_void(runtime, command, runtime->wait);
        status = doe_mtl_objc_size(runtime, command, runtime->status);
    }
    if (status == 5) {
        void *native_error = doe_mtl_objc_object(runtime, command, runtime->error);
        (void)doe_mtl_objc_error(runtime, native_error, "MTLCommandBuffer.error", error);
        if (error != NULL) error->status = DOE_MTL_EXECUTION_FAILED;
    }
    doe_mtl_objc_drain(runtime, pool);
    return status;
}

uint64_t doe_mtl_objc_duration_ns(void *userdata, void *command) {
    doe_mtl_objc *runtime = userdata;
    double (*seconds)(void *, void *) = (double (*)(void *, void *))runtime->handler_message;
    if (runtime->gpu_start == NULL || runtime->gpu_end == NULL) return 0;
    const double taken = seconds(command, runtime->gpu_end) - seconds(command, runtime->gpu_start);
    return taken > 0 && taken < 1e6 ? (uint64_t)(taken * 1e9) : 0;
}

/* The lease retains the command and context (which owns the event). This wait
 * only wakes the ordinary observer: it never publishes output or transports
 * NSError. A command that does not signal the event (value 0) has a completed
 * handler, which ends the wait. The SDK's event timeout is integral
 * milliseconds; round down so a sub-ms remaining budget cannot become a longer
 * blocking wait. No polling fallback. */
doe_mtl_status doe_mtl_objc_command_block(void *userdata, void *command,
    void *event, uint64_t value, uint64_t timeout_ns)
{
    doe_mtl_objc *runtime = userdata;
    size_t status = doe_mtl_objc_size(runtime,command,runtime->status);
    if (status == 4 || status == 5) return DOE_MTL_OK;
    if (status != 2 && status != 3) return DOE_MTL_COMPLETION_UNKNOWN;
    if (!timeout_ns) return DOE_MTL_PENDING;
#if defined(__BLOCKS__)
    if (!value) {
        terminal_wait(runtime, command, timeout_ns);
        status = doe_mtl_objc_size(runtime, command, runtime->status);
        if (status == 4 || status == 5) return DOE_MTL_OK;
        return status == 2 || status == 3 ? DOE_MTL_PENDING : DOE_MTL_COMPLETION_UNKNOWN;
    }
#endif
    const doe_mtl_objc_queries *queries = &runtime->queries;
    if (!event || !value || !queries->event_wait || !queries->wait_until_value ||
        !runtime->responds_call ||
        !runtime->responds_call(event,runtime->responds,queries->wait_until_value))
        return DOE_MTL_UNSUPPORTED;
    uint64_t milliseconds = timeout_ns / UINT64_C(1000000);
    if (!milliseconds) return DOE_MTL_PENDING;
    doe_objc_bool signaled = queries->event_wait(event,queries->wait_until_value,value,milliseconds);
    /* A failed command need not signal the event. Wake the observer on either
     * terminal status even when the timed event wait itself expired. */
    status = doe_mtl_objc_size(runtime,command,runtime->status);
    if (status == 4 || status == 5) return DOE_MTL_OK;
    if (status != 2 && status != 3) return DOE_MTL_COMPLETION_UNKNOWN;
    return signaled ? DOE_MTL_OK : DOE_MTL_PENDING;
}
