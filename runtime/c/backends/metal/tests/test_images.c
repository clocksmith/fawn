/* SPDX-License-Identifier: MIT
 * Native-call ownership controls only: no pixel or shader execution model. */
#include "mock_native.h"
#include "../src/texture_internal.h"
#include <assert.h>
#include <math.h>
#include <stdio.h>

static doe_mtl_context *context_open(mock_native *mock) {
    doe_mtl_context *context = NULL;
    assert(doe_mtl_context_open(mock_driver(mock), &context, NULL) == DOE_MTL_OK);
    return context;
}
static doe_mtl_buffer *buffer_new(doe_mtl_context *context, uint64_t size, doe_mtl_memory memory) {
    doe_mtl_buffer *buffer = NULL;
    assert(doe_mtl_buffer_create(context, size, memory, &buffer, NULL) == DOE_MTL_OK);
    return buffer;
}
static doe_mtl_commands *commands_new(doe_mtl_context *context) {
    doe_mtl_commands *commands = NULL;
    assert(doe_mtl_commands_create(context, &commands, NULL) == DOE_MTL_OK);
    return commands;
}
static doe_mtl_texture_desc image_desc(void) {
    const doe_mtl_texture_desc desc = {DOE_MTL_TEXTURE_2D_ARRAY, DOE_MTL_RGBA8_UNORM,
        4, 2, 2, 2, DOE_MTL_TEXTURE_COPY_SRC | DOE_MTL_TEXTURE_COPY_DST |
        DOE_MTL_TEXTURE_SAMPLED | DOE_MTL_TEXTURE_STORAGE, true, 1};
    return desc;
}
static doe_mtl_texture *image_new(doe_mtl_context *context, doe_mtl_texture_desc desc) {
    doe_mtl_texture *texture = NULL;
    assert(doe_mtl_texture_create(context, &desc, &texture, NULL) == DOE_MTL_OK);
    return texture;
}
static doe_mtl_texture_view_desc view_desc(void) {
    const doe_mtl_texture_view_desc desc = {DOE_MTL_TEXTURE_2D_ARRAY, DOE_MTL_RGBA8_UNORM,
        0, 1, 0, 2, DOE_MTL_SWIZZLE_RED, DOE_MTL_SWIZZLE_GREEN, DOE_MTL_SWIZZLE_BLUE, DOE_MTL_SWIZZLE_ALPHA};
    return desc;
}
static doe_mtl_sampler_desc sampler_desc(void) {
    const doe_mtl_sampler_desc desc = {DOE_MTL_FILTER_LINEAR, DOE_MTL_FILTER_LINEAR,
        DOE_MTL_FILTER_LINEAR, DOE_MTL_ADDRESS_CLAMP, DOE_MTL_ADDRESS_REPEAT, DOE_MTL_ADDRESS_MIRROR,
        0.25f, 4.5f, 0, 4};
    return desc;
}
static doe_mtl_pipeline *pipeline_new(doe_mtl_context *context) {
    const doe_mtl_pipeline_desc desc = {"kernel", 6, "main", {2, 1, 1}, UINT32_MAX, NULL};
    doe_mtl_pipeline *pipeline = NULL;
    assert(doe_mtl_pipeline_create(context, &desc, &pipeline, NULL) == DOE_MTL_OK);
    return pipeline;
}
static void complete(mock_native *mock, doe_mtl_commands *commands) {
    assert(doe_mtl_commands_submit(commands, NULL) == DOE_MTL_OK);
    mock_result(mock, 4, 0);
    assert(doe_mtl_commands_poll(commands, NULL) == DOE_MTL_OK);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
}
static void factory_rollback(void) {
    mock_native mock;
    doe_mtl_context *context = context_open(&mock);
    doe_mtl_texture_desc desc = image_desc();
    doe_mtl_texture *texture = (void *)&mock, *valid;
    doe_mtl_texture_view *view = (void *)&mock;
    doe_mtl_sampler *sampler = (void *)&mock;
    doe_mtl_texture_view_desc vd = view_desc();
    doe_mtl_sampler_desc sd = sampler_desc();
    unsigned live = mock.live;
    mock.fail = MOCK_TEXTURE;
    assert(doe_mtl_texture_create(context, &desc, &texture, NULL) == DOE_MTL_NATIVE_FAILURE);
    assert(texture == (void *)&mock && mock.live == live && context->references == 1);
    mock.fail = MOCK_NONE;
    valid = image_new(context, desc);
    live = mock.live;
    mock.fail = MOCK_VIEW;
    assert(doe_mtl_texture_view_create(valid, &vd, &view, NULL) == DOE_MTL_NATIVE_FAILURE);
    assert(view == (void *)&mock && mock.live == live && valid->references == 1);
    mock.fail = MOCK_SAMPLER;
    assert(doe_mtl_sampler_create(context, &sd, &sampler, NULL) == DOE_MTL_NATIVE_FAILURE);
    assert(sampler == (void *)&mock && mock.live == live);
    doe_mtl_texture_release(valid);
    doe_mtl_context_release(context);
    mock_assert_closed(&mock);
}
static void descriptor_validation(void) {
    mock_native mock;
    doe_mtl_context *context = context_open(&mock);
    doe_mtl_texture_desc desc = image_desc();
    doe_mtl_texture *texture = NULL;
    doe_mtl_texture_view_desc vd = view_desc();
    doe_mtl_texture_view *view = NULL;
    doe_mtl_sampler_desc sd = sampler_desc();
    doe_mtl_sampler *sampler = NULL;
    doe_mtl_format_info format;
    assert(doe_mtl_texture_format_info(DOE_MTL_BC1_RGBA, &format) == DOE_MTL_OK);
    assert(format.block_width == 4 && format.block_bytes == 8 && format.compressed);
    assert(doe_mtl_texture_format_info((doe_mtl_format)9999, &format) == DOE_MTL_UNSUPPORTED);
    desc.type = DOE_MTL_TEXTURE_CUBE;
    assert(doe_mtl_texture_create(context, &desc, &texture, NULL) == DOE_MTL_RANGE);
    desc = image_desc(); desc.mip_levels = 32;
    assert(doe_mtl_texture_create(context, &desc, &texture, NULL) == DOE_MTL_RANGE);
    desc = image_desc(); desc.format = DOE_MTL_RGBA8_SRGB;
    assert(doe_mtl_texture_create(context, &desc, &texture, NULL) == DOE_MTL_UNSUPPORTED);
    desc = image_desc(); desc.allow_format_views = false;
    texture = image_new(context, desc);
    vd.format = DOE_MTL_RGBA8_SRGB;
    assert(doe_mtl_texture_view_create(texture, &vd, &view, NULL) == DOE_MTL_UNSUPPORTED);
    vd = view_desc(); vd.base_layer = UINT32_MAX;
    assert(doe_mtl_texture_view_create(texture, &vd, &view, NULL) == DOE_MTL_RANGE);
    vd = view_desc(); vd.red = (doe_mtl_swizzle)-1;
    assert(doe_mtl_texture_view_create(texture, &vd, &view, NULL) == DOE_MTL_INVALID_ARGUMENT);
    vd = view_desc(); vd.red = DOE_MTL_SWIZZLE_BLUE;
    context->caps.texture_swizzle = false;
    assert(doe_mtl_texture_view_create(texture, &vd, &view, NULL) == DOE_MTL_UNSUPPORTED);
    vd = view_desc();
    assert(doe_mtl_texture_view_create(texture, &vd, &view, NULL) == DOE_MTL_OK);
    doe_mtl_texture_view_release(view);
    context->caps.texture_swizzle = true;
    sd.max_lod = NAN;
    assert(doe_mtl_sampler_create(context, &sd, &sampler, NULL) == DOE_MTL_INVALID_ARGUMENT);
    sd = sampler_desc(); sd.min_filter = DOE_MTL_FILTER_NEAREST;
    assert(doe_mtl_sampler_create(context, &sd, &sampler, NULL) == DOE_MTL_INVALID_ARGUMENT);
    sd = sampler_desc(); sd.compare = 8;
    assert(doe_mtl_sampler_create(context, &sd, &sampler, NULL) == DOE_MTL_INVALID_ARGUMENT);
    doe_mtl_texture_release(texture);
    doe_mtl_context_release(context);
    mock_assert_closed(&mock);
}
static void mixed_dispatch_lifetime(void) {
    mock_native mock;
    doe_mtl_context *context = context_open(&mock);
    doe_mtl_texture *texture = image_new(context, image_desc());
    doe_mtl_texture_view *view = NULL;
    doe_mtl_sampler *sampler = NULL;
    doe_mtl_texture_view_desc vd = view_desc();
    doe_mtl_sampler_desc sd = sampler_desc();
    doe_mtl_buffer *buffer = buffer_new(context, 1024, DOE_MTL_SHARED);
    doe_mtl_pipeline *pipeline = pipeline_new(context);
    doe_mtl_commands *commands = commands_new(context);
    doe_mtl_texture_region region = {0, 0, 0, 0, 4, 2, 2};
    doe_mtl_texture_binding tb;
    doe_mtl_sampler_binding sb;
    doe_mtl_buffer_binding bb = {3, buffer, 0, 16};
    assert(doe_mtl_texture_view_create(texture, &vd, &view, NULL) == DOE_MTL_OK);
    assert(doe_mtl_sampler_create(context, &sd, &sampler, NULL) == DOE_MTL_OK);
    tb = (doe_mtl_texture_binding){127, view, true};
    sb = (doe_mtl_sampler_binding){15, sampler};
    assert(doe_mtl_commands_upload_texture(commands, buffer,
        (doe_mtl_texture_buffer_layout){0}, texture, region, NULL) == DOE_MTL_OK);
    assert(mock.image_to.bytes_per_row == 256 && mock.image_to.bytes_per_image == 512);
    assert(doe_mtl_commands_dispatch_resources(commands, pipeline, &bb, 1,
        &tb, 1, &sb, 1, (doe_mtl_dimensions){2, 3, 1}, 2, NULL) == DOE_MTL_OK);
    assert(mock.resources.textures[127] == view->native && mock.resources.texture_count == 128);
    assert(mock.resources.samplers[15] == sampler->native && mock.resources.sampler_count == 16);
    assert(mock.bindings[3].buffer == buffer->native && mock.repeat == 2);
    assert(doe_mtl_commands_submit(commands, NULL) == DOE_MTL_OK);
    doe_mtl_texture_release(texture); doe_mtl_texture_view_release(view); doe_mtl_sampler_release(sampler);
    doe_mtl_buffer_release(buffer); doe_mtl_pipeline_release(pipeline); doe_mtl_context_release(context);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_BUSY && mock.closes == 0);
    mock_result(&mock, 0, 0);
    assert(doe_mtl_commands_poll(commands, NULL) == DOE_MTL_COMPLETION_UNKNOWN && mock.closes == 0);
    mock_result(&mock, 4, 0);
    assert(doe_mtl_commands_poll(commands, NULL) == DOE_MTL_OK);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    mock_assert_closed(&mock);
}
static void mip_layer_initialization(void) {
    mock_native mock;
    doe_mtl_context *context = context_open(&mock);
    doe_mtl_texture *texture = image_new(context, image_desc());
    doe_mtl_buffer *buffer = buffer_new(context, 1024, DOE_MTL_SHARED);
    doe_mtl_commands *commands = commands_new(context);
    doe_mtl_texture_region region = {0, 0, 0, 1, 4, 2, 1};
    assert(doe_mtl_commands_upload_texture(commands, buffer,
        (doe_mtl_texture_buffer_layout){0}, texture, region, NULL) == DOE_MTL_OK);
    assert(!texture->initialized[1]);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    assert(!texture->initialized[1] && texture->owner == NULL);
    commands = commands_new(context);
    assert(doe_mtl_commands_upload_texture(commands, buffer,
        (doe_mtl_texture_buffer_layout){0}, texture, region, NULL) == DOE_MTL_OK);
    complete(&mock, commands);
    assert(!texture->initialized[0] && texture->initialized[1] && !texture->initialized[3]);
    commands = commands_new(context); region.mip = 1; region.width = 2; region.height = 1;
    assert(doe_mtl_commands_read_texture_aspect_prepared(commands, texture, region, DOE_MTL_TRANSFER_ALL, buffer,
        (doe_mtl_texture_buffer_layout){0}, NULL) == DOE_MTL_UNINITIALIZED);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    commands = commands_new(context); region.mip = 0; region.width = 1;
    assert(doe_mtl_commands_upload_texture(commands, buffer,
        (doe_mtl_texture_buffer_layout){0}, texture, region, NULL) == DOE_MTL_OK);
    complete(&mock, commands);
    commands = commands_new(context); region.z = 0;
    assert(doe_mtl_commands_upload_texture(commands, buffer,
        (doe_mtl_texture_buffer_layout){0}, texture, region, NULL) == DOE_MTL_UNINITIALIZED);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    doe_mtl_buffer_release(buffer); doe_mtl_texture_release(texture); doe_mtl_context_release(context);
    mock_assert_closed(&mock);
}
/* Reading a mip that was never written clears it first, so the reader sees zeros. */
static void prepared_read_initializes(void) {
    mock_native mock;
    doe_mtl_context *context = context_open(&mock);
    doe_mtl_texture_desc desc = image_desc();
    desc.usage |= DOE_MTL_TEXTURE_RENDER_TARGET;
    doe_mtl_texture *texture = image_new(context, desc);
    doe_mtl_buffer *buffer = buffer_new(context, 1024, DOE_MTL_SHARED);
    doe_mtl_commands *commands = commands_new(context);
    const doe_mtl_texture_region region = {0, 0, 0, 0, 4, 2, 1};
    mock.fail = MOCK_RENDER; /* No read is recorded when the clear fails: the clear goes first. */
    assert(doe_mtl_commands_read_texture_aspect_prepared(commands, texture, region, DOE_MTL_TRANSFER_ALL, buffer,
        (doe_mtl_texture_buffer_layout){0}, NULL) == DOE_MTL_NATIVE_FAILURE);
    assert(mock.reads == 0);
    mock.fail = MOCK_NONE;
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    commands = commands_new(context);
    assert(doe_mtl_commands_read_texture_aspect_prepared(commands, texture, region, DOE_MTL_TRANSFER_ALL, buffer,
        (doe_mtl_texture_buffer_layout){0}, NULL) == DOE_MTL_OK);
    complete(&mock, commands);
    assert(texture->initialized[0] && !texture->initialized[1]);
    doe_mtl_buffer_release(buffer); doe_mtl_texture_release(texture); doe_mtl_context_release(context);
    mock_assert_closed(&mock);
}
static void copies_and_padding(void) {
    mock_native mock;
    doe_mtl_context *context = context_open(&mock);
    doe_mtl_texture *source = image_new(context, image_desc());
    doe_mtl_texture *destination = image_new(context, image_desc());
    doe_mtl_buffer *staging = buffer_new(context, 1024, DOE_MTL_SHARED);
    doe_mtl_buffer *readback = buffer_new(context, 784, DOE_MTL_PRIVATE);
    doe_mtl_commands *commands = commands_new(context);
    doe_mtl_texture_region region = {0, 0, 0, 0, 4, 2, 2};
    assert(doe_mtl_commands_upload_texture(commands, staging,
        (doe_mtl_texture_buffer_layout){0}, source, region, NULL) == DOE_MTL_OK);
    assert(doe_mtl_commands_copy_texture_prepared(commands, source, region, destination, region, NULL) == DOE_MTL_OK);
    assert(doe_mtl_commands_read_texture_aspect_prepared(commands, destination, region, DOE_MTL_TRANSFER_ALL, readback,
        (doe_mtl_texture_buffer_layout){0}, NULL) == DOE_MTL_OK);
    complete(&mock, commands);
    assert(destination->initialized[0] && destination->initialized[1] && !readback->initialized);
    commands = commands_new(context);
    assert(doe_mtl_commands_copy_texture_prepared(commands, source, region, source, region, NULL) == DOE_MTL_RANGE);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    commands = commands_new(context);
    assert(doe_mtl_commands_read_texture_aspect_prepared(commands, source, region, DOE_MTL_TRANSFER_ALL, staging,
        (doe_mtl_texture_buffer_layout){4, 16, 0}, NULL) == DOE_MTL_ALIGNMENT);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    commands = commands_new(context);
    assert(doe_mtl_commands_read_texture_aspect_prepared(commands, source, region, DOE_MTL_TRANSFER_ALL, staging,
        (doe_mtl_texture_buffer_layout){UINT64_MAX, 256, UINT32_MAX}, NULL) == DOE_MTL_ALIGNMENT);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    doe_mtl_buffer_release(staging); doe_mtl_buffer_release(readback);
    doe_mtl_texture_release(source); doe_mtl_texture_release(destination); doe_mtl_context_release(context);
    mock_assert_closed(&mock);
}
static void compressed_and_volume(void) {
    mock_native mock;
    doe_mtl_context *context = context_open(&mock);
    doe_mtl_texture_desc desc = image_desc();
    doe_mtl_texture *texture;
    doe_mtl_buffer *buffer = buffer_new(context, 2048, DOE_MTL_SHARED);
    doe_mtl_commands *commands;
    doe_mtl_texture_region region = {0, 0, 0, 0, 7, 5, 1};
    desc.width = 7; desc.height = 5; desc.format = DOE_MTL_BC1_RGBA;
    desc.usage = DOE_MTL_TEXTURE_COPY_SRC | DOE_MTL_TEXTURE_COPY_DST | DOE_MTL_TEXTURE_SAMPLED;
    texture = image_new(context, desc);
    commands = commands_new(context);
    assert(doe_mtl_commands_upload_texture(commands, buffer,
        (doe_mtl_texture_buffer_layout){0}, texture, region, NULL) == DOE_MTL_OK);
    assert(mock.image_to.bytes_per_row == 256 && mock.image_to.bytes_per_image == 512);
    complete(&mock, commands);
    commands = commands_new(context); region.x = 1; region.width = 4;
    assert(doe_mtl_commands_read_texture_aspect_prepared(commands, texture, region, DOE_MTL_TRANSFER_ALL, buffer,
        (doe_mtl_texture_buffer_layout){0}, NULL) == DOE_MTL_ALIGNMENT);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    commands = commands_new(context); region = (doe_mtl_texture_region){0,0,0,0,8,8,1};
    assert(doe_mtl_commands_read_texture_aspect_prepared(commands, texture, region, DOE_MTL_TRANSFER_ALL, buffer,
        (doe_mtl_texture_buffer_layout){0}, NULL) == DOE_MTL_OK);
    assert(mock.image_from.region.width == 7 && mock.image_from.region.height == 5 &&
        mock.image_from.bytes_per_image == 512);
    complete(&mock, commands);
    doe_mtl_texture_release(texture);
    desc.type = DOE_MTL_TEXTURE_3D; desc.depth_or_layers = 2;
    texture = image_new(context, desc);
    commands = commands_new(context); region.depth_or_layers = 2;
    assert(doe_mtl_commands_upload_texture(commands, buffer,
        (doe_mtl_texture_buffer_layout){.rows_per_image=3}, texture, region, NULL) == DOE_MTL_OK);
    assert(mock.image_to.volume && mock.image_to.region.width == 7 && mock.image_to.region.height == 5 &&
        mock.image_to.region.depth_or_layers == 2 && mock.image_to.bytes_per_image == 768);
    complete(&mock, commands);
    doe_mtl_texture_release(texture);
    desc = image_desc(); desc.type = DOE_MTL_TEXTURE_3D;
    texture = image_new(context, desc);
    commands = commands_new(context); region = (doe_mtl_texture_region){0, 0, 0, 0, 4, 2, 2};
    assert(doe_mtl_commands_upload_texture(commands, buffer,
        (doe_mtl_texture_buffer_layout){0}, texture, region, NULL) == DOE_MTL_OK);
    assert(mock.image_to.volume);
    complete(&mock, commands);
    assert(texture->subresource_count == 2 && texture->initialized[0] && !texture->initialized[1]);
    doe_mtl_texture_release(texture); doe_mtl_buffer_release(buffer); doe_mtl_context_release(context);
    mock_assert_closed(&mock);
}
static void oversized_compressed_stride(void) {
    mock_native mock;
    doe_mtl_context *context = context_open(&mock);
    doe_mtl_texture_desc desc = image_desc();
    desc.width = 8; desc.height = 8; desc.format = DOE_MTL_BC1_RGBA;
    desc.usage = DOE_MTL_TEXTURE_COPY_SRC | DOE_MTL_TEXTURE_COPY_DST;
    doe_mtl_texture *texture = image_new(context, desc);
    context->caps.max_texture_2d = 128;
    const uint32_t pitch = 512;
    doe_mtl_buffer *buffer = buffer_new(context, pitch * 5 + 16, DOE_MTL_SHARED);
    doe_mtl_commands *commands = commands_new(context);
    doe_mtl_texture_region region = {0,0,0,0,8,8,2};
    assert(doe_mtl_commands_upload_texture(commands, buffer,
        (doe_mtl_texture_buffer_layout){0,pitch,4}, texture, region, NULL) == DOE_MTL_OK);
    assert(mock.uploads == 4);
    assert(mock.image_to.buffer_offset == pitch * 5 && mock.image_to.bytes_per_row == 16);
    assert(mock.image_to.region.y == 4 && mock.image_to.region.height == 4 &&
        mock.image_to.region.z == 1 && mock.image_to.region.depth_or_layers == 1);
    assert(doe_mtl_commands_read_texture_aspect_prepared(commands, texture, region, DOE_MTL_TRANSFER_ALL, buffer,
        (doe_mtl_texture_buffer_layout){0,pitch,4}, NULL) == DOE_MTL_OK);
    assert(mock.reads == 4 && mock.image_from.buffer_offset == pitch * 5);
    complete(&mock, commands);
    doe_mtl_buffer *short_buffer = buffer_new(context, pitch * 5 + 15, DOE_MTL_SHARED);
    commands = commands_new(context);
    assert(doe_mtl_commands_read_texture_aspect_prepared(commands, texture, region, DOE_MTL_TRANSFER_ALL, short_buffer,
        (doe_mtl_texture_buffer_layout){0,pitch,4}, NULL) == DOE_MTL_RANGE);
    assert(mock.reads == 4 && doe_mtl_commands_release(commands) == DOE_MTL_OK);
    doe_mtl_buffer_release(short_buffer);
    doe_mtl_buffer_release(buffer); doe_mtl_texture_release(texture);
    doe_mtl_context_release(context); mock_assert_closed(&mock);
}
static void failures_and_busy(void) {
    mock_native mock;
    doe_mtl_context *context = context_open(&mock);
    doe_mtl_texture *texture = image_new(context, image_desc());
    doe_mtl_buffer *buffer = buffer_new(context, 1024, DOE_MTL_SHARED);
    doe_mtl_commands *commands = commands_new(context), *other;
    doe_mtl_texture_region region = {0, 0, 0, 0, 4, 2, 2};
    assert(doe_mtl_commands_upload_texture(commands, buffer,
        (doe_mtl_texture_buffer_layout){0}, texture, region, NULL) == DOE_MTL_OK);
    other = commands_new(context);
    assert(doe_mtl_commands_copy_texture_prepared(other, texture, region, texture, region, NULL) == DOE_MTL_BUSY);
    assert(doe_mtl_commands_release(other) == DOE_MTL_OK);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    commands = commands_new(context); mock.fail = MOCK_UPLOAD_IMAGE;
    assert(doe_mtl_commands_upload_texture(commands, buffer,
        (doe_mtl_texture_buffer_layout){0}, texture, region, NULL) == DOE_MTL_NATIVE_FAILURE);
    assert(doe_mtl_commands_submit(commands, NULL) == DOE_MTL_NATIVE_FAILURE && mock.commits == 0);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK && !texture->poisoned);
    mock.fail = MOCK_NONE; commands = commands_new(context);
    assert(doe_mtl_commands_upload_texture(commands, buffer,
        (doe_mtl_texture_buffer_layout){0}, texture, region, NULL) == DOE_MTL_OK);
    assert(doe_mtl_commands_submit(commands, NULL) == DOE_MTL_OK);
    mock_result(&mock, 5, -88);
    assert(doe_mtl_commands_poll(commands, NULL) == DOE_MTL_EXECUTION_FAILED);
    assert(texture->poisoned && buffer->poisoned);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    doe_mtl_texture_release(texture); doe_mtl_buffer_release(buffer); doe_mtl_context_release(context);
    mock_assert_closed(&mock);
}
static void image_binding_validation(void) {
    mock_native mock, foreign;
    doe_mtl_context *context = context_open(&mock), *other_context = context_open(&foreign);
    doe_mtl_texture *texture = image_new(context, image_desc());
    doe_mtl_texture *other = image_new(other_context, image_desc());
    doe_mtl_texture_view_desc vd = view_desc();
    doe_mtl_texture_view *view = NULL;
    doe_mtl_sampler_desc sd = sampler_desc();
    doe_mtl_sampler *sampler = NULL;
    doe_mtl_pipeline *pipeline = pipeline_new(context);
    doe_mtl_buffer *buffer = buffer_new(context, 1024, DOE_MTL_SHARED);
    doe_mtl_commands *commands = commands_new(context);
    doe_mtl_texture_region region = {0, 0, 0, 0, 4, 2, 2};
    doe_mtl_texture_binding bindings[2];
    doe_mtl_sampler_binding sb;
    assert(doe_mtl_commands_upload_texture(commands, buffer,
        (doe_mtl_texture_buffer_layout){0}, other, region, NULL) == DOE_MTL_DEVICE_MISMATCH);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK && mock.uploads == 0);
    assert(doe_mtl_texture_view_create(texture, &vd, &view, NULL) == DOE_MTL_OK);
    bindings[0] = (doe_mtl_texture_binding){0, view, false}; bindings[1] = bindings[0];
    commands = commands_new(context);
    assert(doe_mtl_commands_dispatch_resources(commands, pipeline, NULL, 0, bindings, 1, NULL, 0,
        (doe_mtl_dimensions){1, 1, 1}, 1, NULL) == DOE_MTL_UNINITIALIZED);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK && mock.dispatches == 0);
    commands = commands_new(context);
    assert(doe_mtl_commands_upload_texture(commands, buffer,
        (doe_mtl_texture_buffer_layout){0}, texture, region, NULL) == DOE_MTL_OK);
    complete(&mock, commands);
    commands = commands_new(context);
    assert(doe_mtl_commands_dispatch_resources(commands, pipeline, NULL, 0, bindings, 2, NULL, 0,
        (doe_mtl_dimensions){1, 1, 1}, 1, NULL) == DOE_MTL_INVALID_ARGUMENT);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    assert(doe_mtl_sampler_create(other_context, &sd, &sampler, NULL) == DOE_MTL_OK);
    sb = (doe_mtl_sampler_binding){0, sampler}; commands = commands_new(context);
    assert(doe_mtl_commands_dispatch_resources(commands, pipeline, NULL, 0, bindings, 1, &sb, 1,
        (doe_mtl_dimensions){1, 1, 1}, 1, NULL) == DOE_MTL_DEVICE_MISMATCH);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    view->references = UINT32_MAX; commands = commands_new(context);
    assert(doe_mtl_commands_dispatch_resources(commands, pipeline, NULL, 0, bindings, 1, NULL, 0,
        (doe_mtl_dimensions){1, 1, 1}, 1, NULL) == DOE_MTL_RANGE);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK && texture->owner == NULL);
    view->references = 1;
    assert(mock.dispatches == 0);
    doe_mtl_sampler_release(sampler); doe_mtl_texture_release(other); doe_mtl_context_release(other_context);
    doe_mtl_texture_view_release(view); doe_mtl_texture_release(texture);
    doe_mtl_pipeline_release(pipeline); doe_mtl_buffer_release(buffer); doe_mtl_context_release(context);
    mock_assert_closed(&mock); mock_assert_closed(&foreign);
}
static void transfer_record_faults(void) {
    mock_native mock;
    doe_mtl_context *context = context_open(&mock);
    doe_mtl_texture *texture = image_new(context, image_desc());
    doe_mtl_texture *destination = image_new(context, image_desc());
    doe_mtl_buffer *buffer = buffer_new(context, 1024, DOE_MTL_SHARED);
    doe_mtl_commands *commands = commands_new(context);
    doe_mtl_texture_region region = {0, 0, 0, 0, 4, 2, 2};
    assert(doe_mtl_commands_upload_texture(commands, buffer,
        (doe_mtl_texture_buffer_layout){0}, texture, region, NULL) == DOE_MTL_OK);
    complete(&mock, commands);
    commands = commands_new(context); mock.fail = MOCK_READ_IMAGE;
    assert(doe_mtl_commands_read_texture_aspect_prepared(commands, texture, region, DOE_MTL_TRANSFER_ALL, buffer,
        (doe_mtl_texture_buffer_layout){0}, NULL) == DOE_MTL_NATIVE_FAILURE);
    assert(doe_mtl_commands_submit(commands, NULL) == DOE_MTL_NATIVE_FAILURE);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    commands = commands_new(context); mock.fail = MOCK_COPY_IMAGE;
    assert(doe_mtl_commands_copy_texture_prepared(commands, texture, region, destination, region, NULL) == DOE_MTL_NATIVE_FAILURE);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK && !destination->initialized[0]);
    assert(!texture->poisoned && mock.commits == 1);
    doe_mtl_texture_release(texture); doe_mtl_texture_release(destination);
    doe_mtl_buffer_release(buffer); doe_mtl_context_release(context); mock_assert_closed(&mock);
}
static void selected_aspect_transfer(void) {
    mock_native mock;
    doe_mtl_context *context = context_open(&mock);
    doe_mtl_texture_desc desc = {DOE_MTL_TEXTURE_2D_ARRAY, DOE_MTL_DEPTH32_STENCIL8,
        4,2,2,1,DOE_MTL_TEXTURE_COPY_SRC | DOE_MTL_TEXTURE_COPY_DST | DOE_MTL_TEXTURE_RENDER_TARGET,false,1};
    doe_mtl_texture *texture = image_new(context, desc);
    doe_mtl_buffer *buffer = buffer_new(context, 1024, DOE_MTL_SHARED);
    doe_mtl_texture_region region = {0,0,0,1,4,2,1};
    doe_mtl_commands *commands = commands_new(context);
    assert(doe_mtl_commands_upload_texture_aspect_prepared(commands, buffer, (doe_mtl_texture_buffer_layout){0},
        texture, region, DOE_MTL_TRANSFER_STENCIL, NULL) == DOE_MTL_OK);
    assert(mock.image_to.options == 2 && mock.image_to.bytes_per_row == 256);
    assert(commands->textures->initialized[1] == DOE_MTL_ASPECT_STENCIL && texture->initialized[1] == 0);
    assert(doe_mtl_commands_submit(commands, NULL) == DOE_MTL_OK);
    assert(doe_mtl_commands_poll(commands, NULL) == DOE_MTL_PENDING);
    assert(doe_mtl_commands_wait(commands, NULL) == DOE_MTL_COMPLETION_UNKNOWN);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_BUSY && texture->initialized[1] == 0);
    mock_result(&mock, 4, 0);
    assert(doe_mtl_commands_poll(commands, NULL) == DOE_MTL_OK);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    assert(texture->initialized[1] == DOE_MTL_ASPECT_STENCIL && texture->initialized[0] == 0);
    commands = commands_new(context);
    assert(doe_mtl_commands_read_texture_aspect(commands, texture, region, DOE_MTL_TRANSFER_DEPTH,
        buffer, (doe_mtl_texture_buffer_layout){0}, NULL) == DOE_MTL_UNINITIALIZED);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    commands = commands_new(context); mock.fail = MOCK_UPLOAD_IMAGE;
    assert(doe_mtl_commands_upload_texture_aspect_prepared(commands, buffer, (doe_mtl_texture_buffer_layout){0},
        texture, region, DOE_MTL_TRANSFER_DEPTH, NULL) == DOE_MTL_NATIVE_FAILURE);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    assert(texture->initialized[1] == DOE_MTL_ASPECT_STENCIL);
    commands = commands_new(context); mock.fail = MOCK_NONE;
    assert(doe_mtl_commands_upload_texture_aspect_prepared(commands, buffer, (doe_mtl_texture_buffer_layout){0},
        texture, region, DOE_MTL_TRANSFER_DEPTH, NULL) == DOE_MTL_OK);
    assert(mock.image_to.options == 1);
    complete(&mock, commands);
    assert(texture->initialized[1] == (DOE_MTL_ASPECT_DEPTH | DOE_MTL_ASPECT_STENCIL));
    assert(texture->initialized[0] == 0);
    doe_mtl_buffer_release(buffer); doe_mtl_texture_release(texture);
    doe_mtl_context_release(context); mock_assert_closed(&mock);
}
static void extended_compressed_formats(void) {
    mock_native mock;
    doe_mtl_context *context = context_open(&mock);
    doe_mtl_texture_desc desc = image_desc();
    desc.format = DOE_MTL_ASTC_5x4_UNORM;
    desc.width = 10; desc.height = 8;
    desc.usage = DOE_MTL_TEXTURE_COPY_SRC | DOE_MTL_TEXTURE_COPY_DST | DOE_MTL_TEXTURE_SAMPLED;
    doe_mtl_texture *texture = NULL;
    assert(doe_mtl_texture_create(context, &desc, &texture, NULL) == DOE_MTL_UNSUPPORTED);
    context->caps.astc_texture_compression = true;
    texture = image_new(context, desc);
    doe_mtl_buffer *buffer = buffer_new(context, 1024, DOE_MTL_SHARED);
    doe_mtl_commands *commands = commands_new(context);
    doe_mtl_texture_region region = {0,0,0,0,10,8,2};
    assert(doe_mtl_commands_upload_texture(commands, buffer,
        (doe_mtl_texture_buffer_layout){0}, texture, region, NULL) == DOE_MTL_OK);
    assert(mock.image_to.bytes_per_row == 256 && mock.image_to.bytes_per_image == 512);
    assert(mock.image_to.region.width == 10 && mock.image_to.region.height == 8);
    complete(&mock, commands);
    commands = commands_new(context);
    region.x = 4; region.width = 5;
    assert(doe_mtl_commands_read_texture_aspect_prepared(commands, texture, region, DOE_MTL_TRANSFER_ALL, buffer,
        (doe_mtl_texture_buffer_layout){0}, NULL) == DOE_MTL_ALIGNMENT);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    doe_mtl_texture_view_desc vd = {DOE_MTL_TEXTURE_2D_ARRAY, DOE_MTL_ASTC_5x4_SRGB,
        0,1,0,2,DOE_MTL_SWIZZLE_RED,DOE_MTL_SWIZZLE_GREEN,DOE_MTL_SWIZZLE_BLUE,DOE_MTL_SWIZZLE_ALPHA};
    doe_mtl_texture_view *view = NULL;
    assert(doe_mtl_texture_view_create(texture, &vd, &view, NULL) == DOE_MTL_OK);
    doe_mtl_texture_view_release(view);
    doe_mtl_texture_release(texture);
    /* At the native width limit, a nonsquare block's tight row is legal but
     * rounding it to the public 256-byte stride would exceed Metal's maximum. */
    context->caps.max_texture_2d = 128;
    desc.width = 125; desc.height = 4; desc.depth_or_layers = 1;
    texture = image_new(context, desc);
    commands = commands_new(context);
    region = (doe_mtl_texture_region){0,0,0,0,125,4,1};
    assert(doe_mtl_commands_upload_texture(commands, buffer,
        (doe_mtl_texture_buffer_layout){0,512,1}, texture, region, NULL) == DOE_MTL_OK);
    assert(mock.image_to.bytes_per_row == 400 && mock.image_to.region.width == 125);
    complete(&mock, commands);
    doe_mtl_texture_release(texture);
    desc.format = DOE_MTL_EAC_R11_UNORM;
    desc.width = 8; desc.height = 4;
    assert(doe_mtl_texture_create(context, &desc, &texture, NULL) == DOE_MTL_UNSUPPORTED);
    context->caps.etc2_texture_compression = true;
    texture = image_new(context, desc);
    doe_mtl_format_info info;
    assert(doe_mtl_texture_format_info(desc.format, &info) == DOE_MTL_OK);
    assert(info.block_width == 4 && info.block_height == 4 && info.block_bytes == 8 && !info.srgb);
    assert(doe_mtl_texture_format_info(DOE_MTL_ETC2_RGBA8_SRGB, &info) == DOE_MTL_OK);
    assert(info.block_width == 4 && info.block_height == 4 && info.block_bytes == 16 && info.srgb);
    assert(doe_mtl_texture_format_info(DOE_MTL_ASTC_10x6_SRGB, &info) == DOE_MTL_OK);
    assert(info.block_width == 10 && info.block_height == 6 && info.block_bytes == 16 && info.srgb);
    doe_mtl_texture_release(texture); doe_mtl_buffer_release(buffer);
    doe_mtl_context_release(context); mock_assert_closed(&mock);
}

static doe_mtl_native compatible_copy_driver;
static void *compatible_copy_source, *compatible_copy_destination;

static doe_mtl_status compatible_copy_call(void *userdata, void *command, void *source,
    const doe_mtl_native_texture_copy *from, void *destination,
    const doe_mtl_native_texture_copy *to, doe_mtl_error *error)
{
    assert(source == compatible_copy_source && destination == compatible_copy_destination);
    assert(!from->volume && !to->volume);
    assert(from->region.mip == 0 && to->region.mip == 0 &&
        from->region.x == 0 && from->region.y == 0 && from->region.z == 0 &&
        to->region.x == 0 && to->region.y == 0 && to->region.z == 0);
    assert(from->region.width == 4 && from->region.height == 4 && from->region.depth_or_layers == 1 &&
        to->region.width == 4 && to->region.height == 4 && to->region.depth_or_layers == 1);
    return compatible_copy_driver.copy_texture(userdata, command, source, from, destination, to, error);
}

static void compatible_copies(void)
{
    const doe_mtl_format pairs[][2] = {
        {DOE_MTL_RGBA8_UNORM,DOE_MTL_RGBA8_SRGB}, {DOE_MTL_BGRA8_UNORM,DOE_MTL_BGRA8_SRGB},
        {DOE_MTL_BC1_RGBA,DOE_MTL_BC1_RGBA_SRGB}, {DOE_MTL_BC2_RGBA,DOE_MTL_BC2_RGBA_SRGB},
        {DOE_MTL_BC3_RGBA,DOE_MTL_BC3_RGBA_SRGB}, {DOE_MTL_BC7_RGBA,DOE_MTL_BC7_RGBA_SRGB}
    };
    mock_native mock;
    doe_mtl_context *context = context_open(&mock);
    compatible_copy_driver = context->native;
    context->native.copy_texture = compatible_copy_call;
    doe_mtl_buffer *buffer = buffer_new(context, 1024, DOE_MTL_SHARED);
    const doe_mtl_texture_region region = {0,0,0,0,4,4,1};
    for (size_t pair = 0; pair < sizeof(pairs) / sizeof(pairs[0]); ++pair) {
        for (size_t reverse = 0; reverse < 2; ++reverse) {
            const unsigned live = mock.live, copies = mock.image_copies;
            doe_mtl_texture_desc desc = {DOE_MTL_TEXTURE_2D, pairs[pair][reverse],4,4,1,1,
                DOE_MTL_TEXTURE_COPY_SRC | DOE_MTL_TEXTURE_COPY_DST,false,1};
            doe_mtl_texture *source = image_new(context, desc);
            desc.format = pairs[pair][1 - reverse];
            doe_mtl_texture *destination = image_new(context, desc);
            compatible_copy_source = source->native;
            compatible_copy_destination = destination->native;
            doe_mtl_commands *commands = commands_new(context);
            assert(doe_mtl_commands_upload_texture(commands, buffer, (doe_mtl_texture_buffer_layout){0},
                source, region, NULL) == DOE_MTL_OK);
            assert(doe_mtl_commands_copy_texture_prepared(commands, source, region, destination, region, NULL) == DOE_MTL_OK);
            assert(mock.image_copies == copies + 1);
            /* The raw native copy owns both original allocations until terminal completion. */
            doe_mtl_texture_release(source);
            doe_mtl_texture_release(destination);
            complete(&mock, commands);
            assert(mock.live == live);
        }
    }
    doe_mtl_texture_desc desc = {DOE_MTL_TEXTURE_2D,DOE_MTL_RGBA8_UNORM,4,4,1,1,
        DOE_MTL_TEXTURE_COPY_SRC | DOE_MTL_TEXTURE_COPY_DST,false,1};
    doe_mtl_texture *source = image_new(context, desc);
    desc.format = DOE_MTL_BGRA8_UNORM;
    doe_mtl_texture *destination = image_new(context, desc);
    doe_mtl_commands *commands = commands_new(context);
    unsigned copies = mock.image_copies;
    assert(doe_mtl_commands_copy_texture_prepared(commands, source, region, destination, region, NULL) == DOE_MTL_INVALID_ARGUMENT);
    assert(mock.image_copies == copies && source->references == 1 && destination->references == 1);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    doe_mtl_texture_release(source);
    doe_mtl_texture_release(destination);
    doe_mtl_buffer_release(buffer);
    doe_mtl_context_release(context);
    mock_assert_closed(&mock);
}

/* destroy(): the native texture and every native view (views share Metal
 * storage) drop at once without a recording owner, else when that owner retires;
 * unknown completion keeps them. Later recording rejects; views stay valid. */
static void destroy_eviction(void) {
    mock_native mock;
    doe_mtl_context *context = context_open(&mock);
    doe_mtl_texture *texture = image_new(context, image_desc());
    doe_mtl_texture_view_desc vd = view_desc();
    doe_mtl_texture_view *view = NULL, *late = NULL;
    doe_mtl_buffer *buffer = buffer_new(context, 1024, DOE_MTL_SHARED);
    doe_mtl_buffer *staging = buffer_new(context, 1024, DOE_MTL_SHARED);
    doe_mtl_commands *commands = commands_new(context);
    doe_mtl_texture_region region = {0, 0, 0, 0, 4, 2, 2};
    assert(doe_mtl_texture_view_create(texture, &vd, &view, NULL) == DOE_MTL_OK);
    assert(doe_mtl_commands_upload_texture(commands, staging,
        (doe_mtl_texture_buffer_layout){0}, texture, region, NULL) == DOE_MTL_OK);
    assert(doe_mtl_commands_copy(commands, staging, 0, buffer, 0, 16, NULL) == DOE_MTL_OK);
    assert(doe_mtl_commands_submit(commands, NULL) == DOE_MTL_OK);
    unsigned textures = mock.releases_by_kind[MOCK_KIND_TEXTURE];
    unsigned views = mock.releases_by_kind[MOCK_KIND_VIEW];
    unsigned buffers = mock.releases_by_kind[MOCK_KIND_BUFFER];
    assert(doe_mtl_texture_evict(texture) == DOE_MTL_OK && !texture->evicted && texture->native);
    assert(doe_mtl_buffer_evict(buffer) == DOE_MTL_OK && buffer->native);
    mock_result(&mock, 0, 0);
    assert(doe_mtl_commands_poll(commands, NULL) == DOE_MTL_COMPLETION_UNKNOWN);
    assert(texture->native && view->native && buffer->native &&
        mock.releases_by_kind[MOCK_KIND_TEXTURE] == textures && mock.releases_by_kind[MOCK_KIND_VIEW] == views);
    mock_result(&mock, 4, 0);
    assert(doe_mtl_commands_poll(commands, NULL) == DOE_MTL_OK);
    assert(texture->evicted && !texture->native && !view->native && !buffer->native);
    assert(mock.releases_by_kind[MOCK_KIND_TEXTURE] == textures + 1 &&
        mock.releases_by_kind[MOCK_KIND_VIEW] == views + 1 && mock.releases_by_kind[MOCK_KIND_BUFFER] == buffers + 1);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    /* Objects outlive their storage; every later use is rejected before native calls. */
    assert(doe_mtl_texture_view_create(texture, &vd, &late, NULL) == DOE_MTL_OK && late && !late->native);
    commands = commands_new(context);
    assert(doe_mtl_commands_upload_texture(commands, staging,
        (doe_mtl_texture_buffer_layout){0}, texture, region, NULL) == DOE_MTL_INVALID_STATE);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    commands = commands_new(context);
    assert(doe_mtl_commands_copy(commands, staging, 0, buffer, 0, 16, NULL) == DOE_MTL_INVALID_STATE);
    assert(doe_mtl_commands_release(commands) == DOE_MTL_OK);
    unsigned char bytes[4] = {0};
    assert(doe_mtl_buffer_write(buffer, 0, bytes, 4) == DOE_MTL_INVALID_STATE);
    assert(doe_mtl_texture_evict(texture) == DOE_MTL_OK && doe_mtl_buffer_evict(buffer) == DOE_MTL_OK);
    doe_mtl_texture_view_release(late); doe_mtl_texture_view_release(view);
    doe_mtl_texture_release(texture); doe_mtl_buffer_release(buffer);
    /* Without an owner, eviction is immediate. */
    texture = image_new(context, image_desc());
    assert(doe_mtl_texture_view_create(texture, &vd, &view, NULL) == DOE_MTL_OK);
    textures = mock.releases_by_kind[MOCK_KIND_TEXTURE]; views = mock.releases_by_kind[MOCK_KIND_VIEW];
    assert(doe_mtl_texture_evict(texture) == DOE_MTL_OK && texture->evicted && !view->native);
    assert(mock.releases_by_kind[MOCK_KIND_TEXTURE] == textures + 1 && mock.releases_by_kind[MOCK_KIND_VIEW] == views + 1);
    doe_mtl_texture_release(texture); doe_mtl_texture_view_release(view);
    /* A discarded access clears published contents only without an owner. */
    texture = image_new(context, image_desc());
    commands = commands_new(context);
    assert(doe_mtl_commands_upload_texture(commands, staging,
        (doe_mtl_texture_buffer_layout){0}, texture, region, NULL) == DOE_MTL_OK);
    assert(doe_mtl_texture_external_contents(texture, false) == DOE_MTL_BUSY);
    complete(&mock, commands);
    assert(texture->initialized[0] && doe_mtl_texture_external_contents(texture, false) == DOE_MTL_OK && !texture->initialized[0]);
    doe_mtl_texture_release(texture); doe_mtl_buffer_release(staging); doe_mtl_context_release(context);
    mock_assert_closed(&mock);
}
int main(void) {
    compatible_copies();
    extended_compressed_formats();
    oversized_compressed_stride();
    selected_aspect_transfer();
    factory_rollback(); descriptor_validation(); mixed_dispatch_lifetime();
    mip_layer_initialization(); prepared_read_initializes(); copies_and_padding(); compressed_and_volume(); failures_and_busy();
    image_binding_validation(); transfer_record_faults(); destroy_eviction();
    puts("Metal image ownership controls: 15 groups passed; mocked native calls, no pixel/GPU execution");
    return 0;
}
