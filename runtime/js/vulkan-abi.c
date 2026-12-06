/* Vulkan 1.1 struct/ABI translation for Bun, Deno and the Node-API bridge on 64-bit hosts. Each operation
 * forwards one Vulkan call. JS selects the device, queues and memory types,
 * records transfers, sequences submission and owns allocations. */
#include "vulkan-abi.h"
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

_Static_assert(sizeof(void *) == 8 && sizeof(VkBuffer) == 8, "64-bit Vulkan ABI required");

VkResult doe_vk_instance(VkInstance *out) {
    const VkApplicationInfo app = { .sType = VK_STRUCTURE_TYPE_APPLICATION_INFO, .apiVersion = VK_API_VERSION_1_1 };
    const VkInstanceCreateInfo info = { .sType = VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO, .pApplicationInfo = &app };
    return vkCreateInstance(&info, NULL, out);
}

void doe_vk_destroy_instance(VkInstance instance) { vkDestroyInstance(instance, NULL); }

VkResult doe_vk_physical_devices(VkInstance instance, uint32_t *count, VkPhysicalDevice *out) {
    return vkEnumeratePhysicalDevices(instance, count, out);
}

void doe_vk_properties(VkPhysicalDevice gpu, uint32_t *values, char *name) {
    VkPhysicalDeviceProperties p;
    vkGetPhysicalDeviceProperties(gpu, &p);
    values[0] = p.deviceType;
    values[1] = p.vendorID;
    values[2] = p.deviceID;
    values[3] = p.apiVersion;
    values[4] = p.driverVersion;
    for (uint32_t i = 0; i < 3; i++) {
        values[5 + i] = p.limits.maxComputeWorkGroupSize[i];
        values[8 + i] = p.limits.maxComputeWorkGroupCount[i];
    }
    values[11] = p.limits.maxComputeWorkGroupInvocations;
    values[12] = p.limits.maxPerStageDescriptorStorageBuffers;
    values[13] = p.limits.maxStorageBufferRange;
    values[14] = p.limits.maxBoundDescriptorSets;
    values[15] = (uint32_t)p.limits.minUniformBufferOffsetAlignment;
    values[16] = (uint32_t)p.limits.minStorageBufferOffsetAlignment;
    values[17] = p.limits.maxUniformBufferRange;
    values[18] = p.limits.maxImageDimension2D;
    values[19] = p.limits.maxImageArrayLayers;
    values[20] = p.limits.framebufferColorSampleCounts & p.limits.framebufferDepthSampleCounts;
    values[21] = p.limits.maxColorAttachments;
    values[22] = p.limits.maxVertexInputBindings;
    values[23] = p.limits.maxVertexInputAttributes;
    memcpy(name, p.deviceName, VK_MAX_PHYSICAL_DEVICE_NAME_SIZE);
}

void doe_vk_queue_families(VkPhysicalDevice gpu, uint32_t *count, VkQueueFamilyProperties *out) {
    vkGetPhysicalDeviceQueueFamilyProperties(gpu, count, out);
}
uint32_t doe_vk_queue_family_stride(void) { return sizeof(VkQueueFamilyProperties); }
uint32_t doe_vk_queue_family_flags(const VkQueueFamilyProperties *families, uint32_t index) {
    return families[index].queueCount ? families[index].queueFlags : 0;
}

uint32_t doe_vk_memory_types(VkPhysicalDevice gpu, uint32_t *flags) {
    VkPhysicalDeviceMemoryProperties p;
    vkGetPhysicalDeviceMemoryProperties(gpu, &p);
    for (uint32_t i = 0; i < p.memoryTypeCount; ++i) flags[i] = p.memoryTypes[i].propertyFlags;
    return p.memoryTypeCount;
}

/* Optional features the JavaScript driver may rely on when the adapter reports them. */
static VkPhysicalDeviceFeatures doe_vk_supported(VkPhysicalDevice gpu) {
    VkPhysicalDeviceFeatures have, want = {0};
    vkGetPhysicalDeviceFeatures(gpu, &have);
    want.robustBufferAccess = have.robustBufferAccess;
    want.independentBlend = have.independentBlend;
    want.imageCubeArray = have.imageCubeArray;
    want.sampleRateShading = have.sampleRateShading;
    want.depthClamp = have.depthClamp;
    want.depthBiasClamp = have.depthBiasClamp;
    want.fullDrawIndexUint32 = have.fullDrawIndexUint32;
    want.drawIndirectFirstInstance = have.drawIndirectFirstInstance;
    want.samplerAnisotropy = have.samplerAnisotropy;
    want.fragmentStoresAndAtomics = have.fragmentStoresAndAtomics;
    want.vertexPipelineStoresAndAtomics = have.vertexPipelineStoresAndAtomics;
    want.shaderStorageImageExtendedFormats = have.shaderStorageImageExtendedFormats;
    return want;
}
static VkBool32 doe_vk_robust_indexing(VkPhysicalDevice gpu) {
    VkPhysicalDeviceRobustness2FeaturesEXT robust = { .sType = VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_ROBUSTNESS_2_FEATURES_EXT };
    VkPhysicalDeviceFeatures2 features = { .sType = VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_FEATURES_2, .pNext = &robust };
    vkGetPhysicalDeviceFeatures2(gpu, &features);
    if (!robust.robustBufferAccess2) return VK_FALSE;
    uint32_t count = 0;
    if (vkEnumerateDeviceExtensionProperties(gpu, NULL, &count, NULL) != VK_SUCCESS || !count) return VK_FALSE;
    VkExtensionProperties *extensions = calloc(count, sizeof(*extensions));
    if (!extensions) return VK_FALSE;
    VkBool32 available = VK_FALSE;
    if (vkEnumerateDeviceExtensionProperties(gpu, NULL, &count, extensions) == VK_SUCCESS) {
        for (uint32_t i = 0; i < count; ++i) {
            if (strcmp(extensions[i].extensionName, VK_EXT_ROBUSTNESS_2_EXTENSION_NAME) == 0) {
                available = VK_TRUE;
                break;
            }
        }
    }
    free(extensions);
    return available;
}

/* Bit i reports the i-th optional feature enabled by doe_vk_supported, in declaration order. */
uint32_t doe_vk_features(VkPhysicalDevice gpu) {
    const VkPhysicalDeviceFeatures f = doe_vk_supported(gpu);
    const VkBool32 bits[] = {f.robustBufferAccess, f.independentBlend, f.imageCubeArray, f.sampleRateShading,
        f.depthClamp, f.depthBiasClamp, f.fullDrawIndexUint32, f.drawIndirectFirstInstance, f.samplerAnisotropy,
        f.fragmentStoresAndAtomics, f.vertexPipelineStoresAndAtomics, f.shaderStorageImageExtendedFormats,
        doe_vk_robust_indexing(gpu)};
    uint32_t mask = 0;
    for (uint32_t i = 0; i < sizeof bits / sizeof bits[0]; i++) mask |= bits[i] ? 1u << i : 0;
    return mask;
}

static VkResult create_device(VkPhysicalDevice gpu, uint32_t family, VkBool32 robust_index, VkDevice *out) {
    const float priority = 1.0f;
    const VkPhysicalDeviceFeatures features = doe_vk_supported(gpu);
    const VkDeviceQueueCreateInfo queue = { .sType = VK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO,
        .queueFamilyIndex = family, .queueCount = 1, .pQueuePriorities = &priority };
    const char *extension = VK_EXT_ROBUSTNESS_2_EXTENSION_NAME;
    const VkPhysicalDeviceRobustness2FeaturesEXT robust = { .sType = VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_ROBUSTNESS_2_FEATURES_EXT,
        .robustBufferAccess2 = VK_TRUE };
    const VkDeviceCreateInfo info = { .sType = VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO,
        .pNext = robust_index ? &robust : NULL, .enabledExtensionCount = robust_index ? 1 : 0,
        .ppEnabledExtensionNames = robust_index ? &extension : NULL,
        .queueCreateInfoCount = 1, .pQueueCreateInfos = &queue, .pEnabledFeatures = &features };
    return vkCreateDevice(gpu, &info, NULL, out);
}
VkResult doe_vk_device(VkPhysicalDevice gpu, uint32_t family, VkDevice *out) {
    return create_device(gpu, family, VK_FALSE, out);
}
VkResult doe_vk_device_robust(VkPhysicalDevice gpu, uint32_t family, VkDevice *out) {
    return create_device(gpu, family, VK_TRUE, out);
}
void doe_vk_destroy_device(VkDevice device) { vkDestroyDevice(device, NULL); }
void doe_vk_queue(VkDevice device, uint32_t family, VkQueue *out) { vkGetDeviceQueue(device, family, 0, out); }

VkResult doe_vk_buffer(VkDevice device, VkDeviceSize size, uint32_t usage, VkBuffer *out) {
    const VkBufferCreateInfo info = { .sType = VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO,
        .size = size, .usage = usage, .sharingMode = VK_SHARING_MODE_EXCLUSIVE };
    return vkCreateBuffer(device, &info, NULL, out);
}
void doe_vk_destroy_buffer(VkDevice device, VkBuffer buffer) { vkDestroyBuffer(device, buffer, NULL); }

void doe_vk_requirements(VkDevice device, VkBuffer buffer, VkDeviceSize *size, uint32_t *bits) {
    VkMemoryRequirements req;
    vkGetBufferMemoryRequirements(device, buffer, &req);
    *size = req.size;
    *bits = req.memoryTypeBits;
}

VkResult doe_vk_allocate(VkDevice device, VkDeviceSize size, uint32_t type, VkDeviceMemory *out) {
    const VkMemoryAllocateInfo info = { .sType = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO,
        .allocationSize = size, .memoryTypeIndex = type };
    return vkAllocateMemory(device, &info, NULL, out);
}
void doe_vk_free(VkDevice device, VkDeviceMemory memory) { vkFreeMemory(device, memory, NULL); }
VkResult doe_vk_bind(VkDevice device, VkBuffer buffer, VkDeviceMemory memory) {
    return vkBindBufferMemory(device, buffer, memory, 0);
}
VkResult doe_vk_map(VkDevice device, VkDeviceMemory memory, VkDeviceSize size, void **out) {
    return vkMapMemory(device, memory, 0, size, 0, out);
}
void doe_vk_unmap(VkDevice device, VkDeviceMemory memory) { vkUnmapMemory(device, memory); }

VkResult doe_vk_pool(VkDevice device, uint32_t family, VkCommandPool *out) {
    const VkCommandPoolCreateInfo info = { .sType = VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO,
        .flags = VK_COMMAND_POOL_CREATE_TRANSIENT_BIT, .queueFamilyIndex = family };
    return vkCreateCommandPool(device, &info, NULL, out);
}
void doe_vk_destroy_pool(VkDevice device, VkCommandPool pool) { vkDestroyCommandPool(device, pool, NULL); }
VkResult doe_vk_command(VkDevice device, VkCommandPool pool, VkCommandBuffer *out) {
    const VkCommandBufferAllocateInfo info = { .sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO,
        .commandPool = pool, .level = VK_COMMAND_BUFFER_LEVEL_PRIMARY, .commandBufferCount = 1 };
    return vkAllocateCommandBuffers(device, &info, out);
}
void doe_vk_free_command(VkDevice device, VkCommandPool pool, VkCommandBuffer command) {
    vkFreeCommandBuffers(device, pool, 1, &command);
}
VkResult doe_vk_begin(VkCommandBuffer command) {
    const VkCommandBufferBeginInfo info = { .sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO,
        .flags = VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT };
    return vkBeginCommandBuffer(command, &info);
}

void doe_vk_copy(VkCommandBuffer command, VkBuffer src, VkBuffer dst,
                 VkDeviceSize src_offset, VkDeviceSize dst_offset, VkDeviceSize size) {
    const VkBufferCopy region = { .srcOffset = src_offset, .dstOffset = dst_offset, .size = size };
    vkCmdCopyBuffer(command, src, dst, 1, &region);
}
void doe_vk_barrier(VkCommandBuffer command, uint32_t src_stage, uint32_t dst_stage,
                    uint32_t src_access, uint32_t dst_access) {
    const VkMemoryBarrier barrier = { .sType = VK_STRUCTURE_TYPE_MEMORY_BARRIER,
        .srcAccessMask = src_access, .dstAccessMask = dst_access };
    vkCmdPipelineBarrier(command, src_stage, dst_stage, 0, 1, &barrier, 0, NULL, 0, NULL);
}
VkResult doe_vk_end(VkCommandBuffer command) { return vkEndCommandBuffer(command); }
VkResult doe_vk_fence(VkDevice device, VkFence *out) {
    const VkFenceCreateInfo info = { .sType = VK_STRUCTURE_TYPE_FENCE_CREATE_INFO };
    return vkCreateFence(device, &info, NULL, out);
}
void doe_vk_destroy_fence(VkDevice device, VkFence fence) { vkDestroyFence(device, fence, NULL); }
VkResult doe_vk_submit(VkQueue queue, VkCommandBuffer command, VkFence fence) {
    const VkSubmitInfo info = { .sType = VK_STRUCTURE_TYPE_SUBMIT_INFO,
        .commandBufferCount = 1, .pCommandBuffers = &command };
    return vkQueueSubmit(queue, 1, &info, fence);
}
VkResult doe_vk_status(VkDevice device, VkFence fence) { return vkGetFenceStatus(device, fence); }

VkResult doe_vk_shader(VkDevice device, const uint32_t *words, size_t bytes, VkShaderModule *out) {
    const VkShaderModuleCreateInfo info = { .sType = VK_STRUCTURE_TYPE_SHADER_MODULE_CREATE_INFO,
        .codeSize = bytes, .pCode = words };
    return vkCreateShaderModule(device, &info, NULL, out);
}
void doe_vk_destroy_shader(VkDevice device, VkShaderModule shader) { vkDestroyShaderModule(device, shader, NULL); }

/* entries: per binding index, descriptor type and shader stage flags. */
VkResult doe_vk_set_layout(VkDevice device, const uint32_t *entries, uint32_t count, VkDescriptorSetLayout *out) {
    VkDescriptorSetLayoutBinding bindings[32];
    if (count > 32) return VK_ERROR_FEATURE_NOT_PRESENT;
    for (uint32_t i = 0; i < count; i++)
        bindings[i] = (VkDescriptorSetLayoutBinding){ .binding = entries[3 * i], .descriptorCount = 1,
            .descriptorType = (VkDescriptorType)entries[3 * i + 1], .stageFlags = entries[3 * i + 2] };
    const VkDescriptorSetLayoutCreateInfo info = { .sType = VK_STRUCTURE_TYPE_DESCRIPTOR_SET_LAYOUT_CREATE_INFO,
        .bindingCount = count, .pBindings = bindings };
    return vkCreateDescriptorSetLayout(device, &info, NULL, out);
}
void doe_vk_destroy_set_layout(VkDevice device, VkDescriptorSetLayout layout) {
    vkDestroyDescriptorSetLayout(device, layout, NULL);
}
VkResult doe_vk_pipeline_layout(VkDevice device, const VkDescriptorSetLayout *sets,
                                uint32_t count, VkPipelineLayout *out) {
    const VkPipelineLayoutCreateInfo info = { .sType = VK_STRUCTURE_TYPE_PIPELINE_LAYOUT_CREATE_INFO,
        .setLayoutCount = count, .pSetLayouts = sets };
    return vkCreatePipelineLayout(device, &info, NULL, out);
}
void doe_vk_destroy_pipeline_layout(VkDevice device, VkPipelineLayout layout) { vkDestroyPipelineLayout(device, layout, NULL); }
VkResult doe_vk_compute_pipeline(VkDevice device, VkShaderModule shader, const char *entry,
                                 VkPipelineLayout layout, VkPipeline *out) {
    const VkPipelineShaderStageCreateInfo stage = { .sType = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO,
        .stage = VK_SHADER_STAGE_COMPUTE_BIT, .module = shader, .pName = entry };
    const VkComputePipelineCreateInfo info = { .sType = VK_STRUCTURE_TYPE_COMPUTE_PIPELINE_CREATE_INFO,
        .stage = stage, .layout = layout };
    return vkCreateComputePipelines(device, VK_NULL_HANDLE, 1, &info, NULL, out);
}
void doe_vk_destroy_pipeline(VkDevice device, VkPipeline pipeline) { vkDestroyPipeline(device, pipeline, NULL); }
/* sizes: per pool entry descriptor type and count. */
VkResult doe_vk_descriptor_pool(VkDevice device, uint32_t sets, const uint32_t *sizes, uint32_t count,
                                VkDescriptorPool *out) {
    VkDescriptorPoolSize pool[16];
    if (count > 16) return VK_ERROR_FEATURE_NOT_PRESENT;
    for (uint32_t i = 0; i < count; i++)
        pool[i] = (VkDescriptorPoolSize){ (VkDescriptorType)sizes[2 * i], sizes[2 * i + 1] };
    const VkDescriptorPoolCreateInfo info = { .sType = VK_STRUCTURE_TYPE_DESCRIPTOR_POOL_CREATE_INFO,
        .maxSets = sets, .poolSizeCount = count, .pPoolSizes = pool };
    return vkCreateDescriptorPool(device, &info, NULL, out);
}
void doe_vk_destroy_descriptor_pool(VkDevice device, VkDescriptorPool pool) { vkDestroyDescriptorPool(device, pool, NULL); }
VkResult doe_vk_sets(VkDevice device, VkDescriptorPool pool, const VkDescriptorSetLayout *layouts,
                     uint32_t count, VkDescriptorSet *sets) {
    const VkDescriptorSetAllocateInfo info = { .sType = VK_STRUCTURE_TYPE_DESCRIPTOR_SET_ALLOCATE_INFO,
        .descriptorPool = pool, .descriptorSetCount = count, .pSetLayouts = layouts };
    return vkAllocateDescriptorSets(device, &info, sets);
}
void doe_vk_write_buffer(VkDevice device, VkDescriptorSet set, uint32_t binding, uint32_t type,
                         VkBuffer buffer, VkDeviceSize offset, VkDeviceSize size) {
    const VkDescriptorBufferInfo value = { .buffer = buffer, .offset = offset, .range = size };
    const VkWriteDescriptorSet write = { .sType = VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET,
        .dstSet = set, .dstBinding = binding, .descriptorCount = 1,
        .descriptorType = (VkDescriptorType)type, .pBufferInfo = &value };
    vkUpdateDescriptorSets(device, 1, &write, 0, NULL);
}
/* Sampler, sampled-image, storage-image or combined descriptors in the GENERAL layout. */
void doe_vk_write_image(VkDevice device, VkDescriptorSet set, uint32_t binding, uint32_t type,
                        VkImageView view, VkSampler sampler) {
    const VkDescriptorImageInfo value = { .sampler = sampler, .imageView = view,
        .imageLayout = view ? VK_IMAGE_LAYOUT_GENERAL : VK_IMAGE_LAYOUT_UNDEFINED };
    const VkWriteDescriptorSet write = { .sType = VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET,
        .dstSet = set, .dstBinding = binding, .descriptorCount = 1,
        .descriptorType = (VkDescriptorType)type, .pImageInfo = &value };
    vkUpdateDescriptorSets(device, 1, &write, 0, NULL);
}
void doe_vk_bind_pipeline(VkCommandBuffer cmd, uint32_t point, VkPipeline pipeline) {
    vkCmdBindPipeline(cmd, (VkPipelineBindPoint)point, pipeline);
}
void doe_vk_bind_sets(VkCommandBuffer cmd, uint32_t point, VkPipelineLayout layout, uint32_t first,
                      const VkDescriptorSet *sets, uint32_t count, const uint32_t *offsets, uint32_t offsetCount) {
    vkCmdBindDescriptorSets(cmd, (VkPipelineBindPoint)point, layout, first, count, sets, offsetCount, offsets);
}
void doe_vk_dispatch(VkCommandBuffer cmd, uint32_t x, uint32_t y, uint32_t z) { vkCmdDispatch(cmd, x, y, z); }

#include "vulkan-texture-abi.c"
#include "vulkan-render-abi.c"

/* Deno can copy mapped host memory through the selected library with path-scoped
 * FFI permission. The JS buffer owner supplies its allocated mapping length. */
int32_t doe_vk_mapped_write(void *mapping, size_t capacity, size_t offset,
                            const uint8_t *source, size_t length) {
    if (!mapping || offset > capacity || length > capacity - offset || (!source && length)) return 0;
    if (length) memcpy((uint8_t *)mapping + offset, source, length);
    return 1;
}
int32_t doe_vk_mapped_read(const void *mapping, size_t capacity, size_t offset,
                           uint8_t *target, size_t length) {
    if (!mapping || offset > capacity || length > capacity - offset || (!target && length)) return 0;
    if (length) memcpy(target, (const uint8_t *)mapping + offset, length);
    return 1;
}
