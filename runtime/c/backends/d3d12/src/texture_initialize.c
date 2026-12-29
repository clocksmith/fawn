/* SPDX-License-Identifier: MIT */
#include "internal.h"

static doe_dx_status prepare(doe_dx_commands *commands,doe_dx_texture *texture,doe_dx_reservation *needed,doe_dx_error *error)
{
    doe_dx_zero_fill *fill=calloc(1,sizeof(*fill));
    if (!fill) return doe_dx_fail(DOE_DX_OUT_OF_MEMORY,0,"texture.initialize",error);
    fill->texture=texture;
    uint64_t bytes=doe_dx_native_texture_upload_bytes(texture->native);
    doe_dx_status status=bytes ? doe_dx_buffer_create(commands->context,bytes,DOE_DX_UPLOAD,&fill->zero,error) : DOE_DX_OK;
    if (status==DOE_DX_OK) status=doe_dx_native_zero_prepare(commands->native,texture->native,
        fill->zero ? fill->zero->native : NULL,error);
    if (status!=DOE_DX_OK) {
        doe_dx_buffer_release(fill->zero);
        free(fill);
        return status;
    }
    fill->next=commands->fills;
    commands->fills=fill;
    if (fill->zero) ++needed->buffers;
    return DOE_DX_OK;
}

doe_dx_status doe_dx_zero_unknown(doe_dx_commands *commands,doe_dx_texture *const *textures,size_t count,
    doe_dx_reservation *needed,doe_dx_error *error)
{
    for (size_t i=0;i<count;++i) {
        if (!textures[i]->shared || doe_dx_texture_ready(commands,textures[i])) continue;
        const doe_dx_zero_fill *prior=commands->fills;
        while (prior && prior->texture!=textures[i]) prior=prior->next;
        if (prior) continue;
        doe_dx_status status=prepare(commands,textures[i],needed,error);
        if (status!=DOE_DX_OK) {
            doe_dx_zero_drop(commands);
            return doe_dx_context_result(commands->context,status,error);
        }
    }
    return DOE_DX_OK;
}

void doe_dx_zero_publish(doe_dx_commands *commands)
{
    while (commands->fills) {
        doe_dx_zero_fill *fill=commands->fills;
        commands->fills=fill->next;
        if (fill->zero) doe_dx_use_buffer(commands,fill->zero);
        doe_dx_use_texture(commands,fill->texture);
        doe_dx_find_texture(commands,fill->texture)->initialized=true;
        doe_dx_buffer_release(fill->zero);
        free(fill);
    }
}

void doe_dx_zero_drop(doe_dx_commands *commands)
{
    if (!commands->fills) return;
    doe_dx_native_zero_drop(commands->native);
    while (commands->fills) {
        doe_dx_zero_fill *fill=commands->fills;
        commands->fills=fill->next;
        doe_dx_buffer_release(fill->zero);
        free(fill);
    }
}

/* Reserves the uses of an operation with prepared fills, then records them. */
static doe_dx_status reserve_and_record(doe_dx_commands *commands,doe_dx_reservation needed,doe_dx_error *error)
{
    doe_dx_status status=doe_dx_reserve_uses(commands,needed,error);
    if (status!=DOE_DX_OK) { doe_dx_zero_drop(commands); return status; }
    if (commands->fills) doe_dx_native_zero_record(commands->native);
    doe_dx_zero_publish(commands);
    return DOE_DX_OK;
}

doe_dx_status doe_dx_reserve_zeroed(doe_dx_commands *commands,doe_dx_texture *const *textures,size_t count,
    doe_dx_reservation needed,doe_dx_error *error)
{
    doe_dx_status status=doe_dx_zero_unknown(commands,textures,count,&needed,error);
    return status==DOE_DX_OK ? reserve_and_record(commands,needed,error) : status;
}

doe_dx_status doe_dx_commands_initialize_texture(doe_dx_commands *commands,doe_dx_texture *texture,doe_dx_error *error)
{
    doe_dx_status status=doe_dx_recording(commands,error);
    if (status!=DOE_DX_OK) return status;
    if (texture && texture->shared_read_only) return DOE_DX_INVALID_STATE;
    status=doe_dx_texture_preflight(commands,texture,0,false);
    if (status!=DOE_DX_OK) return doe_dx_fail(status,0,"texture.initialize",error);
    doe_dx_reservation needed={.textures=doe_dx_find_texture(commands,texture) ? 0u : 1u};
    status=prepare(commands,texture,&needed,error);
    if (status==DOE_DX_OK) status=reserve_and_record(commands,needed,error);
    return doe_dx_context_result(commands->context,status,error);
}
