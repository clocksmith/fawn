/* SPDX-License-Identifier: MIT */
#ifndef DOE_NATIVE_RENDER_INTERNAL_H
#define DOE_NATIVE_RENDER_INTERNAL_H
#include "internal.h"
typedef struct native_graphics_limits {
    uint32_t max_vertex_output_components, max_fragment_input_components;
    /* Backend admits frag_depth, sample_index and sample_mask fragment builtins. */
    bool fragment_builtins;
} native_graphics_limits;
bool native_vertex_format(WGPUVertexFormat format, doe_vk_vertex_format *native,
    uint32_t *scalar, uint32_t *bytes);
bool native_color_scalar(WGPUTextureFormat format, uint32_t *scalar);
bool native_render_interfaces(const native_stage stages[2], size_t stage_count, const WGPUVertexState *vertex,
    const WGPUFragmentState *fragment, bool alpha_to_coverage, bool point_list,
    const native_graphics_limits *caps, const WGPULimits *limits);
/* A fragment stage writing frag_depth needs a depth-stencil format with depth. */
bool native_fragment_writes_depth(const native_stage *fragment);
bool native_render_fragment_depth(const native_stage stages[2], size_t stage_count,
    const WGPUDepthStencilState *depth_stencil);
/* features: the device's enabled NATIVE_FEATURE bits (formats, blending, depth clipping). */
bool native_render_depth(uint32_t features, const WGPUDepthStencilState *source, doe_vk_render_pipeline_desc *target,
    doe_resource_render_pipeline_desc *resource);
bool native_render_fixed(uint32_t features, const WGPURenderPipelineDescriptor *source, doe_vk_render_pipeline_desc *target);
bool native_render_clear(WGPUTextureFormat format, const double values[4], doe_vk_clear_color *out);
#endif
