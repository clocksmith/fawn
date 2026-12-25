/* SPDX-License-Identifier: MIT
 * What the calls that create a pipeline read from JavaScript:
 * createComputePipeline[Async](device, shaderModule, entryPoint, pipelineLayout?, constants?, label?)
 * createRenderPipeline[Async](device, descriptor). */
#ifndef DOE_NAPI_PIPELINE_H
#define DOE_NAPI_PIPELINE_H
#include "doe_napi_internal.h"

#define DOE_STACK_ENTRY_POINT_BYTES 128
#define DOE_LABEL_BYTES 256

/* `desc` points into its own request, so a request must not move. */
typedef struct {
    WGPUDevice device;
    WGPUComputePipelineDescriptor desc;
    WGPUConstantEntry* constants;
    char entry_point[DOE_STACK_ENTRY_POINT_BYTES + 1];
    char label[DOE_LABEL_BYTES];
} ComputePipelineRequest;

/* False: a JavaScript exception is pending and there is nothing to free. */
bool compute_pipeline_request_read(napi_env env, size_t argc, const napi_value* args, ComputePipelineRequest* request);
void compute_pipeline_request_free(ComputePipelineRequest* request);

/* `desc` points into its own request, so a request must not move. */
typedef struct {
    WGPUDevice device;
    WGPURenderPipelineDescriptor desc;
    WGPURenderFragmentState fragment;
    WGPURenderDepthStencilState depth_stencil;
    WGPURenderColorTargetState color_targets[DOE_MAX_COLOR_TARGETS];
    WGPUBlendState blend_states[DOE_MAX_COLOR_TARGETS];
    WGPURenderVertexBufferLayout* vertex_buffers;
    WGPURenderVertexAttribute* vertex_attributes;
    WGPUConstantEntry* vertex_constants;
    WGPUConstantEntry* fragment_constants;
} RenderPipelineRequest;

/* False: a JavaScript exception is pending and there is nothing to free. */
bool render_pipeline_request_read(napi_env env, const napi_value* args, RenderPipelineRequest* request);
void render_pipeline_request_free(RenderPipelineRequest* request);

/* Every handle is a void* here, so both kinds of pipeline share one callback type. */
DECL_PFN(WGPUFuture, wgpuDeviceCreateRenderPipelineAsync, (WGPUDevice, const WGPURenderPipelineDescriptor*, WGPUCreateComputePipelineAsyncCallbackInfo));
#endif
