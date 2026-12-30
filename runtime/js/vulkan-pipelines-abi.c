/* SPDX-License-Identifier: MIT */
/* Shader modules and pipelines from words. Included by vulkan-abi.c. */
#include "vulkan-internal-abi.h"

int32_t doe_js_vk_shader(DoeVulkan *vk, uint32_t slot, const uint32_t *spirv, uint32_t count) {
    if (!is_free(vk, slot)) return malformed(vk, "shader slot");
    const VkShaderModuleCreateInfo info = {.sType = VK_STRUCTURE_TYPE_SHADER_MODULE_CREATE_INFO, .codeSize = (size_t)count * sizeof *spirv, .pCode = spirv};
    VkShaderModule made = VK_NULL_HANDLE;
    const VkResult result = vk->CreateShaderModule(vk->device, &info, NULL, &made);
    return publish(vk, slot, DOE_VK_SHADER, (uint64_t)(uintptr_t)made, result, "vkCreateShaderModule");
}

/* The name after `name` in a block of zero-terminated names, or NULL past its end. */
static const char *next_name(const uint8_t *names, uint32_t bytes, const char *name) {
    const char *end = (const char *)names + bytes;
    const char *next = name ? name + strlen(name) + 1 : (const char *)names;
    return next < end && memchr(next, 0, (size_t)(end - next)) ? next : NULL;
}

/* Without this flag SubgroupSize is a fixed number, whatever size the driver picks for the pipeline. */
enum { OWN_SUBGROUP_SIZE = VK_PIPELINE_SHADER_STAGE_CREATE_ALLOW_VARYING_SUBGROUP_SIZE_BIT };

/* Everything one pipeline needs, so that any thread can make it. The names follow the words. */
struct DoeVulkanPipeline {
    const DoeVulkan *vk;
    VkPipelineBindPoint kind;
    VkPipelineLayout layout;
    VkShaderModule shaders[2];
    const char *names[2];
    VkPipeline made;
    VkResult result;
    uint32_t words[];
};

enum { C_LAYOUT, C_SHADER, C_WORDS };

static VkResult make_compute(DoeVulkanPipeline *p) {
    const VkComputePipelineCreateInfo info = {.sType = VK_STRUCTURE_TYPE_COMPUTE_PIPELINE_CREATE_INFO, .layout = p->layout,
        .stage = {.sType = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO, .flags = OWN_SUBGROUP_SIZE,
            .stage = VK_SHADER_STAGE_COMPUTE_BIT, .module = p->shaders[0], .pName = p->names[0]}};
    return p->vk->CreateComputePipelines(p->vk->device, p->vk->cache, 1, &info, NULL, &p->made);
}

static VkStencilOpState stencil_face(const uint32_t *w, uint32_t read_mask, uint32_t write_mask) {
    return (VkStencilOpState){.failOp = (VkStencilOp)w[0], .passOp = (VkStencilOp)w[1], .depthFailOp = (VkStencilOp)w[2],
        .compareOp = (VkCompareOp)w[3], .compareMask = read_mask, .writeMask = write_mask};
}

/* words: the header below, then
 *   vertex buffers: binding, stride, input rate
 *   attributes: location, binding, format, offset
 *   color targets: format, write mask, blend enable, color src, dst, op, alpha src, dst, op */
enum {
    R_LAYOUT, R_VERTEX, R_FRAGMENT, R_TOPOLOGY, R_RESTART, R_CULL, R_FRONT_FACE, R_DEPTH_CLAMP, R_DEPTH_CLIP, R_SAMPLES, R_SAMPLE_MASK,
    R_ALPHA_TO_COVERAGE, R_DEPTH_FORMAT, R_STENCIL_FORMAT, R_DEPTH_TEST, R_DEPTH_WRITE, R_DEPTH_COMPARE, R_STENCIL_TEST,
    R_FRONT, R_BACK = R_FRONT + 4, R_READ_MASK = R_BACK + 4, R_WRITE_MASK, R_BIAS, R_BIAS_CONSTANT, R_BIAS_CLAMP, R_BIAS_SLOPE,
    R_BUFFERS, R_ATTRIBUTES, R_TARGETS, R_HEADER
};

enum { BUFFER_WORDS = 3, ATTRIBUTE_WORDS = 4, TARGET_WORDS = 9 };

static bool is_render(const uint32_t *w, uint32_t count) {
    return count >= R_HEADER && w[R_BUFFERS] <= MAX_VERTEX_BUFFERS && w[R_ATTRIBUTES] <= MAX_VERTEX_ATTRIBUTES &&
        w[R_TARGETS] <= MAX_COLOR_ATTACHMENTS &&
        count == R_HEADER + w[R_BUFFERS] * BUFFER_WORDS + w[R_ATTRIBUTES] * ATTRIBUTE_WORDS + w[R_TARGETS] * TARGET_WORDS;
}

static VkResult make_render(DoeVulkanPipeline *p) {
    const uint32_t *w = p->words;
    const uint32_t *r = w + R_HEADER;
    VkVertexInputBindingDescription buffers[MAX_VERTEX_BUFFERS];
    for (uint32_t i = 0; i < w[R_BUFFERS]; ++i, r += BUFFER_WORDS) buffers[i] = (VkVertexInputBindingDescription){r[0], r[1], (VkVertexInputRate)r[2]};
    VkVertexInputAttributeDescription attributes[MAX_VERTEX_ATTRIBUTES];
    for (uint32_t i = 0; i < w[R_ATTRIBUTES]; ++i, r += ATTRIBUTE_WORDS) attributes[i] = (VkVertexInputAttributeDescription){r[0], r[1], (VkFormat)r[2], r[3]};
    VkFormat formats[MAX_COLOR_ATTACHMENTS];
    VkPipelineColorBlendAttachmentState blends[MAX_COLOR_ATTACHMENTS];
    for (uint32_t i = 0; i < w[R_TARGETS]; ++i, r += TARGET_WORDS) {
        formats[i] = (VkFormat)r[0];
        blends[i] = (VkPipelineColorBlendAttachmentState){.colorWriteMask = r[1], .blendEnable = r[2],
            .srcColorBlendFactor = (VkBlendFactor)r[3], .dstColorBlendFactor = (VkBlendFactor)r[4], .colorBlendOp = (VkBlendOp)r[5],
            .srcAlphaBlendFactor = (VkBlendFactor)r[6], .dstAlphaBlendFactor = (VkBlendFactor)r[7], .alphaBlendOp = (VkBlendOp)r[8]};
    }
    const VkPipelineShaderStageCreateInfo stages[] = {
        {.sType = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO, .stage = VK_SHADER_STAGE_VERTEX_BIT, .module = p->shaders[0], .pName = p->names[0]},
        {.sType = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO, .flags = OWN_SUBGROUP_SIZE, .stage = VK_SHADER_STAGE_FRAGMENT_BIT, .module = p->shaders[1], .pName = p->names[1]},
    };
    const VkPipelineVertexInputStateCreateInfo input = {.sType = VK_STRUCTURE_TYPE_PIPELINE_VERTEX_INPUT_STATE_CREATE_INFO,
        .vertexBindingDescriptionCount = w[R_BUFFERS], .pVertexBindingDescriptions = buffers,
        .vertexAttributeDescriptionCount = w[R_ATTRIBUTES], .pVertexAttributeDescriptions = attributes};
    const VkPipelineInputAssemblyStateCreateInfo assembly = {.sType = VK_STRUCTURE_TYPE_PIPELINE_INPUT_ASSEMBLY_STATE_CREATE_INFO,
        .topology = (VkPrimitiveTopology)w[R_TOPOLOGY], .primitiveRestartEnable = w[R_RESTART]};
    const VkPipelineViewportStateCreateInfo viewport = {.sType = VK_STRUCTURE_TYPE_PIPELINE_VIEWPORT_STATE_CREATE_INFO, .viewportCount = 1, .scissorCount = 1};
    const VkPipelineRasterizationDepthClipStateCreateInfoEXT clip = {
        .sType = VK_STRUCTURE_TYPE_PIPELINE_RASTERIZATION_DEPTH_CLIP_STATE_CREATE_INFO_EXT, .depthClipEnable = w[R_DEPTH_CLIP]};
    const VkPipelineRasterizationStateCreateInfo raster = {.sType = VK_STRUCTURE_TYPE_PIPELINE_RASTERIZATION_STATE_CREATE_INFO,
        /* Without depth clamp, clipping is what Vulkan does on its own. */
        .pNext = w[R_DEPTH_CLAMP] ? &clip : NULL, .depthClampEnable = w[R_DEPTH_CLAMP], .polygonMode = VK_POLYGON_MODE_FILL, .cullMode = w[R_CULL],
        .frontFace = (VkFrontFace)w[R_FRONT_FACE], .depthBiasEnable = w[R_BIAS], .depthBiasConstantFactor = real(w[R_BIAS_CONSTANT]),
        .depthBiasClamp = real(w[R_BIAS_CLAMP]), .depthBiasSlopeFactor = real(w[R_BIAS_SLOPE]), .lineWidth = 1};
    const VkPipelineMultisampleStateCreateInfo multisample = {.sType = VK_STRUCTURE_TYPE_PIPELINE_MULTISAMPLE_STATE_CREATE_INFO,
        .rasterizationSamples = (VkSampleCountFlagBits)w[R_SAMPLES], .pSampleMask = &w[R_SAMPLE_MASK], .alphaToCoverageEnable = w[R_ALPHA_TO_COVERAGE]};
    const VkPipelineDepthStencilStateCreateInfo depth = {.sType = VK_STRUCTURE_TYPE_PIPELINE_DEPTH_STENCIL_STATE_CREATE_INFO,
        .depthTestEnable = w[R_DEPTH_TEST], .depthWriteEnable = w[R_DEPTH_WRITE], .depthCompareOp = (VkCompareOp)w[R_DEPTH_COMPARE],
        .stencilTestEnable = w[R_STENCIL_TEST], .front = stencil_face(w + R_FRONT, w[R_READ_MASK], w[R_WRITE_MASK]),
        .back = stencil_face(w + R_BACK, w[R_READ_MASK], w[R_WRITE_MASK])};
    const VkPipelineColorBlendStateCreateInfo blend = {.sType = VK_STRUCTURE_TYPE_PIPELINE_COLOR_BLEND_STATE_CREATE_INFO,
        .attachmentCount = w[R_TARGETS], .pAttachments = blends};
    static const VkDynamicState dynamic_states[] = {VK_DYNAMIC_STATE_VIEWPORT, VK_DYNAMIC_STATE_SCISSOR, VK_DYNAMIC_STATE_BLEND_CONSTANTS, VK_DYNAMIC_STATE_STENCIL_REFERENCE};
    const VkPipelineDynamicStateCreateInfo dynamic = {.sType = VK_STRUCTURE_TYPE_PIPELINE_DYNAMIC_STATE_CREATE_INFO,
        .dynamicStateCount = sizeof dynamic_states / sizeof *dynamic_states, .pDynamicStates = dynamic_states};
    const VkPipelineRenderingCreateInfo rendering = {.sType = VK_STRUCTURE_TYPE_PIPELINE_RENDERING_CREATE_INFO, .colorAttachmentCount = w[R_TARGETS],
        .pColorAttachmentFormats = formats, .depthAttachmentFormat = (VkFormat)w[R_DEPTH_FORMAT], .stencilAttachmentFormat = (VkFormat)w[R_STENCIL_FORMAT]};
    const VkGraphicsPipelineCreateInfo info = {.sType = VK_STRUCTURE_TYPE_GRAPHICS_PIPELINE_CREATE_INFO, .pNext = &rendering, .stageCount = w[R_FRAGMENT] ? 2 : 1,
        .pStages = stages, .pVertexInputState = &input, .pInputAssemblyState = &assembly, .pViewportState = &viewport, .pRasterizationState = &raster,
        .pMultisampleState = &multisample, .pDepthStencilState = &depth, .pColorBlendState = &blend, .pDynamicState = &dynamic,
        .layout = p->layout};
    return p->vk->CreateGraphicsPipelines(p->vk->device, p->vk->cache, 1, &info, NULL, &p->made);
}

DoeVulkanPipeline *doe_js_vk_pipeline_begin(DoeVulkan *vk, uint32_t kind, const uint32_t *w, uint32_t count, const uint8_t *names, uint32_t name_bytes) {
    const bool renders = kind == VK_PIPELINE_BIND_POINT_GRAPHICS;
    if (renders ? !is_render(w, count) : kind != VK_PIPELINE_BIND_POINT_COMPUTE || count != C_WORDS) return malformed(vk, "pipeline words"), NULL;
    const size_t word_bytes = (size_t)count * sizeof *w;
    DoeVulkanPipeline *p = malloc(sizeof *p + word_bytes + name_bytes);
    if (!p) return malformed(vk, "pipeline memory"), NULL;
    *p = (DoeVulkanPipeline){.vk = vk, .kind = (VkPipelineBindPoint)kind, .layout = HANDLE(VkPipelineLayout, w[renders ? R_LAYOUT : C_LAYOUT]),
        .shaders = {HANDLE(VkShaderModule, w[renders ? R_VERTEX : C_SHADER]), renders ? HANDLE(VkShaderModule, w[R_FRAGMENT]) : VK_NULL_HANDLE}};
    memcpy(p->words, w, word_bytes);
    uint8_t *copy = (uint8_t *)p->words + word_bytes;
    memcpy(copy, names, name_bytes);
    p->names[0] = next_name(copy, name_bytes, NULL);
    p->names[1] = p->names[0] ? next_name(copy, name_bytes, p->names[0]) : NULL;
    if (p->names[0] && (p->names[1] || !p->shaders[1])) return p;
    free(p);
    return malformed(vk, "pipeline names"), NULL;
}

void doe_js_vk_pipeline_make(DoeVulkanPipeline *p) {
    p->result = p->kind == VK_PIPELINE_BIND_POINT_GRAPHICS ? make_render(p) : make_compute(p);
}

int32_t doe_js_vk_pipeline_end(DoeVulkan *vk, DoeVulkanPipeline *p, uint32_t slot) {
    const VkPipeline made = p->made;
    const VkResult result = p->result;
    const bool renders = p->kind == VK_PIPELINE_BIND_POINT_GRAPHICS;
    free(p);
    if (is_free(vk, slot)) return publish(vk, slot, DOE_VK_PIPELINE, (uint64_t)(uintptr_t)made, result, renders ? "vkCreateGraphicsPipelines" : "vkCreateComputePipelines");
    vk->DestroyPipeline(vk->device, made, NULL);
    return malformed(vk, "pipeline slot");
}

int32_t doe_js_vk_pipeline(DoeVulkan *vk, uint32_t slot, uint32_t kind, const uint32_t *w, uint32_t count, const uint8_t *names, uint32_t name_bytes) {
    DoeVulkanPipeline *p = doe_js_vk_pipeline_begin(vk, kind, w, count, names, name_bytes);
    if (!p) return VK_ERROR_UNKNOWN;
    doe_js_vk_pipeline_make(p);
    return doe_js_vk_pipeline_end(vk, p, slot);
}
