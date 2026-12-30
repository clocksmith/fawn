/* SPDX-License-Identifier: MIT */
/* Shared by the parts of vulkan-abi.c, which includes them as one translation unit. */
#ifndef DOE_JS_VULKAN_INTERNAL_ABI_H
#define DOE_JS_VULKAN_INTERNAL_ABI_H
#define VK_NO_PROTOTYPES
#include <vulkan/vulkan.h>
#include <stdbool.h>
#include <stdlib.h>
#include <string.h>
#include "vulkan-abi.h"

/* Ubuntu 22.04 and other older systems have Vulkan headers from before this extension, though their drivers may offer it. */
#ifndef VK_KHR_maintenance5
#define VK_KHR_MAINTENANCE_5_EXTENSION_NAME "VK_KHR_maintenance5"
#define VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_MAINTENANCE_5_FEATURES_KHR ((VkStructureType)1000470000)
typedef struct VkPhysicalDeviceMaintenance5FeaturesKHR {
    VkStructureType sType;
    void *pNext;
    VkBool32 maintenance5;
} VkPhysicalDeviceMaintenance5FeaturesKHR;
typedef void(VKAPI_PTR *PFN_vkCmdBindIndexBuffer2KHR)(VkCommandBuffer, VkBuffer, VkDeviceSize offset, VkDeviceSize size, VkIndexType);
#endif

#define INSTANCE_FUNCTIONS(X) \
    X(DestroyInstance) X(EnumeratePhysicalDevices) X(GetPhysicalDeviceProperties2) X(GetPhysicalDeviceFeatures2) \
    X(GetPhysicalDeviceMemoryProperties) X(GetPhysicalDeviceQueueFamilyProperties) X(GetPhysicalDeviceFormatProperties) \
    X(GetPhysicalDeviceImageFormatProperties) \
    X(EnumerateDeviceExtensionProperties) X(CreateDevice) X(GetDeviceProcAddr)
#define DEVICE_FUNCTIONS(X) \
    X(DestroyDevice) X(DeviceWaitIdle) X(GetDeviceQueue) X(QueueSubmit) X(CreateSemaphore) X(DestroySemaphore) \
    X(GetSemaphoreCounterValue) X(WaitSemaphores) X(CreateCommandPool) X(DestroyCommandPool) X(AllocateCommandBuffers) \
    X(BeginCommandBuffer) X(EndCommandBuffer) X(CreateBuffer) X(DestroyBuffer) X(CreateImage) X(DestroyImage) \
    X(CreateImageView) X(DestroyImageView) X(CreateSampler) X(DestroySampler) X(CreateQueryPool) X(DestroyQueryPool) \
    X(AllocateMemory) X(FreeMemory) X(MapMemory) X(FlushMappedMemoryRanges) X(InvalidateMappedMemoryRanges) X(BindBufferMemory) X(BindImageMemory) X(GetBufferMemoryRequirements2) \
    X(GetImageMemoryRequirements2) X(CreateDescriptorSetLayout) X(DestroyDescriptorSetLayout) X(CreateDescriptorPool) \
    X(DestroyDescriptorPool) X(AllocateDescriptorSets) X(UpdateDescriptorSets) X(CreatePipelineLayout) \
    X(DestroyPipelineLayout) X(CreateShaderModule) X(DestroyShaderModule) X(CreatePipelineCache) X(DestroyPipelineCache) \
    X(CreateComputePipelines) X(CreateGraphicsPipelines) X(DestroyPipeline) X(CmdPipelineBarrier) X(CmdFillBuffer) \
    X(CmdCopyBuffer) X(CmdCopyBufferToImage) X(CmdCopyImageToBuffer) X(CmdCopyImage) X(CmdClearColorImage) \
    X(CmdClearDepthStencilImage) X(CmdBindPipeline) X(CmdBindDescriptorSets) X(CmdPushConstants) X(CmdDispatch) \
    X(CmdDispatchIndirect) X(CmdBeginRendering) X(CmdEndRendering) X(CmdBindVertexBuffers2) X(CmdBindIndexBuffer) \
    X(CmdDraw) X(CmdDrawIndexed) X(CmdDrawIndirect) X(CmdDrawIndexedIndirect) X(CmdSetViewport) X(CmdSetScissor) \
    X(CmdSetBlendConstants) X(CmdSetStencilReference) X(CmdBeginQuery) X(CmdEndQuery) X(CmdResetQueryPool) \
    X(CmdWriteTimestamp) X(CmdCopyQueryPoolResults)

enum { MAX_ADAPTERS = 16, MAX_COLOR_ATTACHMENTS = 8, MAX_VERTEX_BUFFERS = 32, MAX_VERTEX_ATTRIBUTES = 32, MAX_PUSH_WORDS = 64,
    MAX_DYNAMIC_OFFSETS = 64, WRITE_BATCH = 64 };

struct DoeVulkan {
    void *library;
    VkInstance instance;
    VkPhysicalDevice adapters[MAX_ADAPTERS];
    uint32_t adapter_count;
    VkDevice device;
    VkQueue queue;
    VkPipelineCache cache;
    VkSemaphore timeline;
    bool has_index_buffer_size; /* vkCmdBindIndexBuffer2KHR is enabled */
    PFN_vkCmdBindIndexBuffer2KHR CmdBindIndexBuffer2;
    uint64_t *handles;
    void **mapped; /* parallel to handles; set for mapped memory */
    uint64_t *sizes; /* parallel to handles; bytes of mapped memory */
    uint8_t *incoherent; /* parallel to handles; mapped memory the CPU must flush and invalidate */
    uint64_t atom_size; /* alignment of those ranges */
    uint8_t *kinds;
    uint32_t capacity;
    const char *error;
#define DECLARE(NAME) PFN_vk##NAME NAME;
    INSTANCE_FUNCTIONS(DECLARE)
    DEVICE_FUNCTIONS(DECLARE)
#undef DECLARE
};

/* The handle in a slot. An empty or unknown slot is VK_NULL_HANDLE. Handles are pointers or integers by platform. */
#define HANDLE(TYPE, SLOT) ((TYPE)(uintptr_t)doe_vk_slot(vk, (SLOT)))

static inline uint64_t doe_vk_slot(const DoeVulkan *vk, uint32_t slot) { return slot < vk->capacity ? vk->handles[slot] : 0; }
static inline uint64_t wide(const uint32_t *words) { return (uint64_t)words[1] << 32 | words[0]; }
static inline float real(uint32_t bits) {
    float value;
    memcpy(&value, &bits, sizeof value);
    return value;
}
static inline int32_t checked(DoeVulkan *vk, VkResult result, const char *call) {
    if (result != VK_SUCCESS) vk->error = call;
    return (int32_t)result;
}
/* Wrong word counts are bugs of the caller, reported instead of read past the end. */
static inline int32_t malformed(DoeVulkan *vk, const char *what) {
    vk->error = what;
    return VK_ERROR_UNKNOWN;
}
static inline int32_t publish(DoeVulkan *vk, uint32_t slot, uint32_t kind, uint64_t handle, VkResult result, const char *call) {
    if (result == VK_SUCCESS) {
        vk->handles[slot] = handle;
        vk->kinds[slot] = (uint8_t)kind;
    }
    return checked(vk, result, call);
}
static inline bool is_free(const DoeVulkan *vk, uint32_t slot) { return slot != 0 && slot < vk->capacity && vk->kinds[slot] == DOE_VK_NONE; }
#endif
