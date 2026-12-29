/* SPDX-License-Identifier: MIT */
#include "mock_native.h"
#include <stdio.h>

enum { ROWS=DOE_DX_MAX_BINDINGS, STAGES=DOE_DX_RENDER_STAGES, SAMPLERS=DOE_DX_MAX_DYNAMIC_SAMPLERS };
static doe_dx_render_draw draw(doe_dx_pipeline *pipeline)
{
    return (doe_dx_render_draw){.pipeline=pipeline,.vertex_count=3,.instance_count=1,
        .viewport={0,0,4,4,0,1},.scissor={0,0,4,4}};
}
/* Two stages share allocation classes, not independent state machines. */
static void aliases(void)
{
    doe_dx_context *context=NULL;
    assert(doe_dx_context_create(&(doe_dx_options){0},&context,NULL)==DOE_DX_OK);
    doe_dx_buffer *upload=NULL,*buffer=NULL;
    assert(doe_dx_buffer_create(context,256,DOE_DX_UPLOAD,&upload,NULL)==DOE_DX_OK);
    assert(doe_dx_buffer_create(context,256,DOE_DX_DEFAULT,&buffer,NULL)==DOE_DX_OK);
    doe_dx_commands *initialize=NULL;
    assert(doe_dx_commands_create(context,&initialize,NULL)==DOE_DX_OK);
    assert(doe_dx_commands_copy(initialize,upload,0,buffer,0,256,NULL)==DOE_DX_OK);
    doe_dx_buffer_release(upload);
    assert(doe_dx_commands_submit(initialize,NULL)==DOE_DX_OK);
    doe_dx_commands_release(initialize);
    mock.completed=1;
    assert(doe_dx_context_poll(context,0,NULL)==DOE_DX_OK);
    doe_dx_texture *color=NULL;
    assert(doe_dx_texture_create(context,&(doe_dx_texture_desc){4,4,DOE_DX_RGBA8_UNORM,
        DOE_DX_TEXTURE_RENDER_ATTACHMENT},&color,NULL)==DOE_DX_OK);
    doe_dx_binding_layout rows[2]={{0,0,4,DOE_DX_READ_ONLY,DOE_DX_STRUCTURED},
        {0,0,4,DOE_DX_READ_WRITE,DOE_DX_STRUCTURED}};
    unsigned char code=1;
    doe_dx_render_pipeline_desc desc={.color_format=DOE_DX_RGBA8_UNORM};
    for (size_t i=0;i<2;++i) desc.stages[i].resources.buffers=(doe_dx_pipeline_desc){&code,1,&rows[i],1};
    doe_dx_pipeline *mixed=NULL,*writable=NULL;
    assert(doe_dx_pipeline_create_render(context,&desc,&mixed,NULL)==DOE_DX_OK);
    rows[0].access=DOE_DX_READ_WRITE;
    uint32_t saved_uavs=context->caps.limits.max_uavs;
    context->caps.limits.max_uavs=1;
    assert(doe_dx_pipeline_create_render(context,&desc,&writable,NULL)==DOE_DX_RANGE && !writable);
    context->caps.limits.max_uavs=saved_uavs;
    assert(doe_dx_pipeline_create_render(context,&desc,&writable,NULL)==DOE_DX_OK);
    doe_dx_buffer_binding views[2]={{buffer,0,128},{buffer,128,128}};
    doe_dx_render_draw packet=draw(mixed);
    for (size_t i=0;i<2;++i) packet.stages[i].resources=(doe_dx_compute_resources){&views[i],1,NULL,0};
    doe_dx_render_pass pass={.color=color,.draws=&packet,.draw_count=1};
    doe_dx_commands *commands=NULL;
    assert(doe_dx_commands_create(context,&commands,NULL)==DOE_DX_OK);
    /* Even disjoint READ/UAV ranges cannot share incompatible native states. */
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_UNSUPPORTED);
    packet.pipeline=writable;
    views[1].offset=64;
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_UNSUPPORTED);
    assert(!commands->buffer_count && !commands->texture_count && !commands->pipeline_count && !mock.render_passes);
    views[1].offset=128;
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_OK);
    assert(commands->buffer_count==1 && commands->texture_count==1 && commands->pipeline_count==1);
    doe_dx_commands_release(commands); /* Unsubmitted cancellation releases one allocation lease. */
    doe_dx_pipeline_release(mixed); doe_dx_pipeline_release(writable);
    doe_dx_texture_release(color); doe_dx_buffer_release(buffer);
    assert(!mock.buffers && !mock.pipelines && !mock.textures && !mock.commands);
    assert(doe_dx_context_destroy(context)==DOE_DX_OK);
    mock_reset();
}
static void dual_source(void)
{
    doe_dx_context *context=NULL;
    assert(doe_dx_context_create(&(doe_dx_options){0},&context,NULL)==DOE_DX_OK);
    unsigned char code=1;
    doe_dx_render_pipeline_desc desc={.color_format=DOE_DX_RGBA8_UNORM,.blend_enabled=true,
        .color_blend={15,16,0},.alpha_blend={17,18,0}};
    for (size_t i=0;i<2;++i) desc.stages[i].resources.buffers=(doe_dx_pipeline_desc){&code,1,NULL,0};
    doe_dx_pipeline *pipeline=NULL;
    assert(doe_dx_pipeline_create_render(context,&desc,&pipeline,NULL)==DOE_DX_OK);
    doe_dx_pipeline_release(pipeline); pipeline=NULL;
    desc.targets_explicit=true; desc.target_count=2;
    desc.targets[0]=(doe_dx_render_target){.format=DOE_DX_RGBA8_UNORM,.blend_enabled=true,.write_mask=15,
        .color_blend={15,16,0},.alpha_blend={17,18,0}};
    desc.targets[1]=desc.targets[0];
    assert(doe_dx_pipeline_create_render(context,&desc,&pipeline,NULL)==DOE_DX_UNSUPPORTED && !pipeline);
    assert(doe_dx_context_destroy(context)==DOE_DX_OK);
    mock_reset();
}
static void indirect_pass(bool offsets)
{
    doe_dx_context *context=NULL;
    assert(doe_dx_context_create(&(doe_dx_options){0},&context,NULL)==DOE_DX_OK);
    unsigned char code=1;
    doe_dx_render_pipeline_desc desc={.color_format=DOE_DX_RGBA8_UNORM,.draw_offsets=offsets};
    for (size_t i=0;i<2;++i) desc.stages[i].resources.buffers=(doe_dx_pipeline_desc){&code,1,NULL,0};
    doe_dx_pipeline *pipeline=NULL;
    if (offsets) {
        const doe_dx_binding_layout collision={3,7,0,DOE_DX_READ_ONLY,DOE_DX_UNIFORM};
        desc.stages[0].resources.buffers.bindings=&collision;
        desc.stages[0].resources.buffers.binding_count=1;
        assert(doe_dx_pipeline_create_render(context,&desc,&pipeline,NULL)==DOE_DX_INVALID_ARGUMENT && !pipeline);
        desc.stages[0].resources.buffers.bindings=NULL;
        desc.stages[0].resources.buffers.binding_count=0;
        uint32_t saved=context->caps.limits.max_cbvs;
        context->caps.limits.max_cbvs=0;
        desc.stages[0].immediate_bytes=4;
        /* Root constants do not consume descriptor-table CBV slots. */
        assert(doe_dx_pipeline_create_render(context,&desc,&pipeline,NULL)==DOE_DX_OK);
        doe_dx_pipeline_release(pipeline); pipeline=NULL;
        doe_dx_binding_layout table={0,0,0,DOE_DX_READ_ONLY,DOE_DX_UNIFORM};
        desc.stages[0].resources.buffers.bindings=&table;
        desc.stages[0].resources.buffers.binding_count=1;
        assert(doe_dx_pipeline_create_render(context,&desc,&pipeline,NULL)==DOE_DX_RANGE && !pipeline);
        desc.stages[0].resources.buffers.bindings=NULL;
        desc.stages[0].resources.buffers.binding_count=0;
        desc.stages[0].immediate_bytes=0;
        context->caps.limits.max_cbvs=saved;
    }
    assert(doe_dx_pipeline_create_render(context,&desc,&pipeline,NULL)==DOE_DX_OK);
    doe_dx_texture *color=NULL;
    assert(doe_dx_texture_create(context,&(doe_dx_texture_desc){4,4,DOE_DX_RGBA8_UNORM,
        DOE_DX_TEXTURE_RENDER_ATTACHMENT},&color,NULL)==DOE_DX_OK);
    doe_dx_buffer *upload=NULL,*buffer=NULL;
    assert(doe_dx_buffer_create(context,64,DOE_DX_UPLOAD,&upload,NULL)==DOE_DX_OK);
    assert(doe_dx_buffer_create(context,64,DOE_DX_DEFAULT,&buffer,NULL)==DOE_DX_OK);
    doe_dx_commands *commands=NULL;
    assert(doe_dx_commands_create(context,&commands,NULL)==DOE_DX_OK);
    doe_dx_buffer_binding arguments={buffer,0,40},indices={buffer,40,24};
    doe_dx_render_draw packet=draw(pipeline);
    packet.vertex_count=packet.instance_count=0;
    packet.indirect=&arguments;
    uint64_t capacities[2]={0};
    assert(doe_dx_render_draw_capacities(&packet,capacities)==DOE_DX_OK &&
        capacities[0]==UINT64_MAX && capacities[1]==UINT64_MAX);
    doe_dx_render_pass pass={.color=color,.draws=&packet,.draw_count=1};
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_UNINITIALIZED);
    assert(!commands->buffer_count && !commands->texture_count && !mock.render_passes);
    assert(doe_dx_commands_copy(commands,upload,0,buffer,0,64,NULL)==DOE_DX_OK);
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_OK);
    assert(mock.last_render_draw.indirect.buffer==buffer->native && !mock.last_render_draw.indices.buffer);
    packet.indices=&indices; packet.index_format=DOE_DX_INDEX_UINT16;
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_OK);
    assert(mock.last_render_draw.indices.buffer==buffer->native && commands->buffer_count==2);
    size_t before=mock.render_passes;
    arguments.size=offsets ? 27u : 19u;
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_RANGE && mock.render_passes==before);
    arguments.size=40; arguments.offset=2;
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_RANGE && mock.render_passes==before);
    arguments.offset=0; indices.offset=41;
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_RANGE && mock.render_passes==before);
    /* Without an indirect record the draw itself says which indices it uses. */
    indices.offset=40; packet.indirect=NULL;
    packet.vertex_count=9; packet.instance_count=2; packet.first_index=3; packet.first_vertex=(uint32_t)-5;
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_OK && mock.render_passes==++before);
    assert(!mock.last_render_draw.indirect.buffer && mock.last_render_draw.indices.buffer==buffer->native &&
        mock.last_render_draw.vertex_count==9 && mock.last_render_draw.first_index==3 &&
        mock.last_render_draw.first_vertex==(uint32_t)-5);
    packet.first_index=4;
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_RANGE && mock.render_passes==before);
    packet.vertex_count=0; packet.first_index=13;
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_RANGE && mock.render_passes==before);
    doe_dx_pipeline_release(pipeline); doe_dx_texture_release(color);
    doe_dx_buffer_release(upload); doe_dx_buffer_release(buffer);
    doe_dx_commands_release(commands);
    assert(!mock.buffers && !mock.pipelines && !mock.textures && doe_dx_context_destroy(context)==DOE_DX_OK);
    mock_reset();
}
static void depth_only_pass(void)
{
    doe_dx_context *context=NULL;
    assert(doe_dx_context_create(&(doe_dx_options){0},&context,NULL)==DOE_DX_OK);
    unsigned char code=1;
    doe_dx_render_pipeline_desc desc={.fragment_absent=true,.color_absent=true,.depth_enabled=true,
        .depth_write=true,.depth_compare=DOE_DX_LESS};
    desc.stages[0].resources.buffers=(doe_dx_pipeline_desc){&code,1,NULL,0};
    doe_dx_pipeline *pipeline=NULL;
    desc.stages[1].resources.buffers.bytecode=&code;
    assert(doe_dx_pipeline_create_render(context,&desc,&pipeline,NULL)==DOE_DX_INVALID_ARGUMENT && !pipeline);
    desc.stages[1]=(doe_dx_dynamic_pipeline_desc){0};
    desc.fragment_absent=false;
    assert(doe_dx_pipeline_create_render(context,&desc,&pipeline,NULL)!=DOE_DX_OK && !pipeline);
    desc.fragment_absent=true;
    assert(doe_dx_pipeline_create_render(context,&desc,&pipeline,NULL)==DOE_DX_OK);
    assert(mock.last_render_pipeline.fragment_absent && mock.last_render_pipeline.color_absent);
    doe_dx_texture *depth=NULL;
    assert(doe_dx_texture_create(context,&(doe_dx_texture_desc){4,4,DOE_DX_D32_FLOAT,
        DOE_DX_TEXTURE_DEPTH_ATTACHMENT},&depth,NULL)==DOE_DX_OK);
    doe_dx_commands *commands=NULL;
    assert(doe_dx_commands_create(context,&commands,NULL)==DOE_DX_OK);
    doe_dx_render_draw packet=draw(pipeline);
    doe_dx_render_pass pass={.depth=depth,.clear_depth=true,.depth_clear=1,.draws=&packet,.draw_count=1};
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_OK);
    assert(commands->texture_count==1 && mock.render_depth.texture==depth->native && mock.render_depth.value==1);
    pass.draws=NULL; pass.draw_count=0; pass.clear_depth=false; pass.discard_depth=true;
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_OK && mock.render_depth.discard);
    pass.clear=true;
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_INVALID_ARGUMENT);
    doe_dx_texture_release(depth); doe_dx_pipeline_release(pipeline); doe_dx_commands_release(commands);
    assert(!mock.textures && !mock.pipelines && doe_dx_context_destroy(context)==DOE_DX_OK);
    mock_reset();
}
static void depth_pass(void)
{
    doe_dx_context *context=NULL;
    assert(doe_dx_context_create(&(doe_dx_options){0},&context,NULL)==DOE_DX_OK);
    doe_dx_texture *color=NULL,*depth=NULL;
    assert(doe_dx_texture_create(context,&(doe_dx_texture_desc){4,4,DOE_DX_RGBA8_UNORM,
        DOE_DX_TEXTURE_RENDER_ATTACHMENT},&color,NULL)==DOE_DX_OK);
    assert(doe_dx_texture_create(context,&(doe_dx_texture_desc){4,4,DOE_DX_D32_FLOAT,
        DOE_DX_TEXTURE_DEPTH_ATTACHMENT},&depth,NULL)==DOE_DX_OK);
    doe_dx_commands *commands=NULL;
    assert(doe_dx_commands_create(context,&commands,NULL)==DOE_DX_OK);
    doe_dx_render_pass pass={.color=color,.depth=depth};
    mock.failure=MOCK_DRAW;
    assert(doe_dx_commands_render(commands,&pass,NULL)!=DOE_DX_OK);
    assert(!commands->texture_count && !color->initialized && !depth->initialized);
    mock.failure=MOCK_NONE;
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_OK);
    assert(commands->texture_count==2 && mock.render_depth.texture==depth->native &&
        mock.render_depth.clear && mock.render_depth.value==0 && !mock.render_depth.discard);
    assert(!depth->initialized && doe_dx_find_texture(commands,depth)->initialized);
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_OK);
    assert(!mock.render_depth.clear && commands->texture_count==2);
    pass.clear_depth=true; pass.depth_clear=0.75f; pass.discard_depth=true;
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_OK);
    assert(mock.render_depth.clear && mock.render_depth.value==0.75f && mock.render_depth.discard);
    size_t before=mock.render_passes;
    pass.depth_clear=2;
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_INVALID_ARGUMENT && mock.render_passes==before);
    pass.depth=NULL;
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_INVALID_ARGUMENT && mock.render_passes==before);
    doe_dx_texture_release(color); doe_dx_texture_release(depth);
    assert(mock.textures==2);
    doe_dx_commands_release(commands);
    assert(!mock.textures && !mock.commands && doe_dx_context_destroy(context)==DOE_DX_OK);
    mock_reset();
}
static void fixed_state(void)
{
    doe_dx_context *context=NULL;
    assert(doe_dx_context_create(&(doe_dx_options){0},&context,NULL)==DOE_DX_OK);
    unsigned char code=1;
    doe_dx_render_pipeline_desc desc={.color_format=DOE_DX_RGBA8_UNORM,.masks_explicit=true};
    for (size_t i=0;i<2;++i) desc.stages[i].resources.buffers=(doe_dx_pipeline_desc){&code,1,NULL,0};
    const doe_dx_topology topologies[]={DOE_DX_TRIANGLES,DOE_DX_TRIANGLE_STRIP,DOE_DX_LINES,DOE_DX_LINE_STRIP,DOE_DX_POINTS};
    const doe_dx_cull culls[]={DOE_DX_CULL_NONE,DOE_DX_CULL_FRONT,DOE_DX_CULL_BACK};
    for (size_t i=0;i<sizeof(topologies)/sizeof(*topologies);++i) {
        for (size_t j=0;j<sizeof(culls)/sizeof(*culls);++j) {
            desc.topology=topologies[i]; desc.cull=culls[j];
            doe_dx_pipeline *pipeline=NULL;
            assert(doe_dx_pipeline_create_render(context,&desc,&pipeline,NULL)==DOE_DX_OK);
            assert(mock.last_render_pipeline.topology==topologies[i] && mock.last_render_pipeline.cull==culls[j]);
            assert(mock.last_render_pipeline.masks_explicit && !mock.last_render_pipeline.sample_mask &&
                !mock.last_render_pipeline.color_write_mask);
            doe_dx_pipeline_release(pipeline);
        }
    }
    doe_dx_pipeline *pipeline=NULL;
    desc.blend_enabled=true;
    for (uint32_t factor=0;factor<=14;++factor) {
        desc.color_blend=(doe_dx_blend_component){factor,1,0};
        desc.alpha_blend=(doe_dx_blend_component){1,factor,0};
        doe_dx_status expected=(factor==12 || factor==13) ? DOE_DX_INVALID_ARGUMENT : DOE_DX_OK;
        assert(doe_dx_pipeline_create_render(context,&desc,&pipeline,NULL)==expected);
        if (expected==DOE_DX_OK) {
            assert(mock.last_render_pipeline.blend_enabled && mock.last_render_pipeline.color_blend.source==factor &&
                mock.last_render_pipeline.alpha_blend.destination==factor);
            doe_dx_pipeline_release(pipeline); pipeline=NULL;
        } else assert(!pipeline);
    }
    for (uint32_t operation=0;operation<=5;++operation) {
        desc.color_blend=desc.alpha_blend=(doe_dx_blend_component){1,1,operation};
        assert(doe_dx_pipeline_create_render(context,&desc,&pipeline,NULL)==
            (operation<=4 ? DOE_DX_OK : DOE_DX_INVALID_ARGUMENT));
        if (pipeline) { doe_dx_pipeline_release(pipeline); pipeline=NULL; }
    }
    desc.blend_enabled=false;
    desc.color_write_mask=16;
    assert(doe_dx_pipeline_create_render(context,&desc,&pipeline,NULL)==DOE_DX_INVALID_ARGUMENT && !pipeline);
    desc.color_write_mask=15; desc.cull=(doe_dx_cull)99;
    assert(doe_dx_pipeline_create_render(context,&desc,&pipeline,NULL)==DOE_DX_INVALID_ARGUMENT && !pipeline);
    desc.cull=DOE_DX_CULL_NONE; desc.topology=(doe_dx_topology)99;
    assert(doe_dx_pipeline_create_render(context,&desc,&pipeline,NULL)==DOE_DX_INVALID_ARGUMENT && !pipeline);
    assert(!mock.pipelines && doe_dx_context_destroy(context)==DOE_DX_OK);
    mock_reset();
}
static void multisample_pass(void)
{
    mock_reset();
    doe_dx_context *context=NULL;
    assert(doe_dx_context_create(&(doe_dx_options){0},&context,NULL)==DOE_DX_OK);
    doe_dx_texture *color=NULL,*resolved=NULL,*copy=NULL;
    doe_dx_texture_desc image={4,4,DOE_DX_RGBA8_UNORM,
        DOE_DX_TEXTURE_RENDER_ATTACHMENT|DOE_DX_TEXTURE_COPY_SRC|DOE_DX_TEXTURE_COPY_DST};
    assert(doe_dx_texture_create_samples(context,&image,4,&color,NULL)==DOE_DX_OK);
    assert(doe_dx_texture_create_samples(context,&image,4,&copy,NULL)==DOE_DX_OK);
    assert(doe_dx_texture_create(context,&image,&resolved,NULL)==DOE_DX_OK);
    assert(doe_dx_texture_samples(color)==4 && doe_dx_texture_samples(resolved)==1);
    doe_dx_texture_footprint footprint;
    assert(doe_dx_texture_copy_footprint(color,(doe_dx_texture_layout){0},&footprint)==DOE_DX_UNSUPPORTED);
    doe_dx_commands *commands=NULL;
    assert(doe_dx_commands_create(context,&commands,NULL)==DOE_DX_OK);
    doe_dx_render_pass pass={.color=color,.resolve=resolved,.discard=true};
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_OK);
    assert(doe_dx_find_texture(commands,resolved)->initialized && !resolved->initialized);
    assert(doe_dx_commands_copy_texture(commands,color,copy,NULL)==DOE_DX_OK);
    assert(doe_dx_commands_copy_texture(commands,color,resolved,NULL)==DOE_DX_UNSUPPORTED);
    pass.resolve=copy;
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_INVALID_ARGUMENT);
    pass.resolve=resolved;
    unsigned char code=1;
    doe_dx_render_pipeline_desc desc={.color_format=DOE_DX_RGBA8_UNORM,.samples=4,.alpha_to_coverage=true};
    for (size_t i=0;i<2;++i) desc.stages[i].resources.buffers=(doe_dx_pipeline_desc){&code,1,NULL,0};
    doe_dx_pipeline *pipeline=NULL;
    assert(doe_dx_pipeline_create_render(context,&desc,&pipeline,NULL)==DOE_DX_OK);
    doe_dx_render_draw packet=draw(pipeline);
    pass.draws=&packet; pass.draw_count=1;
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_OK);
    pass.color=resolved; pass.resolve=NULL;
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_INVALID_ARGUMENT);
    doe_dx_pipeline_release(pipeline);
    doe_dx_texture_release(color); doe_dx_texture_release(copy); doe_dx_texture_release(resolved);
    mock.failure=MOCK_SIGNAL;
    assert(doe_dx_commands_submit(commands,NULL)==DOE_DX_COMPLETION_UNKNOWN);
    doe_dx_commands_release(commands);
    assert(mock.textures==3 && mock.pipelines==1);
    mock.failure=MOCK_NONE; mock.completed=1;
    assert(doe_dx_context_poll(context,0,NULL)==DOE_DX_OK);
    assert(doe_dx_context_destroy(context)==DOE_DX_OK);
    mock_reset();
}

static void multiple_targets_stencil(void)
{
    mock_reset();
    doe_dx_context *context=NULL;
    assert(doe_dx_context_create(&(doe_dx_options){0},&context,NULL)==DOE_DX_OK);
    doe_dx_texture *textures[3]={0};
    doe_dx_texture_desc desc={4,4,DOE_DX_RGBA8_UNORM,DOE_DX_TEXTURE_RENDER_ATTACHMENT};
    for (size_t i=0;i<2;++i) assert(doe_dx_texture_create(context,&desc,&textures[i],NULL)==DOE_DX_OK);
    desc.format=DOE_DX_D24_UNORM_S8_UINT; desc.usage=DOE_DX_TEXTURE_DEPTH_ATTACHMENT;
    assert(doe_dx_texture_create(context,&desc,&textures[2],NULL)==DOE_DX_OK);
    unsigned char code=1;
    doe_dx_render_pipeline_desc graphics={.targets_explicit=true,.target_count=3,.depth_enabled=true,
        .depth_state_explicit=true,.depth_format=DOE_DX_D24_UNORM_S8_UINT,.depth_test=true,.depth_compare=DOE_DX_ALWAYS,
        .stencil_test=true,.stencil_read_mask=255,.stencil_write_mask=255,
        .stencil_front={.pass=2,.compare=DOE_DX_ALWAYS},.stencil_back={.compare=DOE_DX_ALWAYS}};
    graphics.targets[0]=(doe_dx_render_target){.format=DOE_DX_RGBA8_UNORM,.write_mask=15};
    graphics.targets[1].absent=true;
    graphics.targets[2]=graphics.targets[0];
    for (size_t i=0;i<2;++i) graphics.stages[i].resources.buffers=(doe_dx_pipeline_desc){&code,1,NULL,0};
    doe_dx_pipeline *pipeline=NULL;
    assert(doe_dx_pipeline_create_render(context,&graphics,&pipeline,NULL)==DOE_DX_OK);
    doe_dx_render_draw packet=draw(pipeline); packet.stencil_reference=17;
    doe_dx_render_color colors[3]={{.texture=textures[0],.clear=true},{0},{.texture=textures[1],.discard=true}};
    doe_dx_render_pass pass={.colors_explicit=true,.colors=colors,.color_count=3,.depth=textures[2],
        .clear_stencil=true,.stencil_clear=300,.discard_stencil=true,.draws=&packet,.draw_count=1};
    doe_dx_commands *commands=NULL;
    assert(doe_dx_commands_create(context,&commands,NULL)==DOE_DX_OK);
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_OK);
    assert(commands->texture_count==3 && mock.render_depth.stencil==44 && mock.render_depth.clear_stencil &&
        mock.render_depth.discard_stencil && mock.last_render_draw.stencil_reference==17);
    colors[2].texture=textures[0];
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_INVALID_ARGUMENT);
    colors[2].texture=textures[1]; pass.clear_stencil=false; pass.discard_stencil=false; pass.stencil_read_only=true;
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_INVALID_ARGUMENT);
    doe_dx_commands_release(commands);
    for (size_t i=0;i<3;++i) doe_dx_texture_release(textures[i]);
    doe_dx_pipeline_release(pipeline);
    assert(doe_dx_context_destroy(context)==DOE_DX_OK);
    mock_reset();
}

static void read_only_depth_sampling(void)
{
    doe_dx_context *context=NULL;
    assert(doe_dx_context_create(NULL,&context,NULL)==DOE_DX_OK);
    unsigned char code=1;
    doe_dx_texture_binding_layout image={.shader_register=0,.format=DOE_DX_D32_FLOAT,.access=DOE_DX_READ_ONLY};
    doe_dx_texture_contract contract={.sample_class=DOE_DX_SAMPLE_DEPTH,.dimension=2};
    doe_dx_render_pipeline_desc desc={.fragment_absent=true,.color_absent=true,.depth_enabled=true,
        .depth_compare=DOE_DX_ALWAYS};
    desc.stages[0]=(doe_dx_dynamic_pipeline_desc){.resources={.buffers={&code,1,NULL,0},.textures=&image,.texture_count=1},
        .texture_contracts=&contract};
    doe_dx_pipeline *pipeline=NULL;
    assert(doe_dx_pipeline_create_render(context,&desc,&pipeline,NULL)==DOE_DX_OK);
    doe_dx_texture *depth=NULL;
    assert(doe_dx_texture_create(context,&(doe_dx_texture_desc){4,4,DOE_DX_D32_FLOAT,
        DOE_DX_TEXTURE_DEPTH_ATTACHMENT|DOE_DX_TEXTURE_SAMPLED},&depth,NULL)==DOE_DX_OK);
    doe_dx_commands *commands=NULL;
    assert(doe_dx_commands_create(context,&commands,NULL)==DOE_DX_OK);
    doe_dx_render_draw packet=draw(pipeline);
    doe_dx_texture_view_desc view={.format=DOE_DX_D32_FLOAT,.dimension=2,.mip_count=1,.layer_count=1,.aspect=1};
    packet.stages[0]=(doe_dx_dynamic_resources){.resources={.textures=&depth,.texture_count=1},.texture_views=&view};
    doe_dx_render_pass pass={.depth=depth,.depth_read_only=true,.draws=&packet,.draw_count=1};
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_UNINITIALIZED);
    assert(doe_dx_commands_initialize_texture(commands,depth,NULL)==DOE_DX_OK);
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_OK);
    assert(mock.render_depth.texture==depth->native && mock.render_depth.depth_read_only);
    pass.depth_read_only=false;
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_INVALID_ARGUMENT);
    doe_dx_texture_release(depth); doe_dx_pipeline_release(pipeline); doe_dx_commands_release(commands);
    assert(doe_dx_context_destroy(context)==DOE_DX_OK);
    mock_reset();
}
/* A new texture is cleared by a submission of its own. Rendering to one of its
 * mips or layers follows that on the queue, and does not wait for it. */
static void pending_attachment_views(void)
{
    static const struct { doe_dx_format format; uint32_t usage; } cases[]={
        {DOE_DX_RGBA8_UNORM,DOE_DX_TEXTURE_RENDER_ATTACHMENT},{DOE_DX_D32_FLOAT_S8_UINT,DOE_DX_TEXTURE_DEPTH_ATTACHMENT}};
    doe_dx_context *context=NULL;
    assert(doe_dx_context_create(NULL,&context,NULL)==DOE_DX_OK);
    for (size_t i=0;i<sizeof(cases)/sizeof(*cases);++i) {
        const doe_dx_texture_shape shape={.image={8,8,cases[i].format,cases[i].usage},
            .dimension=2,.depth_or_layers=2,.mip_levels=2,.samples=1};
        const doe_dx_texture_view_desc view={.format=cases[i].format,.dimension=3,.base_mip=1,.mip_count=1,.base_layer=1,.layer_count=1};
        doe_dx_texture *texture=NULL;
        doe_dx_commands *clear=NULL,*commands=NULL;
        assert(doe_dx_texture_create_shape(context,&shape,&texture,NULL)==DOE_DX_OK);
        assert(doe_dx_commands_create(context,&clear,NULL)==DOE_DX_OK);
        assert(doe_dx_commands_initialize_texture(clear,texture,NULL)==DOE_DX_OK);
        assert(doe_dx_commands_submit(clear,NULL)==DOE_DX_OK);
        assert(doe_dx_commands_create(context,&commands,NULL)==DOE_DX_OK);
        const doe_dx_render_color color={.texture=texture,.clear=true,.view=view};
        const doe_dx_render_pass pass=i ? (doe_dx_render_pass){.colors_explicit=true,.depth=texture,.depth_view=view,.clear_depth=true} :
            (doe_dx_render_pass){.colors_explicit=true,.colors=&color,.color_count=1};
        assert(!texture->owner && texture->pending==clear && !texture->initialized);
        assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_OK && texture->owner==commands);
        mock.completed=i+1;
        assert(doe_dx_context_poll(context,0,NULL)==DOE_DX_OK && texture->initialized && texture->owner==commands);
        doe_dx_commands_release(clear); doe_dx_commands_release(commands); doe_dx_texture_release(texture);
    }
    assert(doe_dx_context_destroy(context)==DOE_DX_OK);
    mock_reset();
}
static void selected_attachment_views(void)
{
    doe_dx_context *context=NULL;
    assert(doe_dx_context_create(NULL,&context,NULL)==DOE_DX_OK);
    doe_dx_texture_shape shape={.image={8,8,DOE_DX_RGBA8_UNORM,DOE_DX_TEXTURE_RENDER_ATTACHMENT},
        .dimension=2,.depth_or_layers=2,.mip_levels=2,.samples=1};
    doe_dx_texture *texture=NULL;
    assert(doe_dx_texture_create_shape(context,&shape,&texture,NULL)==DOE_DX_OK);
    doe_dx_commands *commands=NULL;
    assert(doe_dx_commands_create(context,&commands,NULL)==DOE_DX_OK);
    doe_dx_render_color color={.texture=texture,.clear=true,
        .view={.format=DOE_DX_RGBA8_UNORM,.dimension=2,.base_mip=1,.mip_count=1,.base_layer=1,.layer_count=1}};
    doe_dx_render_pass pass={.colors_explicit=true,.colors=&color,.color_count=1};
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_UNINITIALIZED && !mock.render_passes);
    assert(doe_dx_commands_initialize_texture(commands,texture,NULL)==DOE_DX_OK);
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_OK);
    assert(mock.render_view.base_mip==1 && mock.render_view.base_layer==1);
    doe_dx_render_color layers[2]={color,color}; layers[1].view.base_layer=0;
    doe_dx_render_pass multiple={.colors_explicit=true,.colors=layers,.color_count=2};
    assert(doe_dx_commands_render(commands,&multiple,NULL)==DOE_DX_OK && commands->texture_count==1);
    layers[1].view.base_layer=1;
    assert(doe_dx_commands_render(commands,&multiple,NULL)==DOE_DX_INVALID_ARGUMENT);
    color.view.base_mip=2;
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_RANGE && mock.render_passes==2);
    doe_dx_texture_release(texture); doe_dx_commands_release(commands);
    shape.dimension=3; shape.depth_or_layers=4;
    assert(doe_dx_texture_create_shape(context,&shape,&texture,NULL)==DOE_DX_OK);
    assert(doe_dx_commands_create(context,&commands,NULL)==DOE_DX_OK);
    assert(doe_dx_commands_initialize_texture(commands,texture,NULL)==DOE_DX_OK);
    color.texture=texture; color.view=(doe_dx_texture_view_desc){.format=DOE_DX_RGBA8_UNORM,
        .dimension=6,.base_mip=1,.mip_count=1,.layer_count=1}; color.depth_slice=1;
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_OK && mock.render_depth_slice==1);
    color.depth_slice=2;
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_RANGE);
    doe_dx_texture_release(texture); doe_dx_commands_release(commands);
    assert(doe_dx_context_destroy(context)==DOE_DX_OK);
    mock_reset();
}
/* Usage scopes are per subresource: a draw reads other mips and layers of an
 * attached texture; any overlap with the attached one is refused. */
static void same_texture_views(void)
{
    doe_dx_context *context=NULL;
    assert(doe_dx_context_create(NULL,&context,NULL)==DOE_DX_OK);
    unsigned char code=1;
    doe_dx_texture_binding_layout image={.shader_register=0,.format=DOE_DX_RGBA8_UNORM,.access=DOE_DX_READ_ONLY};
    doe_dx_texture_contract contract={.sample_class=DOE_DX_SAMPLE_FLOAT,.dimension=2};
    doe_dx_render_pipeline_desc desc={.color_format=DOE_DX_RGBA8_UNORM};
    desc.stages[0].resources.buffers=(doe_dx_pipeline_desc){&code,1,NULL,0};
    desc.stages[1]=(doe_dx_dynamic_pipeline_desc){.resources={.buffers={&code,1,NULL,0},.textures=&image,.texture_count=1},
        .texture_contracts=&contract};
    doe_dx_pipeline *pipeline=NULL;
    assert(doe_dx_pipeline_create_render(context,&desc,&pipeline,NULL)==DOE_DX_OK);
    const doe_dx_texture_shape shape={.image={8,8,DOE_DX_RGBA8_UNORM,DOE_DX_TEXTURE_RENDER_ATTACHMENT|DOE_DX_TEXTURE_SAMPLED},
        .dimension=2,.depth_or_layers=2,.mip_levels=3,.samples=1};
    doe_dx_texture *texture=NULL;
    assert(doe_dx_texture_create_shape(context,&shape,&texture,NULL)==DOE_DX_OK);
    doe_dx_commands *commands=NULL;
    assert(doe_dx_commands_create(context,&commands,NULL)==DOE_DX_OK);
    assert(doe_dx_commands_initialize_texture(commands,texture,NULL)==DOE_DX_OK);
    doe_dx_render_color color={.texture=texture,.clear=true,
        .view={.format=DOE_DX_RGBA8_UNORM,.dimension=2,.base_mip=1,.mip_count=1,.base_layer=1,.layer_count=1}};
    static const struct { uint32_t mip,mips,layer; doe_dx_status status; } cases[]={
        {0,1,1,DOE_DX_OK},{2,1,1,DOE_DX_OK},{1,1,0,DOE_DX_OK},{0,3,0,DOE_DX_OK},
        {1,1,1,DOE_DX_INVALID_ARGUMENT},{0,2,1,DOE_DX_INVALID_ARGUMENT},{0,3,1,DOE_DX_INVALID_ARGUMENT}};
    for (size_t i=0;i<sizeof(cases)/sizeof(*cases);++i) {
        const doe_dx_texture_view_desc view={.format=DOE_DX_RGBA8_UNORM,.dimension=2,.base_mip=cases[i].mip,
            .mip_count=cases[i].mips,.base_layer=cases[i].layer,.layer_count=1};
        doe_dx_render_draw packet=draw(pipeline);
        packet.stages[1]=(doe_dx_dynamic_resources){.resources={.textures=&texture,.texture_count=1},.texture_views=&view};
        const doe_dx_render_pass pass={.colors_explicit=true,.colors=&color,.color_count=1,.draws=&packet,.draw_count=1};
        assert(doe_dx_commands_render(commands,&pass,NULL)==cases[i].status);
        assert(commands->texture_count==1); /* One lease however many views name it. */
    }
    doe_dx_texture_release(texture); doe_dx_pipeline_release(pipeline); doe_dx_commands_release(commands);
    assert(doe_dx_context_destroy(context)==DOE_DX_OK);
    mock_reset();
}
/* A pass that is refused after an earlier draw bound a shared texture with
 * unknown contents neither zeroes nor keeps it; an accepted one zeroes it once. */
static void shared_unknown_contents(void)
{
    doe_dx_context *context=NULL;
    assert(doe_dx_context_create(NULL,&context,NULL)==DOE_DX_OK);
    const doe_dx_texture_desc desc={4,4,DOE_DX_RGBA8_UNORM,DOE_DX_TEXTURE_RENDER_ATTACHMENT|DOE_DX_TEXTURE_SAMPLED};
    doe_dx_texture *color=NULL,*shared=NULL;
    assert(doe_dx_texture_create(context,&desc,&color,NULL)==DOE_DX_OK);
    assert(doe_dx_texture_create(context,&desc,&shared,NULL)==DOE_DX_OK);
    shared->shared=shared->shared_active=true;
    mock.zero_bytes=64;
    unsigned char code=1;
    doe_dx_texture_binding_layout image={.format=DOE_DX_RGBA8_UNORM,.access=DOE_DX_READ_ONLY};
    doe_dx_texture_contract contract={.sample_class=DOE_DX_SAMPLE_FLOAT,.dimension=2};
    doe_dx_render_pipeline_desc layout={.color_format=DOE_DX_RGBA8_UNORM};
    layout.stages[0].resources.buffers=(doe_dx_pipeline_desc){&code,1,NULL,0};
    layout.stages[1]=(doe_dx_dynamic_pipeline_desc){.resources={.buffers={&code,1,NULL,0},.textures=&image,.texture_count=1},
        .texture_contracts=&contract};
    doe_dx_pipeline *pipeline=NULL;
    assert(doe_dx_pipeline_create_render(context,&layout,&pipeline,NULL)==DOE_DX_OK);
    doe_dx_render_draw packets[2]={draw(pipeline),draw(pipeline)};
    packets[0].stages[1].resources=(doe_dx_compute_resources){.textures=&shared,.texture_count=1};
    doe_dx_render_pass pass={.color=color,.clear=true};
    doe_dx_commands *commands=NULL;
    assert(doe_dx_commands_create(context,&commands,NULL)==DOE_DX_OK);
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_OK);
    pass.draws=packets; pass.draw_count=2;
    for (unsigned native=0;native<2;++native) { /* Draw two lacks its texture, then the native pass fails. */
        if (native) { packets[1]=packets[0]; mock.zero_bytes=0; mock.failure=MOCK_DRAW; }
        assert(doe_dx_commands_render(commands,&pass,NULL)!=DOE_DX_OK);
        assert(commands->texture_count==1 && !commands->buffer_count && !commands->pipeline_count && !commands->fills);
        assert(!shared->owner && !mock.zero_fills && !mock.buffers && mock.render_passes==1);
    }
    mock.failure=MOCK_NONE;
    assert(doe_dx_commands_submit(commands,NULL)==DOE_DX_OK);
    mock.completed=1;
    assert(doe_dx_context_poll(context,0,NULL)==DOE_DX_OK);
    assert(color->initialized && !shared->initialized);
    doe_dx_commands_release(commands); commands=NULL;
    mock.zero_bytes=64;
    assert(doe_dx_commands_create(context,&commands,NULL)==DOE_DX_OK);
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_OK);
    assert(mock.zero_fills==1 && doe_dx_texture_ready(commands,shared) && commands->buffer_count==1);
    /* As an attachment the pass itself clears it, so no fill is needed. */
    doe_dx_commands_release(commands); commands=NULL;
    assert(doe_dx_commands_create(context,&commands,NULL)==DOE_DX_OK);
    assert(doe_dx_commands_render(commands,&(doe_dx_render_pass){.color=shared},NULL)==DOE_DX_OK);
    assert(mock.zero_fills==1 && mock.render_clear && doe_dx_texture_ready(commands,shared));
    doe_dx_commands_release(commands); doe_dx_pipeline_release(pipeline);
    doe_dx_texture_release(color); doe_dx_texture_release(shared);
    assert(doe_dx_context_destroy(context)==DOE_DX_OK);
    mock_reset();
}
int main(void)
{
    shared_unknown_contents();
    doe_dx_context *context=NULL;
    assert(doe_dx_context_create(&(doe_dx_options){0},&context,NULL)==DOE_DX_OK);
    doe_dx_texture *color=NULL;
    const doe_dx_texture_desc color_desc={4,4,DOE_DX_RGBA8_UNORM,
        DOE_DX_TEXTURE_RENDER_ATTACHMENT|DOE_DX_TEXTURE_COPY_SRC};
    assert(doe_dx_texture_create(context,&color_desc,&color,NULL)==DOE_DX_OK);
    doe_dx_binding_layout layouts[ROWS];
    doe_dx_sampler_layout samplers[SAMPLERS];
    doe_dx_sampler_desc values[SAMPLERS];
    for (size_t i=0;i<ROWS;++i) layouts[i]=(doe_dx_binding_layout){(uint32_t)i,0,4,DOE_DX_READ_ONLY,DOE_DX_STRUCTURED};
    for (size_t i=0;i<SAMPLERS;++i) {
        samplers[i]=(doe_dx_sampler_layout){(uint32_t)i,0,false};
        values[i]=(doe_dx_sampler_desc){.min_filter=DOE_DX_NEAREST,.mag_filter=DOE_DX_NEAREST,
            .mip_filter=DOE_DX_NEAREST,.address_u=DOE_DX_CLAMP,.address_v=DOE_DX_CLAMP,
            .address_w=DOE_DX_CLAMP,.max_lod=8,.max_anisotropy=1};
    }
    unsigned char bytecode=1;
    doe_dx_render_pipeline_desc desc={.color_format=DOE_DX_RGBA8_UNORM,.front_counter_clockwise=true};
    for (size_t stage=0;stage<STAGES;++stage)
        desc.stages[stage]=(doe_dx_dynamic_pipeline_desc){.resources={.buffers={&bytecode,1,layouts,ROWS}},
            .samplers=samplers,.sampler_count=SAMPLERS};
    doe_dx_pipeline *pipeline=NULL;
    /* Same native registers in independent stages are legal. */
    assert(doe_dx_pipeline_create_render(context,&desc,&pipeline,NULL)==DOE_DX_OK);
    layouts[0].shader_register=999;
    samplers[0].comparison=true;
    assert(pipeline->render->stages[0].bindings[0].shader_register==0 &&
        !pipeline->render->stages[1].samplers[0].comparison);
    doe_dx_buffer *upload=NULL,*buffers[STAGES][ROWS];
    doe_dx_buffer_binding bindings[STAGES][ROWS];
    assert(doe_dx_buffer_create(context,256,DOE_DX_UPLOAD,&upload,NULL)==DOE_DX_OK);
    doe_dx_commands *initialize=NULL;
    assert(doe_dx_commands_create(context,&initialize,NULL)==DOE_DX_OK);
    for (size_t stage=0;stage<STAGES;++stage) for (size_t i=0;i<ROWS;++i) {
        assert(doe_dx_buffer_create(context,256,DOE_DX_DEFAULT,&buffers[stage][i],NULL)==DOE_DX_OK);
        assert(doe_dx_commands_copy(initialize,upload,0,buffers[stage][i],0,256,NULL)==DOE_DX_OK);
        bindings[stage][i]=(doe_dx_buffer_binding){buffers[stage][i],0,256};
    }
    doe_dx_buffer_release(upload);
    assert(doe_dx_commands_submit(initialize,NULL)==DOE_DX_OK);
    doe_dx_commands_release(initialize);
    mock.completed=1;
    assert(doe_dx_context_poll(context,0,NULL)==DOE_DX_OK);
    doe_dx_render_draw packet=draw(pipeline);
    for (size_t stage=0;stage<STAGES;++stage)
        packet.stages[stage]=(doe_dx_dynamic_resources){.resources={bindings[stage],ROWS,NULL,0},
            .samplers=values,.sampler_count=SAMPLERS};
    doe_dx_render_pass pass={.color=color,.draws=&packet,.draw_count=1,.discard=true};
    for (size_t ordinal=1;ordinal<=4;++ordinal) {
        doe_dx_commands *failed=NULL;
        assert(doe_dx_commands_create(context,&failed,NULL)==DOE_DX_OK);
        mock.allocation_failure=mock.allocation_attempts+ordinal;
        assert(doe_dx_commands_render(failed,&pass,NULL)==DOE_DX_OUT_OF_MEMORY);
        mock.allocation_failure=0;
        assert(!failed->buffer_count && !failed->texture_count && !failed->pipeline_count && pipeline->references==1);
        assert(!mock.render_passes && !color->owner && !color->initialized);
        doe_dx_commands_release(failed);
    }
    doe_dx_commands *commands=NULL;
    assert(doe_dx_commands_create(context,&commands,NULL)==DOE_DX_OK);
    mock.failure=MOCK_DRAW;
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_NATIVE_FAILURE);
    assert(pipeline->references==1 && !commands->pipeline_count && !color->owner);
    mock.failure=MOCK_NONE;
    /* Only the SDK viewport bounds limit a viewport; nothing is recorded past them. */
    packet.viewport[0]=-32769;
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_UNSUPPORTED);
    packet.viewport[0]=32760; packet.viewport[2]=8;
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_UNSUPPORTED);
    packet.viewport[0]=0; packet.viewport[3]=-1;
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_UNSUPPORTED);
    assert(pipeline->references==1 && !commands->pipeline_count);
    /* WebGPU admits a viewport extending past the 4x4 attachment. */
    packet.viewport[0]=-4; packet.viewport[1]=-4; packet.viewport[2]=16; packet.viewport[3]=16;
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_OK);
    assert(mock.last_render_draw.viewport[0]==-4 && mock.last_render_draw.viewport[3]==16);
    assert(mock.render_clear && mock.render_discard && mock.render_draws==1);
    assert(commands->buffer_count==STAGES*ROWS && commands->pipeline_count==1 && pipeline->references==2);
    assert(mock.last_render_draw.stages[0]->buffer_count==ROWS && mock.last_render_draw.stages[1]->sampler_count==SAMPLERS);
    values[0].max_lod=2;
    assert(mock.last_render_draw.stages[1]->samplers[0].max_lod==8);
    assert(!color->initialized && doe_dx_find_texture(commands,color)->initialized);
    /* Compatible reads across both stages still take one existing buffer lease. */
    bindings[1][0]=bindings[0][0];
    packet.vertex_count=0;
    assert(doe_dx_commands_render(commands,&pass,NULL)==DOE_DX_OK);
    assert(commands->buffer_count==STAGES*ROWS && commands->pipeline_count==2 && pipeline->references==3);
    doe_dx_render_pass empty={.color=color};
    assert(doe_dx_commands_render(commands,&empty,NULL)==DOE_DX_OK && !mock.render_clear);
    empty.clear=true;
    empty.clear_color[0]=2; /* UNORM clamp is native, not narrowed validation. */
    assert(doe_dx_commands_render(commands,&empty,NULL)==DOE_DX_OK && mock.render_clear);
    for (size_t stage=0;stage<STAGES;++stage) for (size_t i=0;i<ROWS;++i) doe_dx_buffer_release(buffers[stage][i]);
    doe_dx_texture_release(color);
    doe_dx_pipeline_release(pipeline);
    mock.failure=MOCK_SIGNAL;
    assert(doe_dx_commands_submit(commands,NULL)==DOE_DX_COMPLETION_UNKNOWN);
    doe_dx_commands_release(commands);
    assert(mock.buffers==STAGES*ROWS && mock.pipelines==1 && mock.textures==1);
    mock.failure=MOCK_NONE;
    mock.completed=2;
    assert(doe_dx_context_poll(context,0,NULL)==DOE_DX_OK);
    assert(!mock.buffers && !mock.pipelines && !mock.textures && !mock.commands);
    assert(doe_dx_context_destroy(context)==DOE_DX_OK);
    mock_reset();
    aliases();
    fixed_state();
    depth_pass();
    depth_only_pass();
    multisample_pass();
    multiple_targets_stencil();
    pending_attachment_views();
    selected_attachment_views();
    same_texture_views();
    read_only_depth_sampling();
    dual_source();
    indirect_pass(false);
    indirect_pass(true);
    puts("PASS D3D12 render owner: independent stage128/32 layouts, empty/zero draws, real-init requests, sampler snapshots, OOM/native rollback and unknown early-release leases; no SDK/GPU");
    return 0;
}
