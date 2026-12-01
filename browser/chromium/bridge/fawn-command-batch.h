/* SPDX-License-Identifier: MIT */
#ifndef FAWN_COMMAND_BATCH_H
#define FAWN_COMMAND_BATCH_H

#ifdef FAWN_IN_DAWN_WIRE
#include <dawn/webgpu.h>
#else
#include "webgpu.h"
#endif

#ifdef __cplusplus
extern "C" {
#endif

typedef enum FawnBatchStatus {
    FawnBatchSuccess,
    FawnBatchInvalidPacket,
    FawnBatchUnsupportedVersion,
    FawnBatchUnknownResource,
    FawnBatchAllocationFailed,
    FawnBatchProviderFailed,
} FawnBatchStatus;

typedef enum FawnBatchResourceKind {
    FawnBatchBuffer,
    FawnBatchComputePipeline,
    FawnBatchBindGroup,
    FawnBatchTexture,
    FawnBatchQuerySet,
    FawnBatchRenderPipeline,
    FawnBatchTextureView,
    FawnBatchRenderBundle,
} FawnBatchResourceKind;

typedef struct FawnBatchRenderProcs {
    WGPUProcCommandEncoderBeginRenderPass begin;
    WGPUProcRenderPassEncoderEnd end;
    WGPUProcRenderPassEncoderRelease release;
    WGPUProcRenderPassEncoderSetPipeline set_pipeline;
    WGPUProcRenderPassEncoderSetBindGroup set_bind_group;
    WGPUProcRenderPassEncoderDraw draw;
    WGPUProcRenderPassEncoderSetScissorRect set_scissor;
    WGPUProcRenderPassEncoderSetVertexBuffer set_vertex_buffer;
    WGPUProcRenderPassEncoderSetIndexBuffer set_index_buffer;
    WGPUProcRenderPassEncoderDrawIndexed draw_indexed;
    WGPUProcRenderPassEncoderDrawIndirect draw_indirect;
    WGPUProcRenderPassEncoderDrawIndexedIndirect draw_indexed_indirect;
    WGPUProcRenderPassEncoderSetViewport set_viewport;
    WGPUProcRenderPassEncoderSetBlendConstant set_blend_constant;
    WGPUProcRenderPassEncoderSetStencilReference set_stencil_reference;
    WGPUProcRenderPassEncoderExecuteBundles execute_bundles;
    WGPUProcRenderPassEncoderBeginOcclusionQuery begin_occlusion;
    WGPUProcRenderPassEncoderEndOcclusionQuery end_occlusion;
} FawnBatchRenderProcs;

typedef struct FawnBatchDebugProcs {
    WGPUProcCommandEncoderInsertDebugMarker command_insert;
    WGPUProcCommandEncoderPushDebugGroup command_push;
    WGPUProcCommandEncoderPopDebugGroup command_pop;
    WGPUProcComputePassEncoderInsertDebugMarker compute_insert;
    WGPUProcComputePassEncoderPushDebugGroup compute_push;
    WGPUProcComputePassEncoderPopDebugGroup compute_pop;
    WGPUProcRenderPassEncoderInsertDebugMarker render_insert;
    WGPUProcRenderPassEncoderPushDebugGroup render_push;
    WGPUProcRenderPassEncoderPopDebugGroup render_pop;
} FawnBatchDebugProcs;

typedef struct FawnBatchProcs {
    WGPUProcDeviceCreateCommandEncoder create_encoder;
    WGPUProcCommandEncoderBeginComputePass begin_compute;
    WGPUProcComputePassEncoderEnd end_compute;
    WGPUProcComputePassEncoderRelease release_compute;
    WGPUProcComputePassEncoderSetPipeline set_pipeline;
    WGPUProcComputePassEncoderSetBindGroup set_bind_group;
    WGPUProcComputePassEncoderDispatchWorkgroups dispatch;
    WGPUProcComputePassEncoderDispatchWorkgroupsIndirect dispatch_indirect;
    WGPUProcCommandEncoderCopyBufferToBuffer copy_buffer;
    WGPUProcCommandEncoderClearBuffer clear_buffer;
    WGPUProcBufferGetSize buffer_size;
    WGPUProcCommandEncoderFinish finish;
    WGPUProcCommandEncoderRelease release_encoder;
    /* Optional. A batch that needs a missing proc is refused before encoding. */
    WGPUProcCommandEncoderCopyBufferToTexture copy_buffer_to_texture;
    WGPUProcCommandEncoderCopyTextureToBuffer copy_texture_to_buffer;
    WGPUProcCommandEncoderCopyTextureToTexture copy_texture_to_texture;
    WGPUProcCommandEncoderResolveQuerySet resolve_query_set;
    const FawnBatchRenderProcs *render;
    const FawnBatchDebugProcs *debug;
    WGPUProcCommandEncoderWriteTimestamp write_timestamp;
} FawnBatchProcs;

/* Resolve an ID to a live, device-owned WebGPU object of the requested kind.
 * The wire owner checks generation, device, and type, and keeps the device
 * and all returned resources alive throughout encoding. */
typedef void *(*FawnBatchResolve)(void *context, WGPUDevice device,
    FawnBatchResourceKind kind, uint32_t id);

/* packet points to a private immutable copy of the received bytes.
 * Parses the entire packet before using the provider. On success, out owns
 * one command buffer reference; on failure out is unmodified. The caller owns
 * queue ordering, WebGPU error scopes, submission, and the completion reply.
 * Normal WebGPU validation still applies to the returned command buffer. */
FawnBatchStatus fawnEncodeCommandBatch(const uint8_t *packet, size_t length,
    WGPUDevice device, const FawnBatchProcs *procs, FawnBatchResolve resolve,
    void *context, WGPUCommandBuffer *out);

#ifdef __cplusplus
}
#endif
#endif
