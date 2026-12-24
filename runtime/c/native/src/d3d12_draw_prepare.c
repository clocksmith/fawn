/* SPDX-License-Identifier: MIT */
#include "d3d12_draw_guard.h"
#include "d3d12_texture.h"
#include "../../common/include/doe_draw_guard.h"
#include <stdlib.h>
#include <string.h>

#if defined(_WIN32)
enum { RECORD_BYTES = DOE_DRAW_GUARD_RECORD_V2_BYTES, OFFSET_BYTES = 8, DRAW_BYTES = 16, DRAW_INDEXED_BYTES = 20,
    PROJECTED_BYTES = OFFSET_BYTES + DRAW_INDEXED_BYTES,
    DISPATCH_RECORDS = 65535 /* D3D12_CS_DISPATCH_MAX_THREAD_GROUPS_PER_DIMENSION */ };

static native_failure index_view(const doe_resource_render_packet *packet,doe_dx_render_draw *draw,
    native_d3d12_graphics_snapshot *storage)
{
    native_buffer *index=doe_resource_buffer_native(packet->index.buffer);
    if (!index || !index->handle.d3d12) return native_failure_status(NATIVE_INVALID_ARGUMENT);
    native_d3d12_buffer *native=index->handle.d3d12;
    const uint64_t offset=packet->index.offset,size=packet->index.size;
    const uint32_t element=packet->index_format==WGPUIndexFormat_Uint16 ? 2u : 4u;
    if ((packet->index_format!=WGPUIndexFormat_Uint16 && packet->index_format!=WGPUIndexFormat_Uint32) ||
        offset%element || size%element || offset>native->allocation_size || size>native->allocation_size-offset)
        return native_failure_status(NATIVE_INVALID_ARGUMENT);
    storage->indices=(doe_dx_buffer_binding){native->allocation,offset,size};
    draw->indices=&storage->indices;
    draw->index_format=element==2 ? DOE_DX_INDEX_UINT16 : DOE_DX_INDEX_UINT32;
    return native_failure_status(NATIVE_OK);
}
/* The host's part of the record; the arguments in front of it come from the buffer. */
static native_failure indirect_record(const native_pipeline *pipeline,const doe_resource_render_packet *packet,
    const doe_dx_render_draw *draw,native_d3d12_indirect_draw *out)
{
    native_buffer *arguments=doe_resource_buffer_native(packet->indirect);
    if (!arguments || !arguments->handle.d3d12) return native_failure_status(NATIVE_INVALID_ARGUMENT);
    uint64_t capacities[2];
    const doe_dx_status status=doe_dx_render_draw_capacities(draw,capacities);
    if (status!=DOE_DX_OK) return native_failure_d3d12(status,NULL);
    const uint64_t counts=packet->indexed ? draw->indices->size/(packet->index_format==WGPUIndexFormat_Uint16 ? 2u : 4u) :
        capacities[0];
    const bool first_allowed=pipeline->device->features & NATIVE_FEATURE(WGPUFeatureName_IndirectFirstInstance);
    const size_t limits=packet->indexed ? 5 : 4;
    *out=(native_d3d12_indirect_draw){.arguments=arguments->handle.d3d12->allocation,.offset=packet->indirect_offset,
        .check=pipeline->device->d3d12_draw_guard,.indexed=packet->indexed,
        .reads_first=pipeline->d3d12_graphics->stages[0].entry_flags & DOE_COMPILER_HLSL_ENTRY_DRAW_OFFSETS};
    out->record[limits]=(uint32_t)counts;
    out->record[limits+1]=(uint32_t)capacities[1];
    out->record[7]=(packet->indexed ? 1u : 0u)|(first_allowed ? 2u : 0u);
    out->record[8]=(uint32_t)(counts>>32);
    out->record[9]=(uint32_t)(capacities[1]>>32);
    return native_failure_status(NATIVE_OK);
}
static doe_dx_status upload_records(native_command_handle *commands,const native_d3d12_graphics_snapshot *storage,
    size_t count,size_t indirect,doe_dx_buffer **out,doe_dx_error *error)
{
    const size_t size=indirect*RECORD_BYTES;
    uint8_t *bytes=malloc(size);
    if (!bytes) return DOE_DX_OUT_OF_MEMORY;
    size_t at=0;
    for (size_t i=0;i<count;++i)
        if (storage[i].indirect.arguments) memcpy(bytes+RECORD_BYTES*at++,storage[i].indirect.record,RECORD_BYTES);
    doe_dx_buffer *upload=NULL;
    doe_dx_status status=doe_dx_buffer_create(commands->value.d3d12.context,size,DOE_DX_UPLOAD,&upload,error);
    if (status==DOE_DX_OK) status=doe_dx_buffer_write(upload,0,bytes,size,error);
    free(bytes);
    if (status==DOE_DX_OK) status=doe_dx_buffer_create(commands->value.d3d12.context,size,DOE_DX_DEFAULT,out,error);
    if (status==DOE_DX_OK) status=doe_dx_commands_copy(commands->value.d3d12.commands,upload,0,*out,0,size,error);
    doe_dx_buffer_release(upload);
    return status;
}
static doe_dx_status check_records(doe_dx_commands *commands,const native_d3d12_graphics_snapshot *storage,
    size_t count,size_t indirect,doe_dx_buffer *records,doe_dx_error *error)
{
    /* The arguments replace bytes that the copy of the whole records wrote. */
    doe_dx_status status=doe_dx_commands_order_buffer(commands,records,error);
    doe_dx_pipeline *check=NULL;
    size_t at=0;
    for (size_t i=0;status==DOE_DX_OK && i<count;++i) {
        const native_d3d12_indirect_draw *draw=&storage[i].indirect;
        if (!draw->arguments) continue;
        check=draw->check;
        status=doe_dx_commands_copy(commands,draw->arguments,draw->offset,records,RECORD_BYTES*at++,
            draw->indexed ? DRAW_INDEXED_BYTES : DRAW_BYTES,error);
    }
    for (size_t first=0;status==DOE_DX_OK && first<indirect;first+=DISPATCH_RECORDS) {
        const size_t groups=indirect-first<DISPATCH_RECORDS ? indirect-first : DISPATCH_RECORDS;
        const doe_dx_buffer_binding binding={records,first*RECORD_BYTES,groups*RECORD_BYTES};
        status=doe_dx_commands_dispatch(commands,check,&binding,1,(uint32_t)groups,1,1,error);
    }
    return status;
}
/* A shader that reads the first vertex and instance gets them as two root constants,
 * which the draw's command signature takes from the words in front of the arguments. */
static doe_dx_status project_records(native_command_handle *commands,const native_d3d12_graphics_snapshot *storage,
    size_t count,size_t indirect,doe_dx_buffer *records,doe_dx_buffer **out,doe_dx_error *error)
{
    doe_dx_commands *native=commands->value.d3d12.commands;
    const uint64_t size=(uint64_t)indirect*PROJECTED_BYTES;
    doe_dx_status status=doe_dx_buffer_create(commands->value.d3d12.context,size,DOE_DX_DEFAULT,out,error);
    /* The first copy only counts as the initialization of the whole buffer. */
    if (status==DOE_DX_OK) status=doe_dx_commands_copy(native,records,0,*out,0,size,error);
    if (status==DOE_DX_OK) status=doe_dx_commands_order_buffer(native,*out,error);
    size_t at=0;
    for (size_t i=0;status==DOE_DX_OK && i<count;++i) {
        const native_d3d12_indirect_draw *draw=&storage[i].indirect;
        if (!draw->arguments) continue;
        const uint64_t from=RECORD_BYTES*at,to=PROJECTED_BYTES*at,bytes=draw->indexed ? DRAW_INDEXED_BYTES : DRAW_BYTES;
        ++at;
        status=doe_dx_commands_copy(native,records,from+bytes-OFFSET_BYTES,*out,to,OFFSET_BYTES,error);
        if (status==DOE_DX_OK) status=doe_dx_commands_copy(native,records,from,*out,to+OFFSET_BYTES,bytes,error);
    }
    return status;
}
#endif

native_failure native_d3d12_draw_prepare(const doe_resource_render_packet *packet,doe_dx_render_draw *draw,
    native_d3d12_graphics_snapshot *storage)
{
#if defined(_WIN32)
    if (!packet->indexed && !packet->indirect) return native_failure_status(NATIVE_OK);
    const native_pipeline *pipeline=doe_resource_render_pipeline_native(packet->pipeline);
    if (!pipeline || !pipeline->d3d12_graphics || !pipeline->device->d3d12_draw_guard)
        return native_failure_status(NATIVE_INVALID_STATE);
    if (packet->indexed) {
        const native_failure failure=index_view(packet,draw,storage);
        if (failure.status!=NATIVE_OK) return failure;
        draw->first_index=packet->first;
        draw->first_vertex=(uint32_t)packet->base_vertex;
    }
    return packet->indirect ? indirect_record(pipeline,packet,draw,&storage->indirect) : native_failure_status(NATIVE_OK);
#else
    (void)packet; (void)draw; (void)storage;
    return native_failure_status(NATIVE_UNAVAILABLE);
#endif
}
native_failure native_d3d12_indirect_draws(native_command_handle *commands,doe_dx_render_draw *draws,
    native_d3d12_graphics_snapshot *storage,size_t count,doe_dx_buffer *owned[2])
{
#if defined(_WIN32)
    size_t indirect=0;
    bool reads_first=false;
    for (size_t i=0;i<count;++i) {
        if (!storage[i].indirect.arguments) continue;
        ++indirect;
        reads_first=reads_first || storage[i].indirect.reads_first;
    }
    if (!indirect) return native_failure_status(NATIVE_OK);
    if (indirect>SIZE_MAX/RECORD_BYTES) return native_failure_status(NATIVE_OUT_OF_MEMORY);
    doe_dx_error error={0};
    doe_dx_status status=upload_records(commands,storage,count,indirect,&owned[0],&error);
    if (status==DOE_DX_OK)
        status=check_records(commands->value.d3d12.commands,storage,count,indirect,owned[0],&error);
    if (status==DOE_DX_OK && reads_first)
        status=project_records(commands,storage,count,indirect,owned[0],&owned[1],&error);
    size_t at=0;
    for (size_t i=0;status==DOE_DX_OK && i<count;++i) {
        if (!storage[i].indirect.arguments) continue;
        storage[i].arguments=storage[i].indirect.reads_first ?
            (doe_dx_buffer_binding){owned[1],PROJECTED_BYTES*at,PROJECTED_BYTES} :
            (doe_dx_buffer_binding){owned[0],RECORD_BYTES*at,RECORD_BYTES};
        draws[i].indirect=&storage[i].arguments;
        ++at;
    }
    return native_failure_d3d12(status,&error);
#else
    (void)commands; (void)draws; (void)storage; (void)count; (void)owned;
    return native_failure_status(NATIVE_UNAVAILABLE);
#endif
}
