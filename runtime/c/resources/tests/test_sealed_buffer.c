/* SPDX-License-Identifier: MIT */
#include "fixture.h"

static unsigned copy_calls;
static doe_resource_status next_copy_status = DOE_RESOURCE_OK;

static doe_resource_status test_copy_callback(doe_resource_buffer *buffer)
{
    (void)buffer;
    copy_calls++;
    return next_copy_status;
}

static void test_rejected_operations_stay_sealed(void)
{
    fixture f = fresh();
    doe_resource_config c = config(&f);
    native_token t_dst = {0}, t_src = {0}, t_dead = {0};
    doe_resource_buffer *dst = buffer(&f, &t_dst, 256,
        WGPUBufferUsage_Storage | WGPUBufferUsage_CopySrc | WGPUBufferUsage_CopyDst);
    doe_resource_buffer *src = buffer(&f, &t_src, 256, WGPUBufferUsage_CopySrc);
    assert(doe_resource_buffer_seal(dst) == DOE_RESOURCE_OK);
    assert(doe_resource_buffer_sealed(dst));

    copy_calls = 0;
    next_copy_status = DOE_RESOURCE_OK;
    doe_resource_set_private_copy(test_copy_callback);

    /* Alignment/range/alias rejections must not trigger private_copy. */
    assert(doe_resource_buffer_write_validate(dst, &f, 1, 4) == DOE_RESOURCE_ALIGNMENT);
    assert(doe_resource_buffer_write_validate(dst, &f, 252, 8) == DOE_RESOURCE_RANGE);
    uint64_t size = 0;
    doe_resource_buffer_copy bad_range = {src, dst, 0, 252, 8};
    assert(doe_resource_buffer_copy_validate(&f, &bad_range, DOE_RESOURCE_DISJOINT_RANGES, &size) == DOE_RESOURCE_RANGE);
    doe_resource_buffer_copy bad_alias = {dst, dst, 0, 0, 64};
    assert(doe_resource_buffer_copy_validate(&f, &bad_alias, DOE_RESOURCE_DISTINCT_BUFFERS, &size) == DOE_RESOURCE_ALIAS);
    assert(copy_calls == 0 && doe_resource_buffer_sealed(dst));

    doe_resource_encoder *enc = NULL;
    assert(doe_resource_encoder_create(&c, &enc) == DOE_RESOURCE_OK);
    assert(doe_resource_encoder_clear_buffer(enc, dst, 1, 4) == DOE_RESOURCE_ALIGNMENT);
    doe_resource_encoder_release(enc);
    assert(copy_calls == 0 && doe_resource_buffer_sealed(dst));

    /* Aliased storage bindings must not trigger private_copy. */
    doe_resource_layout_entry entries[2] = {
        {.binding = 0, .visibility = WGPUShaderStage_Compute, .kind = DOE_BIND_BUFFER,
            .buffer_type = WGPUBufferBindingType_Storage},
        {.binding = 1, .visibility = WGPUShaderStage_Compute, .kind = DOE_BIND_BUFFER,
            .buffer_type = WGPUBufferBindingType_Storage},
    };
    doe_resource_layout *layout = NULL;
    assert(doe_resource_layout_create(&c, entries, 2, false, &layout) == DOE_RESOURCE_OK);
    doe_resource_binding bindings[2] = {
        {.binding = 0, .kind = DOE_BIND_BUFFER, .resource.buffer = {dst, 0, 64}},
        {.binding = 1, .kind = DOE_BIND_BUFFER, .resource.buffer = {dst, 0, 64}},
    };
    doe_resource_binding_limits limits = {16, 16, 256, 256};
    doe_resource_bind_group *group = NULL;
    assert(doe_resource_bind_group_create_with_features(layout, bindings, 2, &limits, NULL, &group) == DOE_RESOURCE_OK);
    doe_resource_pipeline_layout *playout = NULL;
    assert(doe_resource_pipeline_layout_create(&c, &layout, 1, 0, &playout) == DOE_RESOURCE_OK);
    native_token t_pipe = {0};
    uint32_t wg[3] = {1, 1, 1};
    doe_resource_pipeline *pipe = NULL;
    assert(doe_resource_pipeline_create(&c, playout, native(&f, &t_pipe), wg, &pipe) == DOE_RESOURCE_OK);
    assert(doe_resource_encoder_create(&c, &enc) == DOE_RESOURCE_OK);
    doe_resource_dispatch_group dg = {group, NULL, 0};
    assert(doe_resource_encoder_dispatch_groups(enc, pipe, &dg, 1, 1, 1, 1) == DOE_RESOURCE_ALIAS);
    doe_resource_encoder_release(enc);
    assert(copy_calls == 0 && doe_resource_buffer_sealed(dst));

    /* A rejected submission (second command references destroyed buffer) leaves first sealed. */
    doe_resource_buffer *dead = buffer(&f, &t_dead, 64, WGPUBufferUsage_CopySrc);
    native_token t_scratch = {0};
    doe_resource_buffer *scratch = buffer(&f, &t_scratch, 64, WGPUBufferUsage_CopyDst);
    assert(doe_resource_encoder_create(&c, &enc) == DOE_RESOURCE_OK);
    assert(doe_resource_encoder_clear_buffer(enc, dst, 0, 64) == DOE_RESOURCE_OK);
    assert(doe_resource_encoder_copy_buffer(enc, &(doe_resource_buffer_copy){dead, scratch, 0, 0, 64},
        DOE_RESOURCE_DISJOINT_RANGES) == DOE_RESOURCE_OK);
    doe_resource_commands *cmds = NULL;
    assert(doe_resource_encoder_finish(enc, &cmds) == DOE_RESOURCE_OK);
    doe_resource_encoder_release(enc);
    assert(doe_resource_buffer_seal(dst) == DOE_RESOURCE_OK);
    doe_resource_buffer_destroy(dead);
    copy_calls = 0;
    assert(doe_resource_commands_begin_submit(cmds) == DOE_RESOURCE_UNAVAILABLE);
    assert(copy_calls == 0 && doe_resource_buffer_sealed(dst));
    doe_resource_commands_release(cmds);

    doe_resource_set_private_copy(NULL);
    doe_resource_buffer_release(scratch);
    doe_resource_buffer_release(dead);
    doe_resource_pipeline_release(pipe);
    doe_resource_pipeline_layout_release(playout);
    doe_resource_bind_group_release(group);
    doe_resource_layout_release(layout);
    doe_resource_buffer_release(src);
    doe_resource_buffer_release(dst);
    empty(&f);
}

static void test_pre_seal_submit_unseals_and_oom_propagates(void)
{
    fixture f = fresh();
    doe_resource_config c = config(&f);
    native_token t_buf = {0}, t_src = {0}, t_tex = {0}, t_pipe = {0};
    doe_resource_buffer *buf = buffer(&f, &t_buf, 256,
        WGPUBufferUsage_Storage | WGPUBufferUsage_CopySrc | WGPUBufferUsage_CopyDst);
    doe_resource_buffer *src = buffer(&f, &t_src, 256, WGPUBufferUsage_CopySrc);

    /* Case A: pre-seal clear_buffer fails submit if no copy callback, succeeds and unseals with callback. */
    doe_resource_encoder *enc = NULL;
    assert(doe_resource_encoder_create(&c, &enc) == DOE_RESOURCE_OK);
    assert(doe_resource_encoder_clear_buffer(enc, buf, 0, 64) == DOE_RESOURCE_OK);
    doe_resource_commands *cmds = NULL;
    assert(doe_resource_encoder_finish(enc, &cmds) == DOE_RESOURCE_OK);
    doe_resource_encoder_release(enc);

    assert(doe_resource_buffer_seal(buf) == DOE_RESOURCE_OK);
    doe_resource_set_private_copy(NULL);
    assert(doe_resource_commands_begin_submit(cmds) == DOE_RESOURCE_USAGE);
    assert(doe_resource_buffer_sealed(buf));

    copy_calls = 0;
    next_copy_status = DOE_RESOURCE_OUT_OF_MEMORY;
    doe_resource_set_private_copy(test_copy_callback);
    assert(doe_resource_commands_begin_submit(cmds) == DOE_RESOURCE_OUT_OF_MEMORY);
    assert(copy_calls == 1 && doe_resource_buffer_sealed(buf));

    next_copy_status = DOE_RESOURCE_OK;
    assert(doe_resource_commands_begin_submit(cmds) == DOE_RESOURCE_OK);
    assert(copy_calls == 2 && !doe_resource_buffer_sealed(buf));
    assert(doe_resource_commands_settle(cmds, DOE_RESOURCE_OK) == DOE_RESOURCE_OK);
    doe_resource_commands_release(cmds);

    /* Case B: pre-seal copy_buffer + pre-seal texture_to_buffer unseal on submit. */
    doe_resource_texture_desc tdesc = {WGPUTextureDimension_2D, WGPUTextureFormat_RGBA8Unorm, 4, 1, 1, 1, 1,
        WGPUTextureUsage_CopySrc, NULL, 0};
    doe_resource_texture_limits tlimits = {2048, 2048, 256, 256};
    doe_resource_texture *tex = NULL;
    assert(doe_resource_texture_create(&c, &tdesc, &tlimits, native(&f, &t_tex), &tex) == DOE_RESOURCE_OK);
    assert(doe_resource_encoder_create(&c, &enc) == DOE_RESOURCE_OK);
    assert(doe_resource_encoder_copy_buffer(enc, &(doe_resource_buffer_copy){src, buf, 0, 0, 64},
        DOE_RESOURCE_DISTINCT_BUFFERS) == DOE_RESOURCE_OK);
    doe_resource_texture_copy tcopy = {
        .offset = 0, .bytes_per_row = 256, .rows_per_image = 1, .mip = 0,
        .width = 4, .height = 1, .depth_or_layers = 1, .origin = {0, 0, 0}, .aspect = WGPUTextureAspect_All
    };
    assert(doe_resource_encoder_copy_texture(enc, buf, tex, &tcopy, DOE_RESOURCE_TEXTURE_TO_BUFFER,
        DOE_RESOURCE_COPY_WEBGPU) == DOE_RESOURCE_OK);
    assert(doe_resource_encoder_finish(enc, &cmds) == DOE_RESOURCE_OK);
    doe_resource_encoder_release(enc);
    assert(doe_resource_buffer_seal(buf) == DOE_RESOURCE_OK);
    copy_calls = 0;
    assert(doe_resource_commands_begin_submit(cmds) == DOE_RESOURCE_OK);
    assert(copy_calls == 1 && !doe_resource_buffer_sealed(buf));
    assert(doe_resource_commands_settle(cmds, DOE_RESOURCE_OK) == DOE_RESOURCE_OK);
    doe_resource_commands_release(cmds);
    doe_resource_texture_release(tex);

    /* Case C: pre-seal compute dispatch with writable storage binding unseals on submit. */
    doe_resource_layout_entry entry = {.binding = 0, .visibility = WGPUShaderStage_Compute,
        .kind = DOE_BIND_BUFFER, .buffer_type = WGPUBufferBindingType_Storage};
    doe_resource_layout *layout = NULL;
    assert(doe_resource_layout_create(&c, &entry, 1, false, &layout) == DOE_RESOURCE_OK);
    doe_resource_binding binding = {.binding = 0, .kind = DOE_BIND_BUFFER, .resource.buffer = {buf, 0, 64}};
    doe_resource_binding_limits limits = {16, 16, 256, 256};
    doe_resource_bind_group *group = NULL;
    assert(doe_resource_bind_group_create_with_features(layout, &binding, 1, &limits, NULL, &group) == DOE_RESOURCE_OK);
    doe_resource_pipeline_layout *playout = NULL;
    assert(doe_resource_pipeline_layout_create(&c, &layout, 1, 0, &playout) == DOE_RESOURCE_OK);
    uint32_t wg[3] = {1, 1, 1};
    doe_resource_pipeline *pipe = NULL;
    assert(doe_resource_pipeline_create(&c, playout, native(&f, &t_pipe), wg, &pipe) == DOE_RESOURCE_OK);
    assert(doe_resource_encoder_create(&c, &enc) == DOE_RESOURCE_OK);
    doe_resource_dispatch_group dg = {group, NULL, 0};
    assert(doe_resource_encoder_dispatch_groups(enc, pipe, &dg, 1, 1, 1, 1) == DOE_RESOURCE_OK);
    assert(doe_resource_encoder_finish(enc, &cmds) == DOE_RESOURCE_OK);
    doe_resource_encoder_release(enc);
    assert(doe_resource_buffer_seal(buf) == DOE_RESOURCE_OK);
    copy_calls = 0;
    assert(doe_resource_commands_begin_submit(cmds) == DOE_RESOURCE_OK);
    assert(copy_calls == 1 && !doe_resource_buffer_sealed(buf));
    assert(doe_resource_commands_settle(cmds, DOE_RESOURCE_OK) == DOE_RESOURCE_OK);
    doe_resource_commands_release(cmds);

    doe_resource_set_private_copy(NULL);
    doe_resource_pipeline_release(pipe);
    doe_resource_pipeline_layout_release(playout);
    doe_resource_bind_group_release(group);
    doe_resource_layout_release(layout);
    doe_resource_buffer_release(src);
    doe_resource_buffer_release(buf);
    empty(&f);
}

int main(void)
{
    test_rejected_operations_stay_sealed();
    test_pre_seal_submit_unseals_and_oom_propagates();
    puts("PASS sealed buffer: rejected ops stay sealed, OOM propagates, and pre-seal writes unseal at submit");
    return 0;
}
