/* Fixed-shape Vulkan 1.1 ABI adapters. JavaScript selects the attachment operations,
 * image usage and layouts, issues commands, and retires objects after their fence. */
#include <vulkan/vulkan.h>

VkResult doe_vk_render_pass(VkDevice device, uint32_t load, uint32_t store,
                            uint32_t layout, VkRenderPass *render_pass) {
    const VkAttachmentDescription color = {
        .format = VK_FORMAT_R8G8B8A8_UNORM, .samples = VK_SAMPLE_COUNT_1_BIT,
        .loadOp = (VkAttachmentLoadOp)load, .storeOp = (VkAttachmentStoreOp)store,
        .stencilLoadOp = VK_ATTACHMENT_LOAD_OP_DONT_CARE,
        .stencilStoreOp = VK_ATTACHMENT_STORE_OP_DONT_CARE,
        .initialLayout = (VkImageLayout)layout, .finalLayout = (VkImageLayout)layout,
    };
    const VkAttachmentReference ref = {.attachment = 0, .layout = (VkImageLayout)layout};
    const VkSubpassDescription subpass = {
        .pipelineBindPoint = VK_PIPELINE_BIND_POINT_GRAPHICS,
        .colorAttachmentCount = 1, .pColorAttachments = &ref,
    };
    const VkRenderPassCreateInfo info = {
        .sType = VK_STRUCTURE_TYPE_RENDER_PASS_CREATE_INFO,
        .attachmentCount = 1, .pAttachments = &color,
        .subpassCount = 1, .pSubpasses = &subpass,
    };
    return vkCreateRenderPass(device, &info, NULL, render_pass);
}

void doe_vk_destroy_render_pass(VkDevice device, VkRenderPass pass) {
    vkDestroyRenderPass(device, pass, NULL);
}

VkResult doe_vk_framebuffer(VkDevice device, VkRenderPass pass, VkImageView view,
                            uint32_t width, uint32_t height, VkFramebuffer *framebuffer) {
    const VkFramebufferCreateInfo info = {
        .sType = VK_STRUCTURE_TYPE_FRAMEBUFFER_CREATE_INFO,
        .renderPass = pass, .attachmentCount = 1, .pAttachments = &view,
        .width = width, .height = height, .layers = 1,
    };
    return vkCreateFramebuffer(device, &info, NULL, framebuffer);
}

void doe_vk_destroy_framebuffer(VkDevice device, VkFramebuffer framebuffer) {
    vkDestroyFramebuffer(device, framebuffer, NULL);
}

void doe_vk_begin_render(VkCommandBuffer command, VkRenderPass pass, VkFramebuffer framebuffer,
                         uint32_t width, uint32_t height, const float color[4]) {
    const VkClearValue clear = {.color = {.float32 = {color[0], color[1], color[2], color[3]}}};
    const VkRenderPassBeginInfo info = {
        .sType = VK_STRUCTURE_TYPE_RENDER_PASS_BEGIN_INFO,
        .renderPass = pass, .framebuffer = framebuffer,
        .renderArea = {{0, 0}, {width, height}}, .clearValueCount = 1, .pClearValues = &clear,
    };
    vkCmdBeginRenderPass(command, &info, VK_SUBPASS_CONTENTS_INLINE);
}

void doe_vk_end_render(VkCommandBuffer command) { vkCmdEndRenderPass(command); }
