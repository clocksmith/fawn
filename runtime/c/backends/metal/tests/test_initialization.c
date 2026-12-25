/* SPDX-License-Identifier: MIT
 * Attachment aspect/recording controls at real native-call boundaries, no GPU. */
#include "mock_native.h"
#include "../src/render_internal.h"
#include <assert.h>
#include <stdio.h>

static doe_mtl_context *context_new(mock_native *mock) {
    doe_mtl_context *context = NULL;
    assert(doe_mtl_context_open(mock_driver(mock), &context, NULL) == DOE_MTL_OK);
    return context;
}
static doe_mtl_commands *commands_new(doe_mtl_context *context) {
    doe_mtl_commands *commands = NULL;
    assert(doe_mtl_commands_create(context, &commands, NULL) == DOE_MTL_OK);
    return commands;
}
static doe_mtl_texture_view *view_new(doe_mtl_context *context, doe_mtl_format format,
    uint32_t mips, uint32_t layers) {
    doe_mtl_texture *texture = NULL;
    doe_mtl_texture_view *view = NULL;
    doe_mtl_texture_desc desc = {DOE_MTL_TEXTURE_2D_ARRAY, format, 16, 8, layers, mips,
        DOE_MTL_TEXTURE_RENDER_TARGET, false, 1};
    doe_mtl_texture_view_desc span = {DOE_MTL_TEXTURE_2D_ARRAY, format, 0, mips, 0, layers,
        DOE_MTL_SWIZZLE_RED, DOE_MTL_SWIZZLE_GREEN, DOE_MTL_SWIZZLE_BLUE, DOE_MTL_SWIZZLE_ALPHA};
    assert(doe_mtl_texture_create(context, &desc, &texture, NULL) == DOE_MTL_OK);
    assert(doe_mtl_texture_view_create(texture, &span, &view, NULL) == DOE_MTL_OK);
    doe_mtl_texture_release(texture);
    return view;
}
static void complete(mock_native *mock, doe_mtl_commands *commands) {
    assert(doe_mtl_commands_submit(commands, NULL) == DOE_MTL_OK);
    mock_result(mock, 4, 0);
    assert(doe_mtl_commands_poll(commands, NULL) == DOE_MTL_OK);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
}

static void speculative_and_pending(void) {
    mock_native mock;
    doe_mtl_context *context = context_new(&mock);
    doe_mtl_texture_view *view = view_new(context, DOE_MTL_RGBA8_UNORM, 1, 1);
    doe_mtl_commands *commands = commands_new(context);
    assert(doe_mtl_commands_initialize_attachment(commands, view, NULL) == DOE_MTL_OK);
    assert(mock.renders == 1 && mock.render_pass.colors[0].load == DOE_MTL_CLEAR);
    assert(mock.render_pass.colors[0].color.alpha == 0);
    assert(doe_mtl_texture_aspect_initialized(commands, view, DOE_MTL_ASPECT_COLOR));
    assert(view->texture->initialized[0] == 0);
    assert(doe_mtl_commands_initialize_attachment(commands, view, NULL) == DOE_MTL_OK && mock.renders == 1);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    assert(view->texture->initialized[0] == 0); /* Abandon never publishes. */
    commands = commands_new(context);
    assert(doe_mtl_commands_initialize_attachment(commands, view, NULL) == DOE_MTL_OK);
    assert(doe_mtl_commands_submit(commands, NULL) == DOE_MTL_OK);
    mock_result(&mock, 0, 0);
    assert(doe_mtl_commands_poll(commands, NULL) == DOE_MTL_COMPLETION_UNKNOWN);
    assert(view->texture->initialized[0] == 0 && doe_mtl_commands_release(commands) == DOE_MTL_BUSY);
    doe_mtl_commands *other = commands_new(context);
    assert(doe_mtl_commands_initialize_attachment(other, view, NULL) == DOE_MTL_BUSY);
    assert(doe_mtl_commands_release(other) == DOE_MTL_OK);
    /* The second native command was never submitted; select the original one. */
    mock.last_command = commands->native;
    mock_result(&mock, 4, 0);
    assert(doe_mtl_commands_poll(commands, NULL) == DOE_MTL_OK);
    assert(view->texture->initialized[0] == DOE_MTL_ASPECT_COLOR);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    doe_mtl_texture_view_release(view);
    doe_mtl_context_release(context);
    mock_assert_closed(&mock);
}

static void combined_discard_preserves_other_aspect(void) {
    mock_native mock;
    doe_mtl_context *context = context_new(&mock);
    doe_mtl_texture_view *view = view_new(context, DOE_MTL_DEPTH32_STENCIL8, 1, 1);
    doe_mtl_commands *commands = commands_new(context);
    assert(doe_mtl_commands_initialize_attachment(commands, view, NULL) == DOE_MTL_OK);
    complete(&mock, commands);
    commands = commands_new(context);
    doe_mtl_render_pass_desc pass = {0};
    pass.depth = (doe_mtl_render_attachment){.view = view, .load = DOE_MTL_LOAD, .store = DOE_MTL_STORE_DISCARD};
    pass.stencil = (doe_mtl_render_attachment){.view = view, .load = DOE_MTL_CLEAR,
        .store = DOE_MTL_STORE, .clear_stencil = 157};
    assert(doe_mtl_commands_render(commands, &pass, NULL, 0, NULL) == DOE_MTL_OK);
    complete(&mock, commands);
    assert(view->texture->initialized[0] == DOE_MTL_ASPECT_STENCIL);
    commands = commands_new(context);
    assert(doe_mtl_commands_initialize_attachment(commands, view, NULL) == DOE_MTL_OK);
    assert(mock.render_pass.depth.load == DOE_MTL_CLEAR && mock.render_pass.depth.depth == 0);
    assert(mock.render_pass.stencil.load == DOE_MTL_LOAD && mock.render_pass.stencil.store == DOE_MTL_STORE);
    assert(view->texture->initialized[0] == DOE_MTL_ASPECT_STENCIL);
    complete(&mock, commands);
    assert(view->texture->initialized[0] == (DOE_MTL_ASPECT_DEPTH | DOE_MTL_ASPECT_STENCIL));
    doe_mtl_texture_view_release(view);
    doe_mtl_context_release(context);
    mock_assert_closed(&mock);
}

static void ranges_and_preparation_failure(void) {
    mock_native mock;
    doe_mtl_context *context = context_new(&mock);
    doe_mtl_texture_view *all = view_new(context, DOE_MTL_RGBA8_UNORM, 2, 2), *one = NULL;
    doe_mtl_texture_view_desc selected = all->desc;
    selected.base_layer = 1;
    selected.mip_count = selected.layer_count = 1;
    assert(doe_mtl_texture_view_create(all->texture, &selected, &one, NULL) == DOE_MTL_OK);
    doe_mtl_commands *commands = commands_new(context);
    assert(doe_mtl_commands_initialize_attachment(commands, one, NULL) == DOE_MTL_OK);
    complete(&mock, commands);
    unsigned before = mock.renders;
    commands = commands_new(context);
    mock.fail_view_at = mock.views + 2;
    doe_mtl_error error = {0};
    assert(doe_mtl_commands_initialize_attachment(commands, all, &error) == DOE_MTL_NATIVE_FAILURE);
    assert(error.native_code == -71 && mock.renders == before);
    assert(!all->texture->owner && all->texture->initialized[1] == DOE_MTL_ASPECT_COLOR);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    mock.fail_view_at = 0;
    commands = commands_new(context);
    assert(doe_mtl_commands_initialize_attachment(commands, all, NULL) == DOE_MTL_OK);
    assert(mock.renders == before + 3); /* The initialized selected layer was loaded unchanged. */
    assert(all->texture->initialized[0] == 0 && all->texture->initialized[1] == DOE_MTL_ASPECT_COLOR);
    complete(&mock, commands);
    for (size_t i = 0; i < 4; ++i) assert(all->texture->initialized[i] == DOE_MTL_ASPECT_COLOR);
    doe_mtl_texture_view_release(one);
    doe_mtl_texture_view_release(all);
    doe_mtl_context_release(context);
    mock_assert_closed(&mock);
}

static void terminal_failure_and_early_release(void) {
    mock_native mock;
    doe_mtl_context *context = context_new(&mock);
    doe_mtl_texture_view *view = view_new(context, DOE_MTL_RGBA8_UNORM, 1, 1);
    doe_mtl_commands *commands = commands_new(context);
    assert(doe_mtl_commands_initialize_attachment(commands, view, NULL) == DOE_MTL_OK);
    assert(doe_mtl_commands_submit(commands, NULL) == DOE_MTL_OK);
    mock_result(&mock, 5, -91);
    assert(doe_mtl_commands_poll(commands, NULL) == DOE_MTL_EXECUTION_FAILED);
    assert(view->texture->poisoned && view->texture->initialized[0] == 0);
    doe_mtl_texture_view_release(view);
    doe_mtl_context_release(context);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    mock_assert_closed(&mock);
}

static void sampled_stencil_initializes_parent(void) {
    mock_native mock;
    doe_mtl_context *context = context_new(&mock);
    doe_mtl_texture *texture = NULL;
    doe_mtl_texture_view *view = NULL;
    doe_mtl_texture_desc desc = {DOE_MTL_TEXTURE_2D_ARRAY, DOE_MTL_DEPTH32_STENCIL8,
        8, 8, 2, 2, DOE_MTL_TEXTURE_RENDER_TARGET | DOE_MTL_TEXTURE_SAMPLED, true, 1};
    doe_mtl_texture_view_desc span = {DOE_MTL_TEXTURE_2D, DOE_MTL_X32_STENCIL8, 1, 1, 1, 1,
        DOE_MTL_SWIZZLE_RED, DOE_MTL_SWIZZLE_GREEN, DOE_MTL_SWIZZLE_BLUE, DOE_MTL_SWIZZLE_ALPHA};
    assert(doe_mtl_texture_create(context, &desc, &texture, NULL) == DOE_MTL_OK);
    assert(doe_mtl_texture_view_create(texture, &span, &view, NULL) == DOE_MTL_OK);
    /* Existing depth must survive stencil zero initialization at this exact
     * mip/layer. Other subresources remain unavailable. */
    texture->initialized[3] = DOE_MTL_ASPECT_DEPTH;
    doe_mtl_commands *commands = commands_new(context);
    mock.fail = MOCK_VIEW;
    doe_mtl_error detail = {0};
    assert(doe_mtl_commands_initialize_attachment(commands, view, &detail) == DOE_MTL_NATIVE_FAILURE);
    assert(detail.native_code == -71 && mock.renders == 0 && texture->owner == NULL);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    mock.fail = MOCK_NONE;
    commands = commands_new(context);
    assert(doe_mtl_commands_initialize_attachment(commands, view, NULL) == DOE_MTL_OK);
    assert(mock.view_desc.format == DOE_MTL_DEPTH32_STENCIL8 && mock.view_desc.base_mip == 1);
    assert(mock.view_desc.base_layer == 1 && mock.view_desc.type == DOE_MTL_TEXTURE_2D);
    assert(mock.render_pass.depth.load == DOE_MTL_LOAD && mock.render_pass.depth.store == DOE_MTL_STORE);
    assert(mock.render_pass.stencil.load == DOE_MTL_CLEAR && mock.render_pass.stencil.stencil == 0);
    assert(texture->initialized[3] == DOE_MTL_ASPECT_DEPTH);
    assert(doe_mtl_texture_aspect_initialized(commands, view, DOE_MTL_ASPECT_STENCIL));
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK); /* Abandon rolls back. */
    assert(texture->initialized[3] == DOE_MTL_ASPECT_DEPTH);
    commands = commands_new(context);
    assert(doe_mtl_commands_initialize_attachment(commands, view, NULL) == DOE_MTL_OK);
    assert(doe_mtl_commands_submit(commands, NULL) == DOE_MTL_OK);
    mock_result(&mock, 0, 0);
    assert(doe_mtl_commands_poll(commands, NULL) == DOE_MTL_COMPLETION_UNKNOWN);
    assert(texture->initialized[3] == DOE_MTL_ASPECT_DEPTH);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_BUSY);
    doe_mtl_texture_view_release(view);
    assert(doe_mtl_texture_retain(texture) == DOE_MTL_OK); /* Test observation lease. */
    /* Parent and temporary attachment native handles remain under the command
     * owner after the caller releases its sampled view and allocation. */
    doe_mtl_texture_release(texture);
    mock_result(&mock, 4, 0);
    assert(doe_mtl_commands_poll(commands, NULL) == DOE_MTL_OK);
    assert(texture->initialized[3] == (DOE_MTL_ASPECT_DEPTH | DOE_MTL_ASPECT_STENCIL));
    for (size_t i = 0; i < 3; ++i) assert(texture->initialized[i] == 0);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    doe_mtl_texture_release(texture);
    doe_mtl_context_release(context);
    mock_assert_closed(&mock);
}

/* A sampled swizzle reorders what a shader reads; it is never an attachment.
 * Missing contents clear through an identity view of the same subresource. */
static void swizzled_view_initializes_identity(void) {
    mock_native mock;
    doe_mtl_context *context = context_new(&mock);
    doe_mtl_texture *texture = NULL;
    doe_mtl_texture_view *view = NULL;
    doe_mtl_texture_desc desc = {DOE_MTL_TEXTURE_2D_ARRAY, DOE_MTL_RGBA8_UNORM,
        8, 8, 2, 2, DOE_MTL_TEXTURE_RENDER_TARGET | DOE_MTL_TEXTURE_SAMPLED, false, 1};
    doe_mtl_texture_view_desc span = {DOE_MTL_TEXTURE_2D, DOE_MTL_RGBA8_UNORM, 1, 1, 1, 1,
        DOE_MTL_SWIZZLE_BLUE, DOE_MTL_SWIZZLE_ALPHA, DOE_MTL_SWIZZLE_ZERO, DOE_MTL_SWIZZLE_RED};
    assert(doe_mtl_texture_create(context, &desc, &texture, NULL) == DOE_MTL_OK);
    assert(doe_mtl_texture_view_create(texture, &span, &view, NULL) == DOE_MTL_OK);
    doe_mtl_commands *commands = commands_new(context);
    assert(doe_mtl_commands_initialize_attachment(commands, view, NULL) == DOE_MTL_OK);
    assert(mock.renders == 1 && mock.render_pass.colors[0].load == DOE_MTL_CLEAR);
    assert(mock.view_desc.base_mip == 1 && mock.view_desc.base_layer == 1);
    assert(mock.view_desc.red == DOE_MTL_SWIZZLE_RED && mock.view_desc.green == DOE_MTL_SWIZZLE_GREEN &&
        mock.view_desc.blue == DOE_MTL_SWIZZLE_BLUE && mock.view_desc.alpha == DOE_MTL_SWIZZLE_ALPHA);
    complete(&mock, commands);
    assert(texture->initialized[3] == DOE_MTL_ASPECT_COLOR && texture->initialized[2] == 0);
    /* Initialized contents need no clear, and the view stays no attachment. */
    commands = commands_new(context);
    assert(doe_mtl_commands_initialize_attachment(commands, view, NULL) == DOE_MTL_OK && mock.renders == 1);
    doe_mtl_render_pass_desc pass = {.color_count = 1,
        .colors[0] = {.view = view, .load = DOE_MTL_CLEAR, .store = DOE_MTL_STORE}};
    assert(doe_mtl_commands_render(commands, &pass, NULL, 0, NULL) == DOE_MTL_UNSUPPORTED && mock.renders == 1);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    doe_mtl_texture_view_release(view);
    doe_mtl_texture_release(texture);
    doe_mtl_context_release(context);
    mock_assert_closed(&mock);
}

static void queued_discard(void) {
    for (unsigned failed = 0; failed < 2; ++failed) {
        mock_native mock;
        doe_mtl_context *context = context_new(&mock);
        doe_mtl_texture_view *view = view_new(context, DOE_MTL_RGBA8_UNORM, 1, 1);
        doe_mtl_texture *texture = view->texture;
        doe_mtl_commands *commands = commands_new(context);
        assert(doe_mtl_commands_initialize_attachment(commands, view, NULL) == DOE_MTL_OK);
        complete(&mock, commands);
        assert(texture->initialized[0] == DOE_MTL_ASPECT_COLOR);
        commands = commands_new(context);
        doe_mtl_render_pass_desc pass = {.color_count=1,.colors={{.view=view,.load=DOE_MTL_CLEAR,.store=DOE_MTL_STORE}}};
        assert(doe_mtl_commands_render(commands, &pass, NULL, 0, NULL) == DOE_MTL_OK);
        assert(doe_mtl_texture_external_preflight(texture) == DOE_MTL_BUSY);
        assert(doe_mtl_texture_external_contents(texture, false) == DOE_MTL_BUSY);
        assert(doe_mtl_commands_submit(commands, NULL) == DOE_MTL_OK);
        assert(doe_mtl_texture_external_preflight(texture) == DOE_MTL_OK);
        assert(doe_mtl_texture_external_contents(texture, false) == DOE_MTL_OK && !texture->initialized[0]);
        uint64_t generation = texture->initialization_generation;
        mock_result(&mock, 0, 0);
        assert(doe_mtl_commands_poll(commands, NULL) == DOE_MTL_COMPLETION_UNKNOWN);
        assert(texture->owner == commands && !texture->initialized[0]);
        assert(texture->initialization_generation == generation);
        assert(doe_mtl_commands_release(commands) == DOE_MTL_BUSY);
        mock_result(&mock, failed ? 5 : 4, failed ? -71 : 0);
        assert(doe_mtl_commands_poll(commands, NULL) == (failed ? DOE_MTL_EXECUTION_FAILED : DOE_MTL_OK));
        assert(!texture->owner && !texture->initialized[0] && texture->poisoned == (failed != 0));
        assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
        if (!failed) {
            commands = commands_new(context);
            unsigned renders = mock.renders;
            assert(doe_mtl_commands_initialize_attachment(commands, view, NULL) == DOE_MTL_OK);
            assert(mock.renders == renders + 1); /* Old completion cannot restore availability. */
            assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
        } else assert(doe_mtl_texture_external_preflight(texture) == DOE_MTL_EXECUTION_FAILED);
        doe_mtl_texture_view_release(view);
        doe_mtl_context_release(context);
        mock_assert_closed(&mock);
    }
}

static void prepared_transfer_ranges(void) {
    mock_native mock;
    doe_mtl_context *context = context_new(&mock);
    doe_mtl_texture_desc desc = {DOE_MTL_TEXTURE_2D_ARRAY,DOE_MTL_RGBA8_UNORM,16,8,3,2,
        DOE_MTL_TEXTURE_RENDER_TARGET | DOE_MTL_TEXTURE_COPY_SRC | DOE_MTL_TEXTURE_COPY_DST,false,1};
    doe_mtl_texture *texture = NULL, *destination = NULL;
    doe_mtl_buffer *buffer = NULL;
    assert(doe_mtl_texture_create(context, &desc, &texture, NULL) == DOE_MTL_OK);
    assert(doe_mtl_texture_create(context, &desc, &destination, NULL) == DOE_MTL_OK);
    assert(doe_mtl_buffer_create(context, 4096, DOE_MTL_SHARED, &buffer, NULL) == DOE_MTL_OK);
    doe_mtl_commands *commands = commands_new(context);
    doe_mtl_texture_buffer_layout layout = {.bytes_per_row=256};
    doe_mtl_texture_region full = {.mip=0,.z=1,.width=16,.height=8,.depth_or_layers=1};
    assert(doe_mtl_commands_upload_texture_aspect_prepared(commands, buffer, layout, texture, full,
        DOE_MTL_TRANSFER_ALL, NULL) == DOE_MTL_OK);
    assert(!mock.renders && !mock.views && mock.uploads == 1); /* Full overwrite needs no clear or view. */
    assert(doe_mtl_texture_region_aspects_initialized(commands, texture, full, DOE_MTL_ASPECT_COLOR));
    assert(!texture->initialized[1]);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    assert(!texture->initialized[1]); /* Abandoned full writes never publish. */
    commands = commands_new(context);
    doe_mtl_texture_region partial = {.mip=1,.z=2,.width=4,.height=2,.depth_or_layers=1};
    assert(doe_mtl_commands_upload_texture_aspect_prepared(commands, buffer, layout, texture, partial,
        DOE_MTL_TRANSFER_ALL, NULL) == DOE_MTL_OK);
    assert(mock.renders == 1 && mock.views == 1 && mock.uploads == 2);
    assert(mock.render_pass.width == 8 && mock.render_pass.height == 4);
    assert(!texture->initialized[5]);
    assert(doe_mtl_commands_upload_texture_aspect_prepared(commands, buffer, layout, texture, partial,
        DOE_MTL_TRANSFER_ALL, NULL) == DOE_MTL_OK);
    assert(mock.renders == 1 && mock.views == 1); /* Already prepared subresource reuses availability. */
    complete(&mock, commands);
    for (size_t i = 0; i < 6; ++i) assert(texture->initialized[i] == (i == 5 ? DOE_MTL_ASPECT_COLOR : 0));
    commands = commands_new(context);
    doe_mtl_texture_region invalid = partial;
    invalid.z = 0;
    doe_mtl_texture_buffer_layout bad_layout = {.bytes_per_row=257};
    unsigned uploads = mock.uploads;
    assert(doe_mtl_commands_upload_texture_aspect_prepared(commands, buffer, bad_layout, texture, invalid,
        DOE_MTL_TRANSFER_ALL, NULL) == DOE_MTL_ALIGNMENT);
    assert(mock.renders == 1 && mock.views == 1 && mock.uploads == uploads); /* Preflight before mutation. */
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    commands = commands_new(context);
    full = (doe_mtl_texture_region){.mip=1,.z=1,.width=8,.height=4,.depth_or_layers=1};
    assert(doe_mtl_commands_copy_texture_prepared(commands, texture, full, destination, full, NULL) == DOE_MTL_OK);
    assert(mock.renders == 2 && mock.views == 2 && mock.image_copies == 1); /* Clear only missing source. */
    assert(!texture->initialized[4] && !destination->initialized[4]);
    complete(&mock, commands);
    for (size_t i = 0; i < 6; ++i) {
        assert(texture->initialized[i] == (i == 4 || i == 5 ? DOE_MTL_ASPECT_COLOR : 0));
        assert(destination->initialized[i] == (i == 4 ? DOE_MTL_ASPECT_COLOR : 0));
    }
    doe_mtl_buffer_release(buffer);
    doe_mtl_texture_release(texture);
    doe_mtl_texture_release(destination);
    doe_mtl_context_release(context);
    mock_assert_closed(&mock);
}

int main(void) {
    prepared_transfer_ranges();
    queued_discard();
    speculative_and_pending();
    combined_discard_preserves_other_aspect();
    ranges_and_preparation_failure();
    terminal_failure_and_early_release();
    sampled_stencil_initializes_parent();
    swizzled_view_initializes_identity();
    puts("PASS Metal attachment initialization: selected ranges, missing aspects, discard preservation, preflight, speculative/unknown/failure ownership");
}
