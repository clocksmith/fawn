/* SPDX-License-Identifier: MIT */
#include "render_internal.h"
#include "query_internal.h"

/* Between operations no encoder is open. Without a new command buffer the
 * recording stays in this one. */
static void limit_command(doe_mtl_commands *commands) {
    if (commands->operations++ < DOE_MTL_COMMAND_OPERATIONS || commands->part_count == DOE_MTL_COMMAND_PARTS) return;
    const doe_mtl_native *native = &commands->context->native;
    void *next = NULL;
    if (native->command(native->userdata, commands->context->queue, &next, NULL) != DOE_MTL_OK) return;
    commands->parts[commands->part_count++] = commands->native;
    commands->native = next;
    commands->operations = 1;
}

/* The status of a completed recording: a failed part fails all of it. */
static size_t observe_parts(const doe_mtl_commands *commands, doe_mtl_error *error) {
    const doe_mtl_native *native = &commands->context->native;
    for (uint32_t i = 0; i < commands->part_count; ++i)
        if (native->observe(native->userdata, commands->parts[i], true, error) == 5) return 5;
    return 4;
}

doe_mtl_status doe_mtl_recording(doe_mtl_commands *commands, doe_mtl_error *error) {
    if (commands == NULL)
        return doe_mtl_fail(DOE_MTL_INVALID_ARGUMENT, "command recording", error);
    if (commands->state == DOE_MTL_RECORDING && commands->failure.status != DOE_MTL_OK)
        commands->state = DOE_MTL_POISONED;
    if (commands->state == DOE_MTL_POISONED) {
        if (error != NULL) *error = commands->failure;
        return commands->failure.status;
    }
    if (commands->state != DOE_MTL_RECORDING)
        return doe_mtl_fail(DOE_MTL_INVALID_STATE, "command recording", error);
    limit_command(commands);
    return DOE_MTL_OK;
}

doe_mtl_status doe_mtl_poison(doe_mtl_commands *commands, doe_mtl_status status,
    const char *operation, doe_mtl_error *error) {
    if (commands != NULL && commands->state == DOE_MTL_RECORDING) {
        commands->state = DOE_MTL_POISONED;
        if (commands->failure.status == DOE_MTL_OK)
            (void)doe_mtl_fail(status, operation, &commands->failure);
    }
    if (commands != NULL && commands->state == DOE_MTL_POISONED) {
        if (error != NULL) *error = commands->failure;
        return commands->failure.status;
    }
    return doe_mtl_fail(status, operation, error);
}

doe_mtl_status doe_mtl_native_record_result(doe_mtl_commands *commands,
    doe_mtl_status status, const doe_mtl_error *detail, doe_mtl_error *error) {
    if (status != DOE_MTL_OK) {
        commands->state = DOE_MTL_POISONED;
        commands->failure = *detail;
        commands->failure.status = status;
    }
    if (error != NULL) *error = *detail;
    return status;
}

doe_mtl_status doe_mtl_commands_create(doe_mtl_context *context,
    doe_mtl_commands **out, doe_mtl_error *error) {
    doe_mtl_commands *commands;
    doe_mtl_status status;
    if (context == NULL || out == NULL)
        return doe_mtl_fail(DOE_MTL_INVALID_ARGUMENT, "command create", error);
    commands = calloc(1, sizeof(*commands));
    if (commands == NULL)
        return doe_mtl_fail(DOE_MTL_OUT_OF_MEMORY, "command allocation", error);
    status = doe_mtl_context_retain(context);
    if (status != DOE_MTL_OK) {
        free(commands);
        return doe_mtl_fail(status, "command context lease", error);
    }
    commands->context = context;
    commands->state = DOE_MTL_RECORDING;
    status = context->native.command(context->native.userdata, context->queue,
        &commands->native, error);
    if (status != DOE_MTL_OK) {
        (void)doe_mtl_commands_release(commands);
        return status;
    }
    *out = commands;
    return doe_mtl_fail(DOE_MTL_OK, "command create", error);
}

static void confirm_submission(doe_mtl_commands *commands) {
    if (commands->submission_known || commands->completion_unknown) return;
    const doe_mtl_native *native = &commands->context->native;
    doe_mtl_error error = {0};
    /* commit is a void native boundary. A nonwaiting status observation proves
     * accepted queue order, never resource retirement or successful output. */
    size_t status = native->observe(native->userdata, commands->native, false, &error);
    commands->submission_known = status >= 2 && status <= 5;
    commands->completion_unknown = !commands->submission_known;
    if (status == 4 && commands->timeline_value &&
        native->timeline_value(native->userdata, commands->context->timeline) < commands->timeline_value)
        commands->completion_unknown = true;
    if (status == 5 && commands->failure.status == DOE_MTL_OK) {
        commands->failure = error;
        commands->failure.status = DOE_MTL_EXECUTION_FAILED;
        if (!commands->failure.operation) commands->failure.operation = "command completion";
    }
}

doe_mtl_status doe_mtl_command_submission_status(doe_mtl_commands *commands) {
    if (!commands || commands->state != DOE_MTL_SUBMITTED) return DOE_MTL_INVALID_STATE;
    confirm_submission(commands);
    if (!commands->submission_known || commands->completion_unknown) return DOE_MTL_BUSY;
    return commands->failure.status;
}

doe_mtl_status doe_mtl_command_order_after(doe_mtl_commands *commands, doe_mtl_commands *earlier) {
    if (!earlier || earlier == commands) return DOE_MTL_OK;
    if (earlier->context != commands->context) return DOE_MTL_DEVICE_MISMATCH;
    doe_mtl_status status = doe_mtl_command_submission_status(earlier);
    if (status == DOE_MTL_INVALID_STATE || status == DOE_MTL_BUSY) {
        commands->conflict = earlier;
        return DOE_MTL_BUSY;
    }
    if (status != DOE_MTL_OK && commands->failure.status == DOE_MTL_OK)
        commands->failure = earlier->failure;
    return status;
}

doe_mtl_status doe_mtl_buffer_preflight(doe_mtl_commands *commands,
    const doe_mtl_buffer *buffer, bool readable) {
    if (buffer == NULL) return DOE_MTL_INVALID_ARGUMENT;
    if (buffer->context != commands->context) return DOE_MTL_DEVICE_MISMATCH;
    if (buffer->evict_requested) return DOE_MTL_INVALID_STATE;
    for (const doe_mtl_buffer_use *use = buffer->uses; use; use = use->older) {
        doe_mtl_status status = doe_mtl_command_order_after(commands, use->commands);
        if (status != DOE_MTL_OK) return status;
    }
    if (buffer->poisoned) return DOE_MTL_EXECUTION_FAILED;
    if (readable && !doe_mtl_buffer_initialized(commands, buffer))
        return DOE_MTL_UNINITIALIZED;
    return DOE_MTL_OK;
}

/* A recording's use of a buffer is on that buffer's own use chain, which holds
 * one use per unretired recording; walking it avoids scanning every buffer the
 * recording uses. */
static doe_mtl_buffer_use *recording_buffer_use(const doe_mtl_commands *commands,
    const doe_mtl_buffer *buffer) {
    if (commands == NULL || buffer == NULL) return NULL;
    for (doe_mtl_buffer_use *use = buffer->uses; use != NULL; use = use->older)
        if (use->commands == commands) return use;
    return NULL;
}

bool doe_mtl_buffer_initialized(const doe_mtl_commands *commands,
    const doe_mtl_buffer *buffer) {
    const doe_mtl_buffer_use *use = recording_buffer_use(commands, buffer);
    if (use != NULL) return use->initialized;
    /* A committed command precedes this recording on the context's one queue.
     * Its speculative initialization is usable by GPU work, never host access.
     * Completion below observes earlier uses before publishing later output. */
    if (buffer->uses && buffer->owner->state == DOE_MTL_SUBMITTED && buffer->owner->submission_known &&
        !buffer->owner->completion_unknown) return buffer->uses->initialized;
    return buffer->initialized;
}

doe_mtl_status doe_mtl_use_buffer(doe_mtl_commands *commands,
    doe_mtl_buffer *buffer, doe_mtl_buffer_use **out) {
    doe_mtl_buffer_use *use;
    doe_mtl_status status;
    use = recording_buffer_use(commands, buffer);
    if (use != NULL) {
        *out = use;
        return DOE_MTL_OK;
    }
    use = calloc(1, sizeof(*use));
    if (use == NULL) return DOE_MTL_OUT_OF_MEMORY;
    status = doe_mtl_buffer_retain(buffer);
    if (status != DOE_MTL_OK) {
        free(use);
        return status;
    }
    use->buffer = buffer;
    use->commands = commands;
    use->initialized = doe_mtl_buffer_initialized(commands, buffer);
    use->next = commands->buffers;
    commands->buffers = use;
    use->older = buffer->uses;
    if (use->older) use->older->newer = use;
    buffer->uses = use;
    buffer->owner = commands;
    *out = use;
    return DOE_MTL_OK;
}

doe_mtl_status doe_mtl_commands_admit_copy(doe_mtl_commands *commands,
    const doe_mtl_buffer_copy *copy, doe_mtl_error *error) {
    doe_mtl_status status = doe_mtl_recording(commands, error);
    doe_mtl_buffer *source = copy->source, *destination = copy->destination;
    const uint64_t source_offset = copy->source_offset, size = copy->size;
    const uint64_t destination_offset = copy->destination_offset;
    doe_mtl_buffer_use *source_use, *destination_use;
    if (status != DOE_MTL_OK) return status;
    status = doe_mtl_buffer_preflight(commands, source, size != 0);
    if (status == DOE_MTL_OK) status = doe_mtl_buffer_preflight(commands, destination, false);
    if (status != DOE_MTL_OK) return doe_mtl_poison(commands, status, "copy buffer", error);
    if (!doe_mtl_range(source->size, source_offset, size) ||
        !doe_mtl_range(destination->size, destination_offset, size))
        return doe_mtl_poison(commands, DOE_MTL_RANGE, "copy range", error);
    if ((source_offset | destination_offset | size) % 4 != 0)
        return doe_mtl_poison(commands, DOE_MTL_ALIGNMENT, "copy alignment", error);
    if (source == destination && size != 0 &&
        source_offset < destination_offset + size && destination_offset < source_offset + size)
        return doe_mtl_poison(commands, DOE_MTL_RANGE, "overlapping copy", error);
    if (size == 0) return doe_mtl_fail(DOE_MTL_OK, "empty copy", error);
    status = doe_mtl_use_buffer(commands, source, &source_use);
    if (status == DOE_MTL_OK)
        status = doe_mtl_use_buffer(commands, destination, &destination_use);
    if (status != DOE_MTL_OK) return doe_mtl_poison(commands, status, "copy lease", error);
    if (destination_offset == 0 && size == destination->size) destination_use->initialized = true;
    return doe_mtl_fail(DOE_MTL_OK, "copy admission", error);
}

doe_mtl_status doe_mtl_commands_encode_copies(doe_mtl_commands *commands,
    const doe_mtl_buffer_copy *copies, size_t count, doe_mtl_error *error) {
    enum { COPIES_PER_PASS = 64 };
    doe_mtl_native_copy pass[COPIES_PER_PASS];
    doe_mtl_status status = doe_mtl_recording(commands, error);
    doe_mtl_error detail = {0};
    if (status == DOE_MTL_OK && count == 0) return doe_mtl_fail(DOE_MTL_OK, "empty copy", error);
    for (size_t first = 0; status == DOE_MTL_OK && first < count; first += COPIES_PER_PASS) {
        const size_t left = count - first, taken = left < COPIES_PER_PASS ? left : COPIES_PER_PASS;
        for (size_t i = 0; i < taken; ++i) {
            const doe_mtl_buffer_copy *copy = &copies[first + i];
            pass[i] = (doe_mtl_native_copy){copy->source->native, copy->destination->native,
                (size_t)copy->source_offset, (size_t)copy->destination_offset, (size_t)copy->size};
        }
        const doe_mtl_native *native = &commands->context->native;
        status = native->copy(native->userdata, commands->native, pass, taken, &detail);
        status = doe_mtl_native_record_result(commands, status, &detail, error);
    }
    return status;
}

doe_mtl_status doe_mtl_commands_copy(doe_mtl_commands *commands,
    doe_mtl_buffer *source, uint64_t source_offset, doe_mtl_buffer *destination,
    uint64_t destination_offset, uint64_t size, doe_mtl_error *error) {
    const doe_mtl_buffer_copy copy = {source, source_offset, destination, destination_offset, size};
    doe_mtl_status status = doe_mtl_commands_admit_copy(commands, &copy, error);
    return status == DOE_MTL_OK && size != 0 ? doe_mtl_commands_encode_copies(commands, &copy, 1, error) : status;
}

doe_mtl_status doe_mtl_commands_fill(doe_mtl_commands *commands,
    doe_mtl_buffer *destination, uint64_t offset, uint64_t size, uint8_t value,
    doe_mtl_error *error) {
    doe_mtl_status status = doe_mtl_recording(commands, error);
    doe_mtl_buffer_use *use;
    doe_mtl_native *native;
    doe_mtl_error detail = {0};
    if (status != DOE_MTL_OK) return status;
    status = doe_mtl_buffer_preflight(commands, destination, false);
    if (status != DOE_MTL_OK) return doe_mtl_poison(commands, status, "fill buffer", error);
    if (!doe_mtl_range(destination->size, offset, size))
        return doe_mtl_poison(commands, DOE_MTL_RANGE, "fill range", error);
    if ((offset | size) % 4 != 0)
        return doe_mtl_poison(commands, DOE_MTL_ALIGNMENT, "fill alignment", error);
    if (size == 0) return doe_mtl_fail(DOE_MTL_OK, "empty fill", error);
    status = doe_mtl_use_buffer(commands, destination, &use);
    if (status != DOE_MTL_OK) return doe_mtl_poison(commands, status, "fill lease", error);
    native = &commands->context->native;
    status = native->fill(native->userdata, commands->native, destination->native,
        (size_t)offset, (size_t)size, value, &detail);
    if (status == DOE_MTL_OK && offset == 0 && size == destination->size)
        use->initialized = true;
    return doe_mtl_native_record_result(commands, status, &detail, error);
}

doe_mtl_status doe_mtl_buffer_bindings_preflight(doe_mtl_commands *commands,
    const doe_mtl_buffer_binding *bindings, size_t count, uint32_t sizes_slot,
    uint32_t may_be_empty, doe_mtl_native_binding *flat) {
    size_t i;
    if (count > DOE_MTL_BUFFER_SLOTS || (count != 0 && bindings == NULL)) return DOE_MTL_INVALID_ARGUMENT;
    for (i = 0; i < count; ++i) {
        const doe_mtl_buffer_binding *binding = &bindings[i];
        doe_mtl_status status;
        if (binding->slot >= DOE_MTL_BUFFER_SLOTS || binding->slot == sizes_slot)
            return DOE_MTL_RANGE;
        if (flat[binding->slot].buffer != NULL) return DOE_MTL_INVALID_ARGUMENT;
        status = doe_mtl_buffer_preflight(commands, binding->buffer, true);
        if (status != DOE_MTL_OK) return status;
        if ((binding->size == 0 && !(may_be_empty & UINT32_C(1) << binding->slot)) ||
            !doe_mtl_range(binding->buffer->size, binding->offset, binding->size))
            return DOE_MTL_RANGE;
        if (binding->offset % 4 != 0) return DOE_MTL_ALIGNMENT;
        if (sizes_slot != UINT32_MAX &&
            (binding->size > UINT32_MAX || binding->slot > sizes_slot))
            return DOE_MTL_RANGE;
        flat[binding->slot].buffer = binding->buffer->native;
        flat[binding->slot].offset = (size_t)binding->offset;
        flat[binding->slot].size = binding->size <= UINT32_MAX ? (uint32_t)binding->size : 0;
    }
    return DOE_MTL_OK;
}

static void retire_uses(doe_mtl_commands *commands, bool completed, bool success) {
    doe_mtl_timestamps_retire(commands, completed, success);
    doe_mtl_render_retire(commands);
    doe_mtl_images_retire(commands, completed, success);
    while (commands->buffers != NULL) {
        doe_mtl_buffer_use *use = commands->buffers;
        commands->buffers = use->next;
        if (completed) {
            if (success) use->buffer->initialized = use->initialized;
            else {
                use->buffer->poisoned = true;
                /* These records already retain every dependent resource. A
                 * failed predecessor forbids their success, but cannot retire
                 * work whose own native completion is still unknown. */
                for (doe_mtl_buffer_use *later = use->newer; later; later = later->newer)
                    if (later->commands->failure.status == DOE_MTL_OK)
                        later->commands->failure = commands->failure;
            }
        }
        doe_mtl_buffer_use_retired(use);
        doe_mtl_buffer_release(use->buffer);
        free(use);
    }
    while (commands->pipelines != NULL) {
        doe_mtl_pipeline_use *use = commands->pipelines;
        commands->pipelines = use->next;
        if (use->pipeline->last_commands == commands) use->pipeline->last_commands = NULL;
        doe_mtl_pipeline_release(use->pipeline);
        free(use);
    }
}

doe_mtl_status doe_mtl_commands_submit(doe_mtl_commands *commands, doe_mtl_error *error) {
    doe_mtl_status status = doe_mtl_recording(commands, error);
    doe_mtl_native *native;
    if (status != DOE_MTL_OK) return status;
    for (doe_mtl_buffer_use *use = commands->buffers; use; use = use->next)
        for (doe_mtl_buffer_use *earlier = use->older; earlier; earlier = earlier->older) {
            status = doe_mtl_command_order_after(commands, earlier->commands);
            if (status != DOE_MTL_OK) return doe_mtl_poison(commands, status, "buffer predecessor", error);
        }
    for (doe_mtl_texture_use *use = commands->textures; use; use = use->next)
        for (doe_mtl_texture_use *earlier = use->older; earlier; earlier = earlier->older) {
            status = doe_mtl_command_order_after(commands, earlier->commands);
            if (status != DOE_MTL_OK) return doe_mtl_poison(commands, status, "texture predecessor", error);
        }
    native = &commands->context->native;
    if (commands->context->timeline_signals) {
        if (commands->context->timeline_next == UINT64_MAX)
            return doe_mtl_poison(commands, DOE_MTL_RANGE, "timeline counter exhausted", error);
        uint64_t value = commands->context->timeline_next + 1;
        doe_mtl_error detail = {0};
        status = native->timeline_signal(native->userdata, commands->native,
            commands->context->timeline, value, &detail);
        if (status != DOE_MTL_OK) return doe_mtl_native_record_result(commands, status, &detail, error);
        commands->timeline_value = value;
        commands->context->timeline_next = value;
    }
    /* Registered last: a command that is never committed never runs its
     * handler, so nothing fallible may follow a successful registration. */
    const doe_mtl_completion_sink *sink = &commands->context->completion;
    if (sink->notify) {
        doe_mtl_error detail = {0};
        sink->acquire(sink->data);
        status = native->completed_handler(native->userdata, commands->native,
            sink->notify, sink->data, &detail);
        if (status != DOE_MTL_OK) {
            sink->notify(sink->data);
            return doe_mtl_native_record_result(commands, status, &detail, error);
        }
    }
    commands->state = DOE_MTL_SUBMITTED;
    /* Drops released allocations from the residency set: a removal-only
     * commit wires nothing, so it adds no latency to this submission. */
    doe_mtl_context_commit_removals(commands->context);
    for (uint32_t i = 0; i < commands->part_count; ++i) native->commit(native->userdata, commands->parts[i]);
    native->commit(native->userdata, commands->native);
    if (commands->timeline_value) commands->context->timeline_committed = commands->timeline_value;
    for (doe_mtl_texture_use *use = commands->textures; use; use = use->next)
        use->texture->last_submission = commands->timeline_value;
    return doe_mtl_fail(DOE_MTL_OK, "command commit", error);
}

static doe_mtl_status observe_terminal(doe_mtl_commands *commands, bool wait,
    doe_mtl_error *error) {
    doe_mtl_native *native;
    size_t status;
    doe_mtl_error native_error = {0};
    if (commands == NULL)
        return doe_mtl_fail(DOE_MTL_INVALID_ARGUMENT, "command completion", error);
    if (commands->state == DOE_MTL_COMPLETE)
        return doe_mtl_fail(DOE_MTL_OK, "command completion", error);
    if (commands->state == DOE_MTL_FAILED || commands->state == DOE_MTL_POISONED) {
        if (error != NULL) *error = commands->failure;
        return commands->failure.status;
    }
    if (commands->state != DOE_MTL_SUBMITTED)
        return doe_mtl_fail(DOE_MTL_INVALID_STATE, "unsubmitted completion", error);
    native = &commands->context->native;
    status = commands->present_texture ? native->surface_observe(native->userdata, commands->native,
        commands->present_texture->drawable, wait, &native_error) :
        native->observe(native->userdata, commands->native, wait, &native_error);
    commands->submission_known = status >= 2 && status <= 5;
    if (status == 4) status = observe_parts(commands, &native_error);
    if (status == 4 && commands->timeline_value &&
        native->timeline_value(native->userdata, commands->context->timeline) < commands->timeline_value) {
        commands->completion_unknown = true;
        return doe_mtl_fail(DOE_MTL_COMPLETION_UNKNOWN, "timeline completion proof", error);
    }
    /* A signaled event alone cannot discard a command's terminal NSError or
     * presentation lease: ordinary terminal observation remains authoritative. */
    if (status == 4 && commands->present_texture) {
        native->release(native->userdata, commands->present_texture->drawable);
        commands->present_texture->drawable = NULL;
        commands->present_texture = NULL;
    }
    if (status == 4 && commands->failure.status == DOE_MTL_OK) {
        commands->completion_unknown = false;
        commands->state = DOE_MTL_COMPLETE;
        retire_uses(commands, true, true);
        return doe_mtl_fail(DOE_MTL_OK, "command completion", error);
    }
    if (status == 4 || status == 5) {
        commands->completion_unknown = false;
        commands->present_texture = NULL;
        commands->state = DOE_MTL_FAILED;
        if (commands->failure.status == DOE_MTL_OK) commands->failure = native_error;
        commands->failure.status = DOE_MTL_EXECUTION_FAILED;
        if (commands->failure.operation == NULL) commands->failure.operation = "command completion";
        retire_uses(commands, true, false);
        if (error != NULL) *error = commands->failure;
        return DOE_MTL_EXECUTION_FAILED;
    }
    if (!wait && (status == 2 || status == 3)) {
        commands->completion_unknown = false;
        return doe_mtl_fail(DOE_MTL_PENDING, "command completion", error);
    }
    commands->completion_unknown = true;
    return doe_mtl_fail(DOE_MTL_COMPLETION_UNKNOWN, "command completion", error);
}

static doe_mtl_commands *earlier_resource_use(const doe_mtl_commands *commands) {
    for (const doe_mtl_buffer_use *use = commands->buffers; use; use = use->next)
        if (use->older) return use->older->commands;
    for (const doe_mtl_texture_use *use = commands->textures; use; use = use->next)
        if (use->older) return use->older->commands;
    return NULL;
}

static doe_mtl_status observe(doe_mtl_commands *commands, bool wait, doe_mtl_error *error) {
    if (commands && commands->state == DOE_MTL_SUBMITTED) {
        for (;;) {
            doe_mtl_commands *earlier = earlier_resource_use(commands);
            if (!earlier) break;
            /* Every edge was admitted only from an already committed command
             * to a new recording. Walk backwards to its first outstanding use,
             * then retire through the ordinary observer. No recursion/queue or
             * extra resource ownership: traversal is bounded by live leases. */
            doe_mtl_commands *next;
            while ((next = earlier_resource_use(earlier)) != NULL) earlier = next;
            doe_mtl_status status = observe_terminal(earlier, wait, error);
            if (status != DOE_MTL_OK && status != DOE_MTL_EXECUTION_FAILED) {
                if (status == DOE_MTL_COMPLETION_UNKNOWN) commands->completion_unknown = true;
                return status;
            }
        }
    }
    return observe_terminal(commands, wait, error);
}

doe_mtl_status doe_mtl_commands_poll(doe_mtl_commands *commands, doe_mtl_error *error) {
    return observe(commands, false, error);
}

doe_mtl_status doe_mtl_commands_wait(doe_mtl_commands *commands, doe_mtl_error *error) {
    return observe(commands, true, error);
}

doe_mtl_status doe_mtl_commands_release(doe_mtl_commands *commands) {
    doe_mtl_context *context;
    if (commands == NULL) return DOE_MTL_OK;
    if (commands->state == DOE_MTL_SUBMITTED) return DOE_MTL_BUSY;
    context = commands->context;
    /* Discard the native recording before dropping its unretained resources.
     * Submitted commands reach this path only after a terminal observation. */
    if (commands->native != NULL)
        context->native.release(context->native.userdata, commands->native);
    for (uint32_t i = 0; i < commands->part_count; ++i)
        context->native.release(context->native.userdata, commands->parts[i]);
    retire_uses(commands, false, false);
    if (commands->shared_signal_event)
        context->native.release(context->native.userdata, commands->shared_signal_event);
    for (size_t i = 0; i < commands->shared_wait_count; ++i)
        context->native.release(context->native.userdata, commands->shared_wait_events[i].event);
    free(commands->shared_wait_events);
    free(commands);
    doe_mtl_context_release(context);
    return DOE_MTL_OK;
}
