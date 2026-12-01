/* SPDX-License-Identifier: MIT */
#ifndef FAWN_COMMAND_RENDER_H
#define FAWN_COMMAND_RENDER_H

#include "fawn-command-batch.h"
#include "fawn-command-layout.h"
#include <stdbool.h>

enum { fawn_render_max_attachments = 8, fawn_render_max_bundles = 16 };

typedef enum FawnRenderOpcode {
    begin_render = 32,
    end_render = 33,
    set_render_pipeline = 34,
    set_render_group = 35,
    draw_render = 36,
    scissor_render = 37,
    set_vertex_buffer = 38,
    set_index_buffer = 39,
    draw_indexed = 40,
    draw_indirect_render = 41,
    draw_indexed_indirect = 42,
    viewport_render = 43,
    blend_render = 44,
    stencil_reference = 45,
    execute_bundles = 46,
    begin_occlusion = 47,
    end_occlusion = 48,
} FawnRenderOpcode;

typedef struct FawnRenderResources {
    /* A command uses one arm; the parser and resolver never alias the arms. */
    union {
        struct {
            WGPUTextureView views[fawn_render_max_attachments];
            WGPUTextureView resolves[fawn_render_max_attachments];
            WGPUTextureView depth_stencil;
            WGPUQuerySet occlusion_query_set;
            WGPUQuerySet timestamp_query_set;
        } attachments;
        WGPURenderPipeline pipeline;
        WGPUBindGroup group;
        WGPUBuffer buffer;
        WGPURenderBundle bundles[fawn_render_max_bundles];
    };
} FawnRenderResources;

typedef struct FawnRenderState {
    bool allows_occlusion;
    bool active_occlusion;
} FawnRenderState;

bool fawnRenderParse(FawnRenderOpcode opcode, byte_span args, FawnRenderState *state);
bool fawnRenderAvailable(FawnRenderOpcode opcode, const FawnBatchRenderProcs *procs);
bool fawnRenderResolve(FawnRenderOpcode opcode, byte_span args, FawnRenderResources *bindings,
    WGPUDevice device, FawnBatchResolve resolve, void *context);
bool fawnRenderEncode(FawnRenderOpcode opcode, byte_span args, WGPUStringView label,
    const FawnRenderResources *bindings, const FawnBatchRenderProcs *procs, WGPUCommandEncoder encoder,
    WGPURenderPassEncoder *pass);

#endif
