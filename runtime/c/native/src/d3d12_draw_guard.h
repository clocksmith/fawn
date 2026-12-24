/* SPDX-License-Identifier: MIT */
#ifndef DOE_NATIVE_D3D12_DRAW_GUARD_H
#define DOE_NATIVE_D3D12_DRAW_GUARD_H
#include "d3d12_graphics_internal.h"
typedef struct native_d3d12_kernel_code native_d3d12_kernel_code;
/* The device's check of indirect draws. No pipeline changes it, so the first
 * render pipeline makes it. Compiles outside owner locks. */
native_failure native_d3d12_draw_guard(native_device *);
native_failure native_d3d12_storage_compile(native_device *,const char *,size_t,uint32_t,size_t,native_d3d12_kernel_code **);
void native_d3d12_kernel_code_release(native_d3d12_kernel_code *);
native_failure native_d3d12_kernel_pipeline(native_device *,const native_d3d12_kernel_code *,doe_dx_pipeline **);
/* Completes an indexed or indirect draw. Direct3D reads zero past the end of an index
 * or a vertex buffer, so whatever a direct draw's indices hold needs no check. */
native_failure native_d3d12_draw_prepare(const doe_resource_render_packet *,doe_dx_render_draw *,
    native_d3d12_graphics_snapshot *);
/* Checks a pass's indirect draws on the GPU, all in one dispatch before the pass: a draw with
 * arguments it may not have draws nothing. The caller releases the buffers in owned after the
 * pass, and discards the unsubmitted native command on any recording failure. */
native_failure native_d3d12_indirect_draws(native_command_handle *,doe_dx_render_draw *,
    native_d3d12_graphics_snapshot *,size_t count,doe_dx_buffer *owned[2]);
#endif
