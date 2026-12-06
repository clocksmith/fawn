/* Each function adapts one Vulkan call. Layout, initialization and lifetime are JS-owned. */
#include <vulkan/vulkan.h>
#include <stdint.h>

VkResult doe_vk_render_image(VkDevice d, uint32_t w, uint32_t h, uint32_t usage, VkImage* out) {
    const VkImageCreateInfo i = { .sType = VK_STRUCTURE_TYPE_IMAGE_CREATE_INFO,
        .imageType = VK_IMAGE_TYPE_2D, .format = VK_FORMAT_R8G8B8A8_UNORM, .extent = {w,h,1},
        .mipLevels = 1, .arrayLayers = 1, .samples = VK_SAMPLE_COUNT_1_BIT,
        .tiling = VK_IMAGE_TILING_OPTIMAL, .usage = usage, .sharingMode = VK_SHARING_MODE_EXCLUSIVE,
        .initialLayout = VK_IMAGE_LAYOUT_UNDEFINED };
    return vkCreateImage(d,&i,NULL,out);
}
VkResult doe_vk_image(VkDevice d, uint32_t w, uint32_t h, VkImage* out) {
    return doe_vk_render_image(d, w, h, VK_IMAGE_USAGE_TRANSFER_SRC_BIT |
        VK_IMAGE_USAGE_TRANSFER_DST_BIT | VK_IMAGE_USAGE_SAMPLED_BIT, out);
}
void doe_vk_destroy_image(VkDevice d, VkImage i) { vkDestroyImage(d,i,NULL); }
void doe_vk_image_requirements(VkDevice d,VkImage i,uint64_t* size,uint32_t* bits) {
    VkMemoryRequirements r; vkGetImageMemoryRequirements(d,i,&r); *size=r.size; *bits=r.memoryTypeBits;
}
VkResult doe_vk_bind_image(VkDevice d,VkImage i,VkDeviceMemory m) { return vkBindImageMemory(d,i,m,0); }
VkResult doe_vk_image_view(VkDevice d,VkImage image,VkImageView* out) {
    const VkImageViewCreateInfo i = { .sType = VK_STRUCTURE_TYPE_IMAGE_VIEW_CREATE_INFO, .image = image,
        .viewType = VK_IMAGE_VIEW_TYPE_2D,.format=VK_FORMAT_R8G8B8A8_UNORM,
        .subresourceRange={VK_IMAGE_ASPECT_COLOR_BIT,0,1,0,1} };
    return vkCreateImageView(d,&i,NULL,out);
}
void doe_vk_destroy_view(VkDevice d,VkImageView v) { vkDestroyImageView(d,v,NULL); }
VkResult doe_vk_sampler(VkDevice d,VkSampler* out) {
    const VkSamplerCreateInfo i = { .sType=VK_STRUCTURE_TYPE_SAMPLER_CREATE_INFO,
        .addressModeU=VK_SAMPLER_ADDRESS_MODE_CLAMP_TO_EDGE,.addressModeV=VK_SAMPLER_ADDRESS_MODE_CLAMP_TO_EDGE,
        .addressModeW=VK_SAMPLER_ADDRESS_MODE_CLAMP_TO_EDGE,.minLod=0,.maxLod=32 };
    return vkCreateSampler(d,&i,NULL,out);
}
void doe_vk_destroy_sampler(VkDevice d,VkSampler s) { vkDestroySampler(d,s,NULL); }
void doe_vk_image_barrier(VkCommandBuffer cmd,VkImage i,uint32_t from,uint32_t to,
        uint32_t srcStage,uint32_t dstStage,uint32_t srcAccess,uint32_t dstAccess) {
    const VkImageMemoryBarrier b = { .sType=VK_STRUCTURE_TYPE_IMAGE_MEMORY_BARRIER,
        .srcAccessMask=srcAccess,.dstAccessMask=dstAccess,.oldLayout=(VkImageLayout)from,.newLayout=(VkImageLayout)to,
        .srcQueueFamilyIndex=VK_QUEUE_FAMILY_IGNORED,.dstQueueFamilyIndex=VK_QUEUE_FAMILY_IGNORED,
        .image=i,.subresourceRange={VK_IMAGE_ASPECT_COLOR_BIT,0,1,0,1} };
    vkCmdPipelineBarrier(cmd,srcStage,dstStage,0,0,NULL,0,NULL,1,&b);
}
void doe_vk_clear_color(VkCommandBuffer cmd,VkImage i) {
    const VkClearColorValue color = {{0,0,0,0}}; const VkImageSubresourceRange range={VK_IMAGE_ASPECT_COLOR_BIT,0,1,0,1};
    vkCmdClearColorImage(cmd,i,VK_IMAGE_LAYOUT_GENERAL,&color,1,&range);
}
static VkBufferImageCopy doe_vk_region(uint64_t offset,uint32_t stride,uint32_t x,uint32_t y,uint32_t w,uint32_t h) {
    const VkBufferImageCopy region={ .bufferOffset=offset,.bufferRowLength=stride,
        .imageSubresource={VK_IMAGE_ASPECT_COLOR_BIT,0,0,1},.imageOffset={(int32_t)x,(int32_t)y,0},.imageExtent={w,h,1} };
    return region;
}
void doe_vk_buffer_to_image(VkCommandBuffer cmd,VkBuffer b,VkImage i,uint64_t offset,uint32_t stride,
        uint32_t x,uint32_t y,uint32_t w,uint32_t h) {
    VkBufferImageCopy region=doe_vk_region(offset,stride,x,y,w,h);
    vkCmdCopyBufferToImage(cmd,b,i,VK_IMAGE_LAYOUT_GENERAL,1,&region);
}
void doe_vk_image_to_buffer(VkCommandBuffer cmd,VkBuffer b,VkImage i,uint64_t offset,uint32_t stride,
        uint32_t x,uint32_t y,uint32_t w,uint32_t h) {
    VkBufferImageCopy region=doe_vk_region(offset,stride,x,y,w,h);
    vkCmdCopyImageToBuffer(cmd,i,VK_IMAGE_LAYOUT_GENERAL,b,1,&region);
}
