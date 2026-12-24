/* SPDX-License-Identifier: MIT
 * Persistent render-pass/bundle usages retain even overwritten, unused setters.
 * No queue or object registry: storage moves to the final immutable record. */
#include "internal.h"
#include <string.h>

/* Stage visibility is deliberately irrelevant to whole-pass usage history. */
static bool same_use(const resource_use *a, const resource_use *b)
{
    return a->buffer == b->buffer && a->view == b->view && a->external == b->external &&
        a->aspects == b->aspects && a->usage == b->usage;
}

/* Slots per use of capacity, both powers of two. */
enum { SCOPE_FIRST_CAPACITY = 8, SCOPE_SLOTS_PER_USE = 2 };

static size_t *slot_of(const resource_usage_scope *scope, const resource_use *use)
{
    const void *resource = use->buffer ? (const void *)use->buffer : use->view->texture;
    uint64_t hash = (uint64_t)(uintptr_t)resource * UINT64_C(0x9E3779B97F4A7C15);
    return &scope->slots[(size_t)(hash >> 32) & (scope->capacity * SCOPE_SLOTS_PER_USE - 1)];
}

static size_t storage_bytes(size_t capacity)
{
    return capacity * (sizeof(resource_use) + SCOPE_SLOTS_PER_USE * sizeof(size_t));
}

static void push(resource_usage_scope *scope, const resource_use *use)
{
    size_t *slot = slot_of(scope, use);
    resource_use *added = &scope->uses[scope->count++];
    *added = *use;
    added->earlier = *slot;
    *slot = scope->count;
}

static void pop(resource_usage_scope *scope)
{
    const resource_use *last = &scope->uses[--scope->count];
    *slot_of(scope, last) = last->earlier;
}

static doe_resource_status grow(const doe_resource_config *config, resource_usage_scope *scope)
{
    size_t capacity = scope->capacity ? scope->capacity * 2 : SCOPE_FIRST_CAPACITY;
    if (capacity > SIZE_MAX / 2 / storage_bytes(1)) return DOE_RESOURCE_OVERFLOW;
    resource_use *uses = resource_allocate(config, storage_bytes(capacity), _Alignof(resource_use));
    if (!uses) return DOE_RESOURCE_OUT_OF_MEMORY;
    resource_usage_scope larger = {.uses = uses, .slots = (size_t *)(uses + capacity), .capacity = capacity};
    memset(larger.slots, 0, capacity * SCOPE_SLOTS_PER_USE * sizeof(*larger.slots));
    for (size_t i = 0; i < scope->count; i++) push(&larger, &scope->uses[i]);
    resource_free(config, scope->uses, storage_bytes(scope->capacity), _Alignof(resource_use));
    *scope = larger;
    return DOE_RESOURCE_OK;
}

/* Adds one use without a retain, unless the scope has it already. */
static doe_resource_status add(const doe_resource_config *config, resource_usage_scope *scope, const resource_use *use)
{
    bool present = false;
    for (size_t at = scope->capacity ? *slot_of(scope, use) : 0; at; at = scope->uses[at - 1].earlier) {
        const resource_use *earlier = &scope->uses[at - 1];
        doe_resource_status status = resource_use_conflict(earlier, use, false);
        if (status != DOE_RESOURCE_OK) return status;
        if (same_use(earlier, use)) present = true;
    }
    if (present) return DOE_RESOURCE_OK;
    if (scope->count == scope->capacity) {
        doe_resource_status status = grow(config, scope);
        if (status != DOE_RESOURCE_OK) return status;
    }
    push(scope, use);
    return DOE_RESOURCE_OK;
}

doe_resource_status resource_scope_add(const doe_resource_config *config, resource_usage_scope *scope,
    const resource_use *uses, size_t count)
{
    const size_t before = scope->count;
    doe_resource_status status = DOE_RESOURCE_OK;
    for (size_t i = 0; status == DOE_RESOURCE_OK && i < count; i++) status = add(config, scope, &uses[i]);
    if (status == DOE_RESOURCE_OK) status = resource_uses_unseal_writes(uses, count, "writable_storage_binding");
    if (status != DOE_RESOURCE_OK) {
        while (scope->count > before) pop(scope);
        return status;
    }
    for (size_t i = before; i < scope->count; i++) {
        doe_resource_buffer_retain(scope->uses[i].buffer);
        doe_resource_view_retain(scope->uses[i].view);
        doe_resource_external_texture_retain(scope->uses[i].external);
    }
    return DOE_RESOURCE_OK;
}

doe_resource_status resource_scope_group(const doe_resource_config *config, resource_usage_scope *scope,
    const doe_resource_dispatch_group *group)
{
    resource_use stack[RESOURCE_STACK_USES], *uses;
    size_t count, capacity;
    doe_resource_status status = resource_group_uses(config, group, stack, &uses, &count, &capacity);
    if (status != DOE_RESOURCE_OK) return status;
    status = resource_scope_add(config, scope, uses, count);
    resource_group_uses_free(config, uses, capacity, stack);
    return status;
}

doe_resource_status resource_scope_input(const doe_resource_config *config, resource_usage_scope *scope,
    doe_resource_buffer *buffer)
{
    resource_use use = {.buffer = buffer, .size = buffer->desc.size};
    return resource_scope_add(config, scope, &use, 1);
}

doe_resource_status resource_scope_targets(const doe_resource_config *config, resource_usage_scope *scope,
    const doe_resource_render_targets *targets)
{
    resource_use uses[2 * DOE_RESOURCE_MAX_COLOR_ATTACHMENTS + 2];
    size_t count = 0;
    for (uint32_t i = 0; i < targets->color_count; i++) {
        const doe_resource_color_attachment *color = &targets->colors[i];
        if (color->view) uses[count++] = (resource_use){.view = color->view, .aspects = 1, .usage = RESOURCE_ATTACHMENT};
        if (color->resolve_target) uses[count++] = (resource_use){.view = color->resolve_target,
            .aspects = 1, .usage = RESOURCE_ATTACHMENT};
    }
    if (targets->depth_stencil) {
        unsigned aspects = resource_view_aspects(targets->depth_stencil);
        if (aspects & 2) uses[count++] = (resource_use){.view = targets->depth_stencil, .aspects = 2,
            .usage = targets->depth_read_only ? RESOURCE_READ : RESOURCE_ATTACHMENT};
        if (aspects & 4) uses[count++] = (resource_use){.view = targets->depth_stencil, .aspects = 4,
            .usage = targets->stencil_read_only ? RESOURCE_READ : RESOURCE_ATTACHMENT};
    }
    return resource_scope_add(config, scope, uses, count);
}

/* Bundle replay is recording, not submission: mapped buffers may be unmapped
 * before queue admission. Historical scope retains them until that check. */
doe_resource_status resource_scope_validate(const resource_usage_scope *scope, bool submit, bool unseal)
{
    for (size_t i = 0; i < scope->count; i++) {
        const resource_use *use = &scope->uses[i];
        if (use->buffer) {
            if (!(submit ? resource_buffer_available(use->buffer) : resource_buffer_live(use->buffer)))
                return DOE_RESOURCE_UNAVAILABLE;
            if (submit && (use->buffer->mapped || use->buffer->map_pending)) return DOE_RESOURCE_STATE;
            if (submit && unseal && use->usage == RESOURCE_STORAGE && use->buffer->sealed) {
                doe_resource_status status = resource_sealed_write(use->buffer, "submit_render_storage_binding");
                if (status != DOE_RESOURCE_OK) return status;
            }
        }
        if (use->view && !(submit ? resource_texture_available(use->view->texture) :
                resource_texture_live(use->view->texture))) return DOE_RESOURCE_UNAVAILABLE;
        if (use->external && !resource_external_available(use->external)) return DOE_RESOURCE_UNAVAILABLE;
    }
    return DOE_RESOURCE_OK;
}

void resource_scope_release(const doe_resource_config *config, resource_usage_scope *scope)
{
    for (size_t i = 0; i < scope->count; i++) {
        doe_resource_buffer_release(scope->uses[i].buffer);
        doe_resource_view_release(scope->uses[i].view);
        doe_resource_external_texture_release(scope->uses[i].external);
    }
    resource_free(config, scope->uses, storage_bytes(scope->capacity), _Alignof(resource_use));
    *scope = (resource_usage_scope){0};
}
