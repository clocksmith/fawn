/* SPDX-License-Identifier: MIT */
#ifndef DOE_NATIVE_PIPELINE_COPY_H
#define DOE_NATIVE_PIPELINE_COPY_H
#include "webgpu.h"
/* A copy of a pipeline descriptor for a thread that outlives the call: with
 * everything it points to, and with a reference to its modules and its layout.
 * NULL without memory, and for a descriptor with parts that only its validation
 * understands (a chain, a missing array, more entries than any device takes).
 * The caller then creates the pipeline before it returns. */
WGPUComputePipelineDescriptor *native_compute_descriptor_copy(const WGPUComputePipelineDescriptor *source);
WGPURenderPipelineDescriptor *native_render_descriptor_copy(const WGPURenderPipelineDescriptor *source);
/* Not for NULL. */
void native_compute_descriptor_free(WGPUComputePipelineDescriptor *copy);
void native_render_descriptor_free(WGPURenderPipelineDescriptor *copy);
#endif
