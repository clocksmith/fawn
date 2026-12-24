/* SPDX-License-Identifier: MIT
 * Graphics command ownership/call controls, never rasterized output. */
#include "mock_native.h"
#include "../src/render_internal.h"
#include <assert.h>
#include <math.h>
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
static doe_mtl_buffer *buffer_new(doe_mtl_context *context) {
    doe_mtl_buffer *buffer = NULL;
    assert(doe_mtl_buffer_create(context, 1024, DOE_MTL_SHARED, &buffer, NULL) == DOE_MTL_OK);
    return buffer;
}
static doe_mtl_texture_view *view_new(doe_mtl_context *context, doe_mtl_format format) {
    doe_mtl_texture_desc desc = {DOE_MTL_TEXTURE_2D, format, 16, 8, 1, 1,
        DOE_MTL_TEXTURE_RENDER_TARGET | DOE_MTL_TEXTURE_SAMPLED, false, 1};
    doe_mtl_texture_view_desc vd = {DOE_MTL_TEXTURE_2D, format, 0, 1, 0, 1,
        DOE_MTL_SWIZZLE_RED, DOE_MTL_SWIZZLE_GREEN, DOE_MTL_SWIZZLE_BLUE, DOE_MTL_SWIZZLE_ALPHA};
    doe_mtl_texture *texture = NULL;
    doe_mtl_texture_view *view = NULL;
    assert(doe_mtl_texture_create(context, &desc, &texture, NULL) == DOE_MTL_OK);
    assert(doe_mtl_texture_view_create(texture, &vd, &view, NULL) == DOE_MTL_OK);
    doe_mtl_texture_release(texture);
    return view;
}
static doe_mtl_render_pipeline_desc pipeline_desc(void) {
    doe_mtl_render_pipeline_desc desc = {0};
    desc.vertex = (doe_mtl_shader_stage){"vertex", 6, "v_main", UINT32_MAX};
    desc.fragment = (doe_mtl_shader_stage){"fragment", 8, "f_main", UINT32_MAX};
    desc.color_count = 1;
    desc.colors[0].format = DOE_MTL_RGBA8_UNORM;
    desc.colors[0].write_mask = 15;
    desc.sample_count = 1;
    return desc;
}
static doe_mtl_render_pipeline *pipeline_new(doe_mtl_context *context, doe_mtl_render_pipeline_desc desc) {
    doe_mtl_render_pipeline *pipeline = NULL;
    assert(doe_mtl_render_pipeline_create(context, &desc, &pipeline, NULL) == DOE_MTL_OK);
    return pipeline;
}
static doe_mtl_render_pass_desc pass_new(doe_mtl_texture_view *view) {
    doe_mtl_render_pass_desc pass = {0};
    pass.color_count = 1;
    pass.colors[0].view = view;
    pass.colors[0].load = DOE_MTL_CLEAR;
    pass.colors[0].store = DOE_MTL_STORE;
    pass.colors[0].clear_color = (doe_mtl_clear_color){0.25, 0.5, 0.75, 1};
    return pass;
}
static doe_mtl_render_draw draw_new(doe_mtl_render_pipeline *pipeline) {
    doe_mtl_render_draw draw = {0};
    draw.pipeline = pipeline;
    draw.topology = 3;
    draw.count = 3;
    draw.instance_count = 1;
    return draw;
}
static void complete(mock_native *mock, doe_mtl_commands *commands) {
    assert(doe_mtl_commands_submit(commands, NULL) == DOE_MTL_OK);
    mock_result(mock, 4, 0);
    assert(doe_mtl_commands_poll(commands, NULL) == DOE_MTL_OK);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
}
static void dual_source(void) {
    mock_native mock;
    doe_mtl_context *context=context_new(&mock);
    doe_mtl_render_pipeline_desc desc=pipeline_desc();
    desc.colors[0].blend=true;
    desc.colors[0].color=(doe_mtl_blend_component){0,15,16};
    desc.colors[0].alpha=(doe_mtl_blend_component){0,17,18};
    doe_mtl_render_pipeline *pipeline=pipeline_new(context,desc);
    doe_mtl_render_pipeline_release(pipeline);
    desc.color_count=2;
    desc.colors[1]=desc.colors[0];
    pipeline=NULL;
    assert(doe_mtl_render_pipeline_create(context,&desc,&pipeline,NULL)==DOE_MTL_UNSUPPORTED && !pipeline);
    doe_mtl_context_release(context); mock_assert_closed(&mock);
}
static void constructors(void) {
    mock_native mock;
    doe_mtl_context *context = context_new(&mock);
    doe_mtl_render_pipeline_desc desc = pipeline_desc();
    doe_mtl_render_pipeline *pipeline = (void *)&mock;
    doe_mtl_vertex_layout layout = {5, 16, 1};
    doe_mtl_vertex_attribute attribute = {2, 5, 0, 31};
    unsigned live = mock.live;
    mock.fail = MOCK_RENDER_PIPELINE;
    assert(doe_mtl_render_pipeline_create(context, &desc, &pipeline, NULL) == DOE_MTL_NATIVE_FAILURE);
    assert(pipeline == (void *)&mock && mock.live == live && context->references == 1);
    desc.depth_stencil.depth_format = DOE_MTL_DEPTH32_FLOAT;
    mock.fail = MOCK_DEPTH_STATE;
    assert(doe_mtl_render_pipeline_create(context, &desc, &pipeline, NULL) == DOE_MTL_NATIVE_FAILURE);
    assert(mock.live == live && context->references == 1);
    mock.fail = MOCK_NONE; desc.layouts = &layout; desc.layout_count = 1;
    desc.attributes = &attribute; desc.attribute_count = 1;
    pipeline = pipeline_new(context, desc);
    layout.stride = 512; attribute.offset = 128;
    assert(pipeline->layouts[0].stride == 16 && pipeline->attributes[0].offset == 0);
    assert(pipeline->desc.vertex.msl == NULL && pipeline->desc.fragment.entrypoint == NULL);
    doe_mtl_render_pipeline_release(pipeline);
    desc = pipeline_desc(); desc.sample_count = 3;
    assert(doe_mtl_render_pipeline_create(context, &desc, &pipeline, NULL) == DOE_MTL_UNSUPPORTED);
    desc = pipeline_desc(); desc.fragment.msl = NULL;
    assert(doe_mtl_render_pipeline_create(context, &desc, &pipeline, NULL) == DOE_MTL_INVALID_ARGUMENT);
    /* Source1 factors 15..18 are now implemented; 19 remains invalid. */
    desc = pipeline_desc(); desc.colors[0].color.source = 19;
    assert(doe_mtl_render_pipeline_create(context, &desc, &pipeline, NULL) == DOE_MTL_INVALID_ARGUMENT);
    doe_mtl_context_release(context); mock_assert_closed(&mock);
}
static void clear_load_store(void) {
    mock_native mock;
    doe_mtl_context *context = context_new(&mock);
    doe_mtl_texture_view *view = view_new(context, DOE_MTL_RGBA8_UNORM);
    doe_mtl_render_pass_desc pass = pass_new(view);
    doe_mtl_commands *commands = commands_new(context);
    assert(doe_mtl_commands_render(commands, &pass, NULL, 0, NULL) == DOE_MTL_OK);
    assert(mock.render_draw_count == 0 && mock.render_pass.width == 16 && !view->texture->initialized[0]);
    assert(mock.render_pass.colors[0].texture == view->texture->native && mock.render_pass.colors[0].color.blue == 0.75);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK && !view->texture->initialized[0]);
    commands = commands_new(context); pass.colors[0].load = DOE_MTL_LOAD;
    assert(doe_mtl_commands_render(commands, &pass, NULL, 0, NULL) == DOE_MTL_UNINITIALIZED);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    commands = commands_new(context); pass.colors[0].load = DOE_MTL_CLEAR;
    assert(doe_mtl_commands_render(commands, &pass, NULL, 0, NULL) == DOE_MTL_OK);
    pass.colors[0].load = DOE_MTL_LOAD;
    assert(doe_mtl_commands_render(commands, &pass, NULL, 0, NULL) == DOE_MTL_OK);
    complete(&mock, commands); assert(view->texture->initialized[0]);
    commands = commands_new(context); pass.colors[0].store = DOE_MTL_STORE_DISCARD;
    assert(doe_mtl_commands_render(commands, &pass, NULL, 0, NULL) == DOE_MTL_OK);
    complete(&mock, commands); assert(!view->texture->initialized[0]);
    commands = commands_new(context); pass.colors[0].load = DOE_MTL_LOAD_DISCARD; pass.colors[0].store = DOE_MTL_STORE;
    assert(doe_mtl_commands_render(commands, &pass, NULL, 0, NULL) == DOE_MTL_OK);
    complete(&mock, commands); assert(!view->texture->initialized[0]);
    doe_mtl_texture_view_release(view); doe_mtl_context_release(context); mock_assert_closed(&mock);
}
/* An attachment is the texture itself plus a mip and a layer; only a view that
 * reinterprets the format is attached as a view. */
static void attachment_subresource(void) {
    mock_native mock;
    doe_mtl_context *context = context_new(&mock);
    const doe_mtl_texture_desc desc = {.type = DOE_MTL_TEXTURE_2D_ARRAY, .format = DOE_MTL_RGBA8_UNORM,
        .width = 16, .height = 16, .depth_or_layers = 4, .mip_levels = 3, .sample_count = 1,
        .usage = DOE_MTL_TEXTURE_RENDER_TARGET | DOE_MTL_TEXTURE_COPY_SRC, .allow_format_views = true};
    doe_mtl_texture *texture = NULL;
    assert(doe_mtl_texture_create(context, &desc, &texture, NULL) == DOE_MTL_OK);
    const doe_mtl_format formats[] = {DOE_MTL_RGBA8_UNORM, DOE_MTL_RGBA8_SRGB};
    for (unsigned i = 0; i < 2; ++i) {
        const doe_mtl_texture_view_desc span = {.type = DOE_MTL_TEXTURE_2D, .format = formats[i], .base_mip = 2,
            .mip_count = 1, .base_layer = 3, .layer_count = 1, .red = DOE_MTL_SWIZZLE_RED,
            .green = DOE_MTL_SWIZZLE_GREEN, .blue = DOE_MTL_SWIZZLE_BLUE, .alpha = DOE_MTL_SWIZZLE_ALPHA};
        doe_mtl_texture_view *view = NULL;
        assert(doe_mtl_texture_view_create(texture, &span, &view, NULL) == DOE_MTL_OK);
        doe_mtl_render_pass_desc pass = pass_new(view);
        doe_mtl_commands *commands = commands_new(context);
        assert(doe_mtl_commands_render(commands, &pass, NULL, 0, NULL) == DOE_MTL_OK);
        const doe_mtl_native_render_attachment *color = &mock.render_pass.colors[0];
        const bool reinterpreted = i == 1;
        assert(color->texture == (reinterpreted ? view->native : texture->native));
        assert(color->mip == (reinterpreted ? 0u : 2u) && color->layer == (reinterpreted ? 0u : 3u));
        assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
        doe_mtl_texture_view_release(view);
    }
    doe_mtl_texture_release(texture);
    doe_mtl_context_release(context);
    mock_assert_closed(&mock);
}
static void mixed_draw_lifetime(void) {
    mock_native mock;
    doe_mtl_context *context = context_new(&mock);
    doe_mtl_texture_view *view = view_new(context, DOE_MTL_RGBA8_UNORM);
    doe_mtl_render_pass_desc pass = pass_new(view);
    doe_mtl_render_pipeline *pipeline = pipeline_new(context, pipeline_desc());
    doe_mtl_buffer *buffer = buffer_new(context);
    doe_mtl_buffer_binding binding = {4, buffer, 16, 256};
    doe_mtl_render_draw draws[2] = {draw_new(pipeline), draw_new(pipeline)};
    doe_mtl_commands *commands = commands_new(context);
    draws[0].vertex = (doe_mtl_render_bindings){.buffers = &binding, .buffer_count = 1};
    draws[0].count = 7; draws[0].first_vertex = 2; draws[0].first_instance = 3;
    draws[1].index_buffer = buffer; draws[1].index_offset = 8; draws[1].index_type = 1; draws[1].base_vertex = -2;
    assert(doe_mtl_commands_render(commands, &pass, draws, 2, NULL) == DOE_MTL_OK);
    assert(mock.render_draws[0].values.vertex.buffer_count == 1 && mock.render_draws[0].values.vertex.buffers[0].buffer == buffer);
    assert(mock.render_draws[0].values.vertex.buffers[0].offset == 16 && mock.render_draws[0].values.first_vertex == 2);
    assert(mock.render_draws[1].index_buffer == buffer->native && mock.render_draws[1].values.base_vertex == -2);
    assert(doe_mtl_commands_submit(commands, NULL) == DOE_MTL_OK);
    doe_mtl_render_pipeline_release(pipeline); doe_mtl_texture_view_release(view);
    doe_mtl_buffer_release(buffer); doe_mtl_context_release(context);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_BUSY && mock.closes == 0);
    mock_result(&mock, 1, 0);
    assert(doe_mtl_commands_poll(commands, NULL) == DOE_MTL_COMPLETION_UNKNOWN);
    mock_result(&mock, 4, 0);
    assert(doe_mtl_commands_poll(commands, NULL) == DOE_MTL_OK);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK); mock_assert_closed(&mock);
}
/* A fragment stage that reads the depth range gets the draw's own, as floats,
 * behind its immediates; other stages keep exactly what the caller gave. */
static void fragment_depth_range(void) {
    mock_native mock;
    doe_mtl_context *context = context_new(&mock);
    doe_mtl_texture_view *view = view_new(context, DOE_MTL_RGBA8_UNORM);
    doe_mtl_render_pass_desc pass = pass_new(view);
    doe_mtl_render_pipeline_desc desc = pipeline_desc();
    doe_mtl_render_pipeline *pipeline = NULL;
    desc.fragment_depth_range = true;
    assert(doe_mtl_render_pipeline_create(context, &desc, &pipeline, NULL) == DOE_MTL_INVALID_ARGUMENT);
    desc.fragment.sizes_slot = 30;
    pipeline = pipeline_new(context, desc);
    doe_mtl_render_draw draws[2] = {draw_new(pipeline), draw_new(pipeline)};
    const uint32_t word = 9;
    draws[1].fragment.immediates = (doe_mtl_immediate_binding){&word, 4};
    draws[1].viewport_enabled = true;
    draws[1].viewport = (doe_mtl_viewport){0, 0, 16, 8, 0.25, 0.75};
    doe_mtl_commands *commands = commands_new(context);
    assert(doe_mtl_commands_render(commands, &pass, draws, 2, NULL) == DOE_MTL_OK);
    for (size_t i = 0; i < 2; ++i) {
        const doe_mtl_immediate_binding *carried = &mock.render_draws[i].values.fragment.immediates;
        uint32_t words[DOE_MTL_IMMEDIATE_BYTES / 4 + 2];
        float range[2];
        assert(carried->size == sizeof(words) && mock.render_draws[i].values.vertex.immediates.size == 0);
        memcpy(words, mock.render_draws[i].fragment_immediates, sizeof(words));
        memcpy(range, words + DOE_MTL_IMMEDIATE_BYTES / 4, sizeof(range));
        assert(words[0] == (i ? word : 0) && words[1] == 0 && words[DOE_MTL_IMMEDIATE_BYTES / 4 - 1] == 0);
        assert(range[0] == (i ? 0.25f : 0.0f) && range[1] == (i ? 0.75f : 1.0f));
    }
    complete(&mock, commands);
    doe_mtl_render_pipeline_release(pipeline);
    doe_mtl_texture_view_release(view);
    doe_mtl_context_release(context);
    mock_assert_closed(&mock);
}
static void depth_stencil(void) {
    mock_native mock;
    doe_mtl_context *context = context_new(&mock);
    doe_mtl_texture_view *depth = view_new(context, DOE_MTL_DEPTH32_FLOAT);
    doe_mtl_texture_view *stencil = view_new(context, DOE_MTL_STENCIL8);
    doe_mtl_render_pipeline_desc desc = pipeline_desc();
    doe_mtl_render_pipeline *pipeline;
    doe_mtl_render_pass_desc pass = {0};
    doe_mtl_render_draw draw;
    doe_mtl_commands *commands = commands_new(context);
    desc.color_count = 0; desc.fragment = (doe_mtl_shader_stage){0};
    desc.depth_stencil.depth_format = DOE_MTL_DEPTH32_FLOAT;
    desc.depth_stencil.stencil_format = DOE_MTL_STENCIL8;
    desc.depth_stencil.depth_compare = 3; desc.depth_stencil.depth_write = true;
    pipeline = pipeline_new(context, desc); draw = draw_new(pipeline);
    pass.depth.view = depth; pass.depth.load = DOE_MTL_CLEAR; pass.depth.store = DOE_MTL_STORE; pass.depth.clear_depth = 1;
    pass.stencil.view = stencil; pass.stencil.load = DOE_MTL_CLEAR; pass.stencil.store = DOE_MTL_STORE; pass.stencil.clear_stencil = 0xa5;
    assert(doe_mtl_commands_render(commands, &pass, &draw, 1, NULL) == DOE_MTL_OK);
    assert(mock.render_draws[0].depth_stencil != NULL && mock.render_draws[0].fragment_sizes_slot == UINT32_MAX);
    assert(mock.render_pass.depth.depth == 1 && mock.render_pass.stencil.stencil == 0xa5);
    complete(&mock, commands); assert(depth->texture->initialized[0] && stencil->texture->initialized[0]);
    commands = commands_new(context);
    pass.stencil.view = depth;
    pass.depth.store = DOE_MTL_STORE_DISCARD;
    assert(doe_mtl_commands_render(commands, &pass, NULL, 0, NULL) == DOE_MTL_UNSUPPORTED);
    assert(mock.renders == 1 && depth->texture->owner == NULL);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    doe_mtl_render_pipeline_release(pipeline); doe_mtl_texture_view_release(depth);
    doe_mtl_texture_view_release(stencil); doe_mtl_context_release(context); mock_assert_closed(&mock);
}
static void preflight_atomicity(void) {
    mock_native mock;
    doe_mtl_context *context = context_new(&mock);
    doe_mtl_texture_view *view = view_new(context, DOE_MTL_RGBA8_UNORM);
    doe_mtl_render_pass_desc pass = pass_new(view);
    doe_mtl_render_pipeline *pipeline = pipeline_new(context, pipeline_desc());
    doe_mtl_render_draw draws[2] = {draw_new(pipeline), draw_new(pipeline)};
    doe_mtl_commands *commands = commands_new(context);
    draws[1].scissor_enabled = true; draws[1].scissor = (doe_mtl_scissor){15, 0, 2, 1};
    assert(doe_mtl_commands_render(commands, &pass, draws, 2, NULL) == DOE_MTL_RANGE);
    assert(mock.renders == 0 && view->texture->owner == NULL && pipeline->references == 1);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    commands = commands_new(context); pass.colors[1] = pass.colors[0]; pass.color_count = 2;
    assert(doe_mtl_commands_render(commands, &pass, NULL, 0, NULL) == DOE_MTL_INVALID_ARGUMENT && mock.renders == 0);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    doe_mtl_render_pipeline_release(pipeline); doe_mtl_texture_view_release(view);
    doe_mtl_context_release(context); mock_assert_closed(&mock);
}
static void fetch_bounds_and_faults(void) {
    mock_native mock;
    doe_mtl_context *context = context_new(&mock);
    doe_mtl_texture_view *view = view_new(context, DOE_MTL_RGBA8_UNORM);
    doe_mtl_render_pass_desc pass = pass_new(view);
    doe_mtl_render_pipeline_desc desc = pipeline_desc();
    doe_mtl_vertex_layout layout = {3, 16, 1};
    doe_mtl_vertex_attribute attribute = {0, 3, 0, 31};
    doe_mtl_render_pipeline *pipeline;
    doe_mtl_buffer *buffer = buffer_new(context);
    doe_mtl_buffer_binding binding = {3, buffer, 0, 32};
    doe_mtl_render_draw draw;
    doe_mtl_commands *commands = commands_new(context);
    desc.layouts = &layout; desc.layout_count = 1; desc.attributes = &attribute; desc.attribute_count = 1;
    pipeline = pipeline_new(context, desc); draw = draw_new(pipeline);
    draw.vertex = (doe_mtl_render_bindings){.buffers = &binding, .buffer_count = 1};
    assert(doe_mtl_commands_render(commands, &pass, &draw, 1, NULL) == DOE_MTL_RANGE);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK && mock.renders == 0);
    binding.size = 64; commands = commands_new(context); mock.fail = MOCK_RENDER;
    assert(doe_mtl_commands_render(commands, &pass, &draw, 1, NULL) == DOE_MTL_NATIVE_FAILURE);
    assert(doe_mtl_commands_submit(commands, NULL) == DOE_MTL_NATIVE_FAILURE && mock.commits == 0);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK && !view->texture->poisoned);
    mock.fail = MOCK_NONE; commands = commands_new(context);
    assert(doe_mtl_commands_render(commands, &pass, &draw, 1, NULL) == DOE_MTL_OK);
    assert(doe_mtl_commands_submit(commands, NULL) == DOE_MTL_OK); mock_result(&mock, 5, -9);
    assert(doe_mtl_commands_poll(commands, NULL) == DOE_MTL_EXECUTION_FAILED);
    assert(view->texture->poisoned && buffer->poisoned);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    doe_mtl_render_pipeline_release(pipeline); doe_mtl_buffer_release(buffer);
    doe_mtl_texture_view_release(view); doe_mtl_context_release(context); mock_assert_closed(&mock);
}
/* An empty vertex stream is valid as long as no draw reads it; an empty storage buffer never is. */
static void empty_vertex_stream(void) {
    mock_native mock;
    doe_mtl_context *context = context_new(&mock);
    doe_mtl_texture_view *view = view_new(context, DOE_MTL_RGBA8_UNORM);
    doe_mtl_render_pass_desc pass = pass_new(view);
    doe_mtl_render_pipeline_desc desc = pipeline_desc();
    doe_mtl_vertex_layout layout = {3, 16, 1};
    doe_mtl_vertex_attribute attribute = {0, 3, 0, 31};
    doe_mtl_buffer *buffer = buffer_new(context);
    desc.layouts = &layout; desc.layout_count = 1; desc.attributes = &attribute; desc.attribute_count = 1;
    doe_mtl_render_pipeline *pipeline = pipeline_new(context, desc);
    const struct { uint32_t empty_slot, count; doe_mtl_status status; } cases[] = {
        {3, 0, DOE_MTL_OK}, {3, 1, DOE_MTL_RANGE}, {4, 0, DOE_MTL_RANGE}};
    for (size_t i = 0; i < sizeof(cases) / sizeof(cases[0]); ++i) {
        const bool stream = cases[i].empty_slot == 3;
        const doe_mtl_buffer_binding bindings[2] = {{3, buffer, 0, stream ? 0 : 64}, {4, buffer, 0, stream ? 64 : 0}};
        doe_mtl_render_draw draw = draw_new(pipeline);
        doe_mtl_commands *commands = commands_new(context);
        draw.vertex = (doe_mtl_render_bindings){.buffers = bindings, .buffer_count = 2};
        draw.count = cases[i].count;
        assert(doe_mtl_commands_render(commands, &pass, &draw, 1, NULL) == cases[i].status);
        assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    }
    doe_mtl_render_pipeline_release(pipeline); doe_mtl_buffer_release(buffer);
    doe_mtl_texture_view_release(view); doe_mtl_context_release(context); mock_assert_closed(&mock);
}
static void aliases_devices_and_leases(void) {
    mock_native mock, foreign;
    doe_mtl_context *context = context_new(&mock), *other_context = context_new(&foreign);
    doe_mtl_texture_view *view = view_new(context, DOE_MTL_RGBA8_UNORM);
    doe_mtl_render_pass_desc pass = pass_new(view);
    doe_mtl_render_pipeline *pipeline = pipeline_new(context, pipeline_desc());
    doe_mtl_render_pipeline *other_pipeline = pipeline_new(other_context, pipeline_desc());
    doe_mtl_render_draw draw = draw_new(pipeline);
    doe_mtl_texture_binding texture = {7, view, false};
    doe_mtl_commands *commands = commands_new(context), *other;
    assert(doe_mtl_commands_render(commands, &pass, NULL, 0, NULL) == DOE_MTL_OK);
    other = commands_new(context);
    assert(doe_mtl_commands_render(other, &pass, NULL, 0, NULL) == DOE_MTL_BUSY);
    assert(doe_mtl_commands_release(other) == DOE_MTL_OK);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    commands = commands_new(context);
    assert(doe_mtl_commands_render(commands, &pass, NULL, 0, NULL) == DOE_MTL_OK);
    complete(&mock, commands);
    commands = commands_new(context); draw.fragment.textures = &texture; draw.fragment.texture_count = 1;
    assert(doe_mtl_commands_render(commands, &pass, &draw, 1, NULL) == DOE_MTL_INVALID_ARGUMENT);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK && view->texture->owner == NULL);
    draw = draw_new(other_pipeline); commands = commands_new(context);
    assert(doe_mtl_commands_render(commands, &pass, &draw, 1, NULL) == DOE_MTL_DEVICE_MISMATCH);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    draw = draw_new(pipeline); pipeline->references = UINT32_MAX; commands = commands_new(context);
    assert(doe_mtl_commands_render(commands, &pass, &draw, 1, NULL) == DOE_MTL_RANGE);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK && view->texture->owner == NULL);
    pipeline->references = 1;
    doe_mtl_render_pipeline_release(pipeline); doe_mtl_render_pipeline_release(other_pipeline);
    doe_mtl_texture_view_release(view); doe_mtl_context_release(context); doe_mtl_context_release(other_context);
    mock_assert_closed(&mock); mock_assert_closed(&foreign);
}
static doe_mtl_texture_view *span_new(doe_mtl_texture *texture, uint32_t mip, uint32_t mips, uint32_t layer, uint32_t layers) {
    const doe_mtl_texture_desc *desc = doe_mtl_texture_description(texture);
    const doe_mtl_texture_type type = desc->type == DOE_MTL_TEXTURE_3D ? desc->type :
        layers > 1 ? DOE_MTL_TEXTURE_2D_ARRAY : DOE_MTL_TEXTURE_2D;
    doe_mtl_texture_view_desc vd = {type, desc->format, mip, mips, layer, layers,
        DOE_MTL_SWIZZLE_RED, DOE_MTL_SWIZZLE_GREEN, DOE_MTL_SWIZZLE_BLUE, DOE_MTL_SWIZZLE_ALPHA};
    doe_mtl_texture_view *view = NULL;
    assert(doe_mtl_texture_view_create(texture, &vd, &view, NULL) == DOE_MTL_OK);
    return view;
}
/* A pass may sample the subresources of its own attachment's texture that it
 * does not write (mip generation), and a depth/stencil aspect it only reads. */
static void same_texture_sampling(void) {
    mock_native mock;
    doe_mtl_context *context = context_new(&mock);
    doe_mtl_texture_desc desc = {DOE_MTL_TEXTURE_2D_ARRAY, DOE_MTL_RGBA8_UNORM, 16, 8, 2, 2,
        DOE_MTL_TEXTURE_RENDER_TARGET | DOE_MTL_TEXTURE_SAMPLED | DOE_MTL_TEXTURE_STORAGE, false, 1};
    doe_mtl_texture *texture = NULL;
    assert(doe_mtl_texture_create(context, &desc, &texture, NULL) == DOE_MTL_OK);
    for (uint32_t i = 0; i < 4; ++i) texture->initialized[i] = DOE_MTL_ASPECT_COLOR;
    const struct { uint32_t mip, mips, layer, layers; bool storage; doe_mtl_status expected; } cases[] = {
        {0, 1, 1, 1, false, DOE_MTL_OK}, {1, 1, 0, 1, false, DOE_MTL_OK}, {0, 1, 0, 1, true, DOE_MTL_OK},
        {1, 1, 1, 1, false, DOE_MTL_INVALID_ARGUMENT}, {0, 2, 1, 1, false, DOE_MTL_INVALID_ARGUMENT},
        {1, 1, 0, 2, false, DOE_MTL_INVALID_ARGUMENT}, {1, 1, 1, 1, true, DOE_MTL_INVALID_ARGUMENT}};
    doe_mtl_render_pipeline *pipeline = pipeline_new(context, pipeline_desc());
    doe_mtl_texture_view *target = span_new(texture, 1, 1, 1, 1);
    doe_mtl_render_pass_desc pass = pass_new(target);
    for (size_t i = 0; i < sizeof(cases) / sizeof(cases[0]); ++i) {
        doe_mtl_texture_view *bound = span_new(texture, cases[i].mip, cases[i].mips, cases[i].layer, cases[i].layers);
        doe_mtl_texture_binding binding = {7, bound, cases[i].storage};
        doe_mtl_render_draw draw = draw_new(pipeline);
        draw.fragment.textures = &binding; draw.fragment.texture_count = 1;
        doe_mtl_commands *commands = commands_new(context);
        assert(doe_mtl_commands_render(commands, &pass, &draw, 1, NULL) == cases[i].expected);
        assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
        doe_mtl_texture_view_release(bound);
    }
    doe_mtl_texture_view_release(target); doe_mtl_texture_release(texture); doe_mtl_render_pipeline_release(pipeline);
    /* Each aspect of a combined attachment is admitted by its own read-only
     * flag. A combined-format view samples depth; the X32 view stencil. */
    desc = (doe_mtl_texture_desc){DOE_MTL_TEXTURE_2D, DOE_MTL_DEPTH32_STENCIL8, 16, 8, 1, 1,
        DOE_MTL_TEXTURE_RENDER_TARGET | DOE_MTL_TEXTURE_SAMPLED, true, 1};
    assert(doe_mtl_texture_create(context, &desc, &texture, NULL) == DOE_MTL_OK);
    texture->initialized[0] = DOE_MTL_ASPECT_DEPTH | DOE_MTL_ASPECT_STENCIL;
    doe_mtl_render_pipeline_desc depth_desc = pipeline_desc();
    depth_desc.color_count = 0;
    depth_desc.depth_stencil.depth_format = depth_desc.depth_stencil.stencil_format = DOE_MTL_DEPTH32_STENCIL8;
    pipeline = pipeline_new(context, depth_desc);
    doe_mtl_texture_view *attached = span_new(texture, 0, 1, 0, 1), *stencil = NULL;
    doe_mtl_texture_view_desc span = {DOE_MTL_TEXTURE_2D, DOE_MTL_X32_STENCIL8, 0, 1, 0, 1,
        DOE_MTL_SWIZZLE_RED, DOE_MTL_SWIZZLE_GREEN, DOE_MTL_SWIZZLE_BLUE, DOE_MTL_SWIZZLE_ALPHA};
    assert(doe_mtl_texture_view_create(texture, &span, &stencil, NULL) == DOE_MTL_OK);
    for (unsigned i = 0; i < 8; ++i) {
        const bool depth_read_only = i & 1u, stencil_read_only = i & 2u, reads_stencil = i & 4u;
        doe_mtl_render_pass_desc reading = {
            .depth = {.view = attached, .load = DOE_MTL_LOAD, .store = DOE_MTL_STORE, .read_only = depth_read_only},
            .stencil = {.view = attached, .load = DOE_MTL_LOAD, .store = DOE_MTL_STORE, .read_only = stencil_read_only}};
        doe_mtl_texture_binding binding = {7, reads_stencil ? stencil : attached, false};
        doe_mtl_render_draw draw = draw_new(pipeline);
        draw.fragment.textures = &binding; draw.fragment.texture_count = 1;
        doe_mtl_commands *commands = commands_new(context);
        assert(doe_mtl_commands_render(commands, &reading, &draw, 1, NULL) ==
            ((reads_stencil ? stencil_read_only : depth_read_only) ? DOE_MTL_OK : DOE_MTL_INVALID_ARGUMENT));
        assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    }
    doe_mtl_texture_view_release(stencil); doe_mtl_texture_view_release(attached);
    doe_mtl_texture_release(texture); doe_mtl_render_pipeline_release(pipeline);
    doe_mtl_context_release(context); mock_assert_closed(&mock);
}
static void index_and_attachment_ranges(void) {
    mock_native mock;
    doe_mtl_context *context = context_new(&mock);
    doe_mtl_texture_view *view = view_new(context, DOE_MTL_RGBA8_UNORM);
    doe_mtl_render_pass_desc pass = pass_new(view);
    doe_mtl_render_pipeline *pipeline = pipeline_new(context, pipeline_desc());
    doe_mtl_render_draw draw = draw_new(pipeline);
    doe_mtl_buffer *buffer = buffer_new(context);
    doe_mtl_commands *commands = commands_new(context);
    draw.index_buffer = buffer; draw.index_type = 1; draw.index_offset = 1020;
    assert(doe_mtl_commands_render(commands, &pass, &draw, 1, NULL) == DOE_MTL_RANGE);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    commands = commands_new(context); draw.index_offset = 2;
    assert(doe_mtl_commands_render(commands, &pass, &draw, 1, NULL) == DOE_MTL_ALIGNMENT);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    commands = commands_new(context); draw.index_offset = 0; draw.first_vertex = 3;
    assert(doe_mtl_commands_render(commands, &pass, &draw, 1, NULL) == DOE_MTL_INVALID_ARGUMENT);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK && mock.renders == 0);
    commands = commands_new(context); pass.colors[0].view = NULL;
    assert(doe_mtl_commands_render(commands, &pass, NULL, 0, NULL) == DOE_MTL_INVALID_ARGUMENT);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    doe_mtl_render_pipeline_release(pipeline); doe_mtl_buffer_release(buffer);
    doe_mtl_texture_view_release(view); doe_mtl_context_release(context); mock_assert_closed(&mock);
}
static void coverage_and_empty_raster(void) {
    mock_native mock;
    doe_mtl_context *context = context_new(&mock);
    doe_mtl_render_pipeline_desc desc = pipeline_desc();
    doe_mtl_render_pipeline *pipeline = (void *)&mock;
    desc.sample_count = 4;
    desc.alpha_to_coverage = true;
    desc.override_sample_mask = true;
    desc.sample_mask = 15;
    pipeline = pipeline_new(context, desc);
    assert(mock.render_pipeline_desc.alpha_to_coverage && mock.render_pipeline_desc.sample_mask == 15);
    doe_mtl_render_pipeline_release(pipeline);
    unsigned created = mock.created;
    pipeline = (void *)&mock;
    desc.sample_mask = 5;
    assert(doe_mtl_render_pipeline_create(context, &desc, &pipeline, NULL) == DOE_MTL_UNSUPPORTED);
    assert(pipeline == (void *)&mock && mock.created == created);
    desc.sample_mask = UINT32_MAX;
    desc.sample_count = 1;
    assert(doe_mtl_render_pipeline_create(context, &desc, &pipeline, NULL) == DOE_MTL_INVALID_ARGUMENT);
    assert(pipeline == (void *)&mock && mock.created == created);
    desc.alpha_to_coverage = false;
    pipeline = pipeline_new(context, desc);
    doe_mtl_texture_view *view = view_new(context, DOE_MTL_RGBA8_UNORM);
    doe_mtl_render_pass_desc pass = pass_new(view);
    doe_mtl_render_draw draws[2] = {draw_new(pipeline), draw_new(pipeline)};
    draws[0].viewport_enabled = true;
    draws[0].viewport = (doe_mtl_viewport){16, 0, 0, 8, 0, 1};
    draws[1].scissor_enabled = true;
    draws[1].scissor = (doe_mtl_scissor){0, 8, 16, 0};
    doe_mtl_commands *commands = commands_new(context);
    assert(doe_mtl_commands_render(commands, &pass, draws, 2, NULL) == DOE_MTL_OK);
    assert(mock.render_draw_count == 2 && mock.render_draws[0].values.viewport.width == 0);
    assert(mock.render_draws[1].values.scissor.height == 0);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    doe_mtl_texture_view_release(view);
    doe_mtl_render_pipeline_release(pipeline);
    doe_mtl_context_release(context);
    mock_assert_closed(&mock);
}
static void viewport_device_bounds(void) {
    mock_native mock;
    doe_mtl_context *context = context_new(&mock);
    doe_mtl_render_pipeline *pipeline = pipeline_new(context, pipeline_desc());
    doe_mtl_texture_view *view = view_new(context, DOE_MTL_RGBA8_UNORM);
    doe_mtl_render_pass_desc pass = pass_new(view);
    const doe_mtl_viewport accepted[] = {{-4,-4,16,16,0,1},{32,32,8,8,0,1},
        {32,32,0,8,0,1},{1,1,8,0,0,1},{-32768,0,16384,8,0,1},{32766,0,1,8,0,1}};
    doe_mtl_render_draw draw = draw_new(pipeline);
    draw.viewport_enabled = true;
    for (size_t i = 0; i < sizeof(accepted)/sizeof(*accepted); ++i) {
        draw.viewport = accepted[i];
        doe_mtl_commands *commands = commands_new(context);
        unsigned renders = mock.renders;
        assert(doe_mtl_commands_render(commands, &pass, &draw, 1, NULL) == DOE_MTL_OK);
        assert(mock.renders == renders + 1 && mock.render_draws[0].values.viewport.x == accepted[i].x);
        assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    }
    const doe_mtl_viewport rejected[] = {{0,0,-1,8,0,1},{NAN,0,8,8,0,1},{0,0,INFINITY,8,0,1},
        {0,0,8,8,-0.1,1},{0,0,8,8,0.9,0.1},{0,0,16385,8,0,1},
        {-32769,0,8,8,0,1},{32768,0,0,8,0,1},{32766,0,2,8,0,1}};
    doe_mtl_render_draw draws[2] = {draw,draw};
    draws[0].viewport = accepted[0];
    for (size_t i = 0; i < sizeof(rejected)/sizeof(*rejected); ++i) {
        draws[1].viewport = rejected[i];
        doe_mtl_commands *commands = commands_new(context);
        unsigned renders = mock.renders;
        assert(doe_mtl_commands_render(commands, &pass, draws, 2, NULL) == DOE_MTL_RANGE);
        assert(mock.renders == renders); /* Entire pass preflight precedes native mutation. */
        assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    }
    doe_mtl_texture_view_release(view); doe_mtl_render_pipeline_release(pipeline);
    doe_mtl_context_release(context); mock_assert_closed(&mock);
}
/* A 3D color view renders one slice. Its mip has one initialization bit, so
 * only a defined mip is attachable and a discard zeroes just its own slice. */
static void volume_slices(void) {
    mock_native mock;
    doe_mtl_context *context = context_new(&mock);
    doe_mtl_texture_desc desc = {DOE_MTL_TEXTURE_3D, DOE_MTL_RGBA8_UNORM, 16, 8, 4, 2,
        DOE_MTL_TEXTURE_RENDER_TARGET | DOE_MTL_TEXTURE_SAMPLED | DOE_MTL_TEXTURE_COPY_DST, false, 1};
    doe_mtl_texture *texture = NULL;
    assert(doe_mtl_texture_create(context, &desc, &texture, NULL) == DOE_MTL_OK);
    doe_mtl_texture_view *mips[2] = {span_new(texture, 0, 1, 0, 1), span_new(texture, 1, 1, 0, 1)};
    const struct { uint32_t mip, first, second; doe_mtl_load_action load; bool initialized; doe_mtl_status expected; } cases[] = {
        {0, 1, 3, DOE_MTL_CLEAR, true, DOE_MTL_OK}, {0, 0, 2, DOE_MTL_LOAD, true, DOE_MTL_OK},
        {1, 0, 1, DOE_MTL_CLEAR, true, DOE_MTL_OK}, {0, 2, 2, DOE_MTL_CLEAR, true, DOE_MTL_INVALID_ARGUMENT},
        {0, 0, 4, DOE_MTL_CLEAR, true, DOE_MTL_RANGE}, {1, 0, 2, DOE_MTL_CLEAR, true, DOE_MTL_RANGE},
        {0, 0, 1, DOE_MTL_LOAD_DISCARD, true, DOE_MTL_UNSUPPORTED},
        {0, 0, 1, DOE_MTL_CLEAR, false, DOE_MTL_UNINITIALIZED}};
    for (size_t i = 0; i < sizeof(cases) / sizeof(cases[0]); ++i) {
        doe_mtl_render_pass_desc pass = pass_new(mips[cases[i].mip]);
        texture->initialized[0] = texture->initialized[1] = cases[i].initialized ? DOE_MTL_ASPECT_COLOR : 0;
        pass.color_count = 2;
        pass.colors[1] = pass.colors[0];
        pass.colors[0].load = pass.colors[1].load = cases[i].load;
        pass.colors[0].depth_slice = cases[i].first; pass.colors[1].depth_slice = cases[i].second;
        doe_mtl_commands *commands = commands_new(context);
        const unsigned renders = mock.renders;
        assert(doe_mtl_commands_render(commands, &pass, NULL, 0, NULL) == cases[i].expected);
        assert(mock.renders == renders + (cases[i].expected == DOE_MTL_OK));
        if (cases[i].expected == DOE_MTL_OK) assert(mock.render_pass.colors[0].depth_plane == cases[i].first &&
            mock.render_pass.colors[1].depth_plane == cases[i].second);
        assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    }
    texture->initialized[0] = DOE_MTL_ASPECT_COLOR;
    doe_mtl_render_pass_desc pass = pass_new(mips[0]);
    pass.color_count = 2;
    pass.colors[1] = pass.colors[0];
    pass.colors[1].depth_slice = 3; pass.colors[1].store = DOE_MTL_STORE_DISCARD;
    doe_mtl_commands *commands = commands_new(context);
    const unsigned renders = mock.renders;
    assert(doe_mtl_commands_render(commands, &pass, NULL, 0, NULL) == DOE_MTL_OK && mock.renders == renders + 2);
    const doe_mtl_native_render_attachment *zeroed = &mock.render_pass.colors[1];
    assert(mock.render_pass.colors[0].texture == NULL && zeroed->texture != NULL && zeroed->depth_plane == 3);
    assert(zeroed->load == DOE_MTL_CLEAR && zeroed->store == DOE_MTL_STORE && zeroed->color.red == 0 && zeroed->color.alpha == 0);
    assert(doe_mtl_texture_aspect_initialized(commands, mips[0], DOE_MTL_ASPECT_COLOR));
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    /* A layered view has no slice to select. */
    doe_mtl_texture_view *flat = view_new(context, DOE_MTL_RGBA8_UNORM);
    pass = pass_new(flat); pass.colors[0].depth_slice = 1;
    commands = commands_new(context);
    assert(doe_mtl_commands_render(commands, &pass, NULL, 0, NULL) == DOE_MTL_RANGE);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    doe_mtl_texture_view_release(flat); doe_mtl_texture_view_release(mips[0]); doe_mtl_texture_view_release(mips[1]);
    doe_mtl_texture_release(texture); doe_mtl_context_release(context); mock_assert_closed(&mock);
}
int main(void) {
    viewport_device_bounds();
    dual_source();
    coverage_and_empty_raster();
    constructors(); clear_load_store(); attachment_subresource(); mixed_draw_lifetime(); fragment_depth_range(); depth_stencil();
    preflight_atomicity(); fetch_bounds_and_faults(); empty_vertex_stream();
    aliases_devices_and_leases(); same_texture_sampling(); volume_slices(); index_and_attachment_ranges();
    puts("Metal render ownership controls: 13 groups passed; no shader/raster/GPU execution");
    return 0;
}
