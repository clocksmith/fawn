/* SPDX-License-Identifier: MIT */
#include "internal.h"
#include <string.h>

/* submission_state is the sole command/program admission owner. Ordinary queue
 * use is 0 fresh, 1 submitted, 2 settled. Preparation alone may return to fresh;
 * published programs stay consumed even after their program lease is released.
 * Invalidation consumes only fresh commands, without acquiring a lease. */
enum {
    COMMANDS_PROGRAM = 3, COMMANDS_REPLAYING = 4, COMMANDS_RESERVED = 5,
    COMMANDS_PROGRAM_RELEASED = 6, COMMANDS_REPLAYING_RELEASED = 7,
    COMMANDS_INVALID = 8
};

doe_resource_status resource_encoder_fail(doe_resource_encoder *encoder, doe_resource_status status)
{
    if (encoder && encoder->status == DOE_RESOURCE_OK) encoder->status = status;
    return encoder ? encoder->status : DOE_RESOURCE_INVALID_ARGUMENT;
}

bool resource_status_is_rejection(doe_resource_status status)
{
    return status > DOE_RESOURCE_OK && status <= DOE_RESOURCE_EXECUTION_FAILED && status != DOE_RESOURCE_PENDING;
}

doe_resource_status doe_resource_encoder_invalidate(doe_resource_encoder *encoder,
    doe_resource_status rejection)
{
    if (!resource_status_is_rejection(rejection)) return DOE_RESOURCE_INVALID_ARGUMENT;
    if (encoder && encoder->finished) return DOE_RESOURCE_STATE;
    return resource_encoder_fail(encoder, rejection);
}

bool doe_resource_encoder_ended(const doe_resource_encoder *encoder)
{
    return encoder && encoder->finished;
}

doe_resource_status resource_encoder_open(doe_resource_encoder *encoder)
{
    if (!encoder) return DOE_RESOURCE_INVALID_ARGUMENT;
    /* Finished state is a new admission failure, not a replacement for the
     * sticky recording error returned by the first Finish. */
    if (encoder->finished) return DOE_RESOURCE_STATE;
    if (encoder->status != DOE_RESOURCE_OK) return encoder->status;
    if (encoder->active_pass) return resource_encoder_fail(encoder, DOE_RESOURCE_STATE);
    if (!resource_alive(&encoder->base)) return resource_encoder_fail(encoder, DOE_RESOURCE_UNAVAILABLE);
    return DOE_RESOURCE_OK;
}

doe_resource_status resource_pass_active(doe_resource_encoder *encoder, const resource_base *pass, bool ended)
{
    /* A command on an ended pass is reported at the call; the parent stays valid. */
    if (ended) return DOE_RESOURCE_STATE;
    if (encoder->status != DOE_RESOURCE_OK) return encoder->status;
    if (encoder->active_pass != pass) return resource_encoder_fail(encoder, DOE_RESOURCE_STATE);
    if (!resource_alive(pass)) return resource_encoder_fail(encoder, DOE_RESOURCE_UNAVAILABLE);
    return DOE_RESOURCE_OK;
}

doe_resource_status resource_encoder_reserve(doe_resource_encoder *encoder)
{
    if (encoder->count < encoder->capacity) return DOE_RESOURCE_OK;
    size_t capacity = encoder->capacity ? encoder->capacity : 8;
    if (encoder->capacity) {
        if (capacity > SIZE_MAX / 2) return resource_encoder_fail(encoder, DOE_RESOURCE_OVERFLOW);
        capacity *= 2;
    }
    if (capacity > SIZE_MAX / sizeof(*encoder->commands)) return resource_encoder_fail(encoder, DOE_RESOURCE_OVERFLOW);
    doe_resource_command *commands = resource_allocate(&encoder->base.config,
        capacity * sizeof(*commands), _Alignof(doe_resource_command));
    if (!commands) return resource_encoder_fail(encoder, DOE_RESOURCE_OUT_OF_MEMORY);
    if (encoder->count) memcpy(commands, encoder->commands, encoder->count * sizeof(*commands));
    resource_free(&encoder->base.config, encoder->commands,
        encoder->capacity * sizeof(*commands), _Alignof(doe_resource_command));
    encoder->commands = commands;
    encoder->capacity = capacity;
    return DOE_RESOURCE_OK;
}

doe_resource_status doe_resource_encoder_create(const doe_resource_config *config,
    doe_resource_encoder **out)
{
    if (!out || !resource_config_valid(config)) return DOE_RESOURCE_INVALID_ARGUMENT;
    if (!config->device.alive(config->device.identity)) return DOE_RESOURCE_UNAVAILABLE;
    doe_resource_encoder *encoder = resource_allocate(config, sizeof(*encoder), _Alignof(doe_resource_encoder));
    if (!encoder) return DOE_RESOURCE_OUT_OF_MEMORY;
    memset(encoder, 0, sizeof(*encoder));
    resource_init(&encoder->base, config, (doe_resource_native){0});
    *out = encoder;
    return DOE_RESOURCE_OK;
}

void resource_command_release(doe_resource_command *command)
{
    switch (command->kind) {
    case DOE_COMMAND_END_OCCLUSION:
    case DOE_COMMAND_BEGIN_OCCLUSION:
    case DOE_COMMAND_WRITE_TIMESTAMP:
        doe_resource_query_set_release(command->value.timestamp.set);
        break;
    case DOE_COMMAND_RESOLVE_QUERY:
        doe_resource_query_set_release(command->value.resolve.set);
        doe_resource_buffer_release(command->value.resolve.destination);
        break;
    case DOE_COMMAND_RENDER:
        resource_render_record_release(command->value.render);
        break;
    case DOE_COMMAND_COPY_TEXTURE:
        doe_resource_texture_release(command->value.blit.source.texture);
        doe_resource_texture_release(command->value.blit.destination.texture);
        break;
    case DOE_COMMAND_COPY_BUFFER:
        doe_resource_buffer_release(command->value.copy.source);
        doe_resource_buffer_release(command->value.copy.destination);
        break;
    case DOE_COMMAND_CLEAR_BUFFER:
        doe_resource_buffer_release(command->value.clear.buffer);
        break;
    case DOE_COMMAND_BUFFER_TEXTURE:
        doe_resource_buffer_release(command->value.texture.buffer);
        doe_resource_texture_release(command->value.texture.texture);
        break;
    case DOE_COMMAND_DISPATCH_INDIRECT:
    case DOE_COMMAND_DISPATCH:
        doe_resource_buffer_release(command->value.dispatch.indirect);
        resource_free(&command->value.dispatch.pipeline->base.config,
            (void *)command->value.dispatch.dynamic_offsets,
            sizeof(doe_resource_dispatch_offsets), _Alignof(doe_resource_dispatch_offsets));
        for (size_t i = 0; i < command->value.dispatch.group_count; i++)
            doe_resource_bind_group_release(command->value.dispatch.groups[i]);
        doe_resource_pipeline_release(command->value.dispatch.pipeline);
        break;
    }
}

void doe_resource_encoder_retain(doe_resource_encoder *encoder)
{
    if (encoder) resource_retain(&encoder->base);
}

static void release_group_references(const doe_resource_config *config, resource_group_references *groups)
{
    for (size_t i = 0; i < groups->count; i++) doe_resource_bind_group_release(groups->items[i]);
    resource_free(config, groups->items, groups->capacity * sizeof(*groups->items), _Alignof(doe_resource_bind_group *));
    *groups = (resource_group_references){0};
}

doe_resource_status resource_encoder_reference_group(doe_resource_encoder *encoder, doe_resource_bind_group *group)
{
    resource_group_references *groups = &encoder->groups;
    for (size_t i = 0; i < groups->count; i++)
        if (groups->items[i] == group) return DOE_RESOURCE_OK;
    if (groups->count == groups->capacity) {
        size_t capacity = groups->capacity ? groups->capacity * 2 : 4;
        if (capacity > SIZE_MAX / sizeof(*groups->items)) return resource_encoder_fail(encoder, DOE_RESOURCE_OVERFLOW);
        doe_resource_bind_group **items = resource_allocate(&encoder->base.config,
            capacity * sizeof(*items), _Alignof(doe_resource_bind_group *));
        if (!items) return resource_encoder_fail(encoder, DOE_RESOURCE_OUT_OF_MEMORY);
        if (groups->count) memcpy(items, groups->items, groups->count * sizeof(*items));
        resource_free(&encoder->base.config, groups->items, groups->capacity * sizeof(*items),
            _Alignof(doe_resource_bind_group *));
        groups->items = items;
        groups->capacity = capacity;
    }
    doe_resource_bind_group_retain(group);
    groups->items[groups->count++] = group;
    return DOE_RESOURCE_OK;
}

void doe_resource_encoder_release(doe_resource_encoder *encoder)
{
    if (!encoder || !resource_last_reference(&encoder->base)) return;
    release_group_references(&encoder->base.config, &encoder->groups);
    for (size_t i = 0; i < encoder->count; i++) resource_command_release(&encoder->commands[i]);
    resource_free(&encoder->base.config, encoder->commands,
        encoder->capacity * sizeof(*encoder->commands), _Alignof(doe_resource_command));
    resource_render_chunks_release(&encoder->base.config, encoder->render_chunks);
    resource_render_packets_release(&encoder->base.config, encoder->render_packets);
    resource_finalize(&encoder->base, sizeof(*encoder), _Alignof(doe_resource_encoder));
}

doe_resource_status doe_resource_encoder_write_buffer_validate(doe_resource_encoder *encoder,
    const doe_resource_buffer *buffer, uint64_t offset, uint64_t size)
{
    doe_resource_status status = resource_encoder_open(encoder);
    if (status != DOE_RESOURCE_OK) return status;
    status = resource_buffer_write_validate(buffer, encoder->base.config.device.identity,
        offset, size, true);
    return status == DOE_RESOURCE_OK ? status : resource_encoder_fail(encoder, status);
}

doe_resource_status doe_resource_encoder_copy_buffer(doe_resource_encoder *encoder,
    const doe_resource_buffer_copy *copy, doe_resource_alias_policy alias)
{
    doe_resource_status status = resource_encoder_open(encoder);
    if (status != DOE_RESOURCE_OK) return status;
    uint64_t size;
    status = doe_resource_buffer_copy_validate(encoder->base.config.device.identity, copy, alias, &size);
    if (status != DOE_RESOURCE_OK) return resource_encoder_fail(encoder, status);
    status = resource_encoder_reserve(encoder);
    if (status != DOE_RESOURCE_OK) return status;
    doe_resource_command command = {.kind = DOE_COMMAND_COPY_BUFFER};
    command.value.copy = *copy;
    command.value.copy.size = size;
    doe_resource_buffer_retain(copy->source);
    doe_resource_buffer_retain(copy->destination);
    encoder->commands[encoder->count++] = command;
    return DOE_RESOURCE_OK;
}

doe_resource_status doe_resource_encoder_clear_buffer(doe_resource_encoder *encoder,
    doe_resource_buffer *buffer, uint64_t offset, uint64_t size)
{
    doe_resource_status status = resource_encoder_open(encoder);
    if (status != DOE_RESOURCE_OK) return status;
    if (!resource_buffer_available(buffer)) return resource_encoder_fail(encoder, DOE_RESOURCE_UNAVAILABLE);
    if (buffer->base.config.device.identity != encoder->base.config.device.identity)
        return resource_encoder_fail(encoder, DOE_RESOURCE_DEVICE_MISMATCH);
    if (!resource_buffer_can_copy_dst(buffer)) return resource_encoder_fail(encoder, DOE_RESOURCE_USAGE);
    uint64_t resolved;
    status = resource_range(buffer->desc.size, offset, size, &resolved);
    if (status != DOE_RESOURCE_OK) return resource_encoder_fail(encoder, status);
    if (offset % 4 || resolved % 4) return resource_encoder_fail(encoder, DOE_RESOURCE_ALIGNMENT);
    status = resource_encoder_reserve(encoder);
    if (status != DOE_RESOURCE_OK) return status;
    if (buffer->sealed) {
        status = resource_sealed_write(buffer, "encoder_write");
        if (status != DOE_RESOURCE_OK) return resource_encoder_fail(encoder, status);
    }
    doe_resource_command command = {.kind = DOE_COMMAND_CLEAR_BUFFER};
    command.value.clear.buffer = buffer;
    command.value.clear.offset = offset;
    command.value.clear.size = resolved;
    doe_resource_buffer_retain(buffer);
    encoder->commands[encoder->count++] = command;
    return DOE_RESOURCE_OK;
}

doe_resource_status doe_resource_encoder_copy_texture(doe_resource_encoder *encoder,
    doe_resource_buffer *buffer, doe_resource_texture *texture,
    const doe_resource_texture_copy *copy, doe_resource_copy_direction direction,
    doe_resource_copy_alignment alignment)
{
    doe_resource_status status = resource_encoder_open(encoder);
    if (status != DOE_RESOURCE_OK) return status;
    if (!resource_buffer_available(buffer) || !resource_texture_live(texture))
        return resource_encoder_fail(encoder, DOE_RESOURCE_UNAVAILABLE);
    if (buffer->base.config.device.identity != encoder->base.config.device.identity)
        return resource_encoder_fail(encoder, DOE_RESOURCE_DEVICE_MISMATCH);
    uint64_t buffer_usage = direction == DOE_RESOURCE_BUFFER_TO_TEXTURE ? WGPUBufferUsage_CopySrc : WGPUBufferUsage_CopyDst;
    uint64_t texture_usage = direction == DOE_RESOURCE_BUFFER_TO_TEXTURE ? WGPUTextureUsage_CopyDst : WGPUTextureUsage_CopySrc;
    status = resource_texture_use_validate(encoder->base.config.device.identity, texture, texture_usage, false);
    if (status != DOE_RESOURCE_OK) return resource_encoder_fail(encoder, status);
    if (!(direction == DOE_RESOURCE_TEXTURE_TO_BUFFER ? resource_buffer_can_copy_dst(buffer) :
            (buffer->desc.usage & buffer_usage) != 0))
        return resource_encoder_fail(encoder, DOE_RESOURCE_USAGE);
    doe_resource_copy_region region;
    status = doe_resource_texture_copy_validate(buffer->desc.size, &texture->desc, copy, direction, alignment, &region);
    if (status != DOE_RESOURCE_OK) return resource_encoder_fail(encoder, status);
    /* Resource use is independent of the copied extent. Preserve submission
     * validation and leases even when the backend has no texels to transfer. */
    status = resource_encoder_reserve(encoder);
    if (status != DOE_RESOURCE_OK) return status;
    if (direction == DOE_RESOURCE_TEXTURE_TO_BUFFER && buffer->sealed) {
        status = resource_sealed_write(buffer, "texture_to_buffer");
        if (status != DOE_RESOURCE_OK) return resource_encoder_fail(encoder, status);
    }
    doe_resource_command command = {.kind = DOE_COMMAND_BUFFER_TEXTURE};
    command.value.texture.buffer = buffer;
    command.value.texture.texture = texture;
    command.value.texture.copy = *copy;
    command.value.texture.region = region;
    command.value.texture.direction = direction;
    doe_resource_buffer_retain(buffer);
    doe_resource_texture_retain(texture);
    encoder->commands[encoder->count++] = command;
    return DOE_RESOURCE_OK;
}

doe_resource_status doe_resource_encoder_blit_texture(doe_resource_encoder *encoder,
    const doe_resource_texture_blit *copy, doe_resource_copy_alignment alignment)
{
    doe_resource_status status = resource_encoder_open(encoder);
    if (status != DOE_RESOURCE_OK) return status;
    doe_resource_texture_blit normalized;
    status = doe_resource_texture_blit_validate(encoder->base.config.device.identity, copy, alignment, &normalized);
    if (status != DOE_RESOURCE_OK) return resource_encoder_fail(encoder, status);
    /* Empty copies still use both textures at submission. Keep their normal
     * command leases; each backend skips the zero-extent GPU operation. */
    status = resource_encoder_reserve(encoder);
    if (status != DOE_RESOURCE_OK) return status;
    doe_resource_command command = {.kind = DOE_COMMAND_COPY_TEXTURE};
    command.value.blit = normalized;
    doe_resource_texture_retain(normalized.source.texture);
    doe_resource_texture_retain(normalized.destination.texture);
    encoder->commands[encoder->count++] = command;
    return DOE_RESOURCE_OK;
}

doe_resource_status doe_resource_encoder_dispatch(doe_resource_encoder *encoder,
    doe_resource_pipeline *pipeline, doe_resource_bind_group *const *groups,
    size_t group_count, uint32_t x, uint32_t y, uint32_t z)
{
    if (group_count > DOE_RESOURCE_MAX_GROUPS || (group_count && !groups))
        return resource_encoder_fail(encoder, DOE_RESOURCE_INVALID_ARGUMENT);
    doe_resource_dispatch_group bindings[DOE_RESOURCE_MAX_GROUPS];
    for (size_t i = 0; i < group_count; i++)
        bindings[i] = (doe_resource_dispatch_group){groups[i], NULL, 0};
    return doe_resource_encoder_dispatch_groups(encoder, pipeline, bindings, group_count, x, y, z);
}

doe_resource_status doe_resource_encoder_dispatch_groups(doe_resource_encoder *encoder,
    doe_resource_pipeline *pipeline, const doe_resource_dispatch_group *groups,
    size_t group_count, uint32_t x, uint32_t y, uint32_t z)
{
    doe_resource_status status = resource_encoder_open(encoder);
    if (status != DOE_RESOURCE_OK) return status;
    if (pipeline && pipeline->immediate_required_bytes)
        return resource_encoder_fail(encoder, DOE_RESOURCE_LAYOUT);
    return resource_record_dispatch(encoder, pipeline, groups, group_count, x, y, z);
}

static doe_resource_status record_dispatch(doe_resource_encoder *encoder,
    doe_resource_pipeline *pipeline, const doe_resource_dispatch_group *groups,
    size_t group_count, uint32_t x, uint32_t y, uint32_t z,
    doe_resource_buffer *indirect, uint64_t indirect_offset)
{
    if (!pipeline || (group_count && !groups)) return resource_encoder_fail(encoder, DOE_RESOURCE_INVALID_ARGUMENT);
    if (pipeline->base.config.device.identity != encoder->base.config.device.identity)
        return resource_encoder_fail(encoder, DOE_RESOURCE_DEVICE_MISMATCH);
    bool dynamic;
    doe_resource_status status = resource_shader_bindings_validate(pipeline->layout, groups,
        group_count, indirect, &dynamic, false);
    if (status == DOE_RESOURCE_OK)
        status = resource_binding_minimums_check(pipeline->minimums, pipeline->minimum_count, groups, group_count);
    if (status != DOE_RESOURCE_OK) return resource_encoder_fail(encoder, status);
    doe_resource_dispatch_offsets *offsets = NULL;
    if (dynamic) {
        offsets = resource_allocate(&pipeline->base.config, sizeof(*offsets), _Alignof(doe_resource_dispatch_offsets));
        if (!offsets) return resource_encoder_fail(encoder, DOE_RESOURCE_OUT_OF_MEMORY);
        memset(offsets, 0, sizeof(*offsets));
        for (size_t i = 0; i < group_count; i++) {
            if (!doe_resource_pipeline_layout_group_required(pipeline->layout, i)) continue;
            offsets->counts[i] = groups[i].dynamic_offset_count;
            if (offsets->counts[i]) memcpy(offsets->values[i], groups[i].dynamic_offsets,
                offsets->counts[i] * sizeof(uint32_t));
        }
    }
    status = resource_encoder_reserve(encoder);
    if (status == DOE_RESOURCE_OK) {
        status = resource_shader_bindings_validate(pipeline->layout, groups, group_count, indirect, &dynamic, true);
        if (status != DOE_RESOURCE_OK) status = resource_encoder_fail(encoder, status);
    }
    if (status != DOE_RESOURCE_OK) {
        resource_free(&pipeline->base.config, offsets, sizeof(*offsets), _Alignof(doe_resource_dispatch_offsets));
        return status;
    }
    doe_resource_command command = {.kind = indirect ? DOE_COMMAND_DISPATCH_INDIRECT : DOE_COMMAND_DISPATCH};
    command.value.dispatch.pipeline = pipeline;
    command.value.dispatch.group_count = group_count;
    command.value.dispatch.dynamic_offsets = offsets;
    command.value.dispatch.x = x;
    command.value.dispatch.y = y;
    command.value.dispatch.z = z;
    command.value.dispatch.indirect = indirect;
    command.value.dispatch.indirect_offset = indirect_offset;
    doe_resource_buffer_retain(indirect);
    for (size_t i = 0; i < group_count; i++) {
        command.value.dispatch.groups[i] = doe_resource_pipeline_layout_group_required(pipeline->layout, i) ? groups[i].group : NULL;
        doe_resource_bind_group_retain(command.value.dispatch.groups[i]);
    }
    doe_resource_pipeline_retain(pipeline);
    encoder->commands[encoder->count++] = command;
    return DOE_RESOURCE_OK;
}

doe_resource_status resource_record_dispatch(doe_resource_encoder *encoder,
    doe_resource_pipeline *pipeline, const doe_resource_dispatch_group *groups,
    size_t group_count, uint32_t x, uint32_t y, uint32_t z)
{
    return record_dispatch(encoder, pipeline, groups, group_count, x, y, z, NULL, 0);
}

doe_resource_status resource_record_dispatch_indirect(doe_resource_encoder *encoder,
    doe_resource_pipeline *pipeline, const doe_resource_dispatch_group *groups,
    size_t group_count, doe_resource_buffer *arguments, uint64_t offset)
{
    doe_resource_status status = resource_indirect_validate(encoder->base.config.device.identity, arguments, offset, 12);
    if (status != DOE_RESOURCE_OK) return resource_encoder_fail(encoder, status);
    return record_dispatch(encoder, pipeline, groups, group_count, 0, 0, 0, arguments, offset);
}

doe_resource_status doe_resource_encoder_dispatch_indirect(doe_resource_encoder *encoder,
    doe_resource_pipeline *pipeline, const doe_resource_dispatch_group *groups,
    size_t group_count, doe_resource_buffer *arguments, uint64_t offset)
{
    doe_resource_status status = resource_encoder_open(encoder);
    if (status != DOE_RESOURCE_OK) return status;
    return resource_record_dispatch_indirect(encoder, pipeline, groups, group_count, arguments, offset);
}

doe_resource_status doe_resource_encoder_finish(doe_resource_encoder *encoder,
    doe_resource_commands **out)
{
    if (!out) return DOE_RESOURCE_INVALID_ARGUMENT;
    doe_resource_status status = resource_encoder_open(encoder);
    /* Finish ends the encoder whether or not it records a command buffer; an
     * open pass no longer holds it locked. */
    if (encoder) {
        encoder->finished = true;
        encoder->active_pass = NULL;
    }
    if (status != DOE_RESOURCE_OK) return status;
    if (encoder->debug_depth) return resource_encoder_fail(encoder, DOE_RESOURCE_STATE);
    doe_resource_commands *commands = resource_allocate(&encoder->base.config,
        sizeof(*commands), _Alignof(doe_resource_commands));
    if (!commands) return resource_encoder_fail(encoder, DOE_RESOURCE_OUT_OF_MEMORY);
    resource_init(&commands->base, &encoder->base.config, (doe_resource_native){0});
    atomic_init(&commands->submission_state, 0);
    commands->pass_timestamps = encoder->pass_timestamps;
    commands->count = encoder->count;
    commands->capacity = encoder->capacity;
    commands->commands = encoder->commands;
    commands->groups = encoder->groups;
    commands->render_chunks = encoder->render_chunks;
    encoder->render_chunks = NULL;
    commands->render_packets = encoder->render_packets;
    encoder->render_packets = NULL;
    encoder->count = 0;
    encoder->capacity = 0;
    encoder->commands = NULL;
    encoder->groups = (resource_group_references){0};
    encoder->finished = true;
    *out = commands;
    return DOE_RESOURCE_OK;
}

doe_resource_commands *doe_resource_commands_rejected(doe_resource_encoder *encoder)
{
    if (!encoder || (encoder->status == DOE_RESOURCE_OK && !encoder->finished)) return NULL;
    doe_resource_commands *commands = resource_allocate(&encoder->base.config,
        sizeof(*commands), _Alignof(doe_resource_commands));
    if (!commands) return NULL;
    memset(commands, 0, sizeof(*commands));
    resource_init(&commands->base, &encoder->base.config, (doe_resource_native){0});
    atomic_init(&commands->submission_state, COMMANDS_INVALID);
    return commands;
}

void doe_resource_commands_invalidate(doe_resource_commands *commands)
{
    if (!commands) return;
    unsigned expected = 0;
    (void)atomic_compare_exchange_strong_explicit(&commands->submission_state, &expected,
        COMMANDS_INVALID, memory_order_acq_rel, memory_order_acquire);
}

doe_resource_status doe_resource_encoder_status(const doe_resource_encoder *encoder)
{
    return encoder ? encoder->status : DOE_RESOURCE_INVALID_ARGUMENT;
}

void doe_resource_commands_retain(doe_resource_commands *commands)
{
    if (commands) resource_retain(&commands->base);
}

void doe_resource_commands_release(doe_resource_commands *commands)
{
    if (!commands || !resource_last_reference(&commands->base)) return;
    release_group_references(&commands->base.config, &commands->groups);
    for (size_t i = 0; i < commands->count; i++) resource_command_release(&commands->commands[i]);
    resource_free(&commands->base.config, commands->commands,
        commands->capacity * sizeof(*commands->commands), _Alignof(doe_resource_command));
    resource_render_chunks_release(&commands->base.config, commands->render_chunks);
    resource_render_packets_release(&commands->base.config, commands->render_packets);
    resource_finalize(&commands->base, sizeof(*commands), _Alignof(doe_resource_commands));
}

const doe_resource_command *doe_resource_commands_borrow(const doe_resource_commands *commands,
    size_t *count)
{
    if (!commands || !count) return NULL;
    *count = commands->count;
    return commands->commands;
}

bool doe_resource_commands_have_pass_timestamps(const doe_resource_commands *commands)
{
    return commands && commands->pass_timestamps;
}

static doe_resource_status submit_buffer(const doe_resource_buffer *buffer)
{
    if (!resource_buffer_available(buffer)) return DOE_RESOURCE_UNAVAILABLE;
    return buffer->mapped || buffer->map_pending ? DOE_RESOURCE_STATE : DOE_RESOURCE_OK;
}

static doe_resource_status submit_write_buffer(const doe_resource_buffer *buffer, const char *path,
    bool unseal)
{
    doe_resource_status status = submit_buffer(buffer);
    if (status != DOE_RESOURCE_OK) return status;
    if (unseal && buffer->sealed) return resource_sealed_write(buffer, path);
    return DOE_RESOURCE_OK;
}

static doe_resource_status validate_submission(const doe_resource_command *command, bool unseal)
{
    doe_resource_status status;
    switch (command->kind) {
    case DOE_COMMAND_END_OCCLUSION:
    case DOE_COMMAND_BEGIN_OCCLUSION:
    case DOE_COMMAND_WRITE_TIMESTAMP:
        return resource_query_available(command->value.timestamp.set) ? DOE_RESOURCE_OK : DOE_RESOURCE_UNAVAILABLE;
    case DOE_COMMAND_RESOLVE_QUERY:
        if (!resource_query_available(command->value.resolve.set)) return DOE_RESOURCE_UNAVAILABLE;
        return submit_write_buffer(command->value.resolve.destination, "submit_resolve_query", unseal);
    case DOE_COMMAND_RENDER:
        return resource_render_record_validate(command->value.render, unseal);
    case DOE_COMMAND_COPY_TEXTURE:
        return resource_texture_available(command->value.blit.source.texture) &&
            resource_texture_available(command->value.blit.destination.texture) ? DOE_RESOURCE_OK : DOE_RESOURCE_UNAVAILABLE;
    case DOE_COMMAND_COPY_BUFFER:
        status = submit_buffer(command->value.copy.source);
        if (status != DOE_RESOURCE_OK) return status;
        return submit_write_buffer(command->value.copy.destination, "submit_copy_destination", unseal);
    case DOE_COMMAND_CLEAR_BUFFER:
        return submit_write_buffer(command->value.clear.buffer, "submit_clear", unseal);
    case DOE_COMMAND_BUFFER_TEXTURE:
        status = command->value.texture.direction == DOE_RESOURCE_TEXTURE_TO_BUFFER ?
            submit_write_buffer(command->value.texture.buffer, "submit_texture_to_buffer", unseal) :
            submit_buffer(command->value.texture.buffer);
        if (status != DOE_RESOURCE_OK) return status;
        return resource_texture_available(command->value.texture.texture) ? DOE_RESOURCE_OK : DOE_RESOURCE_UNAVAILABLE;
    case DOE_COMMAND_DISPATCH_INDIRECT:
    case DOE_COMMAND_DISPATCH:
        if (command->value.dispatch.indirect) {
            status = submit_buffer(command->value.dispatch.indirect);
            if (status != DOE_RESOURCE_OK) return status;
        }
        if (!resource_alive(&command->value.dispatch.pipeline->base)) return DOE_RESOURCE_UNAVAILABLE;
        for (size_t i = 0; i < command->value.dispatch.group_count; i++) {
            if (!command->value.dispatch.groups[i]) continue;
            status = resource_group_validate(command->value.dispatch.groups[i], true, unseal);
            if (status != DOE_RESOURCE_OK) return status;
        }
        return DOE_RESOURCE_OK;
    }
    return DOE_RESOURCE_UNSUPPORTED;
}

static doe_resource_status validate_all(const doe_resource_commands *commands);

doe_resource_status doe_resource_commands_validate_submission(const doe_resource_commands *commands)
{
    if (!commands) return DOE_RESOURCE_INVALID_ARGUMENT;
    if (!resource_alive(&commands->base)) return DOE_RESOURCE_UNAVAILABLE;
    if (atomic_load_explicit(&commands->submission_state, memory_order_acquire) != 1)
        return DOE_RESOURCE_STATE;
    return validate_all(commands);
}

doe_resource_status doe_resource_commands_begin_submit(doe_resource_commands *commands)
{
    if (!commands) return DOE_RESOURCE_INVALID_ARGUMENT;
    if (!resource_alive(&commands->base)) return DOE_RESOURCE_UNAVAILABLE;
    if (atomic_load_explicit(&commands->submission_state, memory_order_acquire) != 0)
        return DOE_RESOURCE_STATE;
    doe_resource_status status = validate_all(commands);
    if (status != DOE_RESOURCE_OK) return status;
    unsigned expected = 0;
    if (!atomic_compare_exchange_strong_explicit(&commands->submission_state, &expected, 1,
            memory_order_acq_rel, memory_order_acquire)) return DOE_RESOURCE_STATE;
    doe_resource_commands_retain(commands);
    return DOE_RESOURCE_OK;
}

doe_resource_status doe_resource_commands_settle(doe_resource_commands *commands,
    doe_resource_status terminal_status)
{
    if (!commands) return DOE_RESOURCE_INVALID_ARGUMENT;
    if (terminal_status == DOE_RESOURCE_PENDING)
        return atomic_load_explicit(&commands->submission_state, memory_order_acquire) == 1 ?
            DOE_RESOURCE_PENDING : DOE_RESOURCE_STATE;
    if (terminal_status != DOE_RESOURCE_OK && terminal_status != DOE_RESOURCE_EXECUTION_FAILED)
        return DOE_RESOURCE_INVALID_ARGUMENT;
    unsigned expected = 1;
    if (!atomic_compare_exchange_strong_explicit(&commands->submission_state, &expected, 2,
            memory_order_acq_rel, memory_order_acquire)) return DOE_RESOURCE_STATE;
    doe_resource_commands_release(commands);
    return terminal_status;
}

static doe_resource_status validate_all(const doe_resource_commands *commands)
{
    for (int pass = 0; pass < 2; pass++) {
        const bool unseal = pass == 1;
        for (size_t i = 0; i < commands->count; i++) {
            doe_resource_status status = validate_submission(&commands->commands[i], unseal);
            if (status != DOE_RESOURCE_OK) return status;
        }
        for (size_t i = 0; i < commands->groups.count; i++) {
            doe_resource_status status = resource_group_validate(commands->groups.items[i], true, unseal);
            if (status != DOE_RESOURCE_OK) return status;
        }
    }
    return DOE_RESOURCE_OK;
}

static doe_resource_status commands_transition(doe_resource_commands *commands,
    unsigned from, unsigned to)
{
    unsigned expected = from;
    return atomic_compare_exchange_strong_explicit(&commands->submission_state, &expected, to,
        memory_order_acq_rel, memory_order_acquire) ? DOE_RESOURCE_OK : DOE_RESOURCE_STATE;
}

doe_resource_status doe_resource_commands_reserve_program(doe_resource_commands *commands)
{
    if (!commands) return DOE_RESOURCE_INVALID_ARGUMENT;
    if (!resource_alive(&commands->base)) return DOE_RESOURCE_UNAVAILABLE;
    if (atomic_load_explicit(&commands->submission_state, memory_order_acquire) != 0)
        return DOE_RESOURCE_STATE;
    doe_resource_status status = validate_all(commands);
    if (status != DOE_RESOURCE_OK) return status;
    status = commands_transition(commands, 0, COMMANDS_RESERVED);
    if (status == DOE_RESOURCE_OK) doe_resource_commands_retain(commands);
    return status;
}

doe_resource_status doe_resource_commands_publish_program(doe_resource_commands *commands)
{
    if (!commands) return DOE_RESOURCE_INVALID_ARGUMENT;
    /* Allocation-free commit converts the reservation lease to a program lease.
     * Dependency admission remains at reserve and every begin_replay. */
    return commands_transition(commands, COMMANDS_RESERVED, COMMANDS_PROGRAM);
}

doe_resource_status doe_resource_commands_abort_program(doe_resource_commands *commands)
{
    if (!commands) return DOE_RESOURCE_INVALID_ARGUMENT;
    doe_resource_status status = commands_transition(commands, COMMANDS_RESERVED, 0);
    if (status == DOE_RESOURCE_OK) doe_resource_commands_release(commands);
    return status;
}

doe_resource_status doe_resource_commands_begin_replay(doe_resource_commands *commands)
{
    if (!commands) return DOE_RESOURCE_INVALID_ARGUMENT;
    if (!resource_alive(&commands->base)) return DOE_RESOURCE_UNAVAILABLE;
    if (atomic_load_explicit(&commands->submission_state, memory_order_acquire) != COMMANDS_PROGRAM)
        return DOE_RESOURCE_STATE;
    doe_resource_status status = validate_all(commands);
    if (status != DOE_RESOURCE_OK) return status;
    status = commands_transition(commands, COMMANDS_PROGRAM, COMMANDS_REPLAYING);
    if (status == DOE_RESOURCE_OK) doe_resource_commands_retain(commands);
    return status;
}

doe_resource_status doe_resource_commands_settle_replay(doe_resource_commands *commands,
    doe_resource_status terminal_status)
{
    if (!commands) return DOE_RESOURCE_INVALID_ARGUMENT;
    unsigned state = atomic_load_explicit(&commands->submission_state, memory_order_acquire);
    if (terminal_status == DOE_RESOURCE_PENDING)
        return state == COMMANDS_REPLAYING || state == COMMANDS_REPLAYING_RELEASED ?
            DOE_RESOURCE_PENDING : DOE_RESOURCE_STATE;
    if (terminal_status != DOE_RESOURCE_OK && terminal_status != DOE_RESOURCE_EXECUTION_FAILED)
        return DOE_RESOURCE_INVALID_ARGUMENT;
    for (;;) {
        unsigned next;
        if (state == COMMANDS_REPLAYING) next = COMMANDS_PROGRAM;
        else if (state == COMMANDS_REPLAYING_RELEASED) next = COMMANDS_PROGRAM_RELEASED;
        else return DOE_RESOURCE_STATE;
        if (atomic_compare_exchange_weak_explicit(&commands->submission_state, &state, next,
                memory_order_acq_rel, memory_order_acquire)) break;
    }
    doe_resource_commands_release(commands);
    return terminal_status;
}

doe_resource_status doe_resource_commands_release_program(doe_resource_commands *commands)
{
    if (!commands) return DOE_RESOURCE_INVALID_ARGUMENT;
    unsigned state = atomic_load_explicit(&commands->submission_state, memory_order_acquire);
    for (;;) {
        unsigned next;
        if (state == COMMANDS_PROGRAM) next = COMMANDS_PROGRAM_RELEASED;
        else if (state == COMMANDS_REPLAYING) next = COMMANDS_REPLAYING_RELEASED;
        else return DOE_RESOURCE_STATE;
        if (atomic_compare_exchange_weak_explicit(&commands->submission_state, &state, next,
                memory_order_acq_rel, memory_order_acquire)) break;
    }
    /* A published command buffer never returns to ordinary eligibility. The
     * released state also prevents a second caller from dropping this lease. */
    doe_resource_commands_release(commands);
    return DOE_RESOURCE_OK;
}

/* One arithmetic policy; active/finished/locked admission stays with each owner. */
doe_resource_status resource_debug_apply(size_t *depth, doe_resource_debug_operation operation)
{
    switch (operation) {
    case DOE_RESOURCE_DEBUG_PUSH:
        if (*depth == SIZE_MAX) return DOE_RESOURCE_OVERFLOW;
        (*depth)++;
        return DOE_RESOURCE_OK;
    case DOE_RESOURCE_DEBUG_POP:
        if (!*depth) return DOE_RESOURCE_STATE;
        (*depth)--;
        return DOE_RESOURCE_OK;
    case DOE_RESOURCE_DEBUG_MARKER:
        return DOE_RESOURCE_OK;
    default:
        return DOE_RESOURCE_INVALID_ARGUMENT;
    }
}

doe_resource_status doe_resource_encoder_debug(doe_resource_encoder *encoder,
    doe_resource_debug_operation operation)
{
    doe_resource_status status = resource_encoder_open(encoder);
    if (status != DOE_RESOURCE_OK) return status;
    return resource_encoder_fail(encoder, resource_debug_apply(&encoder->debug_depth, operation));
}
