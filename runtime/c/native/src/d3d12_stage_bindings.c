/* SPDX-License-Identifier: MIT */
#include "d3d12_binding_internal.h"

static const DoeCompilerHandleV6 *handle(const doe_shader_view *view,uint32_t index)
{
    const DoeCompilerHandleV6 *result = NULL;
    if (view->handle_count && !view->handles) return NULL;
    for (size_t i = 0; i < view->handle_count; ++i) if (view->handles[i].resource_index == index) {
        if (result) return NULL;
        result = &view->handles[i];
    }
    return result;
}
static bool storage_format(uint32_t value,doe_dx_format *out,uint32_t *scalar)
{
    switch (value) {
#define FORMAT(name,native,leaf) case DOE_COMPILER_FORMAT_##name: *out=DOE_DX_##native; *scalar=DOE_COMPILER_LEAF_##leaf; return true;
    FORMAT(RGBA32FLOAT,RGBA32_FLOAT,F32) FORMAT(RGBA16FLOAT,RGBA16_FLOAT,F32)
    FORMAT(R32FLOAT,R32_FLOAT,F32) FORMAT(RGBA8UNORM,RGBA8_UNORM,F32)
    FORMAT(RGBA8SNORM,RGBA8_SNORM,F32) FORMAT(RG32FLOAT,RG32_FLOAT,F32)
    FORMAT(RG16FLOAT,RG16_FLOAT,F32) FORMAT(RG11B10UFLOAT,RG11B10_FLOAT,F32)
    FORMAT(R16FLOAT,R16_FLOAT,F32) FORMAT(RGBA16UNORM,RGBA16_UNORM,F32)
    FORMAT(RGB10A2UNORM,RGB10A2_UNORM,F32) FORMAT(RG16UNORM,RG16_UNORM,F32)
    FORMAT(RG8UNORM,RG8_UNORM,F32) FORMAT(R16UNORM,R16_UNORM,F32)
    FORMAT(R8UNORM,R8_UNORM,F32) FORMAT(RGBA16SNORM,RGBA16_SNORM,F32)
    FORMAT(RG16SNORM,RG16_SNORM,F32) FORMAT(RG8SNORM,RG8_SNORM,F32)
    FORMAT(R16SNORM,R16_SNORM,F32) FORMAT(R8SNORM,R8_SNORM,F32)
    FORMAT(RGBA32SINT,RGBA32_SINT,I32) FORMAT(RGBA16SINT,RGBA16_SINT,I32)
    FORMAT(RGBA8SINT,RGBA8_SINT,I32) FORMAT(R32SINT,R32_SINT,I32)
    FORMAT(RG32SINT,RG32_SINT,I32) FORMAT(RG16SINT,RG16_SINT,I32)
    FORMAT(RG8SINT,RG8_SINT,I32) FORMAT(R16SINT,R16_SINT,I32)
    FORMAT(R8SINT,R8_SINT,I32) FORMAT(RGBA32UINT,RGBA32_UINT,U32)
    FORMAT(RGBA16UINT,RGBA16_UINT,U32) FORMAT(RGBA8UINT,RGBA8_UINT,U32)
    FORMAT(R32UINT,R32_UINT,U32) FORMAT(RGB10A2UINT,RGB10A2_UINT,U32)
    FORMAT(RG32UINT,RG32_UINT,U32) FORMAT(RG16UINT,RG16_UINT,U32)
    FORMAT(RG8UINT,RG8_UINT,U32) FORMAT(R16UINT,R16_UINT,U32)
    FORMAT(R8UINT,R8_UINT,U32) FORMAT(BGRA8UNORM,BGRA8_UNORM,F32)
#undef FORMAT
    default: return false;
    }
}
static bool texture(const DoeCompilerResourceV4 *resource,const DoeCompilerHandleV6 *typed,
    const DoeCompilerHlslBindingV11 *target,doe_dx_texture_binding_layout *out,doe_dx_texture_contract *contract)
{
    if (!typed || (typed->view_dimension<DOE_COMPILER_VIEW_1D || typed->view_dimension>DOE_COMPILER_VIEW_3D) ||
        (typed->flags & ~(DOE_COMPILER_HANDLE_MULTISAMPLED|DOE_COMPILER_HANDLE_DEPTH|DOE_COMPILER_HANDLE_EXTERNAL)) || target->stride) return false;
    if ((typed->flags & DOE_COMPILER_HANDLE_EXTERNAL) &&
        (typed->flags != DOE_COMPILER_HANDLE_EXTERNAL || typed->view_dimension != DOE_COMPILER_VIEW_2D ||
        typed->sample_scalar != DOE_COMPILER_LEAF_F32 || resource->kind != DOE_COMPILER_SAMPLED_TEXTURE ||
        resource->access != DOE_COMPILER_READ)) return false;
    *out = (doe_dx_texture_binding_layout){.shader_register=target->shader_register,.register_space=target->register_space};
    if (resource->kind == DOE_COMPILER_STORAGE_TEXTURE) {
        if (typed->flags) return false;
        uint32_t scalar = 0;
        if (!storage_format(typed->storage_format,&out->format,&scalar) || typed->sample_scalar != scalar) return false;
        if (resource->access == DOE_COMPILER_READ) out->access = DOE_DX_READ_ONLY;
        else if (resource->access == DOE_COMPILER_WRITE || resource->access == DOE_COMPILER_READ_WRITE)
            out->access = DOE_DX_READ_WRITE;
        else return false;
        out->write_only=resource->access==DOE_COMPILER_WRITE;
        *contract = (doe_dx_texture_contract){.storage=true};
    } else if (resource->kind == DOE_COMPILER_SAMPLED_TEXTURE && !typed->storage_format &&
        resource->access == DOE_COMPILER_READ) {
        out->access = DOE_DX_READ_ONLY;
        if (typed->sample_scalar == DOE_COMPILER_LEAF_F32) contract->sample_class=DOE_DX_SAMPLE_FLOAT;
        else if (typed->sample_scalar == DOE_COMPILER_LEAF_U32) contract->sample_class=DOE_DX_SAMPLE_UINT;
        else if (typed->sample_scalar == DOE_COMPILER_LEAF_I32) contract->sample_class=DOE_DX_SAMPLE_SINT;
        else return false;
        if (typed->flags & DOE_COMPILER_HANDLE_MULTISAMPLED)
            contract->sample_class=typed->sample_scalar==DOE_COMPILER_LEAF_F32 ? DOE_DX_SAMPLE_FLOAT_MS :
                typed->sample_scalar==DOE_COMPILER_LEAF_U32 ? DOE_DX_SAMPLE_UINT_MS : DOE_DX_SAMPLE_SINT_MS;
    } else return false;
    contract->dimension=typed->view_dimension;
    if (typed->flags & DOE_COMPILER_HANDLE_DEPTH) {
        if (resource->kind!=DOE_COMPILER_SAMPLED_TEXTURE || typed->sample_scalar!=DOE_COMPILER_LEAF_F32) return false;
        contract->sample_class=(typed->flags & DOE_COMPILER_HANDLE_MULTISAMPLED) ? DOE_DX_SAMPLE_DEPTH_MS : DOE_DX_SAMPLE_DEPTH;
    }
    return target->register_kind == (out->access == DOE_DX_READ_ONLY ?
        DOE_COMPILER_HLSL_REGISTER_SRV : DOE_COMPILER_HLSL_REGISTER_UAV);
}

bool native_d3d12_stage_bindings_for(const native_pipeline *pipeline,const native_stage *stage,
    uint32_t expected_stage,native_d3d12_layout *out,native_d3d12_compute *map)
{
    if (!pipeline || !stage || !out || !map ||
        (expected_stage!=DOE_COMPILER_STAGE_COMPUTE && expected_stage!=DOE_COMPILER_STAGE_VERTEX &&
         expected_stage!=DOE_COMPILER_STAGE_FRAGMENT)) return false;
    const doe_shader_view *view = &stage->view;
    const DoeCompilerEntryV5 *entry = stage->entry;
    if (stage->imported) {
        /* The retained raw-HLSL path has no buffer element/register contract.
         * An empty native root signature is real; guessing reflected rows is not. */
        if (view->target != DOE_SHADER_HLSL || !entry || entry->stage != expected_stage ||
            pipeline->binding_count || pipeline->immediate_bytes) return false;
        *out=(native_d3d12_layout){0};
        *map=(native_d3d12_compute){0};
        return true;
    }
    if (view->target != DOE_SHADER_HLSL || view->target_language_version != 600 ||
        !view->entries || !entry || (view->counts.resources && !view->resources) ||
        (view->counts.entry_references && !view->entry_references) ||
        (view->hlsl_binding_count && !view->hlsl_bindings) || !view->hlsl_entries ||
        pipeline->binding_count > NATIVE_MAX_PIPELINE_BINDINGS)
        return false;
    size_t selected = SIZE_MAX;
    for (size_t i = 0; i < view->counts.entries; ++i) if (&view->entries[i] == entry) selected=i;
    if (selected == SIZE_MAX || entry->stage != expected_stage ||
        entry->first_resource_reference > view->counts.entry_references ||
        entry->resource_reference_count > view->counts.entry_references - entry->first_resource_reference ||
        entry->resource_reference_count != pipeline->binding_count) return false;
    bool array_views=false,raw_storage=false;
    native_d3d12_layout layout = {0};
    native_d3d12_compute result = {0};
    for (size_t i = 0; i < pipeline->binding_count; ++i) {
        const native_binding *public = &pipeline->bindings[i];
        const DoeCompilerResourceV4 *resource = NULL;
        uint32_t index = UINT32_MAX;
        for (size_t j = 0; j < entry->resource_reference_count; ++j) {
            uint32_t candidate = view->entry_references[entry->first_resource_reference + j];
            if (candidate >= view->counts.resources) return false;
            if (view->resources[candidate].group != public->group || view->resources[candidate].binding != public->binding) continue;
            if (resource) return false;
            resource = &view->resources[candidate];
            index = candidate;
        }
        const DoeCompilerHlslBindingV11 *target = NULL;
        for (size_t j = 0; j < view->hlsl_binding_count; ++j) if (view->hlsl_bindings[j].resource_index == index) {
            if (target) return false;
            target = &view->hlsl_bindings[j];
        }
        if (!resource || !target || target->shader_register == UINT32_MAX || target->register_space == UINT32_MAX)
            return false;
        if (public->kind == DOE_BIND_BUFFER) {
            if (result.buffer_count == DOE_DX_MAX_BINDINGS) return false;
            size_t slot = result.buffer_count++;
            bool uniform = resource->kind == DOE_COMPILER_UNIFORM_BUFFER;
            if ((!uniform && resource->kind != DOE_COMPILER_STORAGE_BUFFER) ||
                (uniform && resource->access != DOE_COMPILER_READ)) return false;
            WGPUBufferBindingType required = uniform ? WGPUBufferBindingType_Uniform :
                resource->access == DOE_COMPILER_READ ? WGPUBufferBindingType_ReadOnlyStorage : WGPUBufferBindingType_Storage;
            uint32_t expected = uniform ? DOE_COMPILER_HLSL_REGISTER_CBV :
                resource->access == DOE_COMPILER_READ ? DOE_COMPILER_HLSL_REGISTER_SRV :
                resource->access == DOE_COMPILER_READ_WRITE ? DOE_COMPILER_HLSL_REGISTER_UAV : 0;
            if (public->buffer_type != required || !expected || target->register_kind != expected ||
                (uniform ? target->stride!=0 : target->stride!=0 && target->stride!=4)) return false;
            layout.buffers[slot] = (doe_dx_binding_layout){.shader_register=target->shader_register,
                .register_space=target->register_space,.stride=target->stride,
                .access=expected == DOE_COMPILER_HLSL_REGISTER_UAV ? DOE_DX_READ_WRITE : DOE_DX_READ_ONLY,
                .view=uniform ? DOE_DX_UNIFORM : target->stride ? DOE_DX_STRUCTURED : DOE_DX_RAW};
            result.logical_size_indices[slot]=index;
            if (!uniform && !target->stride) raw_storage=true;
            result.buffer_indices[slot] = i;
            result.uniform[slot] = uniform;
        } else if (public->kind == DOE_BIND_TEXTURE || public->kind == DOE_BIND_STORAGE_TEXTURE ||
            public->kind == DOE_BIND_EXTERNAL_TEXTURE) {
            if (result.texture_count == DOE_DX_MAX_BINDINGS ||
                (public->kind != DOE_BIND_STORAGE_TEXTURE) != (resource->kind == DOE_COMPILER_SAMPLED_TEXTURE)) return false;
            size_t slot = result.texture_count++;
            if (!texture(resource,handle(view,index),target,&layout.textures[slot],&layout.contracts[slot])) return false;
            const DoeCompilerHandleV6 *typed=handle(view,index);
            if (!typed || ((typed->flags & DOE_COMPILER_HANDLE_EXTERNAL) != 0) !=
                (public->kind == DOE_BIND_EXTERNAL_TEXTURE)) return false;
            if (typed && ((typed->view_dimension==DOE_COMPILER_VIEW_2D && !(typed->flags & DOE_COMPILER_HANDLE_MULTISAMPLED)) ||
                typed->view_dimension==DOE_COMPILER_VIEW_CUBE)) array_views=true;
            result.texture_indices[slot] = i;
        } else if (public->kind == DOE_BIND_SAMPLER) {
            const DoeCompilerHandleV6 *typed = handle(view,index);
            if (result.sampler_count == DOE_DX_MAX_DYNAMIC_SAMPLERS || resource->kind != DOE_COMPILER_SAMPLER ||
                resource->access != DOE_COMPILER_READ || !typed || typed->view_dimension || typed->sample_scalar ||
                typed->storage_format || (typed->flags & ~DOE_COMPILER_HANDLE_COMPARISON) ||
                target->register_kind != DOE_COMPILER_HLSL_REGISTER_SAMPLER || target->stride) return false;
            size_t slot = result.sampler_count++;
            layout.samplers[slot] = (doe_dx_sampler_layout){target->shader_register,target->register_space,
                (typed->flags & DOE_COMPILER_HANDLE_COMPARISON) != 0};
            result.sampler_indices[slot] = i;
        } else return false;
    }
    const DoeCompilerHlslEntryV11 *native = NULL;
    for (size_t i = 0; i < view->hlsl_entry_count; ++i) if (view->hlsl_entries[i].entry_index == selected) {
        if (native) return false;
        native = &view->hlsl_entries[i];
    }
    if (!native || native->stage != expected_stage || (native->flags & ~(DOE_COMPILER_HLSL_ENTRY_ARRAY_VIEWS|DOE_COMPILER_HLSL_ENTRY_NATIVE16|DOE_COMPILER_HLSL_ENTRY_RAW_STORAGE|DOE_COMPILER_HLSL_ENTRY_WAVES|DOE_COMPILER_HLSL_ENTRY_WAVE_COUNTER|DOE_COMPILER_HLSL_ENTRY_DRAW_OFFSETS|DOE_COMPILER_HLSL_ENTRY_STORAGE_SIZES|DOE_COMPILER_HLSL_ENTRY_WRITE_MARKS)) ||
        (array_views && !(native->flags & DOE_COMPILER_HLSL_ENTRY_ARRAY_VIEWS))) return false;
    const bool marked=(native->flags & DOE_COMPILER_HLSL_ENTRY_WRITE_MARKS)!=0;
    if (marked && expected_stage!=DOE_COMPILER_STAGE_COMPUTE) return false;
    if (expected_stage==DOE_COMPILER_STAGE_COMPUTE && marked!=pipeline->marked) return false;
    /* Raw and structured storage entries that read binding sizes take one
     * table row per canonical resource, filled from the bound ranges. */
    const bool sizes=(native->flags & DOE_COMPILER_HLSL_ENTRY_STORAGE_SIZES)!=0;
    if (raw_storage!=((native->flags & DOE_COMPILER_HLSL_ENTRY_RAW_STORAGE)!=0) ||
        (raw_storage && expected_stage!=DOE_COMPILER_STAGE_COMPUTE &&
            (!(native->flags & DOE_COMPILER_HLSL_ENTRY_NATIVE16) || !sizes)) ||
        (sizes && view->counts.resources>16384)) return false;
    if ((native->flags & DOE_COMPILER_HLSL_ENTRY_WAVE_COUNTER) &&
        (!(native->flags & DOE_COMPILER_HLSL_ENTRY_WAVES) || expected_stage!=DOE_COMPILER_STAGE_COMPUTE)) return false;
    if ((native->flags & DOE_COMPILER_HLSL_ENTRY_DRAW_OFFSETS) && expected_stage!=DOE_COMPILER_STAGE_VERTEX) return false;
    result.entry_flags=native->flags;
    result.logical_size_count=sizes ? (uint32_t)view->counts.resources : 0;
    if (expected_stage != DOE_COMPILER_STAGE_COMPUTE && native->dispatch_bytes) return false;
    if (!native->dispatch_bytes) {
        if (native->dispatch_register != UINT32_MAX || native->dispatch_space != UINT32_MAX) return false;
    } else {
        if (native->dispatch_bytes != 16 || native->dispatch_register != 0 || native->dispatch_space != 7) return false;
        result.workgroup_counts = true;
    }
    if (marked) {
        if (result.buffer_count == DOE_DX_MAX_BINDINGS ||
            result.buffer_count + result.texture_count >= DOE_DX_MAX_BINDINGS) return false;
        size_t slot = result.buffer_count++;
        layout.buffers[slot] = (doe_dx_binding_layout){
            .shader_register = DOE_COMPILER_WRITE_MARK_BINDING,
            .register_space = DOE_COMPILER_WRITE_MARK_GROUP,
            .stride = 4u,
            .access = DOE_DX_READ_WRITE,
            .view = DOE_DX_STRUCTURED};
        result.logical_size_indices[slot] = UINT32_MAX;
        result.buffer_indices[slot] = SIZE_MAX;
        result.uniform[slot] = false;
        result.mark_buffer_slot = slot;
        result.has_mark_buffer = true;
    }
    if (result.buffer_count + result.texture_count > DOE_DX_MAX_BINDINGS) return false;
    *out = layout;
    *map = result;
    return true;
}

bool native_d3d12_stage_bindings(const native_pipeline *pipeline,const native_stage *stage,
    native_d3d12_layout *out,native_d3d12_compute *map)
{
    return native_d3d12_stage_bindings_for(pipeline,stage,DOE_COMPILER_STAGE_COMPUTE,out,map);
}

bool native_d3d12_storage_kernel_layout(const doe_shader_view *view,uint32_t workgroup,size_t count,doe_dx_binding_layout out[3],
    native_d3d12_kernel_sizes *sizes)
{
    if (!view || !out || !count || count>3 || !workgroup || view->counts.entries!=1 || !view->entries || view->counts.resources!=count || !view->resources)
        return false;
    const DoeCompilerEntryV5 *entry=&view->entries[0];
    if (entry->workgroup_storage_bytes || entry->workgroup_size[0]!=workgroup ||
        entry->workgroup_size[1]!=1 || entry->workgroup_size[2]!=1) return false;
    native_pipeline expected={.binding_count=count};
    for (size_t i=0;i<count;++i) {
        expected.bindings[i]=(native_binding){.group=0,.binding=(uint32_t)i,.kind=DOE_BIND_BUFFER,
            .buffer_type=i ? WGPUBufferBindingType_ReadOnlyStorage : WGPUBufferBindingType_Storage};
    }
    native_stage stage={.view=*view,.entry=entry,.visibility=WGPUShaderStage_Compute};
    native_d3d12_layout layout;
    native_d3d12_compute map;
    if (!native_d3d12_stage_bindings(&expected,&stage,&layout,&map) || map.buffer_count!=count ||
        map.texture_count || map.sampler_count || map.workgroup_counts) return false;
    for (size_t i=0;i<count;++i) {
        if (map.buffer_indices[i]!=i || map.uniform[i]) return false;
    }
    if (map.logical_size_count && !sizes) return false;
    memcpy(out,layout.buffers,count*sizeof(*out));
    if (sizes) {
        *sizes=(native_d3d12_kernel_sizes){.count=map.logical_size_count};
        for (size_t i=0;i<count;++i) sizes->indices[i]=map.logical_size_indices[i];
    }
    return true;
}

bool native_d3d12_capabilities(const native_d3d12_compute *map,const doe_dx_caps *caps)
{
    if (!map || !caps) return false;
    if ((map->entry_flags & DOE_COMPILER_HLSL_ENTRY_NATIVE16) &&
        (!caps->native_16bit_shader_ops || caps->shader_model<0x62u)) return false;
    if ((map->entry_flags & DOE_COMPILER_HLSL_ENTRY_WAVES) &&
        (!caps->wave_ops || !caps->wave_lane_count_min || caps->wave_lane_count_max<caps->wave_lane_count_min ||
            caps->shader_model<0x60u)) return false;
    return true;
}
