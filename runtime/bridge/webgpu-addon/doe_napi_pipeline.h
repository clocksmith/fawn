/* SPDX-License-Identifier: MIT
 * What createComputePipeline and createComputePipelineAsync read from JavaScript:
 * (device, shaderModule, entryPoint, pipelineLayout?, constants?, label?). */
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
#endif
