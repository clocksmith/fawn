/* SPDX-License-Identifier: MIT */
#include "query_internal.h"

/* The first range of `count` free samples, or the capacity when there is none. */
static uint32_t find_samples(const doe_mtl_timestamp_page *page, uint32_t count) {
    uint32_t first = page->first_free, end = first;
    if (count > DOE_MTL_TIMESTAMP_CAPACITY - page->used) return DOE_MTL_TIMESTAMP_CAPACITY;
    for (; end < DOE_MTL_TIMESTAMP_CAPACITY && end - first < count; ++end)
        if (page->taken[end]) first = end + 1;
    return end - first == count ? first : DOE_MTL_TIMESTAMP_CAPACITY;
}

static doe_mtl_status take_samples(doe_mtl_timestamps *timestamps, doe_mtl_error *error) {
    doe_mtl_context *context = timestamps->context;
    doe_mtl_timestamp_page *page = context->timestamp_pages;
    uint32_t first = DOE_MTL_TIMESTAMP_CAPACITY;
    for (; page != NULL; page = page->next) {
        first = find_samples(page, timestamps->count);
        if (first != DOE_MTL_TIMESTAMP_CAPACITY) break;
    }
    if (page == NULL) {
        doe_mtl_status status;
        page = calloc(1, sizeof(*page));
        if (page == NULL) return doe_mtl_fail(DOE_MTL_OUT_OF_MEMORY, "timestamp page allocation", error);
        status = context->native.timestamps(context->native.userdata, context->device,
            DOE_MTL_TIMESTAMP_CAPACITY, &page->native, error);
        if (status != DOE_MTL_OK) {
            free(page);
            return status;
        }
        page->next = context->timestamp_pages;
        context->timestamp_pages = page;
        first = 0;
    }
    memset(page->taken + first, true, timestamps->count * sizeof(bool));
    page->used += timestamps->count;
    while (page->first_free < DOE_MTL_TIMESTAMP_CAPACITY && page->taken[page->first_free]) page->first_free++;
    timestamps->page = page;
    timestamps->first = first;
    return DOE_MTL_OK;
}

static void return_samples(doe_mtl_timestamps *timestamps) {
    doe_mtl_context *context = timestamps->context;
    doe_mtl_timestamp_page *page = timestamps->page, **link = &context->timestamp_pages;
    if (page == NULL) return;
    memset(page->taken + timestamps->first, false, timestamps->count * sizeof(bool));
    if (timestamps->first < page->first_free) page->first_free = timestamps->first;
    page->used -= timestamps->count;
    if (page->used != 0) return;
    while (*link != page) link = &(*link)->next;
    *link = page->next;
    context->native.release(context->native.userdata, page->native);
    free(page);
}

doe_mtl_native_timestamps doe_mtl_timestamp_samples(const doe_mtl_pass_timestamps *timestamps) {
    const doe_mtl_timestamps *set = timestamps->set;
    return (doe_mtl_native_timestamps){set->page->native,
        timestamps->begin == UINT32_MAX ? UINT32_MAX : set->first + timestamps->begin,
        timestamps->end == UINT32_MAX ? UINT32_MAX : set->first + timestamps->end};
}

doe_mtl_status doe_mtl_timestamps_create(doe_mtl_context *context, uint32_t count,
    doe_mtl_timestamps **out, doe_mtl_error *error) {
    doe_mtl_timestamps *timestamps;
    doe_mtl_status status;
    if (context == NULL || out == NULL || count == 0)
        return doe_mtl_fail(DOE_MTL_INVALID_ARGUMENT, "timestamp create", error);
    if (count > DOE_MTL_TIMESTAMP_CAPACITY)
        return doe_mtl_fail(DOE_MTL_RANGE, "timestamp capacity", error);
    if ((!context->caps.timestamp_stage && !context->caps.timestamp_blit) ||
        context->native.timestamps == NULL)
        return doe_mtl_fail(DOE_MTL_UNSUPPORTED, "timestamp counters", error);
    timestamps = calloc(1, sizeof(*timestamps));
    if (timestamps == NULL)
        return doe_mtl_fail(DOE_MTL_OUT_OF_MEMORY, "timestamp allocation", error);
    timestamps->available = calloc(count, sizeof(bool));
    if (timestamps->available == NULL) {
        free(timestamps);
        return doe_mtl_fail(DOE_MTL_OUT_OF_MEMORY, "timestamp availability allocation", error);
    }
    status = doe_mtl_context_retain(context);
    if (status != DOE_MTL_OK) {
        free(timestamps->available);
        free(timestamps);
        return doe_mtl_fail(status, "timestamp context lease", error);
    }
    timestamps->context = context;
    timestamps->count = count;
    timestamps->references = 1;
    status = take_samples(timestamps, error);
    if (status != DOE_MTL_OK) {
        doe_mtl_timestamps_release(timestamps);
        return status;
    }
    *out = timestamps;
    return doe_mtl_fail(DOE_MTL_OK, "timestamp create", error);
}

doe_mtl_status doe_mtl_timestamps_retain(doe_mtl_timestamps *timestamps) {
    if (timestamps == NULL) return DOE_MTL_INVALID_ARGUMENT;
    if (timestamps->references == UINT32_MAX) return DOE_MTL_RANGE;
    timestamps->references++;
    return DOE_MTL_OK;
}

void doe_mtl_timestamps_release(doe_mtl_timestamps *timestamps) {
    doe_mtl_context *context;
    if (timestamps == NULL || --timestamps->references != 0) return;
    context = timestamps->context;
    return_samples(timestamps);
    free(timestamps->available);
    free(timestamps);
    doe_mtl_context_release(context);
}

doe_mtl_status doe_mtl_pass_timestamps_preflight(doe_mtl_commands *commands,
    const doe_mtl_pass_timestamps *timestamps, bool strict) {
    if (!timestamps || !timestamps->set || timestamps->begin == timestamps->end)
        return DOE_MTL_INVALID_ARGUMENT;
    const uint32_t indices[2] = {timestamps->begin, timestamps->end};
    for (size_t i = 0; i < 2; ++i) {
        if (indices[i] == UINT32_MAX) continue;
        doe_mtl_status status = doe_mtl_timestamps_preflight(commands, timestamps->set, indices[i], strict);
        if (status == DOE_MTL_UNINITIALIZED && !strict) status = DOE_MTL_OK;
        if (status != DOE_MTL_OK) return status;
    }
    return DOE_MTL_OK;
}

doe_mtl_status doe_mtl_commands_prepare_pass_timestamps(doe_mtl_commands *commands,
    const doe_mtl_pass_timestamps *timestamps, bool *attach, doe_mtl_error *error) {
    if (!attach) return doe_mtl_fail(DOE_MTL_INVALID_ARGUMENT, "pass timestamp output", error);
    doe_mtl_status status = doe_mtl_recording(commands, error);
    if (status != DOE_MTL_OK) return status;
    status = doe_mtl_pass_timestamps_preflight(commands, timestamps, false);
    if (status != DOE_MTL_OK) return doe_mtl_poison(commands, status, "pass timestamps", error);
    if (!commands->context->caps.timestamp_stage) {
        *attach = false;
        return doe_mtl_fail(DOE_MTL_OK, "ordered pass timestamp fallback", error);
    }
    doe_mtl_timestamp_use *use = timestamps->set->use;
    if (use && (use->ordered || (timestamps->begin != UINT32_MAX && use->written[timestamps->begin]) ||
        (timestamps->end != UINT32_MAX && use->written[timestamps->end]))) {
        *attach = false;
        return doe_mtl_fail(DOE_MTL_OK, "ordered pass timestamp fallback", error);
    }
    status = doe_mtl_use_timestamps(commands, timestamps->set, &use);
    if (status != DOE_MTL_OK) return doe_mtl_poison(commands, status, "pass timestamp lease", error);
    *attach = true;
    return doe_mtl_fail(DOE_MTL_OK, "pass timestamp attachment", error);
}

void doe_mtl_pass_timestamps_publish(doe_mtl_timestamp_use *use,
    const doe_mtl_pass_timestamps *timestamps) {
    if (timestamps->begin != UINT32_MAX) {
        use->available[timestamps->begin] = true;
        use->written[timestamps->begin] = true;
    }
    if (timestamps->end != UINT32_MAX) {
        use->available[timestamps->end] = true;
        use->written[timestamps->end] = true;
    }
}

doe_mtl_status doe_mtl_timestamps_preflight(doe_mtl_commands *commands,
    const doe_mtl_timestamps *timestamps, uint32_t index, bool write) {
    if (timestamps == NULL) return DOE_MTL_INVALID_ARGUMENT;
    if (timestamps->context != commands->context) return DOE_MTL_DEVICE_MISMATCH;
    if (timestamps->owner != NULL && timestamps->owner != commands) {
        commands->conflict = timestamps->owner;
        return DOE_MTL_BUSY;
    }
    if (timestamps->poisoned) return DOE_MTL_EXECUTION_FAILED;
    if (index >= timestamps->count) return DOE_MTL_RANGE;
    const doe_mtl_timestamp_use *use = timestamps->use;
    if (use != NULL && write) return use->written[index] ? DOE_MTL_INVALID_STATE : DOE_MTL_OK;
    if (use != NULL) return use->available[index] ? DOE_MTL_OK : DOE_MTL_UNINITIALIZED;
    return write || timestamps->available[index] ? DOE_MTL_OK : DOE_MTL_UNINITIALIZED;
}

doe_mtl_status doe_mtl_use_timestamps(doe_mtl_commands *commands,
    doe_mtl_timestamps *timestamps, doe_mtl_timestamp_use **out) {
    doe_mtl_timestamp_use *use = timestamps->use;
    doe_mtl_status status;
    if (use != NULL) {
        *out = use;
        return DOE_MTL_OK;
    }
    use = calloc(1, sizeof(*use));
    if (use == NULL) return DOE_MTL_OUT_OF_MEMORY;
    use->available = calloc(timestamps->count, sizeof(bool));
    use->written = calloc(timestamps->count, sizeof(bool));
    status = use->available == NULL || use->written == NULL ?
        DOE_MTL_OUT_OF_MEMORY : doe_mtl_timestamps_retain(timestamps);
    if (status != DOE_MTL_OK) {
        free(use->available);
        free(use->written);
        free(use);
        return status;
    }
    memcpy(use->available, timestamps->available, timestamps->count * sizeof(bool));
    use->timestamps = timestamps;
    use->next = commands->timestamps;
    commands->timestamps = use;
    timestamps->owner = commands;
    timestamps->use = use;
    *out = use;
    return DOE_MTL_OK;
}

void doe_mtl_timestamps_retire(doe_mtl_commands *commands, bool completed, bool success) {
    while (commands->timestamps != NULL) {
        doe_mtl_timestamp_use *use = commands->timestamps;
        doe_mtl_timestamps *timestamps = use->timestamps;
        commands->timestamps = use->next;
        if (completed) {
            if (success) memcpy(timestamps->available, use->available, timestamps->count * sizeof(bool));
            else timestamps->poisoned = true;
        }
        timestamps->owner = NULL;
        timestamps->use = NULL;
        doe_mtl_timestamps_release(timestamps);
        free(use->available);
        free(use->written);
        free(use);
    }
    if (commands->timestamp_event != NULL)
        commands->context->native.release(commands->context->native.userdata, commands->timestamp_event);
    commands->timestamp_event = NULL;
    commands->timestamp_scratch = NULL;
}

doe_mtl_status doe_mtl_commands_timestamp(doe_mtl_commands *commands,
    doe_mtl_timestamps *timestamps, uint32_t index, doe_mtl_error *error) {
    doe_mtl_status status = doe_mtl_recording(commands, error);
    doe_mtl_timestamp_use *use;
    doe_mtl_native *native;
    doe_mtl_error detail = {0};
    if (status != DOE_MTL_OK) return status;
    native = &commands->context->native;
    if (!commands->context->caps.timestamp_blit || native->timestamp == NULL)
        return doe_mtl_poison(commands, DOE_MTL_UNSUPPORTED, "blit timestamp", error);
    status = doe_mtl_timestamps_preflight(commands, timestamps, index, true);
    if (status == DOE_MTL_OK) status = doe_mtl_use_timestamps(commands, timestamps, &use);
    if (status != DOE_MTL_OK) return doe_mtl_poison(commands, status, "timestamp sample", error);
    status = native->timestamp(native->userdata, commands->native, timestamps->page->native,
        timestamps->first + index, &detail);
    if (status == DOE_MTL_OK) {
        use->available[index] = true;
        use->written[index] = true;
    }
    return doe_mtl_native_record_result(commands, status, &detail, error);
}

doe_mtl_status doe_mtl_commands_resolve_timestamps(doe_mtl_commands *commands,
    doe_mtl_timestamps *timestamps, uint32_t first, uint32_t count,
    doe_mtl_buffer *destination, uint64_t offset, doe_mtl_error *error) {
    doe_mtl_status status = doe_mtl_recording(commands, error);
    doe_mtl_timestamp_use *query_use;
    doe_mtl_buffer_use *buffer_use;
    doe_mtl_native *native;
    doe_mtl_error detail = {0};
    uint32_t i;
    uint64_t size = (uint64_t)count * sizeof(uint64_t);
    if (status != DOE_MTL_OK) return status;
    native = &commands->context->native;
    if (native->resolve_timestamps == NULL)
        return doe_mtl_poison(commands, DOE_MTL_UNSUPPORTED, "timestamp resolve", error);
    if (timestamps == NULL || count == 0 || first > timestamps->count || count > timestamps->count - first)
        return doe_mtl_poison(commands, DOE_MTL_RANGE, "timestamp resolve range", error);
    for (i = 0; i < count; ++i) {
        status = doe_mtl_timestamps_preflight(commands, timestamps, first + i, false);
        if (status != DOE_MTL_OK) return doe_mtl_poison(commands, status, "timestamp availability", error);
    }
    status = doe_mtl_buffer_preflight(commands, destination, false);
    if (status != DOE_MTL_OK) return doe_mtl_poison(commands, status, "timestamp destination", error);
    if (offset % 8 != 0)
        return doe_mtl_poison(commands, DOE_MTL_ALIGNMENT, "timestamp destination alignment", error);
    if (!doe_mtl_range(destination->size, offset, size))
        return doe_mtl_poison(commands, DOE_MTL_RANGE, "timestamp destination range", error);
    status = doe_mtl_use_timestamps(commands, timestamps, &query_use);
    if (status == DOE_MTL_OK) status = doe_mtl_use_buffer(commands, destination, &buffer_use);
    if (status != DOE_MTL_OK) return doe_mtl_poison(commands, status, "timestamp resolve lease", error);
    if (commands->timestamp_value == UINT64_MAX)
        return doe_mtl_poison(commands, DOE_MTL_RANGE, "timestamp resolve sequence", error);
    status = native->resolve_timestamps(native->userdata, commands->native, timestamps->page->native,
        timestamps->first + first, count, destination->native, (size_t)offset, &commands->timestamp_event,
        ++commands->timestamp_value, &detail);
    query_use->ordered = true;
    if (status == DOE_MTL_OK && offset == 0 && size == destination->size)
        buffer_use->initialized = true;
    return doe_mtl_native_record_result(commands, status, &detail, error);
}

doe_mtl_status doe_mtl_timestamps_available(doe_mtl_commands *commands,
    doe_mtl_timestamps *timestamps, uint32_t index, bool *out) {
    if (out == NULL) return DOE_MTL_INVALID_ARGUMENT;
    doe_mtl_status status = doe_mtl_recording(commands, NULL);
    if (status != DOE_MTL_OK) return status;
    status = doe_mtl_timestamps_preflight(commands, timestamps, index, false);
    if (status != DOE_MTL_OK && status != DOE_MTL_UNINITIALIZED) return status;
    *out = status == DOE_MTL_OK;
    return DOE_MTL_OK;
}

/* The end is UINT32_MAX, or a second sample of the same stage encoder. An
 * ordered boundary waits for all earlier work of the recording. */
static doe_mtl_status boundary(doe_mtl_commands *commands,
    doe_mtl_timestamps *timestamps, uint32_t index, uint32_t end, bool ordered, doe_mtl_error *error) {
    doe_mtl_status status = doe_mtl_recording(commands, error);
    if (status != DOE_MTL_OK) return status;
    doe_mtl_native *native = &commands->context->native;
    bool stage = commands->context->caps.timestamp_stage;
    if ((!stage && !commands->context->caps.timestamp_blit) || native->timestamp_boundary == NULL)
        return doe_mtl_poison(commands, DOE_MTL_UNSUPPORTED, "stage timestamp", error);
    doe_mtl_timestamp_use *query_use = NULL;
    /* Ordering all preceding GPU work first lets a boundary rewrite an index
     * after an earlier resolve: that resolve's snapshot is preserved. */
    status = doe_mtl_timestamps_preflight(commands, timestamps, index, false);
    if (status == DOE_MTL_UNINITIALIZED) status = DOE_MTL_OK;
    if (status == DOE_MTL_OK && end != UINT32_MAX)
        status = doe_mtl_timestamps_preflight(commands, timestamps, end, false);
    if (status == DOE_MTL_UNINITIALIZED) status = DOE_MTL_OK;
    if (status == DOE_MTL_OK) status = doe_mtl_use_timestamps(commands, timestamps, &query_use);
    if (status != DOE_MTL_OK) return doe_mtl_poison(commands, status, "timestamp sample", error);
    if (commands->timestamp_value == UINT64_MAX)
        return doe_mtl_poison(commands, DOE_MTL_RANGE, "timestamp ordering sequence", error);
    doe_mtl_error detail = {0};
    if (stage && commands->timestamp_scratch == NULL) {
        doe_mtl_buffer *scratch = NULL;
        doe_mtl_buffer_use *buffer_use = NULL;
        status = doe_mtl_buffer_create(commands->context, 4, DOE_MTL_PRIVATE, &scratch, &detail);
        if (status == DOE_MTL_OK) status = doe_mtl_use_buffer(commands, scratch, &buffer_use);
        if (status == DOE_MTL_OK) {
            buffer_use->initialized = true;
            commands->timestamp_scratch = scratch;
        }
        doe_mtl_buffer_release(scratch);
    }
    if (status == DOE_MTL_OK) status = native->timestamp_boundary(native->userdata, commands->native,
        timestamps->page->native, timestamps->first + index,
        end == UINT32_MAX ? UINT32_MAX : timestamps->first + end, stage,
        stage ? commands->timestamp_scratch->native : NULL, ordered ? &commands->timestamp_event : NULL,
        ordered ? ++commands->timestamp_value : 0, &detail);
    if (ordered) query_use->ordered = true;
    if (status == DOE_MTL_OK) {
        const doe_mtl_pass_timestamps taken = {timestamps, index, end};
        doe_mtl_pass_timestamps_publish(query_use, &taken);
    }
    return doe_mtl_native_record_result(commands, status, &detail, error);
}

doe_mtl_status doe_mtl_commands_ordered_timestamp(doe_mtl_commands *commands,
    doe_mtl_timestamps *timestamps, uint32_t index, doe_mtl_error *error) {
    return boundary(commands, timestamps, index, UINT32_MAX, true, error);
}

doe_mtl_status doe_mtl_commands_empty_pass_timestamps(doe_mtl_commands *commands,
    const doe_mtl_pass_timestamps *timestamps, doe_mtl_error *error) {
    bool fresh = false; /* Nothing in this recording has used these samples. */
    doe_mtl_status status = doe_mtl_commands_prepare_pass_timestamps(commands, timestamps, &fresh, error);
    if (status != DOE_MTL_OK) return status;
    const uint32_t begin = timestamps->begin, end = timestamps->end;
    if (begin != UINT32_MAX && end != UINT32_MAX && commands->context->caps.timestamp_stage)
        return boundary(commands, timestamps->set, begin, end, !fresh, error);
    if (begin != UINT32_MAX) status = boundary(commands, timestamps->set, begin, UINT32_MAX, !fresh, error);
    if (status == DOE_MTL_OK && end != UINT32_MAX)
        status = boundary(commands, timestamps->set, end, UINT32_MAX, !fresh, error);
    return status;
}
