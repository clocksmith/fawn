/* Image, view, sampler and subresource-copy adapters. Each function forwards one
 * Vulkan call. JavaScript chooses formats, extents, usage, layouts and barriers,
 * and owns initialization and lifetime. All images use optimal tiling. */
#include <vulkan/vulkan.h>
#include <stdint.h>

/* desc: image type, format, width, height, depth or array layers, mip levels,
 * samples, usage, create flags. */
VkResult doe_vk_texture_image(VkDevice device, const uint32_t *desc, VkImage *out) {
    const int volume = desc[0] == VK_IMAGE_TYPE_3D;
    const VkImageCreateInfo info = {
        .sType = VK_STRUCTURE_TYPE_IMAGE_CREATE_INFO, .flags = desc[8],
        .imageType = (VkImageType)desc[0], .format = (VkFormat)desc[1],
        .extent = {desc[2], desc[3], volume ? desc[4] : 1}, .mipLevels = desc[5],
        .arrayLayers = volume ? 1 : desc[4], .samples = (VkSampleCountFlagBits)desc[6],
        .tiling = VK_IMAGE_TILING_OPTIMAL, .usage = desc[7],
        .sharingMode = VK_SHARING_MODE_EXCLUSIVE, .initialLayout = VK_IMAGE_LAYOUT_UNDEFINED,
    };
    return vkCreateImage(device, &info, NULL, out);
}
void doe_vk_destroy_image(VkDevice device, VkImage image) { vkDestroyImage(device, image, NULL); }
void doe_vk_image_requirements(VkDevice device, VkImage image, uint64_t *size, uint32_t *bits) {
    VkMemoryRequirements r;
    vkGetImageMemoryRequirements(device, image, &r);
    *size = r.size;
    *bits = r.memoryTypeBits;
}
VkResult doe_vk_bind_image(VkDevice device, VkImage image, VkDeviceMemory memory) {
    return vkBindImageMemory(device, image, memory, 0);
}

/* desc: view type, format, aspect, base mip, mip count, base layer, layer count. */
VkResult doe_vk_texture_view(VkDevice device, VkImage image, const uint32_t *desc, VkImageView *out) {
    const VkImageViewCreateInfo info = {
        .sType = VK_STRUCTURE_TYPE_IMAGE_VIEW_CREATE_INFO, .image = image,
        .viewType = (VkImageViewType)desc[0], .format = (VkFormat)desc[1],
        .subresourceRange = {desc[2], desc[3], desc[4], desc[5], desc[6]},
    };
    return vkCreateImageView(device, &info, NULL, out);
}
void doe_vk_destroy_view(VkDevice device, VkImageView view) { vkDestroyImageView(device, view, NULL); }

/* desc: mag, min, mipmap mode, address U, V, W, compare enable, compare op,
 * anisotropy enable. lod: min clamp, max clamp, max anisotropy. */
VkResult doe_vk_texture_sampler(VkDevice device, const uint32_t *desc, const float *lod, VkSampler *out) {
    const VkSamplerCreateInfo info = {
        .sType = VK_STRUCTURE_TYPE_SAMPLER_CREATE_INFO,
        .magFilter = (VkFilter)desc[0], .minFilter = (VkFilter)desc[1],
        .mipmapMode = (VkSamplerMipmapMode)desc[2],
        .addressModeU = (VkSamplerAddressMode)desc[3], .addressModeV = (VkSamplerAddressMode)desc[4],
        .addressModeW = (VkSamplerAddressMode)desc[5],
        .compareEnable = desc[6], .compareOp = (VkCompareOp)desc[7],
        .anisotropyEnable = desc[8], .maxAnisotropy = lod[2],
        .minLod = lod[0], .maxLod = lod[1],
    };
    return vkCreateSampler(device, &info, NULL, out);
}
void doe_vk_destroy_sampler(VkDevice device, VkSampler sampler) { vkDestroySampler(device, sampler, NULL); }

/* desc: old layout, new layout, source stages, destination stages, source access,
 * destination access, aspect, base mip, mip count, base layer, layer count. */
void doe_vk_subresource_barrier(VkCommandBuffer command, VkImage image, const uint32_t *desc) {
    const VkImageMemoryBarrier barrier = {
        .sType = VK_STRUCTURE_TYPE_IMAGE_MEMORY_BARRIER,
        .srcAccessMask = desc[4], .dstAccessMask = desc[5],
        .oldLayout = (VkImageLayout)desc[0], .newLayout = (VkImageLayout)desc[1],
        .srcQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED, .dstQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED,
        .image = image, .subresourceRange = {desc[6], desc[7], desc[8], desc[9], desc[10]},
    };
    vkCmdPipelineBarrier(command, desc[2], desc[3], 0, 0, NULL, 0, NULL, 1, &barrier);
}

/* range: aspect, base mip, mip count, base layer, layer count. Clears to zero in GENERAL layout. */
void doe_vk_clear_image(VkCommandBuffer command, VkImage image, const uint32_t *range) {
    const VkImageSubresourceRange r = {range[0], range[1], range[2], range[3], range[4]};
    if (range[0] & VK_IMAGE_ASPECT_COLOR_BIT) {
        const VkClearColorValue zero = {{0}};
        vkCmdClearColorImage(command, image, VK_IMAGE_LAYOUT_GENERAL, &zero, 1, &r);
    } else {
        const VkClearDepthStencilValue zero = {0, 0};
        vkCmdClearDepthStencilImage(command, image, VK_IMAGE_LAYOUT_GENERAL, &zero, 1, &r);
    }
}

/* desc: offset low, offset high, row length in texels, image height in rows, aspect,
 * mip, base layer, layer count, x, y, z, width, height, depth. GENERAL layout. */
void doe_vk_copy_buffer_image(VkCommandBuffer command, VkBuffer buffer, VkImage image,
                              uint32_t upload, const uint32_t *desc) {
    const VkBufferImageCopy region = {
        .bufferOffset = (VkDeviceSize)desc[0] | (VkDeviceSize)desc[1] << 32,
        .bufferRowLength = desc[2], .bufferImageHeight = desc[3],
        .imageSubresource = {desc[4], desc[5], desc[6], desc[7]},
        .imageOffset = {(int32_t)desc[8], (int32_t)desc[9], (int32_t)desc[10]},
        .imageExtent = {desc[11], desc[12], desc[13]},
    };
    if (upload) vkCmdCopyBufferToImage(command, buffer, image, VK_IMAGE_LAYOUT_GENERAL, 1, &region);
    else vkCmdCopyImageToBuffer(command, image, VK_IMAGE_LAYOUT_GENERAL, buffer, 1, &region);
}

uint32_t doe_vk_format_features(VkPhysicalDevice gpu, uint32_t format) {
    VkFormatProperties p;
    vkGetPhysicalDeviceFormatProperties(gpu, (VkFormat)format, &p);
    return p.optimalTilingFeatures;
}

/* Whether the adapter can create an image of desc (as for doe_vk_texture_image). */
VkResult doe_vk_image_supported(VkPhysicalDevice gpu, const uint32_t *desc) {
    VkImageFormatProperties p;
    const int volume = desc[0] == VK_IMAGE_TYPE_3D;
    const VkResult result = vkGetPhysicalDeviceImageFormatProperties(gpu, (VkFormat)desc[1], (VkImageType)desc[0],
        VK_IMAGE_TILING_OPTIMAL, desc[7], desc[8], &p);
    if (result != VK_SUCCESS) return result;
    if (desc[2] > p.maxExtent.width || desc[3] > p.maxExtent.height || (volume ? desc[4] : 1) > p.maxExtent.depth ||
        desc[5] > p.maxMipLevels || (volume ? 1 : desc[4]) > p.maxArrayLayers || !(p.sampleCounts & desc[6]))
        return VK_ERROR_FORMAT_NOT_SUPPORTED;
    return VK_SUCCESS;
}
