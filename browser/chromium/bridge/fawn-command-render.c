/* SPDX-License-Identifier: MIT */
#include "fawn-command-render.h"

#include <math.h>
#include <string.h>

/* Attachment payload: view ID, resolve ID, load, store, color RGBA doubles. */
enum { attachment_words = 12, color_start = 4, color_components = 4, double_words = 2 };
enum { load_existing = 1, load_clear = 2, store_keep = 1, store_discard = 2 };

static double component(byte_span args, size_t offset)
{
    const uint64_t bits = wide_word(args, offset);
    double value;
    _Static_assert(sizeof(value) == sizeof(bits), "render commands require binary64");
    memcpy(&value, &bits, sizeof(value));
    return value;
}

static bool parse_attachments(byte_span args, size_t words)
{
    if (words == 0) return false;
    const size_t count = word(args, 0);
    if (count == 0 || count > fawn_render_max_attachments || words != 1 + count * attachment_words)
        return false;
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
        for (size_t j = 0; j < color_components; ++j) {
            if (!isfinite(component(args, start + color_start + j * double_words))) return false;
        }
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
    }
    return false;
}

bool fawnRenderResolve(FawnRenderOpcode opcode, byte_span args, FawnRenderResources *bindings,
    WGPUDevice device, FawnBatchResolve resolve, void *context)
{
    switch (opcode) {
    case begin_render:
        for (size_t i = 0; i < word(args, 0); ++i) {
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
        return true;
    case set_render_pipeline:
        bindings->pipeline = resolve(context, device, FawnBatchRenderPipeline, word(args, 0));
        return bindings->pipeline != NULL;
    case set_render_group:
        if (word(args, 1) == 0) return true;
        bindings->group = resolve(context, device, FawnBatchBindGroup, word(args, 1));
        return bindings->group != NULL;
    case end_render:
    case draw_render:
    case scissor_render:
        return true;
    }
    return false;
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
            attachment.loadOp = word(args, start + 2) == load_clear ? WGPULoadOp_Clear : WGPULoadOp_Load;
            attachment.storeOp = word(args, start + 3) == store_keep ? WGPUStoreOp_Store : WGPUStoreOp_Discard;
            attachment.clearValue = (WGPUColor){
                component(args, start + color_start),
                component(args, start + color_start + double_words),
                component(args, start + color_start + 2 * double_words),
                component(args, start + color_start + 3 * double_words),
            };
        }
        attachments[i] = attachment;
    }
    WGPURenderPassDescriptor descriptor = WGPU_RENDER_PASS_DESCRIPTOR_INIT;
    descriptor.label = label;
    descriptor.colorAttachmentCount = count;
    descriptor.colorAttachments = attachments;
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
    }
    return false;
}
