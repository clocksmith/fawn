/* SPDX-License-Identifier: MIT */
#ifndef DOE_DX_INTERNAL_H
#define DOE_DX_INTERNAL_H
#include "native.h"
#include "../../../common/include/doe_pass_rows.h"
#include "../include/doe_d3d12_surface.h"
#include <stdlib.h>
#include <string.h>
#include <limits.h>

enum { DOE_DX_UPLOAD_PAGES = 8 };
#define DOE_DX_ZERO_UPLOAD_MAX (UINT64_C(1) << 20)
struct doe_dx_context {
    doe_dx_native_context *native;
    doe_dx_caps caps;
    size_t objects;
    uint64_t next_fence;
    bool lost;
    doe_dx_commands *pending;
    doe_dx_buffer *zero_upload; /* One context-owned immutable staging lease. */
    doe_dx_buffer *zero_memory; /* DEFAULT zeros that clears copy (commands.c). */
    doe_dx_buffer *upload_staging; /* One ordinary reusable caller-data staging lease. */
    doe_dx_buffer *upload_pages[DOE_DX_UPLOAD_PAGES - 1]; /* Same ordinary cache leases. */
    /* Native draw rows reused by render passes (render_commands.c), borrowed
     * only during one caller-serialized render call; bounded, freed at destroy. */
    doe_dx_native_render_draw *render_rows;
    size_t render_row_capacity;
    doe_pass_rows pass_rows; /* The binding sets of that call. */
};
struct doe_dx_buffer {
    doe_dx_context *context;
    doe_dx_native_buffer *native;
    doe_dx_commands *owner; /* Borrowed unsubmitted recording reservation. */
    doe_dx_commands *pending; /* Borrowed latest fenced use; command retains buffer. */
    uint32_t references;
    size_t owner_index;
    uint64_t size;
    doe_dx_memory memory;
    bool immutable_zero; /* Shared zero staging is never writable through the API. */
    bool initialized; /* Completed full initialization. */
    bool accepted_initialized; /* Future GPU use, guarded by pending identity. */
    uint64_t upload_used;
    bool upload_slices; /* Only append API may write a live page prefix. */
    uint64_t lend_offset;
    size_t lend_size;
    bool lent_write;
    bool lent; /* Mapped READBACK bytes lent to a read mapping. */
    bool evict_requested; /* Native allocation retires after its last GPU use. */
    bool shared_readonly; /* Cross-device shared DEFAULT buffer; read/copy-source only. */
};
struct doe_dx_texture {
    doe_dx_surface *surface;
    uint32_t surface_index;
    bool surface_copy_dest;
    doe_dx_context *context;
    doe_dx_native_texture *native;
    doe_dx_commands *owner; /* As a buffer's; surface and shared textures keep it until completion. */
    doe_dx_commands *pending;
    doe_dx_texture_desc desc;
    doe_dx_texture_shape shape;
    uint32_t samples;
    uint32_t references;
    size_t owner_index;
    bool initialized;
    bool accepted_initialized;
    bool shared, shared_active, shared_read_only;
    uint64_t shared_begin_fence;
    bool evict_requested;
};
struct doe_dx_timestamps {
    doe_dx_context *context;
    doe_dx_native_timestamps *native;
    doe_dx_commands *owner, *pending; /* As a buffer's. */
    uint32_t references, count;
    doe_dx_query_kind kind;
    size_t owner_index;
    uint64_t initialized; /* Legacy first 64 slots retain their representation. */
    uint64_t initialized_upper[DOE_DX_MAX_QUERIES/64-1];
    uint64_t accepted, accepted_upper[DOE_DX_MAX_QUERIES/64-1]; /* Slots written by accepted work. */
};
typedef struct doe_dx_render_layout {
    bool color_absent, fragment_absent, draw_offsets;
    uint32_t samples, target_count;
    doe_dx_format depth_format;
    bool depth_write, stencil_write;
    doe_dx_render_target targets[DOE_DX_MAX_COLOR_TARGETS];
    doe_dx_topology topology;
    bool strip_indexed;
    doe_dx_index_format strip_index_format;
    doe_dx_binding_plan stages[DOE_DX_RENDER_STAGES];
} doe_dx_render_layout;
struct doe_dx_pipeline {
    bool workgroup_counts;
    uint32_t immediate_bytes;
    uint64_t immediate_required_bytes;
    uint32_t logical_size_count,logical_size_indices[DOE_DX_MAX_BINDINGS];
    doe_dx_context *context;
    doe_dx_native_pipeline *native;
    uint32_t references;
    size_t binding_count, texture_count, sampler_count;
    doe_dx_texture_contract texture_contracts[DOE_DX_MAX_BINDINGS];
    doe_dx_sampler_layout samplers[DOE_DX_MAX_DYNAMIC_SAMPLERS];
    bool graphics;
    doe_dx_render_layout *render; /* Owned plain metadata on this pipeline. */
    doe_dx_format color_format;
    bool depth_enabled;
    size_t vertex_buffer_count;
    doe_dx_vertex_layout vertex_buffers[DOE_DX_MAX_VERTEX_BUFFERS];
    uint32_t vertex_ends[DOE_DX_MAX_VERTEX_BUFFERS];
    doe_dx_texture_binding_layout textures[DOE_DX_MAX_BINDINGS];
    doe_dx_binding_layout bindings[DOE_DX_MAX_BINDINGS];
};
typedef struct doe_dx_buffer_use {
    doe_dx_buffer *buffer;
    uint64_t written; /* Copies of this recording cover the bytes before it. */
    bool initialized; /* Speculative until a known-fenced acceptance. */
} doe_dx_buffer_use;
typedef struct doe_dx_texture_use {
    bool surface_acquire;
    doe_dx_texture *texture;
    bool initialized;
} doe_dx_texture_use;
/* One zero fill that the operation being prepared needs first. */
typedef struct doe_dx_zero_fill doe_dx_zero_fill;
struct doe_dx_zero_fill {
    doe_dx_zero_fill *next;
    doe_dx_texture *texture;
    doe_dx_buffer *zero; /* Owned until publication; NULL when views clear instead. */
};
typedef struct doe_dx_timestamp_use {
    doe_dx_timestamps *timestamps;
    uint64_t initialized; /* Legacy first 64 slots retain their representation. */
    uint64_t initialized_upper[DOE_DX_MAX_QUERIES/64-1];
} doe_dx_timestamp_use;
typedef enum doe_dx_command_state {
    DOE_DX_RECORDING, DOE_DX_POISONED, DOE_DX_SUBMITTED, DOE_DX_COMPLETE, DOE_DX_FAILED
} doe_dx_command_state;
struct doe_dx_commands {
    doe_dx_surface *present_surface;
    doe_dx_error present_failure;
    bool present_discard;
    doe_dx_context *context;
    doe_dx_native_commands *native;
    doe_dx_command_state state;
    bool caller_owned;
    bool work_executed;
    uint64_t fence; /* Zero after execution means signal completion is unknown. */
    doe_dx_error failure;
    doe_dx_buffer_use *buffers;
    size_t buffer_count, buffer_capacity;
    doe_dx_texture_use *textures;
    size_t texture_count, texture_capacity;
    doe_dx_timestamp_use *timestamps;
    size_t timestamp_count, timestamp_capacity;
    /* One reference per successful pipeline-using record, without a shared
     * pipeline lookup/ownership table. Drop each record's reference once. */
    doe_dx_pipeline **pipelines;
    size_t pipeline_count, pipeline_capacity;
    doe_dx_zero_fill *fills; /* Empty between operations. */
    doe_dx_commands *next;
    doe_dx_commands *conflict; /* Borrowed first conflicting recording owner. */
};

void doe_dx_surface_acquisition_complete(doe_dx_texture *);
void doe_dx_surface_texture_release(doe_dx_surface *,doe_dx_texture *);
bool doe_dx_surface_texture_recordable(const doe_dx_texture *);
doe_dx_status doe_dx_surface_execute_present(doe_dx_commands *,doe_dx_error *);
void doe_dx_surface_retire_present(doe_dx_commands *,bool submitted,bool success);
typedef struct doe_dx_reservation {
    size_t buffers, textures, timestamps, pipelines;
} doe_dx_reservation;
/* Prepares capacity only. Counts, initialization and leases stay unpublished. */
doe_dx_status doe_dx_reserve_uses(doe_dx_commands *commands,
    doe_dx_reservation needed, doe_dx_error *error);

doe_dx_status doe_dx_validate_layout(const doe_dx_context *,const doe_dx_resource_pipeline_desc *,
    const doe_dx_dynamic_pipeline_desc *);
void doe_dx_binding_plan_copy(doe_dx_binding_plan *,const doe_dx_dynamic_pipeline_desc *);
doe_dx_status doe_dx_check_immediates(const doe_dx_binding_plan *,const doe_dx_dynamic_resources *,doe_dx_error *);
/* On success the native resources borrow the rows. */
doe_dx_status doe_dx_prepare_binding_plan(doe_dx_commands *,const doe_dx_binding_plan *,
    const doe_dx_dynamic_resources *,doe_dx_native_rows *,doe_dx_native_resources *,doe_dx_reservation *,doe_dx_error *);
/* Common mips and layers of two views of one texture; aspects are the caller's.
 * A 3D mip is one subresource: every 3D view has layer span 0..1. */
bool doe_dx_texture_spans_overlap(const doe_dx_texture_view_desc *,const doe_dx_texture_view_desc *);
doe_dx_status doe_dx_stage_aliases(const doe_dx_binding_plan *,const doe_dx_dynamic_resources *,
    const doe_dx_binding_plan *,const doe_dx_dynamic_resources *);
doe_dx_status doe_dx_render_query_preflight(doe_dx_commands *,doe_dx_queries *,uint32_t,doe_dx_reservation *);
void doe_dx_use_render_query(doe_dx_commands *,doe_dx_queries *,uint32_t,bool);
doe_dx_status doe_dx_validate_render_vertices(const doe_dx_render_pipeline_desc *,uint32_t *);
doe_dx_status doe_dx_prepare_render_vertices(doe_dx_commands *,doe_dx_pipeline *,const doe_dx_render_draw *,
    doe_dx_native_render_draw *,doe_dx_reservation *,doe_dx_error *);
uint32_t doe_dx_vertex_format_size(doe_dx_vertex_format format);
doe_dx_status doe_dx_validate_mesh(const doe_dx_mesh_pipeline_desc *desc, uint32_t *ends);
doe_dx_status doe_dx_prepare_geometry(doe_dx_commands *commands, doe_dx_pipeline *pipeline,
    const doe_dx_compute_resources *resources, const doe_dx_mesh_draw_desc *draw,
    doe_dx_native_geometry *native, doe_dx_reservation *needed, doe_dx_error *error);
void doe_dx_use_geometry(doe_dx_commands *commands, const doe_dx_mesh_draw_desc *draw);
doe_dx_status doe_dx_prepare_resources(doe_dx_commands *commands, doe_dx_pipeline *pipeline,
    const doe_dx_compute_resources *resources, doe_dx_native_rows *rows, doe_dx_native_resources *native,
    doe_dx_reservation *needed, doe_dx_error *error);
doe_dx_status doe_dx_prepare_dynamic_resources(doe_dx_commands *commands,doe_dx_pipeline *pipeline,
    const doe_dx_dynamic_resources *values,doe_dx_native_rows *rows,doe_dx_native_resources *native,
    doe_dx_reservation *needed,doe_dx_error *error);
void doe_dx_use_resources(doe_dx_commands *commands, doe_dx_pipeline *pipeline,
    const doe_dx_compute_resources *resources);
bool doe_dx_range(uint64_t allocation, uint64_t offset, uint64_t size);
doe_dx_status doe_dx_recording(doe_dx_commands *commands, doe_dx_error *error);
doe_dx_status doe_dx_buffer_preflight(doe_dx_commands *commands,
    doe_dx_buffer *buffer, bool readable);
doe_dx_buffer_use *doe_dx_find_buffer(doe_dx_commands *commands, doe_dx_buffer *buffer);
bool doe_dx_format_valid(doe_dx_format format);
doe_dx_status doe_dx_texture_preflight(doe_dx_commands *commands,
    doe_dx_texture *texture, uint32_t usage, bool readable);
doe_dx_texture_use *doe_dx_find_texture(doe_dx_commands *commands, doe_dx_texture *texture);
/* Zero fills for the shared textures among these whose contents are unknown, in
 * the command that first needs them: a separate one would make this wait for it.
 * Call after the operation is validated and before it reserves its uses. This does
 * the fallible work and adds to `needed`, but records and publishes nothing; a
 * failure drops every fill. Then a native operation that can fail records them
 * itself: publish them after it succeeded, else drop them. */
doe_dx_status doe_dx_zero_unknown(doe_dx_commands *commands, doe_dx_texture *const *textures,
    size_t count, doe_dx_reservation *needed, doe_dx_error *error);
void doe_dx_zero_publish(doe_dx_commands *commands);
void doe_dx_zero_drop(doe_dx_commands *commands);
/* For operations that cannot fail once their uses are reserved: reserves, and
 * records and publishes the zero fills these textures need. */
doe_dx_status doe_dx_reserve_zeroed(doe_dx_commands *commands, doe_dx_texture *const *textures,
    size_t count, doe_dx_reservation needed, doe_dx_error *error);
/* Whether every texel has a value for what `commands` records next. */
bool doe_dx_texture_ready(doe_dx_commands *,doe_dx_texture *);
void doe_dx_use_texture(doe_dx_commands *commands, doe_dx_texture *texture);
void doe_dx_use_buffer(doe_dx_commands *commands, doe_dx_buffer *buffer);
void doe_dx_buffer_try_evict(doe_dx_buffer *buffer);
void doe_dx_texture_try_evict(doe_dx_texture *texture);
doe_dx_status doe_dx_context_result(doe_dx_context *context, doe_dx_status status,
    const doe_dx_error *error);
void doe_dx_context_lose(doe_dx_context *context, const doe_dx_error *error);
void doe_dx_commands_accept_uses(doe_dx_commands *commands);
void doe_dx_commands_dispose(doe_dx_commands *commands);
void doe_dx_commands_settle(doe_dx_commands *commands, bool lost, const doe_dx_error *error);
#endif
