/* SPDX-License-Identifier: MIT */
#include "windows_internal.h"
#ifdef _WIN32

/* The uses of one texture form a list through next, from its first use on. */
typedef struct texture_use {
    doe_dx_native_texture *texture;
    doe_dx_binding_access access;
    doe_dx_texture_view_desc view;
    bool later; /* Not the first use of its texture. */
    size_t next; /* 0 ends the list: no list continues with row 0. */
} texture_use;

static bool includes(const texture_use *use,uint32_t mip,uint32_t layer,uint32_t plane)
{
    const doe_dx_texture_view_desc *view=&use->view;
    if (doe_dx_format_stencil(use->texture->format) && plane!=(view->aspect==2 ? 1u : 0u)) return false;
    /* Zero spans only occur in the legacy direct SDK-control/private entry. */
    return (!view->mip_count || (mip>=view->base_mip && mip-view->base_mip<view->mip_count)) &&
        (!view->layer_count || (layer>=view->base_layer && layer-view->base_layer<view->layer_count));
}
/* The pass owns the states of its depth attachment's subresource, both planes;
 * a zero view is the legacy entry's first mip and layer. */
static bool attached(const doe_dx_native_render_depth *depth,const doe_dx_native_texture *texture,uint32_t mip,uint32_t layer)
{
    return depth && depth->texture==texture && depth->view.base_mip==mip && depth->view.base_layer==layer;
}
uint32_t doe_dx_attached_planes(const doe_dx_native_render_depth *depth,const doe_dx_native_resources *resources)
{
    const uint32_t count=doe_dx_format_stencil(depth->texture->format) ? 2u : 1u;
    uint32_t planes=0;
    for (size_t i=0;i<resources->texture_count;++i) {
        if (resources->textures[i]!=depth->texture) continue;
        const texture_use use={.texture=resources->textures[i],.view=resources->texture_views[i]};
        for (uint32_t plane=0;plane<count;++plane)
            if (includes(&use,depth->view.base_mip,depth->view.base_layer,plane)) planes|=1u<<plane;
    }
    return planes;
}
typedef struct barrier_batch {
    ID3D12GraphicsCommandList *list;
    UINT pending;
    D3D12_RESOURCE_BARRIER rows[32];
} barrier_batch;
static void record_batch(barrier_batch *batch)
{
    if (batch->pending) ID3D12GraphicsCommandList_ResourceBarrier(batch->list,batch->pending,batch->rows);
    batch->pending=0;
}
static void move_texture(barrier_batch *batch,const doe_dx_native_texture *texture,UINT subresource,
    D3D12_RESOURCE_STATES state,bool restore)
{
    const D3D12_RESOURCE_STATES rest=doe_dx_texture_rest(texture);
    if (state==rest) return;
    D3D12_RESOURCE_BARRIER *row=&batch->rows[batch->pending++];
    *row=(D3D12_RESOURCE_BARRIER){.Type=D3D12_RESOURCE_BARRIER_TYPE_TRANSITION};
    row->Transition.pResource=texture->resource; row->Transition.Subresource=subresource;
    row->Transition.StateBefore=restore ? state : rest;
    row->Transition.StateAfter=restore ? rest : state;
    if (batch->pending==sizeof(batch->rows)/sizeof(batch->rows[0])) record_batch(batch);
}
static void transition_textures(ID3D12GraphicsCommandList *list,const texture_use *uses,size_t count,
    const doe_dx_native_render_depth *depth,D3D12_RESOURCE_STATES read,bool restore)
{
    barrier_batch batch;
    batch.list=list; batch.pending=0;
    for (size_t i=0;i<count;++i) {
        doe_dx_native_texture *texture=uses[i].texture;
        if (uses[i].later) continue;
        uint32_t mips=texture->description.MipLevels ? texture->description.MipLevels : 1u;
        uint32_t layers=texture->description.Dimension==D3D12_RESOURCE_DIMENSION_TEXTURE3D ? 1u :
            texture->description.DepthOrArraySize ? texture->description.DepthOrArraySize : 1u;
        uint32_t planes=doe_dx_format_stencil(texture->format) ? 2u : 1u;
        bool whole=planes==1 && !(depth && depth->texture==texture);
        size_t j=i;
        do {
            const doe_dx_texture_view_desc *view=&uses[j].view;
            if (uses[j].access!=uses[i].access || view->base_mip || view->base_layer ||
                (view->mip_count && view->mip_count!=mips) || (view->layer_count && view->layer_count!=layers)) whole=false;
        } while ((j=uses[j].next)!=0);
        if (whole) {
            D3D12_RESOURCE_STATES state=uses[i].access==DOE_DX_READ_ONLY ? read : D3D12_RESOURCE_STATE_UNORDERED_ACCESS;
            move_texture(&batch,texture,D3D12_RESOURCE_BARRIER_ALL_SUBRESOURCES,state,restore);
            continue;
        }
        for (uint32_t plane=0;plane<planes;++plane) for (uint32_t layer=0;layer<layers;++layer)
            for (uint32_t mip=0;mip<mips;++mip) {
                bool active=false;
                D3D12_RESOURCE_STATES state=D3D12_RESOURCE_STATE_COMMON;
                j=i;
                do {
                    if (!includes(&uses[j],mip,layer,plane)) continue;
                    active=true;
                    state|=uses[j].access==DOE_DX_READ_ONLY ? read : D3D12_RESOURCE_STATE_UNORDERED_ACCESS;
                } while ((j=uses[j].next)!=0);
                if (!active || attached(depth,texture,mip,layer)) continue;
                move_texture(&batch,texture,mip+layer*mips+plane*mips*layers,state,restore);
            }
    }
    record_batch(&batch);
}

static D3D12_RESOURCE_STATES shader_read(bool graphics)
{
    return graphics ? D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE|D3D12_RESOURCE_STATE_PIXEL_SHADER_RESOURCE :
        D3D12_RESOURCE_STATE_NON_PIXEL_SHADER_RESOURCE;
}
size_t doe_dx_set_buffer_states(const doe_dx_resource_set *sets,size_t count,bool graphics,doe_dx_buffer_state *out)
{
    size_t used=0;
    for (size_t stage=0;stage<count;++stage) {
        const doe_dx_resource_set *set=&sets[stage];
        for (size_t i=0;i<set->resources->buffer_count;++i) {
            D3D12_RESOURCE_STATES state=D3D12_RESOURCE_STATE_COMMON;
            switch (doe_dx_buffer_descriptor_kind(&set->buffers[i])) {
            case DOE_DX_DESCRIPTOR_CBV: state=D3D12_RESOURCE_STATE_VERTEX_AND_CONSTANT_BUFFER; break;
            case DOE_DX_DESCRIPTOR_SRV: state=shader_read(graphics); break;
            case DOE_DX_DESCRIPTOR_UAV: state=D3D12_RESOURCE_STATE_UNORDERED_ACCESS; break;
            case DOE_DX_DESCRIPTOR_INVALID: abort();
            }
            used=doe_dx_add_buffer_state(out,used,set->resources->buffers[i].buffer,state);
        }
    }
    return used;
}
static size_t set_textures(const doe_dx_resource_set *sets,size_t count,texture_use *out)
{
    size_t used=0;
    for (size_t stage=0;stage<count;++stage)
        for (size_t i=0;i<sets[stage].resources->texture_count;++i) {
            size_t last=used;
            for (size_t j=0;j<used;++j) if (out[j].texture==sets[stage].resources->textures[i]) last=j;
            out[used]=(texture_use){.texture=sets[stage].resources->textures[i],.access=sets[stage].textures[i].access,
                .view=sets[stage].resources->texture_views[i],.later=last<used};
            if (last<used) out[last].next=used;
            ++used;
        }
    return used;
}
static void transition_sets(doe_dx_native_commands *commands,const doe_dx_resource_set *sets,
    size_t count,bool graphics,const doe_dx_native_binding *vertices,size_t vertex_count,
    const doe_dx_native_binding *indices,const doe_dx_native_binding *indirect,const doe_dx_native_render_depth *depth,bool restore)
{
    doe_dx_buffer_state buffers[DOE_DX_RENDER_DESCRIPTORS+DOE_DX_MAX_VERTEX_BUFFERS+2];
    texture_use textures[DOE_DX_RENDER_DESCRIPTORS];
    size_t buffer_count=doe_dx_set_buffer_states(sets,count,graphics,buffers);
    for (size_t i=0;i<vertex_count;++i) if (vertices[i].buffer)
        buffer_count=doe_dx_add_buffer_state(buffers,buffer_count,vertices[i].buffer,D3D12_RESOURCE_STATE_VERTEX_AND_CONSTANT_BUFFER);
    if (indices && indices->buffer)
        buffer_count=doe_dx_add_buffer_state(buffers,buffer_count,indices->buffer,D3D12_RESOURCE_STATE_INDEX_BUFFER);
    if (indirect && indirect->buffer)
        buffer_count=doe_dx_add_buffer_state(buffers,buffer_count,indirect->buffer,D3D12_RESOURCE_STATE_INDIRECT_ARGUMENT);
    doe_dx_apply_buffer_states(commands->list,buffers,buffer_count,restore);
    transition_textures(commands->list,textures,set_textures(sets,count,textures),depth,shader_read(graphics),restore);
}
void doe_dx_transition_set_textures(doe_dx_native_commands *commands,const doe_dx_resource_set *sets,
    size_t count,bool graphics,bool restore)
{
    texture_use textures[DOE_DX_RENDER_DESCRIPTORS];
    const size_t used=set_textures(sets,count,textures);
    if (used) transition_textures(commands->list,textures,used,NULL,shader_read(graphics),restore);
}
void doe_dx_transition_sets(doe_dx_native_commands *commands,const doe_dx_resource_set *sets,
    size_t count,bool graphics,bool restore)
{
    transition_sets(commands,sets,count,graphics,NULL,0,NULL,NULL,NULL,restore);
}
void doe_dx_transition_vertex_sets(doe_dx_native_commands *commands,const doe_dx_resource_set *sets,
    size_t count,const doe_dx_native_binding *vertices,size_t vertex_count,bool restore)
{
    transition_sets(commands,sets,count,true,vertices,vertex_count,NULL,NULL,NULL,restore);
}
void doe_dx_transition_render_sets(doe_dx_native_commands *commands,const doe_dx_resource_set *sets,
    size_t count,const doe_dx_native_render_draw *draw,const doe_dx_native_render_depth *depth,bool restore)
{
    transition_sets(commands,sets,count,true,draw->vertices,draw->vertex_buffer_count,&draw->indices,&draw->indirect,depth,restore);
}
void doe_dx_transition_resources(doe_dx_native_commands *commands,doe_dx_native_pipeline *pipeline,
    const doe_dx_native_resources *resources,bool graphics,bool restore)
{
    const doe_dx_resource_set set={pipeline->bindings,pipeline->textures,resources};
    doe_dx_transition_sets(commands,&set,1,graphics,restore);
}

/* Whole render pass state union (WebGPU makes the pass one usage scope, as
 * Dawn's PrepareResourcesForRenderPass assumes): each resource transitions
 * once at pass start and back once at pass end. A resource written as UAV by
 * more than one draw gets a UAV barrier before each later writer, keeping the
 * ordering the former per-draw round trip gave. */
struct doe_dx_pass_states {
    uint64_t serial; /* Buffers and textures that carry it know their row. */
    doe_dx_buffer_state *buffers;
    bool *buffer_written;
    size_t buffer_count;
    texture_use *textures;
    bool *texture_written;
    size_t texture_count;
    bool any_uav;
    const doe_dx_native_render_depth *depth; /* Borrowed for the pass. */
};
static bool recorded_draw(const doe_dx_native_render_draw *draw)
{
    return !draw->query && (draw->indirect.buffer || (draw->vertex_count && draw->instance_count));
}
static void draw_sets(const doe_dx_native_render_draw *draw,doe_dx_resource_set sets[DOE_DX_RENDER_STAGES])
{
    for (size_t stage=0;stage<DOE_DX_RENDER_STAGES;++stage) {
        const doe_dx_binding_plan *plan=&draw->pipeline->render->stages[stage];
        sets[stage]=(doe_dx_resource_set){plan->bindings,plan->textures,draw->stages[stage]};
    }
}
/* A draw whose binding set an earlier draw already contributed adds only its
 * own vertex, index and indirect buffers; owners holds one draw per set. */
static bool first_of_set(const doe_dx_native_render_draw **owners,const doe_dx_native_render_draw *draw)
{
    const doe_dx_native_render_draw *owner=owners[draw->binding_set];
    if (owner && owner->pipeline==draw->pipeline && owner->stages[0]==draw->stages[0] && owner->stages[1]==draw->stages[1])
        return false;
    if (!owner) owners[draw->binding_set]=draw;
    return true;
}
static void add_pass_buffer(doe_dx_pass_states *pass,doe_dx_native_buffer *buffer,D3D12_RESOURCE_STATES state)
{
    if (buffer->pass_serial==pass->serial) { pass->buffers[buffer->pass_row].state|=state; return; }
    buffer->pass_serial=pass->serial;
    buffer->pass_row=pass->buffer_count;
    pass->buffers[pass->buffer_count++]=(doe_dx_buffer_state){buffer,state};
}
/* False when the pass already uses the texture with another access: one state
 * per resource cannot hold both. */
static bool add_pass_texture(doe_dx_pass_states *pass,const texture_use *use)
{
    doe_dx_native_texture *texture=use->texture;
    const size_t added=pass->texture_count;
    const bool later=texture->pass_serial==pass->serial;
    if (later) {
        size_t at=texture->pass_row;
        if (pass->textures[at].access!=use->access) return false;
        while (memcmp(&pass->textures[at].view,&use->view,sizeof(use->view))) {
            if (!pass->textures[at].next) { pass->textures[at].next=added; break; }
            at=pass->textures[at].next;
        }
        if (pass->textures[at].next!=added) return true; /* The same view again. */
    } else {
        texture->pass_serial=pass->serial;
        texture->pass_row=added;
    }
    pass->textures[added]=(texture_use){.texture=texture,.access=use->access,.view=use->view,.later=later};
    pass->texture_count=added+1;
    return true;
}
static bool pass_union(doe_dx_pass_states *pass,const doe_dx_native_render_draw *draws,size_t count,
    const doe_dx_native_render_draw **owners)
{
    for (size_t i=0;i<count;++i) {
        const doe_dx_native_render_draw *draw=&draws[i];
        if (!recorded_draw(draw)) continue;
        doe_dx_resource_set sets[DOE_DX_RENDER_STAGES];
        draw_sets(draw,sets);
        const bool resources=first_of_set(owners,draw);
        doe_dx_buffer_state local[DOE_DX_RENDER_DESCRIPTORS];
        const size_t used=resources ? doe_dx_set_buffer_states(sets,DOE_DX_RENDER_STAGES,true,local) : 0;
        for (size_t j=0;j<used;++j)
            add_pass_buffer(pass,local[j].buffer,local[j].state);
        for (size_t j=0;j<draw->vertex_buffer_count;++j) if (draw->vertices[j].buffer)
            add_pass_buffer(pass,draw->vertices[j].buffer,D3D12_RESOURCE_STATE_VERTEX_AND_CONSTANT_BUFFER);
        if (draw->indices.buffer) add_pass_buffer(pass,draw->indices.buffer,D3D12_RESOURCE_STATE_INDEX_BUFFER);
        if (draw->indirect.buffer) add_pass_buffer(pass,draw->indirect.buffer,D3D12_RESOURCE_STATE_INDIRECT_ARGUMENT);
        texture_use textures[DOE_DX_RENDER_DESCRIPTORS];
        const size_t texture_count=resources ? set_textures(sets,DOE_DX_RENDER_STAGES,textures) : 0;
        for (size_t j=0;j<texture_count;++j) {
            if (!add_pass_texture(pass,&textures[j])) return false;
            if (textures[j].access!=DOE_DX_READ_ONLY) pass->any_uav=true;
        }
    }
    for (size_t i=0;i<pass->buffer_count;++i) {
        const D3D12_RESOURCE_STATES state=pass->buffers[i].state;
        if (!(state&D3D12_RESOURCE_STATE_UNORDERED_ACCESS)) continue;
        if (state!=D3D12_RESOURCE_STATE_UNORDERED_ACCESS) return false; /* UAV is exclusive. */
        pass->any_uav=true;
    }
    return true;
}
static void pass_states_free(doe_dx_pass_states *pass)
{
    free(pass->buffers);
    free(pass->buffer_written);
    free(pass->textures);
    free(pass->texture_written);
    free(pass);
}
bool doe_dx_pass_states_begin(doe_dx_native_commands *commands,const doe_dx_native_render_draw *draws,size_t count,
    const doe_dx_native_render_depth *depth,doe_dx_pass_states **out)
{
    *out=NULL;
    size_t set_count=0;
    for (size_t i=0;i<count;++i)
        if (recorded_draw(&draws[i]) && draws[i].binding_set>=set_count) set_count=draws[i].binding_set+1;
    const doe_dx_native_render_draw **owners=set_count ? calloc(set_count,sizeof(*owners)) : NULL;
    if (set_count && !owners) return false;
    /* Upper bound: each set's stage rows once, plus every draw's own buffers. */
    size_t buffers=0,textures=0;
    for (size_t i=0;i<count;++i) {
        const doe_dx_native_render_draw *draw=&draws[i];
        if (!recorded_draw(draw)) continue;
        size_t draw_buffers=(draw->indices.buffer ? 1u : 0u)+(draw->indirect.buffer ? 1u : 0u),draw_textures=0;
        for (size_t j=0;j<draw->vertex_buffer_count;++j) if (draw->vertices[j].buffer) ++draw_buffers;
        if (first_of_set(owners,draw))
            for (size_t stage=0;stage<DOE_DX_RENDER_STAGES;++stage) {
                draw_buffers+=draw->stages[stage]->buffer_count;
                draw_textures+=draw->stages[stage]->texture_count;
            }
        if (draw_buffers>SIZE_MAX/sizeof(doe_dx_buffer_state)-buffers ||
            draw_textures>SIZE_MAX/sizeof(texture_use)-textures) { free(owners); return false; }
        buffers+=draw_buffers;
        textures+=draw_textures;
    }
    if (set_count) memset(owners,0,set_count*sizeof(*owners));
    doe_dx_pass_states *pass=calloc(1,sizeof(*pass));
    if (!pass) { free(owners); return false; }
    pass->serial=++commands->context->pass_serial;
    pass->depth=depth;
    pass->buffers=buffers ? calloc(buffers,sizeof(*pass->buffers)) : NULL;
    pass->buffer_written=buffers ? calloc(buffers,sizeof(*pass->buffer_written)) : NULL;
    pass->textures=textures ? calloc(textures,sizeof(*pass->textures)) : NULL;
    pass->texture_written=textures ? calloc(textures,sizeof(*pass->texture_written)) : NULL;
    if ((buffers && (!pass->buffers || !pass->buffer_written)) ||
        (textures && (!pass->textures || !pass->texture_written)) || !pass_union(pass,draws,count,owners)) {
        free(owners);
        pass_states_free(pass);
        return false;
    }
    free(owners);
    doe_dx_apply_buffer_states(commands->list,pass->buffers,pass->buffer_count,false);
    transition_textures(commands->list,pass->textures,pass->texture_count,depth,shader_read(true),false);
    *out=pass;
    return true;
}
void doe_dx_pass_states_draw(doe_dx_native_commands *commands,doe_dx_pass_states *pass,
    const doe_dx_native_render_draw *draw)
{
    if (!pass->any_uav) return;
    doe_dx_resource_set sets[DOE_DX_RENDER_STAGES];
    draw_sets(draw,sets);
    D3D12_RESOURCE_BARRIER barriers[DOE_DX_RENDER_DESCRIPTORS];
    UINT pending=0;
    doe_dx_buffer_state local[DOE_DX_RENDER_DESCRIPTORS];
    const size_t used=doe_dx_set_buffer_states(sets,DOE_DX_RENDER_STAGES,true,local);
    for (size_t j=0;j<used;++j) {
        if (local[j].state!=D3D12_RESOURCE_STATE_UNORDERED_ACCESS) continue;
        const size_t row=local[j].buffer->pass_row;
        if (pass->buffer_written[row]) {
            barriers[pending]=(D3D12_RESOURCE_BARRIER){.Type=D3D12_RESOURCE_BARRIER_TYPE_UAV};
            barriers[pending++].UAV.pResource=local[j].buffer->resource;
        }
        pass->buffer_written[row]=true;
    }
    texture_use textures[DOE_DX_RENDER_DESCRIPTORS];
    const size_t texture_count=set_textures(sets,DOE_DX_RENDER_STAGES,textures);
    for (size_t j=0;j<texture_count;++j) {
        if (textures[j].later || textures[j].access==DOE_DX_READ_ONLY) continue;
        const size_t row=textures[j].texture->pass_row;
        const bool written=pass->texture_written[row];
        pass->texture_written[row]=true;
        if (written) {
            barriers[pending]=(D3D12_RESOURCE_BARRIER){.Type=D3D12_RESOURCE_BARRIER_TYPE_UAV};
            barriers[pending++].UAV.pResource=textures[j].texture->resource;
        }
    }
    if (pending) ID3D12GraphicsCommandList_ResourceBarrier(commands->list,pending,barriers);
}
void doe_dx_pass_states_end(doe_dx_native_commands *commands,doe_dx_pass_states *pass)
{
    doe_dx_apply_buffer_states(commands->list,pass->buffers,pass->buffer_count,true);
    transition_textures(commands->list,pass->textures,pass->texture_count,pass->depth,shader_read(true),true);
    pass_states_free(pass);
}
#endif
