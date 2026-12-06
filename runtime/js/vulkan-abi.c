/* Vulkan 1.1 struct/ABI translation for Bun on 64-bit hosts. Each operation
 * forwards one Vulkan call. JS selects the device, queues and memory types,
 * records transfers, sequences submission and owns allocations. */
#include "vulkan-abi.h"
#include <stdint.h>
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

VkResult doe_vk_device(VkPhysicalDevice gpu, uint32_t family, VkDevice *out) {
    const float priority = 1.0f;
    const VkDeviceQueueCreateInfo queue = { .sType = VK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO,
        .queueFamilyIndex = family, .queueCount = 1, .pQueuePriorities = &priority };
    const VkDeviceCreateInfo info = { .sType = VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO,
        .queueCreateInfoCount = 1, .pQueueCreateInfos = &queue };
    return vkCreateDevice(gpu, &info, NULL, out);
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

VkResult doe_vk_set_layout(VkDevice device, const uint32_t *indices, uint32_t count, VkDescriptorSetLayout *out) {
    VkDescriptorSetLayoutBinding bindings[8];
    if (count > 8) return VK_ERROR_FEATURE_NOT_PRESENT;
    for (uint32_t i = 0; i < count; i++)
        bindings[i] = (VkDescriptorSetLayoutBinding){ .binding = indices[i], .descriptorCount = 1,
            .descriptorType = VK_DESCRIPTOR_TYPE_STORAGE_BUFFER, .stageFlags = VK_SHADER_STAGE_COMPUTE_BIT };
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
VkResult doe_vk_descriptor_pool(VkDevice device, uint32_t sets, uint32_t buffers, VkDescriptorPool *out) {
    const VkDescriptorPoolSize size = { .type = VK_DESCRIPTOR_TYPE_STORAGE_BUFFER, .descriptorCount = buffers };
    const VkDescriptorPoolCreateInfo info = { .sType = VK_STRUCTURE_TYPE_DESCRIPTOR_POOL_CREATE_INFO,
        .maxSets = sets, .poolSizeCount = 1, .pPoolSizes = &size };
    return vkCreateDescriptorPool(device, &info, NULL, out);
}
void doe_vk_destroy_descriptor_pool(VkDevice device, VkDescriptorPool pool) { vkDestroyDescriptorPool(device, pool, NULL); }
VkResult doe_vk_sets(VkDevice device, VkDescriptorPool pool, const VkDescriptorSetLayout *layouts,
                     uint32_t count, VkDescriptorSet *sets) {
    const VkDescriptorSetAllocateInfo info = { .sType = VK_STRUCTURE_TYPE_DESCRIPTOR_SET_ALLOCATE_INFO,
        .descriptorPool = pool, .descriptorSetCount = count, .pSetLayouts = layouts };
    return vkAllocateDescriptorSets(device, &info, sets);
}
void doe_vk_storage(VkDevice device, VkDescriptorSet set, uint32_t binding, VkBuffer buffer, VkDeviceSize size) {
    const VkDescriptorBufferInfo value = { .buffer = buffer, .offset = 0, .range = size };
    const VkWriteDescriptorSet write = { .sType = VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET,
        .dstSet = set, .dstBinding = binding, .descriptorCount = 1,
        .descriptorType = VK_DESCRIPTOR_TYPE_STORAGE_BUFFER, .pBufferInfo = &value };
    vkUpdateDescriptorSets(device, 1, &write, 0, NULL);
}
void doe_vk_bind_pipeline(VkCommandBuffer cmd, VkPipeline pipeline) {
    vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, pipeline);
}
void doe_vk_bind_sets(VkCommandBuffer cmd, VkPipelineLayout layout, const VkDescriptorSet *sets, uint32_t count) {
    vkCmdBindDescriptorSets(cmd, VK_PIPELINE_BIND_POINT_COMPUTE, layout, 0, count, sets, 0, NULL);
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
