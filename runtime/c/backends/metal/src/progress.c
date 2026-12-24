/* SPDX-License-Identifier: MIT */
#include "internal.h"
#include "progress.h"

doe_mtl_status doe_mtl_context_set_completion(doe_mtl_context *context,
    doe_mtl_completion_sink sink)
{
    if (!context || context->references != 1 || context->completion.notify ||
        !sink.acquire || !sink.notify) return DOE_MTL_INVALID_STATE;
    if (!context->native.completed_handler) return DOE_MTL_UNSUPPORTED;
    context->completion = sink;
    return DOE_MTL_OK;
}

bool doe_mtl_commands_in_flight(const doe_mtl_commands *commands)
{
    return commands && commands->state == DOE_MTL_SUBMITTED;
}

doe_mtl_commands *doe_mtl_commands_conflict(const doe_mtl_commands *commands)
{
    return commands ? commands->conflict : NULL;
}

uint64_t doe_mtl_commands_duration_ns(const doe_mtl_commands *commands)
{
    if (!commands || commands->state != DOE_MTL_COMPLETE) return 0;
    const doe_mtl_native *native = &commands->context->native;
    if (!native->duration_ns) return 0;
    uint64_t taken = native->duration_ns(native->userdata, commands->native);
    for (uint32_t i = 0; i < commands->part_count; ++i)
        taken += native->duration_ns(native->userdata, commands->parts[i]);
    return taken;
}

bool doe_mtl_context_orders_textures(const doe_mtl_context *context)
{
    return context && !context->unordered_textures;
}

doe_mtl_commands *doe_mtl_buffer_owner(const doe_mtl_buffer *buffer)
{
    return buffer ? buffer->owner : NULL;
}

bool doe_mtl_commands_matches(const doe_mtl_commands *commands, const doe_mtl_wait_lease *lease)
{
    return commands && lease && commands->context == lease->context && commands->native == lease->command;
}

doe_mtl_status doe_mtl_commands_hold(doe_mtl_commands *commands, doe_mtl_wait_lease *out)
{
    if (!out || !doe_mtl_commands_in_flight(commands)) return DOE_MTL_INVALID_STATE;
    doe_mtl_context *context = commands->context;
    if (!context->native.retain || !context->native.block) return DOE_MTL_UNSUPPORTED;
    doe_mtl_status status = doe_mtl_context_retain(context);
    if (status != DOE_MTL_OK) return status;
    void *native = context->native.retain(context->native.userdata, commands->native);
    if (!native) { doe_mtl_context_release(context); return DOE_MTL_NATIVE_FAILURE; }
    *out = (doe_mtl_wait_lease){context,native,context->timeline,commands->timeline_value};
    return DOE_MTL_OK;
}

doe_mtl_status doe_mtl_commands_block(const doe_mtl_wait_lease *lease, uint64_t timeout_ns)
{
    if (!lease || !lease->context || !lease->command) return DOE_MTL_INVALID_ARGUMENT;
    const doe_mtl_native *native = &lease->context->native;
    /* A timed wait needs something that ends it: the event or the handler. */
    if (timeout_ns && !lease->value && !lease->context->completion.notify) return DOE_MTL_UNSUPPORTED;
    return native->block(native->userdata,lease->command,lease->event,lease->value,timeout_ns);
}

void doe_mtl_commands_unhold(doe_mtl_wait_lease *lease)
{
    if (!lease || !lease->context || !lease->command) abort();
    doe_mtl_context *context = lease->context;
    context->native.release(context->native.userdata,lease->command);
    *lease = (doe_mtl_wait_lease){0};
    doe_mtl_context_release(context);
}
