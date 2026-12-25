/* SPDX-License-Identifier: MIT */
#include "pipeline_copy.h"
#include "internal.h"
#include "doe_vk_render.h"
#include <stdlib.h>
#include <string.h>

/* The same walk over a descriptor runs twice: without `bytes` it only adds up
 * the size, with them it copies. */
typedef struct copy_space {
    unsigned char *bytes;
    size_t used;
    bool refused;
} copy_space;
enum { COPY_ALIGNMENT = _Alignof(max_align_t) };

/* Returns the copy, or while it only adds up, NULL. */
static void *keep(copy_space *space, const void *source, size_t count, size_t size)
{
    const size_t start = (space->used + COPY_ALIGNMENT - 1) / COPY_ALIGNMENT * COPY_ALIGNMENT;
    if (space->refused || (count && !source) || start < space->used || count > (SIZE_MAX / 2 - start) / size) {
        space->refused = true;
        return NULL;
    }
    space->used = start + count * size;
    if (!space->bytes) return NULL;
    if (count) memcpy(space->bytes + start, source, count * size);
    return space->bytes + start;
}

/* An absent text stays absent. */
static void keep_text(copy_space *space, WGPUStringView *text)
{
    size_t length = 0;
    if (!native_string_size(*text, &length)) space->refused = true;
    if (!text->data || space->refused) return;
    const char *copy = keep(space, text->data, length, 1);
    if (copy) *text = (WGPUStringView){copy, length};
}

static void keep_constants(copy_space *space, const WGPUConstantEntry **constants, size_t count)
{
    const WGPUConstantEntry *source = *constants;
    WGPUConstantEntry *copy = keep(space, source, count, sizeof(*source));
    for (size_t i = 0; i < count && !space->refused; ++i) {
        WGPUConstantEntry entry = source[i];
        if (entry.nextInChain) space->refused = true;
        keep_text(space, &entry.key);
        if (copy) copy[i] = entry;
    }
    if (copy && count) *constants = copy;
}

static void keep_buffers(copy_space *space, WGPUVertexState *vertex)
{
    const WGPUVertexBufferLayout *source = vertex->buffers;
    if (vertex->bufferCount > DOE_VK_MAX_VERTEX_BUFFERS) space->refused = true;
    WGPUVertexBufferLayout *copy = keep(space, source, vertex->bufferCount, sizeof(*source));
    for (size_t i = 0; i < vertex->bufferCount && !space->refused; ++i) {
        WGPUVertexBufferLayout buffer = source[i];
        if (buffer.nextInChain || buffer.attributeCount > DOE_VK_MAX_VERTEX_ATTRIBUTES) space->refused = true;
        const WGPUVertexAttribute *attributes = keep(space, buffer.attributes, buffer.attributeCount, sizeof(*attributes));
        for (size_t j = 0; j < buffer.attributeCount && !space->refused; ++j)
            if (buffer.attributes[j].nextInChain) space->refused = true;
        if (copy) {
            if (buffer.attributeCount) buffer.attributes = attributes;
            copy[i] = buffer;
        }
    }
    if (copy && vertex->bufferCount) vertex->buffers = copy;
}

static void keep_fragment(copy_space *space, const WGPUFragmentState **fragment)
{
    WGPUFragmentState stage = **fragment;
    if (stage.nextInChain || stage.targetCount > DOE_VK_MAX_COLOR_ATTACHMENTS) space->refused = true;
    WGPUFragmentState *copy = keep(space, *fragment, 1, sizeof(stage));
    keep_text(space, &stage.entryPoint);
    keep_constants(space, &stage.constants, stage.constantCount);
    const WGPUColorTargetState *source = stage.targets;
    WGPUColorTargetState *targets = keep(space, source, stage.targetCount, sizeof(*source));
    for (size_t i = 0; i < stage.targetCount && !space->refused; ++i) {
        if (source[i].nextInChain) space->refused = true;
        if (!source[i].blend) continue;
        const WGPUBlendState *blend = keep(space, source[i].blend, 1, sizeof(*blend));
        if (blend) targets[i].blend = blend;
    }
    if (!copy) return;
    if (stage.targetCount) stage.targets = targets;
    *copy = stage;
    *fragment = copy;
}

static void keep_compute(copy_space *space, const WGPUComputePipelineDescriptor *source)
{
    WGPUComputePipelineDescriptor descriptor = *source;
    if (descriptor.nextInChain || descriptor.compute.nextInChain) space->refused = true;
    WGPUComputePipelineDescriptor *copy = keep(space, source, 1, sizeof(*source));
    keep_text(space, &descriptor.label);
    keep_text(space, &descriptor.compute.entryPoint);
    keep_constants(space, &descriptor.compute.constants, descriptor.compute.constantCount);
    if (copy) *copy = descriptor;
}

static void keep_render(copy_space *space, const WGPURenderPipelineDescriptor *source)
{
    WGPURenderPipelineDescriptor descriptor = *source;
    if (descriptor.nextInChain || descriptor.vertex.nextInChain || descriptor.primitive.nextInChain ||
        descriptor.multisample.nextInChain || (descriptor.depthStencil && descriptor.depthStencil->nextInChain))
        space->refused = true;
    WGPURenderPipelineDescriptor *copy = keep(space, source, 1, sizeof(*source));
    keep_text(space, &descriptor.label);
    keep_text(space, &descriptor.vertex.entryPoint);
    keep_constants(space, &descriptor.vertex.constants, descriptor.vertex.constantCount);
    keep_buffers(space, &descriptor.vertex);
    if (descriptor.depthStencil) {
        const WGPUDepthStencilState *depth = keep(space, descriptor.depthStencil, 1, sizeof(*depth));
        if (depth) descriptor.depthStencil = depth;
    }
    if (descriptor.fragment) keep_fragment(space, &descriptor.fragment);
    if (copy) *copy = descriptor;
}

/* Memory for what the first walk has added up; the second one starts in it. */
static bool copy_begin(copy_space *space)
{
    if (!space->refused) space->bytes = malloc(space->used);
    space->used = 0;
    return space->bytes != NULL;
}

static void retain(WGPUShaderModule module, WGPUPipelineLayout layout)
{
    if (module) wgpuShaderModuleAddRef(module);
    if (layout) wgpuPipelineLayoutAddRef(layout);
}

static void release(WGPUShaderModule module, WGPUPipelineLayout layout)
{
    if (module) wgpuShaderModuleRelease(module);
    if (layout) wgpuPipelineLayoutRelease(layout);
}

WGPUComputePipelineDescriptor *native_compute_descriptor_copy(const WGPUComputePipelineDescriptor *source)
{
    if (!source) return NULL;
    copy_space space = {0};
    keep_compute(&space, source);
    if (!copy_begin(&space)) return NULL;
    keep_compute(&space, source);
    retain(source->compute.module, source->layout);
    return (WGPUComputePipelineDescriptor *)(void *)space.bytes;
}

WGPURenderPipelineDescriptor *native_render_descriptor_copy(const WGPURenderPipelineDescriptor *source)
{
    if (!source) return NULL;
    copy_space space = {0};
    keep_render(&space, source);
    if (!copy_begin(&space)) return NULL;
    keep_render(&space, source);
    retain(source->vertex.module, source->layout);
    if (source->fragment) retain(source->fragment->module, NULL);
    return (WGPURenderPipelineDescriptor *)(void *)space.bytes;
}

void native_compute_descriptor_free(WGPUComputePipelineDescriptor *copy)
{
    release(copy->compute.module, copy->layout);
    free(copy);
}

void native_render_descriptor_free(WGPURenderPipelineDescriptor *copy)
{
    release(copy->vertex.module, copy->layout);
    if (copy->fragment) release(copy->fragment->module, NULL);
    free(copy);
}
