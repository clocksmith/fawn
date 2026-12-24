/* SPDX-License-Identifier: MIT */
#include "render_internal.h"
#include <math.h>

/* An attachment is one mip and one layer; a 3D texture counts as one layer. */
static bool overlaps(const doe_mtl_texture_view *attached, const doe_mtl_texture_view *bound) {
    return attached != NULL && attached->texture == bound->texture &&
        attached->desc.base_mip >= bound->desc.base_mip &&
        attached->desc.base_mip - bound->desc.base_mip < bound->desc.mip_count &&
        attached->desc.base_layer >= bound->desc.base_layer &&
        attached->desc.base_layer - bound->desc.base_layer < bound->desc.layer_count;
}
/* A draw cannot read what its pass writes. Other mips and layers of the same
 * texture, and a depth or stencil aspect the pass only reads, are no conflict. */
static bool attachment_alias(const doe_mtl_render_pass_desc *pass, const doe_mtl_texture_binding *binding) {
    const doe_mtl_texture_view *bound = binding->view;
    const doe_mtl_format format = bound->desc.format;
    const bool stencil = format == DOE_MTL_STENCIL8 || format == DOE_MTL_X24_STENCIL8 || format == DOE_MTL_X32_STENCIL8;
    const doe_mtl_render_attachment *aspect = stencil ? &pass->stencil : &pass->depth;
    uint32_t i;
    for (i = 0; i < pass->color_count; ++i)
        if (overlaps(pass->colors[i].view, bound) || overlaps(pass->colors[i].resolve_view, bound)) return true;
    return overlaps(pass->depth.resolve_view, bound) || overlaps(pass->stencil.resolve_view, bound) ||
        (overlaps(aspect->view, bound) && (binding->storage || !aspect->read_only));
}
/* The checks below read only the slots these bindings name (duplicate
 * detection) and the counts: clearing those replaces zeroing every slot. */
static void clear_named_slots(const doe_mtl_render_bindings *bindings, doe_mtl_native_resources *native) {
    size_t i;
    for (i = 0; i < bindings->buffer_count && bindings->buffers != NULL; ++i)
        if (bindings->buffers[i].slot < DOE_MTL_BUFFER_SLOTS)
            native->buffers[bindings->buffers[i].slot] = (doe_mtl_native_binding){0};
    for (i = 0; i < bindings->texture_count && bindings->textures != NULL; ++i)
        if (bindings->textures[i].slot < DOE_MTL_TEXTURE_SLOTS) native->textures[bindings->textures[i].slot] = NULL;
    for (i = 0; i < bindings->sampler_count && bindings->samplers != NULL; ++i)
        if (bindings->samplers[i].slot < DOE_MTL_SAMPLER_SLOTS) native->samplers[bindings->samplers[i].slot] = NULL;
    native->immediate_size = 0;
    native->texture_count = 0;
    native->sampler_count = 0;
}
static doe_mtl_status bindings_check(doe_mtl_commands *commands, const doe_mtl_render_pass_desc *pass,
    const doe_mtl_render_bindings *bindings, uint32_t sizes_slot, uint32_t streams, doe_mtl_native_resources *native) {
    size_t i;
    doe_mtl_status status;
    clear_named_slots(bindings, native);
    status = doe_mtl_buffer_bindings_preflight(commands, bindings->buffers,
        bindings->buffer_count, sizes_slot, streams, native->buffers);
    if (status != DOE_MTL_OK) return status;
    status = doe_mtl_image_bindings_preflight(commands, bindings->textures, bindings->texture_count,
        bindings->samplers, bindings->sampler_count, native);
    if (status != DOE_MTL_OK) return status;
    status = doe_mtl_immediates_preflight(bindings->immediates, sizes_slot, native);
    if (status != DOE_MTL_OK) return status;
    for (i = 0; i < bindings->texture_count; ++i)
        if (attachment_alias(pass, &bindings->textures[i])) return DOE_MTL_INVALID_ARGUMENT;
    return DOE_MTL_OK;
}
static doe_mtl_status vertex_fetch(const doe_mtl_render_draw *draw) {
    const doe_mtl_render_pipeline_desc *pipeline = &draw->pipeline->desc;
    size_t i, j;
    for (i = 0; i < pipeline->attribute_count; ++i) {
        const doe_mtl_vertex_attribute *attribute = &pipeline->attributes[i];
        const doe_mtl_vertex_layout *layout = NULL;
        const doe_mtl_buffer_binding *binding = NULL;
        uint64_t last = 0, bytes;
        for (j = 0; j < pipeline->layout_count; ++j)
            if (pipeline->layouts[j].slot == attribute->slot) layout = &pipeline->layouts[j];
        for (j = 0; j < draw->vertex.buffer_count; ++j)
            if (draw->vertex.buffers[j].slot == attribute->slot) binding = &draw->vertex.buffers[j];
        if (layout == NULL || binding == NULL) return DOE_MTL_INVALID_ARGUMENT;
        if (draw->guarded || draw->count == 0 || draw->instance_count == 0) continue;
        if (layout->step == 2) last = (uint64_t)draw->first_instance + draw->instance_count - 1;
        else if (layout->step == 1 && draw->index_buffer == NULL) last = (uint64_t)draw->first_vertex + draw->count - 1;
        /* For indexed per-vertex input, the upstream admitted index-range proof
         * owns the maximum fetch. We still check the first attribute byte range. */
        bytes = last * layout->stride + attribute->offset + doe_mtl_vertex_format_size(attribute->format);
        if (bytes > binding->size) return DOE_MTL_RANGE;
    }
    return DOE_MTL_OK;
}
static bool viewport_axis_valid(double origin, double size, uint32_t maximum) {
    double range = 2.0 * maximum, edge = range - 1;
    double larger = origin > size ? origin : size;
    double smaller = origin > size ? size : origin;
    /* Native viewport bounds depend on the device, not the attachment. The
     * subtraction also rejects a tiny excess that rounded origin+size loses. */
    return size >= 0 && size <= maximum && origin >= -range && larger <= edge &&
        !(larger > edge * 0.5 && smaller > edge - larger);
}
static doe_mtl_status dynamic_state(const doe_mtl_render_draw *draw, const doe_mtl_native_render_pass *pass,
    uint32_t maximum) {
    const doe_mtl_viewport *viewport = &draw->viewport;
    const doe_mtl_scissor *scissor = &draw->scissor;
    unsigned i;
    if (draw->topology > 4 || draw->winding > 1 || draw->cull > 2 ||
        !isfinite(draw->depth_bias) || !isfinite(draw->depth_slope) || !isfinite(draw->depth_clamp)) return DOE_MTL_INVALID_ARGUMENT;
    for (i = 0; i < 4; ++i) if (!isfinite(draw->blend_constant[i])) return DOE_MTL_INVALID_ARGUMENT;
    if (draw->viewport_enabled && (!isfinite(viewport->x) || !isfinite(viewport->y) ||
        !isfinite(viewport->width) || !isfinite(viewport->height) || !isfinite(viewport->min_depth) || !isfinite(viewport->max_depth) ||
        !viewport_axis_valid(viewport->x, viewport->width, maximum) ||
        !viewport_axis_valid(viewport->y, viewport->height, maximum) ||
        viewport->min_depth < 0 || viewport->max_depth > 1 || viewport->min_depth > viewport->max_depth)) return DOE_MTL_RANGE;
    if (draw->scissor_enabled && (scissor->x > pass->width || scissor->width > pass->width - scissor->x ||
        scissor->y > pass->height || scissor->height > pass->height - scissor->y)) return DOE_MTL_RANGE;
    return DOE_MTL_OK;
}
bool doe_mtl_render_bindings_same(const doe_mtl_render_bindings *a, const doe_mtl_render_bindings *b) {
    return a->buffers == b->buffers && a->buffer_count == b->buffer_count &&
        a->textures == b->textures && a->texture_count == b->texture_count &&
        a->samplers == b->samplers && a->sampler_count == b->sampler_count &&
        a->immediates.size == b->immediates.size && (a->immediates.size == 0 ||
        a->immediates.bytes == b->immediates.bytes ||
        memcmp(a->immediates.bytes, b->immediates.bytes, a->immediates.size) == 0);
}
bool doe_mtl_render_draw_same_inputs(const doe_mtl_render_draw *a, const doe_mtl_render_draw *b) {
    return a->pipeline == b->pipeline && doe_mtl_render_bindings_same(&a->vertex, &b->vertex) &&
        doe_mtl_render_bindings_same(&a->fragment, &b->fragment);
}
doe_mtl_status doe_mtl_render_draw_preflight(doe_mtl_commands *commands,
    const doe_mtl_render_pass_desc *pass, const doe_mtl_native_render_pass *native_pass,
    const doe_mtl_render_draw *draw, const doe_mtl_render_draw *admitted, doe_mtl_native_render_draw *native) {
    const doe_mtl_render_pipeline_desc *pipeline;
    doe_mtl_status status;
    uint32_t i;
    if (draw->pipeline == NULL) return DOE_MTL_INVALID_ARGUMENT;
    if (draw->pipeline->context != commands->context) return DOE_MTL_DEVICE_MISMATCH;
    pipeline = &draw->pipeline->desc;
    /* An earlier draw of this pass already admitted the same pipeline and
     * binding arrays against these attachments; only per-draw state remains. */
    const bool shared = admitted != NULL && doe_mtl_render_draw_same_inputs(admitted, draw);
    if (!shared && (pipeline->sample_count != native_pass->samples || pipeline->color_count != pass->color_count ||
        pipeline->depth_stencil.depth_format != (pass->depth.view != NULL ? pass->depth.view->desc.format : 0) ||
        pipeline->depth_stencil.stencil_format != (pass->stencil.view != NULL ? pass->stencil.view->desc.format : 0)))
        return DOE_MTL_INVALID_ARGUMENT;
    for (i = 0; !shared && i < pipeline->color_count; ++i)
        if (pipeline->colors[i].format != (pass->colors[i].view != NULL ? pass->colors[i].view->desc.format : 0))
            return DOE_MTL_INVALID_ARGUMENT;
    status = dynamic_state(draw, native_pass, commands->context->caps.max_texture_2d);
    if (status == DOE_MTL_OK && !shared) {
        doe_mtl_native_resources scratch; /* bindings_check clears the slots it reads. */
        uint32_t streams = 0; /* The pipeline admitted slots below DOE_MTL_BUFFER_SLOTS. */
        for (i = 0; i < pipeline->layout_count; ++i) streams |= UINT32_C(1) << pipeline->layouts[i].slot;
        status = bindings_check(commands, pass, &draw->vertex, pipeline->vertex.sizes_slot, streams, &scratch);
        if (status == DOE_MTL_OK) status = bindings_check(commands, pass, &draw->fragment, pipeline->fragment.sizes_slot, 0, &scratch);
    }
    if (status == DOE_MTL_OK) status = vertex_fetch(draw);
    if (status == DOE_MTL_OK) status = doe_mtl_draw_guard_preflight(commands, draw);
    if (status != DOE_MTL_OK) return status;
    if (draw->index_buffer != NULL) {
        if (draw->first_vertex != 0) return DOE_MTL_INVALID_ARGUMENT;
        const uint64_t element_size = draw->index_type == 0 ? 2 : 4;
        if (draw->index_type > 1) return DOE_MTL_UNSUPPORTED;
        status = doe_mtl_buffer_preflight(commands, draw->index_buffer, draw->count != 0 && draw->instance_count != 0);
        if (status != DOE_MTL_OK) return status;
        if (draw->index_offset % element_size != 0) return DOE_MTL_ALIGNMENT;
        if (!doe_mtl_range(draw->index_buffer->size, draw->index_offset,
            draw->guarded ? draw->guarded->index_size : (uint64_t)draw->count * element_size)) return DOE_MTL_RANGE;
        native->index_buffer = draw->index_buffer->native;
        native->index_offset = (size_t)draw->index_offset;
    } else if (draw->base_vertex != 0) return DOE_MTL_INVALID_ARGUMENT;
    native->pipeline = draw->pipeline->native;
    native->depth_stencil = draw->pipeline->depth_stencil;
    native->vertex_sizes_slot = pipeline->vertex.sizes_slot;
    native->fragment_sizes_slot = pipeline->fragment.sizes_slot;
    native->values = *draw;
    if (draw->vertex.immediates.size) memcpy(native->vertex_immediates,
        draw->vertex.immediates.bytes, draw->vertex.immediates.size);
    if (draw->fragment.immediates.size) memcpy(native->fragment_immediates,
        draw->fragment.immediates.bytes, draw->fragment.immediates.size);
    if (pipeline->fragment_depth_range) {
        const float range[2] = {draw->viewport_enabled ? (float)draw->viewport.min_depth : 0.0f,
            draw->viewport_enabled ? (float)draw->viewport.max_depth : 1.0f};
        const size_t used = draw->fragment.immediates.size;
        memset((unsigned char *)native->fragment_immediates + used, 0, DOE_MTL_IMMEDIATE_BYTES - used);
        memcpy(native->fragment_immediates + DOE_MTL_IMMEDIATE_BYTES / 4, range, sizeof(range));
        native->values.fragment.immediates.size = DOE_MTL_IMMEDIATE_BYTES + sizeof(range);
    }
    native->values.vertex.immediates.bytes = native->vertex_immediates;
    native->values.fragment.immediates.bytes = native->fragment_immediates;
    return DOE_MTL_OK;
}
