/* SPDX-License-Identifier: MIT */
#ifndef DOE_D3D12_RENDER_H
#define DOE_D3D12_RENDER_H
#include "doe_d3d12_dynamic.h"
#include "doe_d3d12_mesh.h"
#ifdef __cplusplus
extern "C" {
#endif
/* Additive whole-pass graphics contract. Existing static/compute layouts keep
 * their representation. Each immutable stage owns at most 64 resource rows and
 * 16 runtime sampler rows; graphics packs 128/32 into one heap of each kind.
 * Stage0 is VS, stage1 PS. Register identity remains compiler/caller-owned;
 * equal native registers in disjoint stages never collide or get remapped. */
enum { DOE_DX_RENDER_STAGES = 2, DOE_DX_RENDER_DESCRIPTORS = 128, DOE_DX_RENDER_SAMPLERS = 32 };
typedef enum doe_dx_topology {
    DOE_DX_TRIANGLES, DOE_DX_TRIANGLE_STRIP, DOE_DX_LINES, DOE_DX_LINE_STRIP, DOE_DX_POINTS
} doe_dx_topology;
typedef enum doe_dx_cull { DOE_DX_CULL_NONE, DOE_DX_CULL_FRONT, DOE_DX_CULL_BACK } doe_dx_cull;
/* Portable blend codes: zero/one=0/1, source/inverse=2/3, destination/
 * inverse=4/5, source-alpha/inverse=6/7, destination-alpha/inverse=8/9,
 * constant/inverse=10/11, source-alpha-saturated=14, source1/inverse=15/16,
 * source1-alpha/inverse=17/18 (single color target only). Operations add,
 * subtract, reverse-subtract, minimum, maximum are 0..4. */
typedef struct doe_dx_blend_component { uint32_t source, destination, operation; } doe_dx_blend_component;
enum { DOE_DX_MAX_COLOR_TARGETS=8 };
/* SDK D3D12_VIEWPORT_BOUNDS_MIN/MAX; windows_render_commands.c checks the values. */
enum { DOE_DX_VIEWPORT_BOUNDS_MIN=-32768, DOE_DX_VIEWPORT_BOUNDS_MAX=32767 };
typedef struct doe_dx_render_target {
    doe_dx_format format;
    bool absent, blend_enabled;
    uint32_t write_mask;
    doe_dx_blend_component color_blend, alpha_blend;
} doe_dx_render_target;
typedef struct doe_dx_stencil_face {
    uint32_t fail, depth_fail, pass; /* Keep,zero,replace,inc-clamp,dec-clamp,invert,inc-wrap,dec-wrap. */
    doe_dx_compare compare;
} doe_dx_stencil_face;
typedef struct doe_dx_render_pipeline_desc {
    doe_dx_dynamic_pipeline_desc stages[DOE_DX_RENDER_STAGES];
    doe_dx_format color_format; /* One RGBA8/BGRA8 UNORM target. */
    uint32_t samples; /* 0 preserves legacy sample1, otherwise1 or4. */
    bool alpha_to_coverage;
    bool draw_offsets; /* Vertex b3 space7 uint2; indirect records prepend these two words. */
    bool color_absent, fragment_absent; /* Explicit absence, never inferred from empty stage data. */
    bool targets_explicit;
    uint32_t target_count;
    doe_dx_render_target targets[DOE_DX_MAX_COLOR_TARGETS];
    bool front_counter_clockwise;
    doe_dx_cull cull;
    doe_dx_topology topology;
    bool strip_indexed;
    doe_dx_index_format strip_index_format;
    bool depth_state_explicit, depth_test, stencil_test, unclipped_depth;
    doe_dx_format depth_format;
    doe_dx_stencil_face stencil_front, stencil_back;
    uint32_t stencil_read_mask, stencil_write_mask;
    bool depth_enabled, depth_write; /* Optional D32_FLOAT attachment. */
    doe_dx_compare depth_compare;
    int32_t depth_bias;
    float depth_bias_slope, depth_bias_clamp;
    bool blend_enabled;
    doe_dx_blend_component color_blend, alpha_blend;
    /* Explicit presence preserves legacy zero-initialized descriptors while
     * admitting zero masks (which must not be replaced by default all bits). */
    bool masks_explicit;
    uint32_t sample_mask, color_write_mask; /* Color RGBA bits 0..3. */
    /* Public slot order, including holes/empty layouts. Stride0 fetches the
     * same attribute for every vertex/instance; unused slots may be NULL. */
    const doe_dx_vertex_layout *vertex_buffers;
    size_t vertex_buffer_count;
    const doe_dx_vertex_attribute *attributes;
    size_t attribute_count;
    const doe_outside *outside; /* For CreateGraphicsPipelineState. */
    struct doe_dx_pipeline_blob *blob; /* Optional embedder CachedPSO blob store. */
} doe_dx_render_pipeline_desc;
typedef struct doe_dx_render_draw {
    /* Query events have no pipeline/draw resources; begin/end must balance. */
    doe_dx_queries *query;
    uint32_t query_index;
    bool query_begin;
    doe_dx_pipeline *pipeline;
    doe_dx_dynamic_resources stages[DOE_DX_RENDER_STAGES];
    /* With indices and no indirect record, vertex_count counts indices from
     * first_index on, and first_vertex holds the bits of the signed base vertex. */
    uint32_t vertex_count, instance_count, first_vertex, first_instance, first_index;
    /* Optional GPU-normalized DRAW/DRAW_INDEXED record. Caller proves its
     * ranges using the common GPU guard; this layer checks allocation, aliases
     * and native record/view shape only. */
    const doe_dx_buffer_binding *indirect;
    /* Bounded IA view. Direct3D itself reads zero for an index past its end and
     * for a vertex past the end of its view, so index values need no check. */
    const doe_dx_buffer_binding *indices;
    doe_dx_index_format index_format;
    uint32_t stencil_reference;
    float blend_constant[4];
    float viewport[6]; /* x/y/w/h/minDepth/maxDepth, finite, within target. */
    uint32_t scissor[4]; /* x/y/w/h, within target; empty is permitted. */
    const doe_dx_buffer_binding *vertices; /* Exactly pipeline slot order. */
    size_t vertex_buffer_count;
} doe_dx_render_draw;
typedef struct doe_dx_render_color {
    doe_dx_texture *texture, *resolve;
    bool clear, discard;
    float value[4];
    doe_dx_texture_view_desc view,resolve_view; /* dimension0: legacy base2D. */
    uint32_t depth_slice; /* Selected 3D attachment W slice. */
} doe_dx_render_color;
typedef struct doe_dx_render_pass {
    bool colors_explicit;
    uint32_t color_count;
    const doe_dx_render_color *colors;
    doe_dx_texture *color;
    doe_dx_texture *resolve; /* Optional matching sample1 target for sample4 color. */
    doe_dx_texture *depth;
    bool clear_stencil, discard_stencil, depth_read_only, stencil_read_only;
    uint32_t stencil_clear;
    bool clear_depth, discard_depth;
    float depth_clear;
    bool clear; /* LOAD otherwise; an uninitialized LOAD really clears zero. */
    float clear_color[4]; /* Finite components; native UNORM conversion clamps. */
    bool discard; /* Records a real zero clear at end, not a fake init bit. */
    const doe_dx_render_draw *draws;
    size_t draw_count; /* Zero draws still execute attachment operations. */
    doe_dx_texture_view_desc depth_view;
} doe_dx_render_pass;
/* Constructors copy typed declarations. No borrowed shader/DXC data survives.
 * Stencil, multiple targets and selected attachment subresources share the
 * same pass owner and initialization/retirement obligations. */
doe_dx_status doe_dx_pipeline_create_render(doe_dx_context *context,
    const doe_dx_render_pipeline_desc *desc,doe_dx_pipeline **out,doe_dx_error *error);
/* All fallible preparation precedes native command mutation. Existing pipeline,
 * resource and descriptor-use leases survive unknown completion. Failure leaves
 * prior command records intact, output/initialization/leases unpublished. */
/* Exact immutable layout fetch capacities; no index/argument contents are read. */
doe_dx_status doe_dx_render_draw_capacities(const doe_dx_render_draw *,uint64_t [2]);
doe_dx_status doe_dx_commands_render(doe_dx_commands *commands,
    const doe_dx_render_pass *pass,doe_dx_error *error);
#ifdef __cplusplus
}
#endif
#endif
