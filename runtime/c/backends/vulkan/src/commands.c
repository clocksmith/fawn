/* SPDX-License-Identifier: MIT */
#include "internal.h"
#include "surface_internal.h"

doe_vk_status doe_vk_poison(doe_vk_commands *commands, doe_vk_status status) {
    if (commands != NULL && commands->state == DOE_VK_RECORDING) {
        commands->state = DOE_VK_POISONED;
        commands->failure = (doe_vk_error){status, 0, "recording failure"};
    }
    return status;
}

doe_vk_status doe_vk_recording(doe_vk_commands *commands) {
    if (commands == NULL) return DOE_VK_INVALID_ARGUMENT;
    if (commands->state == DOE_VK_POISONED) return commands->failure.status;
    if (commands->state != DOE_VK_RECORDING) return DOE_VK_INVALID_STATE;
    if (commands->context->lost) return doe_vk_poison(commands, DOE_VK_DEVICE_LOST);
    return DOE_VK_OK;
}

doe_vk_status doe_vk_use_written_buffer(doe_vk_commands *commands, doe_vk_buffer *buffer, bool full_write) {
    if (buffer == NULL || buffer->context != commands->context) return DOE_VK_INVALID_ARGUMENT;
    if (buffer->evict_requested) return DOE_VK_INVALID_STATE;
    if (buffer->content_status != DOE_VK_OK) return buffer->content_status;
    if (buffer->needs_zero && buffer->zero_owner && buffer->zero_owner!=commands) return DOE_VK_BUSY;
    /* An implicit once-only clear must never become part of a reusable replay.
     * Ordinary initialization or a deliberate full write establishes it first. */
    if (buffer->needs_zero && !full_write && commands->reusable) return DOE_VK_BUSY;
    /* Recordings that take turns with one buffer each hold several uses of it. */
    if (buffer->last_recording == commands) return DOE_VK_OK;
    if (buffer->recorded_uses == UINT32_MAX) return DOE_VK_OUT_OF_MEMORY;
    doe_vk_buffer_use *use = malloc(sizeof(*use));
    if (use == NULL) return DOE_VK_OUT_OF_MEMORY;
    doe_vk_status status = doe_vk_buffer_retain(buffer);
    if (status != DOE_VK_OK) {
        free(use);
        return status;
    }
    ++buffer->recorded_uses;
    *use = (doe_vk_buffer_use){ buffer, commands->buffers };
    commands->buffers = use;
    buffer->last_recording = commands;
    if (buffer->needs_zero && buffer->zero_owner != commands) {
        buffer->zero_owner=commands;
        if (!full_write) {
            commands->context->vk.vkCmdFillBuffer(commands->command, buffer->buffer, 0, buffer->native_size, 0);
            commands->buffer_epoch = 0; /* Order this first-use clear before its consumer. */
        }
    }
    return DOE_VK_OK;
}

doe_vk_status doe_vk_use_buffer(doe_vk_commands *commands, doe_vk_buffer *buffer) {
    return doe_vk_use_written_buffer(commands,buffer,false);
}

void doe_vk_barrier(doe_vk_commands *commands) {
    /* Callers outside the buffer tracker can perform arbitrary work after this
     * barrier. Order it before the next tracked command as well. */
    commands->buffer_epoch = 0;
    const VkMemoryBarrier barrier = {
        .sType = VK_STRUCTURE_TYPE_MEMORY_BARRIER,
        .srcAccessMask = VK_ACCESS_MEMORY_WRITE_BIT | VK_ACCESS_HOST_WRITE_BIT,
        .dstAccessMask = VK_ACCESS_MEMORY_READ_BIT | VK_ACCESS_MEMORY_WRITE_BIT | VK_ACCESS_HOST_READ_BIT
    };
    const VkFlags stages = VK_PIPELINE_STAGE_ALL_COMMANDS_BIT | VK_PIPELINE_STAGE_HOST_BIT;
    commands->context->vk.vkCmdPipelineBarrier(commands->command, stages, stages, 0,
        1, &barrier, 0, NULL, 0, NULL);
}

/* An interval starts with a full barrier. Within it only reads may overlap on
 * one buffer. Slices of a shared memory block never overlap. The context is
 * serialized, but two recordings may take turns and overwrite the same stamps:
 * on resuming an older interval always start a new one. Never recycle stamps. */
void doe_vk_sync_buffers(doe_vk_commands *commands, const doe_vk_buffer_access *accesses, size_t count) {
    doe_vk_context *context = commands->context;
    uint64_t epoch = commands->buffer_epoch;
    bool order = !epoch || epoch != context->buffer_epoch || epoch == UINT64_MAX;
    for (size_t i = 0; !order && i < count; ++i) {
        const doe_vk_buffer *buffer = accesses[i].buffer;
        order = buffer->write_epoch == epoch || (accesses[i].write && buffer->read_epoch == epoch);
    }
    if (order) {
        doe_vk_barrier(commands);
        if (context->buffer_epoch == UINT64_MAX) return;
        epoch = ++context->buffer_epoch;
        commands->buffer_epoch = epoch;
    }
    /* Mark only after deciding for the whole command. Duplicate bindings
     * cannot mask a write or strand an earlier operand in the old interval. */
    for (size_t i = 0; i < count; ++i) {
        if (accesses[i].write) accesses[i].buffer->write_epoch = epoch;
        else accesses[i].buffer->read_epoch = epoch;
    }
}

static doe_vk_status create_commands(doe_vk_context *context, bool reusable,
    doe_vk_commands **out, doe_vk_error *error) {
    if (context == NULL || out == NULL) return doe_vk_fail(DOE_VK_INVALID_ARGUMENT, "command descriptor", error);
    if (context->lost) return doe_vk_fail(DOE_VK_DEVICE_LOST, "command context", error);
    doe_vk_commands *commands = calloc(1, sizeof(*commands));
    if (commands == NULL) return doe_vk_fail(DOE_VK_OUT_OF_MEMORY, "command owner", error);
    doe_vk_status status = doe_vk_context_retain(context);
    if (status != DOE_VK_OK) {
        free(commands);
        return doe_vk_fail(status, "command context retain", error);
    }
    commands->context = context;
    commands->state = DOE_VK_RECORDING;
    commands->uses_active = true;
    commands->reusable = reusable;
    commands->references = 1;
    /* One-shot recordings take a spare; reusable program recordings, which
     * live for the program, always create their own. */
    if (!reusable && context->command_spare_count != 0) {
        const struct doe_vk_command_spare spare = context->command_spares[--context->command_spare_count];
        commands->pool = spare.pool;
        commands->command = spare.command;
        commands->fence = spare.fence;
    } else {
        const VkCommandPoolCreateInfo pool = {
            .sType = VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO,
            .flags = VK_COMMAND_POOL_CREATE_TRANSIENT_BIT,
            .queueFamilyIndex = context->caps.queue_family
        };
        status = doe_vk_result(context, context->vk.vkCreateCommandPool(context->device, &pool, NULL, &commands->pool), "vkCreateCommandPool", error);
        if (status != DOE_VK_OK) goto failed;
        const VkCommandBufferAllocateInfo allocate = {
            .sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO,
            .commandPool = commands->pool,
            .commandBufferCount = 1
        };
        status = doe_vk_result(context, context->vk.vkAllocateCommandBuffers(context->device, &allocate, &commands->command), "vkAllocateCommandBuffers", error);
        if (status != DOE_VK_OK) goto failed;
        const VkFenceCreateInfo fence = { .sType = VK_STRUCTURE_TYPE_FENCE_CREATE_INFO };
        status = doe_vk_result(context, context->vk.vkCreateFence(context->device, &fence, NULL, &commands->fence), "vkCreateFence", error);
        if (status != DOE_VK_OK) goto failed;
    }
    const VkCommandBufferBeginInfo begin = {
        .sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO,
        .flags = reusable ? 0 : VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT
    };
    status = doe_vk_result(context, context->vk.vkBeginCommandBuffer(commands->command, &begin), "vkBeginCommandBuffer", error);
    if (status != DOE_VK_OK) goto failed;
    *out = commands;
    return doe_vk_fail(DOE_VK_OK, "commands recording", error);
failed:
    (void)doe_vk_commands_release(commands);
    return status;
}

doe_vk_status doe_vk_commands_create(doe_vk_context *context,
    doe_vk_commands **out, doe_vk_error *error) {
    return create_commands(context, false, out, error);
}

doe_vk_status doe_vk_commands_create_reusable(doe_vk_context *context,
    doe_vk_commands **out, doe_vk_error *error) {
    return create_commands(context, true, out, error);
}

doe_vk_status doe_vk_commands_retain(doe_vk_commands *commands) {
    if (commands == NULL || !commands->reusable) return DOE_VK_INVALID_ARGUMENT;
    if (commands->references == UINT32_MAX) return DOE_VK_OUT_OF_MEMORY;
    ++commands->references;
    return DOE_VK_OK;
}

doe_vk_status doe_vk_commands_copy(doe_vk_commands *commands,
    doe_vk_buffer *source, uint64_t source_offset, doe_vk_buffer *destination,
    uint64_t destination_offset, uint64_t size) {
    doe_vk_status status = doe_vk_recording(commands);
    if (status != DOE_VK_OK) return status;
    if (source == NULL || destination == NULL || source->context != commands->context ||
        destination->context != commands->context || !(source->usage & DOE_VK_BUFFER_COPY_SRC) ||
        !(destination->usage & DOE_VK_BUFFER_COPY_DST) || size == 0 ||
        ((source_offset | destination_offset | size) & 3) != 0 ||
        !doe_vk_range(source->size, source_offset, size) ||
        !doe_vk_range(destination->size, destination_offset, size))
        return doe_vk_poison(commands, DOE_VK_INVALID_ARGUMENT);
    if (source == destination && source_offset < destination_offset + size && destination_offset < source_offset + size)
        return doe_vk_poison(commands, DOE_VK_INVALID_ARGUMENT);
    status = doe_vk_use_buffer(commands, source);
    if (status == DOE_VK_OK) status = doe_vk_use_written_buffer(commands, destination, destination_offset==0 && size==destination->size);
    if (status != DOE_VK_OK) return doe_vk_poison(commands, status);
    const VkBufferCopy copy = { source_offset, destination_offset, size };
    const doe_vk_buffer_access accesses[] = {{source, false}, {destination, true}};
    doe_vk_sync_buffers(commands, accesses, 2);
    commands->context->vk.vkCmdCopyBuffer(commands->command, source->buffer, destination->buffer, 1, &copy);
    return DOE_VK_OK;
}

doe_vk_status doe_vk_commands_fill(doe_vk_commands *commands,
    doe_vk_buffer *destination, uint64_t offset, uint64_t size, uint32_t value) {
    doe_vk_status status = doe_vk_recording(commands);
    if (status != DOE_VK_OK) return status;
    if (destination == NULL || destination->context != commands->context ||
        !(destination->usage & DOE_VK_BUFFER_COPY_DST) || size == 0 ||
        ((offset | size) & 3) != 0 || !doe_vk_range(destination->size, offset, size))
        return doe_vk_poison(commands, DOE_VK_INVALID_ARGUMENT);
    status = doe_vk_use_written_buffer(commands,destination,offset==0 && size==destination->size);
    if (status != DOE_VK_OK) return doe_vk_poison(commands, status);
    const doe_vk_buffer_access access = {destination, true};
    doe_vk_sync_buffers(commands, &access, 1);
    commands->context->vk.vkCmdFillBuffer(commands->command, destination->buffer, offset, size, value);
    return DOE_VK_OK;
}

doe_vk_status doe_vk_commands_dispatch(doe_vk_commands *commands,
    doe_vk_pipeline *pipeline, const doe_vk_buffer_binding *bindings,
    size_t binding_count, uint32_t x, uint32_t y, uint32_t z) {
    doe_vk_status status = doe_vk_recording(commands);
    if (status != DOE_VK_OK) return status;
    const uint32_t *limit = commands->context->caps.max_workgroup_count;
    if (x > limit[0] || y > limit[1] || z > limit[2])
        return doe_vk_poison(commands, DOE_VK_INVALID_ARGUMENT);
    status = doe_vk_bind_dispatch(commands, pipeline, bindings, binding_count);
    if (status != DOE_VK_OK) return status;
    commands->context->vk.vkCmdDispatch(commands->command, x, y, z);
    return DOE_VK_OK;
}

/* A lost device does not prove submitted work finished, and resources it
 * references must not be freed before it has (Vulkan valid usage for every
 * destroy/free). The first lost completion therefore waits for the queue,
 * which a lost device answers in finite time, before any lease is dropped.
 * Callers serialize on the context, so the queue is externally synchronized. */
static void drain_lost(doe_vk_context *context) {
    if (context->lost_drained || context->queue == NULL || context->vk.vkQueueWaitIdle == NULL) return;
    context->lost_drained = true;
    (void)context->vk.vkQueueWaitIdle(context->queue);
}

static void complete(doe_vk_commands *commands, doe_vk_status status, const doe_vk_error *error) {
    if (status == DOE_VK_DEVICE_LOST) drain_lost(commands->context);
    if (status != DOE_VK_OK) {
        if (commands->failure.status == DOE_VK_OK)
            commands->failure = error && error->status == status ? *error :
                (doe_vk_error){status, 0, "terminal failure"};
        status = commands->failure.status;
    }
    commands->state = status != DOE_VK_OK ? DOE_VK_FAILED :
        commands->reusable ? DOE_VK_READY : DOE_VK_COMPLETE;
    doe_vk_textures_complete(commands, status);
    doe_vk_queries_complete(commands, status);
    if (!commands->uses_active) return;
    for (doe_vk_buffer_use *use = commands->buffers; use != NULL; use = use->next) {
        if (status != DOE_VK_OK && use->buffer->content_status == DOE_VK_OK && !use->buffer->staging)
            use->buffer->content_status = status;
        doe_vk_buffer_use_ended(use->buffer);
    }
    commands->uses_active = false;
}

/* A reusable recording keeps only state whose meaning does not change between
 * submissions: buffer uses, descriptor-bound dispatches, and query uses whose
 * every written or resolved index is reset first by the recording itself. */
static bool reusable_admissible(const doe_vk_commands *commands) {
    return commands->textures == NULL && doe_vk_queries_self_contained(commands) &&
        commands->renders == NULL && commands->surface == NULL &&
        commands->external_wait_count == 0 && commands->external_signal == 0;
}

static doe_vk_status refuse_submit(doe_vk_commands *commands, doe_vk_status status,
    const char *operation, doe_vk_error *error) {
    if (operation) (void)doe_vk_fail(status, operation, error);
    complete(commands, status, error);
    return status;
}

static doe_vk_status queue_submit(doe_vk_commands *commands, doe_vk_error *error) {
    doe_vk_context *context = commands->context;
    uint64_t values[3] = {0, 0, 0};
    VkSemaphore signals[3] = {0, 0, 0};
    uint32_t signal_count = 0;
    if (context->timeline) {
        if (context->timeline_value == UINT64_MAX)
            return refuse_submit(commands, DOE_VK_INVALID_STATE, "timeline semaphore counter exhausted", error);
        uint64_t completed = 0;
        doe_vk_status queried = doe_vk_result(context, context->vk.vkGetSemaphoreCounterValue(context->device,
            context->timeline, &completed), "vkGetSemaphoreCounterValue(submit)", error);
        if (queried != DOE_VK_OK) return refuse_submit(commands, queried, NULL, error);
        uint64_t next = context->timeline_value + 1;
        if (completed > next || next - completed > context->timeline_max_difference)
            return refuse_submit(commands, DOE_VK_BUSY, "timeline semaphore pending value limit", error);
        commands->timeline_value = next;
        context->timeline_value = next; /* Never reuse a value after uncertain native acceptance. */
        signals[signal_count] = context->timeline;
        values[signal_count++] = next;
    }
    if (commands->surface) signals[signal_count++] = commands->surface->render_finished;
    /* External binary semaphores: their values are ignored by the timeline info;
     * imported producer waits gate every stage of this recording. */
    if (commands->external_signal) signals[signal_count++] = commands->external_signal;
    VkFlags wait_stages[8];
    for (uint32_t i = 0; i < commands->external_wait_count; ++i) wait_stages[i] = VK_PIPELINE_STAGE_ALL_COMMANDS_BIT;
    const VkTimelineSemaphoreSubmitInfo timeline = {.sType=DOE_VK_TIMELINE_SUBMIT,
        .signalSemaphoreValueCount=signal_count,.pSignalSemaphoreValues=values};
    const VkSubmitInfo submit = {
        .sType = VK_STRUCTURE_TYPE_SUBMIT_INFO,
        .pNext = context->timeline ? &timeline : NULL,
        .waitSemaphoreCount = commands->external_wait_count,
        .pWaitSemaphores = commands->external_wait_count ? commands->external_waits : NULL,
        .pWaitDstStageMask = commands->external_wait_count ? wait_stages : NULL,
        .commandBufferCount = 1,
        .pCommandBuffers = &commands->command,
        .signalSemaphoreCount = signal_count,
        .pSignalSemaphores = signal_count ? signals : NULL
    };
    commands->state = DOE_VK_SUBMITTED;
    commands->committed = false;
    doe_vk_status status = doe_vk_result(context, context->vk.vkQueueSubmit(context->queue, 1, &submit, context->timeline ? 0 : commands->fence), "vkQueueSubmit", error);
    if (status == DOE_VK_DEVICE_LOST) {
        complete(commands, status, error);
        return status;
    }
    if (status != DOE_VK_OK) {
        commands->state = DOE_VK_UNCERTAIN;
        commands->failure = *error;
    }
    /* Accepted work publishes its texture and query state now, in queue
     * order; refused work poisons what it touched. Leases stay until the
     * fence proves the recording terminal. */
    doe_vk_textures_complete(commands, status);
    doe_vk_queries_complete(commands, status);
    commands->committed = true;
    if (status == DOE_VK_OK) {
        for (doe_vk_buffer_use *use=commands->buffers;use;use=use->next)
            if (use->buffer->zero_owner==commands) {
                use->buffer->needs_zero=false; use->buffer->zero_owner=NULL;
            }
        doe_vk_external_publish(commands);
    }
    return status;
}

/* READY recording: buffer uses and query-pool ownership were dropped at
 * completion so buffers could be mapped and pools used by other submissions;
 * re-acquire both with their health checks, then re-arm this recording's fence. */
static doe_vk_status resubmit(doe_vk_commands *commands, doe_vk_error *error) {
    doe_vk_context *context = commands->context;
    if (context->lost) return doe_vk_fail(DOE_VK_DEVICE_LOST, "resubmit device lost", error);
    for (doe_vk_buffer_use *use = commands->buffers; use != NULL; use = use->next) {
        if (use->buffer->evict_requested) return doe_vk_fail(DOE_VK_INVALID_STATE, "resubmit destroyed buffer", error);
        if (use->buffer->content_status != DOE_VK_OK)
            return doe_vk_fail(use->buffer->content_status, "resource content from failed submission", error);
        if (use->buffer->recorded_uses == UINT32_MAX) return doe_vk_fail(DOE_VK_OUT_OF_MEMORY, "buffer use count", error);
    }
    doe_vk_status acquired = doe_vk_queries_acquire(commands);
    if (acquired != DOE_VK_OK) return doe_vk_fail(acquired, "query pool ownership or content", error);
    for (doe_vk_buffer_use *use = commands->buffers; use != NULL; use = use->next) ++use->buffer->recorded_uses;
    commands->uses_active = true;
    doe_vk_status status = doe_vk_result(context, context->vk.vkResetFences(context->device, 1, &commands->fence),
        "vkResetFences", error);
    if (status != DOE_VK_OK) {
        /* Never dispatched: drop the uses without poisoning buffer contents, but
         * the recording itself is terminal. */
        for (doe_vk_buffer_use *use = commands->buffers; use != NULL; use = use->next) doe_vk_buffer_use_ended(use->buffer);
        commands->uses_active = false;
        doe_vk_queries_detach(commands);
        commands->state = DOE_VK_FAILED;
        commands->failure = *error;
        return status;
    }
    return queue_submit(commands, error);
}

doe_vk_status doe_vk_commands_seal(doe_vk_commands *commands, doe_vk_error *error) {
    doe_vk_error local_error = {0};
    if (error == NULL) error = &local_error;
    if (commands == NULL || !commands->reusable) return doe_vk_fail(DOE_VK_INVALID_ARGUMENT, "seal reusable commands", error);
    doe_vk_status status = doe_vk_recording(commands);
    if (status != DOE_VK_OK) return doe_vk_fail(status, "seal recording state", error);
    if (!reusable_admissible(commands)) {
        status = doe_vk_poison(commands, DOE_VK_UNSUPPORTED);
        return doe_vk_fail(status, "reusable recording state", error);
    }
    doe_vk_barrier(commands);
    status = doe_vk_result(commands->context, commands->context->vk.vkEndCommandBuffer(commands->command),
        "vkEndCommandBuffer", error);
    if (status != DOE_VK_OK) {
        (void)doe_vk_poison(commands, status);
        commands->failure = *error;
        return status;
    }
    for (doe_vk_buffer_use *use = commands->buffers; use != NULL; use = use->next) doe_vk_buffer_use_ended(use->buffer);
    commands->uses_active = false;
    doe_vk_queries_detach(commands); /* Pools are free for other work until a run. */
    commands->state = DOE_VK_READY; /* The fence is unsignaled; resubmit re-arms it harmlessly. */
    return doe_vk_fail(DOE_VK_OK, "reusable recording sealed", error);
}

doe_vk_status doe_vk_commands_submit(doe_vk_commands *commands, doe_vk_error *error) {
    doe_vk_error local_error = {0};
    if (error == NULL) error = &local_error;
    if (commands != NULL && commands->reusable && commands->state == DOE_VK_READY)
        return resubmit(commands, error);
    doe_vk_status status = doe_vk_recording(commands);
    if (status != DOE_VK_OK) return doe_vk_fail(status, "submit recording state", error);
    if (commands->reusable && !reusable_admissible(commands)) {
        status = doe_vk_poison(commands, DOE_VK_UNSUPPORTED);
        return doe_vk_fail(status, "reusable recording state", error);
    }
    doe_vk_context *context = commands->context;
    for (doe_vk_buffer_use *use = commands->buffers; use != NULL; use = use->next) {
        if (use->buffer->content_status != DOE_VK_OK) {
            status = doe_vk_poison(commands, use->buffer->content_status);
            return doe_vk_fail(status, "resource content from failed submission", error);
        }
    }
    status = doe_vk_surface_submit_prepare(commands, error);
    if (status != DOE_VK_OK) {
        (void)doe_vk_poison(commands, status);
        commands->failure = *error;
        return status;
    }
    doe_vk_barrier(commands);
    status = doe_vk_result(context, context->vk.vkEndCommandBuffer(commands->command), "vkEndCommandBuffer", error);
    if (status != DOE_VK_OK) {
        (void)doe_vk_poison(commands, status);
        commands->failure = *error;
        return status;
    }
    return queue_submit(commands, error);
}

static doe_vk_status completion_state(doe_vk_commands *commands, doe_vk_error *error) {
    if (commands == NULL) return doe_vk_fail(DOE_VK_INVALID_ARGUMENT, "completion command", error);
    if (commands->state == DOE_VK_COMPLETE || commands->state == DOE_VK_READY)
        return doe_vk_fail(DOE_VK_OK, "completed", error);
    if (commands->state == DOE_VK_FAILED) {
        if (error != NULL) *error = commands->failure;
        return commands->failure.status;
    }
    if (commands->state != DOE_VK_SUBMITTED && commands->state != DOE_VK_UNCERTAIN)
        return doe_vk_fail(DOE_VK_INVALID_STATE, "command not submitted", error);
    if (commands->context->lost) {
        doe_vk_error lost = {DOE_VK_DEVICE_LOST, 0, "device lost"};
        complete(commands, DOE_VK_DEVICE_LOST, &lost);
        if (error != NULL) *error = commands->failure;
        return commands->failure.status;
    }
    return DOE_VK_PENDING;
}

doe_vk_status doe_vk_commands_wait(doe_vk_commands *commands,
    uint64_t timeout_ns, doe_vk_error *error) {
    doe_vk_error local_error = {0};
    if (error == NULL) error = &local_error;
    doe_vk_status status = completion_state(commands, error);
    if (status != DOE_VK_PENDING) return status;
    doe_vk_context *context = commands->context;
    status = doe_vk_result(context, doe_vk_command_wait_raw(commands, timeout_ns, false),
        context->timeline ? "vkWaitSemaphores" : "vkWaitForFences", error);
    if (status == DOE_VK_OK) {
        if (commands->state == DOE_VK_UNCERTAIN) status = commands->failure.status;
        complete(commands, status, error);
        if (status != DOE_VK_OK) *error = commands->failure;
    } else if (status == DOE_VK_DEVICE_LOST) {
        complete(commands, status, error);
        *error = commands->failure;
        status = commands->failure.status;
    }
    return status;
}

doe_vk_status doe_vk_commands_poll(doe_vk_commands *commands, doe_vk_error *error) {
    doe_vk_error local_error = {0};
    if (error == NULL) error = &local_error;
    doe_vk_status status = completion_state(commands, error);
    if (status != DOE_VK_PENDING) return status;
    doe_vk_context *context = commands->context;
    status = doe_vk_result(context, doe_vk_command_wait_raw(commands, 0, true),
        context->timeline ? "vkGetSemaphoreCounterValue" : "vkGetFenceStatus", error);
    if (status == DOE_VK_OK) {
        if (commands->state == DOE_VK_UNCERTAIN) status = commands->failure.status;
        complete(commands, status, error);
        if (status != DOE_VK_OK) *error = commands->failure;
    } else if (status == DOE_VK_DEVICE_LOST) {
        complete(commands, status, error);
        *error = commands->failure;
        status = commands->failure.status;
    }
    return status;
}

doe_vk_status doe_vk_commands_recover(doe_vk_commands *commands, doe_vk_error *error) {
    doe_vk_error local_error = {0};
    if (error == NULL) error = &local_error;
    doe_vk_status status = completion_state(commands, error);
    if (status != DOE_VK_PENDING) return status;
    doe_vk_context *context = commands->context;
    status = doe_vk_result(context, context->vk.vkQueueWaitIdle(context->queue), "vkQueueWaitIdle", error);
    if (status == DOE_VK_OK) {
        if (commands->state == DOE_VK_UNCERTAIN) status = commands->failure.status;
        complete(commands, status, error);
        if (status != DOE_VK_OK) *error = commands->failure;
    } else if (status == DOE_VK_DEVICE_LOST) {
        complete(commands, status, error);
        *error = commands->failure;
        status = commands->failure.status;
    }
    return status;
}

/* A command pool and fence return to the context's spares only when nothing
 * can still use them: the recording's fence proved completion (COMPLETE), or
 * it was never handed to vkQueueSubmit (RECORDING or POISONED). Submitted,
 * uncertain, failed, reusable and presentation recordings and a lost context
 * destroy them instead. The pool is reset (its one buffer returns to the
 * initial state) and the fence unsignaled before it becomes a spare. */
static bool recycle(doe_vk_commands *commands) {
    doe_vk_context *context = commands->context;
    const bool terminal = commands->state == DOE_VK_COMPLETE ||
        commands->state == DOE_VK_RECORDING || commands->state == DOE_VK_POISONED;
    if (!terminal || commands->reusable || commands->surface != NULL || context->lost ||
        commands->pool == 0 || commands->command == NULL || commands->fence == 0 ||
        context->vk.vkResetCommandPool == NULL || context->vk.vkResetFences == NULL ||
        context->command_spare_count == DOE_VK_COMMAND_SPARES) return false;
    if (context->vk.vkResetCommandPool(context->device, commands->pool, 0) != 0) return false;
    if (commands->state == DOE_VK_COMPLETE &&
        context->vk.vkResetFences(context->device, 1, &commands->fence) != 0) return false;
    context->command_spares[context->command_spare_count++] =
        (struct doe_vk_command_spare){commands->pool, commands->command, commands->fence};
    return true;
}

void doe_vk_command_spares_clear(doe_vk_context *context) {
    while (context->command_spare_count != 0) {
        const struct doe_vk_command_spare spare = context->command_spares[--context->command_spare_count];
        context->vk.vkDestroyCommandPool(context->device, spare.pool, NULL);
        context->vk.vkDestroyFence(context->device, spare.fence, NULL);
    }
}

/* Returns the pool and fence to the spares (or destroys them) and frees the
 * shell once no reference or fence holder remains. */
static void finish(doe_vk_commands *commands) {
    doe_vk_context *context = commands->context;
    if (!recycle(commands)) {
        if (commands->pool != 0) context->vk.vkDestroyCommandPool(context->device, commands->pool, NULL);
        if (commands->fence != 0) context->vk.vkDestroyFence(context->device, commands->fence, NULL);
    }
    free(commands);
    doe_vk_context_release(context);
}

doe_vk_status doe_vk_commands_release(doe_vk_commands *commands) {
    if (commands == NULL) return DOE_VK_OK;
    if (commands->state == DOE_VK_SUBMITTED || commands->state == DOE_VK_UNCERTAIN) {
        if (!commands->context->lost) return DOE_VK_BUSY;
        complete(commands, DOE_VK_DEVICE_LOST, NULL);
    }
    if (commands->references > 1) {
        --commands->references;
        return DOE_VK_OK;
    }
    doe_vk_status surface_status = doe_vk_surface_commands_release(commands);
    if (surface_status != DOE_VK_OK) return surface_status;
    doe_vk_context *context = commands->context;
    /* The work is terminal: every resource lease ends with the last reference,
     * even while a fence holder still waits, so owners see them released. */
    while (commands->dispatches != NULL) {
        doe_vk_dispatch_use *use = commands->dispatches;
        commands->dispatches = use->next;
        doe_vk_dispatch_release(context, use);
    }
    doe_vk_render_release(commands);
    doe_vk_queries_release(commands);
    doe_vk_textures_release(commands);
    doe_vk_external_commands_release(commands);
    while (commands->buffers != NULL) {
        doe_vk_buffer_use *use = commands->buffers;
        commands->buffers = use->next;
        if (commands->uses_active) doe_vk_buffer_use_ended(use->buffer);
        if (use->buffer->zero_owner==commands) use->buffer->zero_owner=NULL;
        if (use->buffer->last_recording == commands) use->buffer->last_recording = NULL;
        doe_vk_buffer_release(use->buffer);
        free(use);
    }
    commands->references = 0;
    if (commands->fence_holders == 0) finish(commands);
    return DOE_VK_OK;
}

void doe_vk_commands_abandon(doe_vk_commands *commands, doe_vk_status status) {
    if (commands == NULL || status == DOE_VK_OK) return;
    if (commands->state != DOE_VK_RECORDING && commands->state != DOE_VK_POISONED) return;
    doe_vk_textures_complete(commands, status); /* Not committed: poisons and frees ownership. */
    (void)doe_vk_poison(commands, status);
}

doe_vk_status doe_vk_commands_hold(doe_vk_commands *commands) {
    if (commands == NULL || commands->references == 0) return DOE_VK_INVALID_ARGUMENT;
    if (commands->fence_holders == UINT32_MAX) return DOE_VK_OUT_OF_MEMORY;
    ++commands->fence_holders;
    return DOE_VK_OK;
}

void doe_vk_commands_unhold(doe_vk_commands *commands) {
    if (commands == NULL || commands->fence_holders == 0) abort();
    if (--commands->fence_holders == 0 && commands->references == 0) finish(commands);
}

bool doe_vk_commands_attempted(const doe_vk_commands *commands) {
    return commands != NULL && commands->state != DOE_VK_RECORDING && commands->state != DOE_VK_POISONED;
}

bool doe_vk_commands_in_flight(const doe_vk_commands *commands) {
    return commands != NULL && commands->state == DOE_VK_SUBMITTED && !commands->context->lost;
}

/* Reads only the immutable device, fence and dispatch table, so a holder may
 * call it without the context's serialization; it never marks loss. */
doe_vk_status doe_vk_commands_block(const doe_vk_commands *commands, uint64_t timeout_ns) {
    if (commands == NULL || commands->fence == 0) return DOE_VK_INVALID_ARGUMENT;
    VkResult result = doe_vk_command_wait_raw(commands, timeout_ns, false);
    return result == 0 ? DOE_VK_OK : result == 2 /* VK_TIMEOUT */ ? DOE_VK_TIMEOUT : DOE_VK_NATIVE_FAILURE;
}

doe_vk_status doe_vk_commands_drop(doe_vk_commands *commands) {
    if (commands == NULL) return DOE_VK_OK;
    if (commands->references > 1) {
        /* Another holder (a pending submission) owns completion and release. */
        --commands->references;
        return DOE_VK_OK;
    }
    return doe_vk_commands_release(commands);
}
