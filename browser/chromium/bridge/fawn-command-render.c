/* SPDX-License-Identifier: MIT */
#include "fawn-command-render.h"

#include <math.h>
#include <string.h>

/* Attachment payload: view ID, resolve ID, load, store, color RGBA doubles. */
enum { attachment_words = 12, color_start = 4, color_components = 4, double_words = 2 };
enum { load_existing = 1, load_clear = 2, store_keep = 1, store_discard = 2 };
enum { index_uint16 = 1, index_uint32 = 2, viewport_words = 6 };
enum {
    depth_view, depth_load, depth_store, depth_read_only, depth_clear_present, depth_clear,
    stencil_load, stencil_store, stencil_read_only, stencil_clear, depth_stencil_words,
};

static float float_word(byte_span args, size_t offset)
{
    const uint32_t bits = word(args, offset);
    float value;
    _Static_assert(sizeof(value) == sizeof(bits), "render commands require binary32");
    memcpy(&value, &bits, sizeof(value));
    return value;
}

static int32_t signed_word(byte_span args, size_t offset)
{
    const uint32_t bits = word(args, offset);
    if (bits <= INT32_MAX) return (int32_t)bits;
    return (int32_t)(-1 - (int64_t)(UINT32_MAX - bits));
}

static double component(byte_span args, size_t offset)
{
    const uint64_t bits = wide_word(args, offset);
    double value;
    _Static_assert(sizeof(value) == sizeof(bits), "render commands require binary64");
    memcpy(&value, &bits, sizeof(value));
    return value;
}

static WGPUColor color_words(byte_span args, size_t start)
{
    return (WGPUColor){component(args, start), component(args, start + double_words),
        component(args, start + 2 * double_words), component(args, start + 3 * double_words)};
}

static bool color_finite(byte_span args, size_t start)
{
    for (size_t j = 0; j < color_components; ++j) {
        if (!isfinite(component(args, start + j * double_words))) return false;
    }
    return true;
}

static size_t color_words_end(size_t count)
{
    return 1 + count * attachment_words;
}

static bool parse_depth_stencil(byte_span args, size_t at)
{
    const uint32_t clear = word(args, at + depth_clear_present);
    const uint32_t clear_word = word(args, at + depth_clear);
    return word(args, at + depth_view) != 0 && word(args, at + depth_load) <= load_clear
        && word(args, at + depth_store) <= store_discard && word(args, at + depth_read_only) <= 1
        && (clear == 0 ? clear_word == 0 : clear == 1 && isfinite(float_word(args, at + depth_clear)))
        && word(args, at + stencil_load) <= load_clear && word(args, at + stencil_store) <= store_discard
        && word(args, at + stencil_read_only) <= 1;
}

static bool parse_attachments(byte_span args, size_t words)
{
    if (words == 0) return false;
    const size_t count = word(args, 0);
    if (count > fawn_render_max_attachments) return false;
    const size_t end = color_words_end(count);
    const bool has_depth = words == end + depth_stencil_words;
    if ((!has_depth && (count == 0 || words != end))
        || (has_depth && !parse_depth_stencil(args, end))) return false;
    for (size_t i = 0; i < count; ++i) {
        const size_t start = 1 + i * attachment_words;
        if (word(args, start) == 0) {
            for (size_t j = 1; j < attachment_words; ++j) {
                if (word(args, start + j) != 0) return false;
            }
            continue;
        }
        const uint32_t load = word(args, start + 2);
        const uint32_t store = word(args, start + 3);
        if ((load != load_existing && load != load_clear)
            || (store != store_keep && store != store_discard)) return false;
        if (!color_finite(args, start + color_start)) return false;
    }
    return true;
}

bool fawnRenderParse(FawnRenderOpcode opcode, byte_span args)
{
    const size_t words = args.length / word_bytes;
    switch (opcode) {
    case begin_render:
        return parse_attachments(args, words);
    case end_render:
        return words == 0;
    case set_render_pipeline:
        return words == 1 && word(args, 0) != 0;
    case set_render_group:
        return words >= 3 && words <= 3 + max_offsets && word(args, 2) == words - 3;
    case draw_render:
    case scissor_render:
        return words == 4;
    case set_vertex_buffer:
        return words == 7 && word(args, 3) <= max_high_word && valid_size(args, 4);
    case set_index_buffer:
        return words == 7 && word(args, 0) != 0
            && (word(args, 1) == index_uint16 || word(args, 1) == index_uint32)
            && word(args, 3) <= max_high_word && valid_size(args, 4);
    case draw_indexed:
        return words == 5;
    case draw_indirect_render:
    case draw_indexed_indirect:
        return words == 3 && word(args, 0) != 0 && word(args, 2) <= max_high_word;
    case viewport_render:
        if (words != viewport_words) return false;
        for (size_t i = 0; i < viewport_words; ++i) {
            if (!isfinite(float_word(args, i))) return false;
        }
        return true;
    case blend_render:
        return words == color_components * double_words && color_finite(args, 0);
    case stencil_reference:
        return words == 1;
    }
    return false;
}

bool fawnRenderAvailable(FawnRenderOpcode opcode, const FawnBatchRenderProcs *procs)
{
    if (!procs) return false;
    switch (opcode) {
    case begin_render:
        return procs->begin && procs->release;
    case end_render:
        return procs->end && procs->release;
    case set_render_pipeline:
        return procs->set_pipeline != NULL;
    case set_render_group:
        return procs->set_bind_group != NULL;
    case draw_render:
        return procs->draw != NULL;
    case scissor_render:
        return procs->set_scissor != NULL;
    case set_vertex_buffer:
        return procs->set_vertex_buffer != NULL;
    case set_index_buffer:
        return procs->set_index_buffer != NULL;
    case draw_indexed:
        return procs->draw_indexed != NULL;
    case draw_indirect_render:
        return procs->draw_indirect != NULL;
    case draw_indexed_indirect:
        return procs->draw_indexed_indirect != NULL;
    case viewport_render:
        return procs->set_viewport != NULL;
    case blend_render:
        return procs->set_blend_constant != NULL;
    case stencil_reference:
        return procs->set_stencil_reference != NULL;
    }
    return false;
}

bool fawnRenderResolve(FawnRenderOpcode opcode, byte_span args, FawnRenderResources *bindings,
    WGPUDevice device, FawnBatchResolve resolve, void *context)
{
    switch (opcode) {
    case begin_render: {
        const size_t count = word(args, 0);
        for (size_t i = 0; i < count; ++i) {
            const size_t start = 1 + i * attachment_words;
            const uint32_t view = word(args, start);
            const uint32_t target = word(args, start + 1);
            if (view == 0) continue;
            bindings->attachments.views[i] = resolve(context, device, FawnBatchTextureView, view);
            if (!bindings->attachments.views[i]) return false;
            if (target != 0) {
                bindings->attachments.resolves[i] = resolve(context, device, FawnBatchTextureView, target);
                if (!bindings->attachments.resolves[i]) return false;
            }
        }
        const size_t end = color_words_end(count);
        if (args.length / word_bytes > end) {
            bindings->attachments.depth_stencil = resolve(context, device, FawnBatchTextureView,
                word(args, end + depth_view));
            if (!bindings->attachments.depth_stencil) return false;
        }
        return true;
    }
    case set_render_pipeline:
        bindings->pipeline = resolve(context, device, FawnBatchRenderPipeline, word(args, 0));
        return bindings->pipeline != NULL;
    case set_render_group:
        if (word(args, 1) == 0) return true;
        bindings->group = resolve(context, device, FawnBatchBindGroup, word(args, 1));
        return bindings->group != NULL;
    case set_vertex_buffer:
        if (word(args, 1) == 0) return true;
        bindings->buffer = resolve(context, device, FawnBatchBuffer, word(args, 1));
        return bindings->buffer != NULL;
    case set_index_buffer:
    case draw_indirect_render:
    case draw_indexed_indirect:
        bindings->buffer = resolve(context, device, FawnBatchBuffer, word(args, 0));
        return bindings->buffer != NULL;
    case end_render:
    case draw_render:
    case scissor_render:
    case draw_indexed:
    case viewport_render:
    case blend_render:
    case stencil_reference:
        return true;
    }
    return false;
}

static WGPULoadOp load_op(uint32_t value)
{
    if (value == load_clear) return WGPULoadOp_Clear;
    if (value == load_existing) return WGPULoadOp_Load;
    return WGPULoadOp_Undefined;
}

static WGPUStoreOp store_op(uint32_t value)
{
    if (value == store_keep) return WGPUStoreOp_Store;
    if (value == store_discard) return WGPUStoreOp_Discard;
    return WGPUStoreOp_Undefined;
}

static WGPURenderPassDepthStencilAttachment depth_attachment(byte_span args, size_t at,
    WGPUTextureView view)
{
    WGPURenderPassDepthStencilAttachment attachment = WGPU_RENDER_PASS_DEPTH_STENCIL_ATTACHMENT_INIT;
    attachment.view = view;
    attachment.depthLoadOp = load_op(word(args, at + depth_load));
    attachment.depthStoreOp = store_op(word(args, at + depth_store));
    attachment.depthReadOnly = word(args, at + depth_read_only);
    if (word(args, at + depth_clear_present)) attachment.depthClearValue = float_word(args, at + depth_clear);
    attachment.stencilLoadOp = load_op(word(args, at + stencil_load));
    attachment.stencilStoreOp = store_op(word(args, at + stencil_store));
    attachment.stencilReadOnly = word(args, at + stencil_read_only);
    attachment.stencilClearValue = word(args, at + stencil_clear);
    return attachment;
}

static WGPURenderPassEncoder begin_pass(byte_span args, WGPUStringView label,
    const FawnRenderResources *bindings, const FawnBatchRenderProcs *procs, WGPUCommandEncoder encoder)
{
    WGPURenderPassColorAttachment attachments[fawn_render_max_attachments];
    const size_t count = word(args, 0);
    for (size_t i = 0; i < count; ++i) {
        WGPURenderPassColorAttachment attachment = WGPU_RENDER_PASS_COLOR_ATTACHMENT_INIT;
        const size_t start = 1 + i * attachment_words;
        attachment.view = bindings->attachments.views[i];
        if (attachment.view) {
            attachment.resolveTarget = bindings->attachments.resolves[i];
            attachment.loadOp = load_op(word(args, start + 2));
            attachment.storeOp = store_op(word(args, start + 3));
            attachment.clearValue = color_words(args, start + color_start);
        }
        attachments[i] = attachment;
    }
    WGPURenderPassDescriptor descriptor = WGPU_RENDER_PASS_DESCRIPTOR_INIT;
    descriptor.label = label;
    descriptor.colorAttachmentCount = count;
    descriptor.colorAttachments = count ? attachments : NULL;
    WGPURenderPassDepthStencilAttachment depth;
    if (bindings->attachments.depth_stencil) {
        depth = depth_attachment(args, color_words_end(count), bindings->attachments.depth_stencil);
        descriptor.depthStencilAttachment = &depth;
    }
    return procs->begin(encoder, &descriptor);
}

bool fawnRenderEncode(FawnRenderOpcode opcode, byte_span args, WGPUStringView label,
    const FawnRenderResources *bindings, const FawnBatchRenderProcs *procs, WGPUCommandEncoder encoder,
    WGPURenderPassEncoder *pass)
{
    switch (opcode) {
    case begin_render:
        *pass = begin_pass(args, label, bindings, procs, encoder);
        return *pass != NULL;
    case end_render:
        procs->end(*pass);
        procs->release(*pass);
        *pass = NULL;
        return true;
    case set_render_pipeline:
        procs->set_pipeline(*pass, bindings->pipeline);
        return true;
    case set_render_group: {
        uint32_t offsets[max_offsets];
        const uint32_t count = word(args, 2);
        for (size_t i = 0; i < count; ++i) offsets[i] = word(args, 3 + i);
        procs->set_bind_group(*pass, word(args, 0), bindings->group, count, count ? offsets : NULL);
        return true;
    }
    case draw_render:
        procs->draw(*pass, word(args, 0), word(args, 1), word(args, 2), word(args, 3));
        return true;
    case scissor_render:
        procs->set_scissor(*pass, word(args, 0), word(args, 1), word(args, 2), word(args, 3));
        return true;
    case set_vertex_buffer:
        procs->set_vertex_buffer(*pass, word(args, 0), bindings->buffer, wide_word(args, 2),
            word(args, 4) ? wide_word(args, 5) : WGPU_WHOLE_SIZE);
        return true;
    case set_index_buffer:
        procs->set_index_buffer(*pass, bindings->buffer, word(args, 1) == index_uint16
            ? WGPUIndexFormat_Uint16 : WGPUIndexFormat_Uint32, wide_word(args, 2),
            word(args, 4) ? wide_word(args, 5) : WGPU_WHOLE_SIZE);
        return true;
    case draw_indexed:
        procs->draw_indexed(*pass, word(args, 0), word(args, 1), word(args, 2),
            signed_word(args, 3), word(args, 4));
        return true;
    case draw_indirect_render:
        procs->draw_indirect(*pass, bindings->buffer, wide_word(args, 1));
        return true;
    case draw_indexed_indirect:
        procs->draw_indexed_indirect(*pass, bindings->buffer, wide_word(args, 1));
        return true;
    case viewport_render:
        procs->set_viewport(*pass, float_word(args, 0), float_word(args, 1), float_word(args, 2),
            float_word(args, 3), float_word(args, 4), float_word(args, 5));
        return true;
    case blend_render: {
        const WGPUColor color = color_words(args, 0);
        procs->set_blend_constant(*pass, &color);
        return true;
    }
    case stencil_reference:
        procs->set_stencil_reference(*pass, word(args, 0));
        return true;
    }
    return false;
}
