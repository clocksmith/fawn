/* Graphics render pass, framebuffer, pipeline and draw adapters. Each function
 * translates one JavaScript-built description into one Vulkan call. JavaScript
 * selects formats, attachment operations, pipeline state, dynamic state and
 * draw order, and retires objects after their fence. Attachments stay in the
 * GENERAL layout; JavaScript records the surrounding memory barriers. */
#include <vulkan/vulkan.h>
#include <stdint.h>
#include <string.h>

#define DOE_VK_MAX_ATTACHMENTS 17
#define DOE_VK_MAX_COLORS 8
#define DOE_VK_MAX_VERTEX 16

/* attachments: per attachment format, samples, load, store, stencil load, stencil store.
 * refs: colors color indices, colors resolve indices, one depth index
 * (VK_ATTACHMENT_UNUSED where absent). */
VkResult doe_vk_graphics_pass(VkDevice device, const uint32_t *attachments, uint32_t count,
                              const uint32_t *refs, uint32_t colors, VkRenderPass *out) {
    VkAttachmentDescription described[DOE_VK_MAX_ATTACHMENTS];
    VkAttachmentReference color[DOE_VK_MAX_COLORS], resolve[DOE_VK_MAX_COLORS], depth;
    if (count > DOE_VK_MAX_ATTACHMENTS || colors > DOE_VK_MAX_COLORS) return VK_ERROR_FEATURE_NOT_PRESENT;
    int resolves = 0;
    for (uint32_t i = 0; i < count; i++) {
        const uint32_t *a = attachments + 6 * i;
        described[i] = (VkAttachmentDescription){
            .format = (VkFormat)a[0], .samples = (VkSampleCountFlagBits)a[1],
            .loadOp = (VkAttachmentLoadOp)a[2], .storeOp = (VkAttachmentStoreOp)a[3],
            .stencilLoadOp = (VkAttachmentLoadOp)a[4], .stencilStoreOp = (VkAttachmentStoreOp)a[5],
            .initialLayout = VK_IMAGE_LAYOUT_GENERAL, .finalLayout = VK_IMAGE_LAYOUT_GENERAL,
        };
    }
    for (uint32_t i = 0; i < colors; i++) {
        color[i] = (VkAttachmentReference){refs[i], VK_IMAGE_LAYOUT_GENERAL};
        resolve[i] = (VkAttachmentReference){refs[colors + i], VK_IMAGE_LAYOUT_GENERAL};
        if (refs[colors + i] != VK_ATTACHMENT_UNUSED) resolves = 1;
    }
    depth = (VkAttachmentReference){refs[2 * colors], VK_IMAGE_LAYOUT_GENERAL};
    const VkSubpassDescription subpass = {
        .pipelineBindPoint = VK_PIPELINE_BIND_POINT_GRAPHICS,
        .colorAttachmentCount = colors, .pColorAttachments = colors ? color : NULL,
        .pResolveAttachments = resolves ? resolve : NULL,
        .pDepthStencilAttachment = depth.attachment == VK_ATTACHMENT_UNUSED ? NULL : &depth,
    };
    const VkRenderPassCreateInfo info = {
        .sType = VK_STRUCTURE_TYPE_RENDER_PASS_CREATE_INFO,
        .attachmentCount = count, .pAttachments = described, .subpassCount = 1, .pSubpasses = &subpass,
    };
    return vkCreateRenderPass(device, &info, NULL, out);
}
void doe_vk_destroy_render_pass(VkDevice device, VkRenderPass pass) { vkDestroyRenderPass(device, pass, NULL); }

VkResult doe_vk_framebuffer_views(VkDevice device, VkRenderPass pass, const VkImageView *views, uint32_t count,
                                  uint32_t width, uint32_t height, VkFramebuffer *out) {
    const VkFramebufferCreateInfo info = {
        .sType = VK_STRUCTURE_TYPE_FRAMEBUFFER_CREATE_INFO, .renderPass = pass,
        .attachmentCount = count, .pAttachments = views, .width = width, .height = height, .layers = 1,
    };
    return vkCreateFramebuffer(device, &info, NULL, out);
}
void doe_vk_destroy_framebuffer(VkDevice device, VkFramebuffer framebuffer) {
    vkDestroyFramebuffer(device, framebuffer, NULL);
}

/* clears: four 32-bit words per attachment, interpreted as VkClearValue. */
void doe_vk_begin_pass(VkCommandBuffer command, VkRenderPass pass, VkFramebuffer framebuffer,
                       uint32_t width, uint32_t height, const uint32_t *clears, uint32_t count) {
    VkClearValue values[DOE_VK_MAX_ATTACHMENTS];
    if (count > DOE_VK_MAX_ATTACHMENTS) count = DOE_VK_MAX_ATTACHMENTS;
    memcpy(values, clears, sizeof(VkClearValue) * count);
    const VkRenderPassBeginInfo info = {
        .sType = VK_STRUCTURE_TYPE_RENDER_PASS_BEGIN_INFO, .renderPass = pass, .framebuffer = framebuffer,
        .renderArea = {{0, 0}, {width, height}}, .clearValueCount = count, .pClearValues = values,
    };
    vkCmdBeginRenderPass(command, &info, VK_SUBPASS_CONTENTS_INLINE);
}
void doe_vk_end_render(VkCommandBuffer command) { vkCmdEndRenderPass(command); }

static float doe_vk_float(uint32_t bits) {
    float value;
    memcpy(&value, &bits, sizeof value);
    return value;
}

/* state layout, all 32-bit words:
 *  0 topology, primitive restart, cull mode, front face,
 *  4 samples, sample mask, alpha to coverage,
 *  7 depth test, depth write, depth compare, stencil test,
 * 11 front fail, pass, depth fail, compare, back fail, pass, depth fail, compare,
 * 19 stencil read mask, stencil write mask, depth bias (i32), slope (f32), clamp (f32), depth clamp,
 * 25 color count, then per color write mask, blend enable, src color, dst color, color op,
 *    src alpha, dst alpha, alpha op,
 *    vertex binding count, then per binding slot, stride, input rate,
 *    attribute count, then per attribute location, binding, format, offset.
 * modules: vertex, optional fragment. names: NUL-terminated vertex then fragment entry. */
VkResult doe_vk_graphics_pipeline(VkDevice device, const VkShaderModule *modules, const char *names,
                                  VkPipelineLayout layout, VkRenderPass pass,
                                  const uint32_t *state, uint32_t length, VkPipeline *out) {
    VkPipelineColorBlendAttachmentState blends[DOE_VK_MAX_COLORS];
    VkVertexInputBindingDescription bindings[DOE_VK_MAX_VERTEX];
    VkVertexInputAttributeDescription attributes[DOE_VK_MAX_VERTEX * 2];
    uint32_t at = 26;
    if (length < at) return VK_ERROR_INITIALIZATION_FAILED;
    const uint32_t colors = state[25];
    if (colors > DOE_VK_MAX_COLORS || length < at + colors * 8 + 1) return VK_ERROR_INITIALIZATION_FAILED;
    for (uint32_t i = 0; i < colors; i++, at += 8) {
        const uint32_t *c = state + at;
        blends[i] = (VkPipelineColorBlendAttachmentState){
            .colorWriteMask = c[0], .blendEnable = c[1],
            .srcColorBlendFactor = (VkBlendFactor)c[2], .dstColorBlendFactor = (VkBlendFactor)c[3],
            .colorBlendOp = (VkBlendOp)c[4], .srcAlphaBlendFactor = (VkBlendFactor)c[5],
            .dstAlphaBlendFactor = (VkBlendFactor)c[6], .alphaBlendOp = (VkBlendOp)c[7],
        };
    }
    const uint32_t bindingCount = state[at++];
    if (bindingCount > DOE_VK_MAX_VERTEX || length < at + bindingCount * 3 + 1) return VK_ERROR_INITIALIZATION_FAILED;
    for (uint32_t i = 0; i < bindingCount; i++, at += 3) {
        bindings[i] = (VkVertexInputBindingDescription){state[at], state[at + 1], (VkVertexInputRate)state[at + 2]};
    }
    const uint32_t attributeCount = state[at++];
    if (attributeCount > DOE_VK_MAX_VERTEX * 2 || length != at + attributeCount * 4)
        return VK_ERROR_INITIALIZATION_FAILED;
    for (uint32_t i = 0; i < attributeCount; i++, at += 4) {
        attributes[i] = (VkVertexInputAttributeDescription){state[at], state[at + 1], (VkFormat)state[at + 2],
                                                            state[at + 3]};
    }
    const int fragment = modules[1] != VK_NULL_HANDLE;
    const VkPipelineShaderStageCreateInfo stages[2] = {
        {.sType = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO, .stage = VK_SHADER_STAGE_VERTEX_BIT,
         .module = modules[0], .pName = names},
        {.sType = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO, .stage = VK_SHADER_STAGE_FRAGMENT_BIT,
         .module = modules[1], .pName = names + strlen(names) + 1},
    };
    const VkPipelineVertexInputStateCreateInfo vertex = {
        .sType = VK_STRUCTURE_TYPE_PIPELINE_VERTEX_INPUT_STATE_CREATE_INFO,
        .vertexBindingDescriptionCount = bindingCount, .pVertexBindingDescriptions = bindings,
        .vertexAttributeDescriptionCount = attributeCount, .pVertexAttributeDescriptions = attributes,
    };
    const VkPipelineInputAssemblyStateCreateInfo assembly = {
        .sType = VK_STRUCTURE_TYPE_PIPELINE_INPUT_ASSEMBLY_STATE_CREATE_INFO,
        .topology = (VkPrimitiveTopology)state[0], .primitiveRestartEnable = state[1],
    };
    const VkPipelineViewportStateCreateInfo viewport = {
        .sType = VK_STRUCTURE_TYPE_PIPELINE_VIEWPORT_STATE_CREATE_INFO, .viewportCount = 1, .scissorCount = 1,
    };
    const VkPipelineRasterizationStateCreateInfo raster = {
        .sType = VK_STRUCTURE_TYPE_PIPELINE_RASTERIZATION_STATE_CREATE_INFO,
        .depthClampEnable = state[24], .polygonMode = VK_POLYGON_MODE_FILL,
        .cullMode = state[2], .frontFace = (VkFrontFace)state[3],
        .depthBiasEnable = state[21] || state[22] || state[23],
        .depthBiasConstantFactor = (float)(int32_t)state[21],
        .depthBiasSlopeFactor = doe_vk_float(state[22]), .depthBiasClamp = doe_vk_float(state[23]),
        .lineWidth = 1.0f,
    };
    const VkSampleMask mask = state[5];
    const VkPipelineMultisampleStateCreateInfo multisample = {
        .sType = VK_STRUCTURE_TYPE_PIPELINE_MULTISAMPLE_STATE_CREATE_INFO,
        .rasterizationSamples = (VkSampleCountFlagBits)state[4], .pSampleMask = &mask,
        .alphaToCoverageEnable = state[6],
    };
    const VkPipelineDepthStencilStateCreateInfo depth = {
        .sType = VK_STRUCTURE_TYPE_PIPELINE_DEPTH_STENCIL_STATE_CREATE_INFO,
        .depthTestEnable = state[7], .depthWriteEnable = state[8], .depthCompareOp = (VkCompareOp)state[9],
        .stencilTestEnable = state[10],
        .front = {(VkStencilOp)state[11], (VkStencilOp)state[12], (VkStencilOp)state[13],
                  (VkCompareOp)state[14], state[19], state[20], 0},
        .back = {(VkStencilOp)state[15], (VkStencilOp)state[16], (VkStencilOp)state[17],
                 (VkCompareOp)state[18], state[19], state[20], 0},
        .maxDepthBounds = 1.0f,
    };
    const VkPipelineColorBlendStateCreateInfo blend = {
        .sType = VK_STRUCTURE_TYPE_PIPELINE_COLOR_BLEND_STATE_CREATE_INFO,
        .attachmentCount = colors, .pAttachments = blends,
    };
    const VkDynamicState dynamics[] = {VK_DYNAMIC_STATE_VIEWPORT, VK_DYNAMIC_STATE_SCISSOR,
                                       VK_DYNAMIC_STATE_BLEND_CONSTANTS, VK_DYNAMIC_STATE_STENCIL_REFERENCE};
    const VkPipelineDynamicStateCreateInfo dynamic = {
        .sType = VK_STRUCTURE_TYPE_PIPELINE_DYNAMIC_STATE_CREATE_INFO,
        .dynamicStateCount = 4, .pDynamicStates = dynamics,
    };
    const VkGraphicsPipelineCreateInfo info = {
        .sType = VK_STRUCTURE_TYPE_GRAPHICS_PIPELINE_CREATE_INFO,
        .stageCount = fragment ? 2 : 1, .pStages = stages, .pVertexInputState = &vertex,
        .pInputAssemblyState = &assembly, .pViewportState = &viewport, .pRasterizationState = &raster,
        .pMultisampleState = &multisample, .pDepthStencilState = &depth, .pColorBlendState = &blend,
        .pDynamicState = &dynamic, .layout = layout, .renderPass = pass, .subpass = 0,
    };
    return vkCreateGraphicsPipelines(device, VK_NULL_HANDLE, 1, &info, NULL, out);
}

void doe_vk_vertex_buffer(VkCommandBuffer command, uint32_t slot, VkBuffer buffer, VkDeviceSize offset) {
    vkCmdBindVertexBuffers(command, slot, 1, &buffer, &offset);
}
void doe_vk_index_buffer(VkCommandBuffer command, VkBuffer buffer, VkDeviceSize offset, uint32_t type) {
    vkCmdBindIndexBuffer(command, buffer, offset, (VkIndexType)type);
}
void doe_vk_draw(VkCommandBuffer command, uint32_t vertices, uint32_t instances, uint32_t first, uint32_t base) {
    vkCmdDraw(command, vertices, instances, first, base);
}
void doe_vk_draw_indexed(VkCommandBuffer command, uint32_t indices, uint32_t instances, uint32_t first,
                         int32_t vertex, uint32_t base) {
    vkCmdDrawIndexed(command, indices, instances, first, vertex, base);
}
void doe_vk_draw_indirect(VkCommandBuffer command, VkBuffer buffer, VkDeviceSize offset, uint32_t indexed) {
    if (indexed) vkCmdDrawIndexedIndirect(command, buffer, offset, 1, 0);
    else vkCmdDrawIndirect(command, buffer, offset, 1, 0);
}
/* viewport: x, y, width, height, min depth, max depth in Vulkan framebuffer convention. */
void doe_vk_viewport(VkCommandBuffer command, const float *v) {
    const VkViewport viewport = {v[0], v[1], v[2], v[3], v[4], v[5]};
    vkCmdSetViewport(command, 0, 1, &viewport);
}
void doe_vk_scissor(VkCommandBuffer command, const uint32_t *r) {
    const VkRect2D rect = {{(int32_t)r[0], (int32_t)r[1]}, {r[2], r[3]}};
    vkCmdSetScissor(command, 0, 1, &rect);
}
void doe_vk_blend_constants(VkCommandBuffer command, const float *c) { vkCmdSetBlendConstants(command, c); }
void doe_vk_stencil_reference(VkCommandBuffer command, uint32_t reference) {
    vkCmdSetStencilReference(command, VK_STENCIL_FACE_FRONT_AND_BACK, reference);
}
