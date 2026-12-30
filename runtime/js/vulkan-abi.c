/* SPDX-License-Identifier: MIT */
/* Loader, adapters, device, memory and queue of the transport in vulkan-abi.h. */
#include "vulkan-internal-abi.h"
#include "vulkan-features-abi.h"
#include "vulkan-objects-abi.c"
#include "vulkan-pipelines-abi.c"
#include "vulkan-stream-abi.c"

#ifdef _WIN32
#include <windows.h>
static void *open_library(void) { return (void *)LoadLibraryA("vulkan-1.dll"); }
static void *find_symbol(void *library, const char *name) { return (void *)GetProcAddress((HMODULE)library, name); }
static void close_library(void *library) { FreeLibrary((HMODULE)library); }
#else
#include <dlfcn.h>
static void *open_library(void) {
#ifdef __APPLE__
    return dlopen("libvulkan.1.dylib", RTLD_NOW | RTLD_LOCAL);
#else
    return dlopen("libvulkan.so.1", RTLD_NOW | RTLD_LOCAL);
#endif
}
static void *find_symbol(void *library, const char *name) { return dlsym(library, name); }
static void close_library(void *library) { dlclose(library); }
#endif

const char *doe_js_vk_error(DoeVulkan *vk) { return vk->error ? vk->error : ""; }

static bool create_instance(DoeVulkan *vk, PFN_vkGetInstanceProcAddr get) {
    PFN_vkCreateInstance create = (PFN_vkCreateInstance)get(NULL, "vkCreateInstance");
    if (!create) return false;
    const VkApplicationInfo app = {.sType = VK_STRUCTURE_TYPE_APPLICATION_INFO, .pEngineName = "doe-js", .apiVersion = VK_API_VERSION_1_3};
    const VkInstanceCreateInfo info = {.sType = VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO, .pApplicationInfo = &app};
    if (create(&info, NULL, &vk->instance) != VK_SUCCESS) return false;
#define LOAD(NAME) if (!(vk->NAME = (PFN_vk##NAME)get(vk->instance, "vk" #NAME))) return false;
    INSTANCE_FUNCTIONS(LOAD)
#undef LOAD
    vk->adapter_count = MAX_ADAPTERS;
    const VkResult result = vk->EnumeratePhysicalDevices(vk->instance, &vk->adapter_count, vk->adapters);
    return result == VK_SUCCESS || result == VK_INCOMPLETE;
}

DoeVulkan *doe_js_vk_open(void) {
    DoeVulkan *vk = calloc(1, sizeof *vk);
    if (!vk) return NULL;
    vk->library = open_library();
    PFN_vkGetInstanceProcAddr get = vk->library ? (PFN_vkGetInstanceProcAddr)find_symbol(vk->library, "vkGetInstanceProcAddr") : NULL;
    if (get && create_instance(vk, get)) return vk;
    doe_js_vk_close(vk);
    return NULL;
}

void doe_js_vk_close(DoeVulkan *vk) {
    /* The last function is loaded only when all are. */
    if (vk->device && vk->CmdCopyQueryPoolResults) {
        vk->DeviceWaitIdle(vk->device);
        /* Kinds are declared in an order in which users come before what they use. */
        for (uint32_t kind = DOE_VK_NONE + 1; kind < DOE_VK_KIND_COUNT; ++kind)
            for (uint32_t slot = 1; slot < vk->capacity; ++slot)
                if (vk->kinds[slot] == kind) destroy_slot(vk, slot);
        vk->DestroySemaphore(vk->device, vk->timeline, NULL);
        vk->DestroyPipelineCache(vk->device, vk->cache, NULL);
        vk->DestroyDevice(vk->device, NULL);
    }
    if (vk->instance && vk->DestroyInstance) vk->DestroyInstance(vk->instance, NULL);
    if (vk->library) close_library(vk->library);
    free(vk->handles);
    free(vk->mapped);
    free(vk->sizes);
    free(vk->incoherent);
    free(vk->kinds);
    free(vk);
}

/* === Adapters === */

uint32_t doe_js_vk_adapter_count(DoeVulkan *vk) { return vk->adapter_count; }

static bool has_extension(DoeVulkan *vk, VkPhysicalDevice adapter, const char *name) {
    uint32_t count = 0;
    if (vk->EnumerateDeviceExtensionProperties(adapter, NULL, &count, NULL) != VK_SUCCESS) return false;
    VkExtensionProperties *list = calloc(count ? count : 1, sizeof *list);
    bool found = false;
    if (list && vk->EnumerateDeviceExtensionProperties(adapter, NULL, &count, list) == VK_SUCCESS)
        for (uint32_t i = 0; i < count && !found; ++i) found = strcmp(list[i].extensionName, name) == 0;
    free(list);
    return found;
}

static void link_features(DoeVulkan *vk, VkPhysicalDevice adapter, FeatureChain *chain) {
    link_core_features(chain);
    if (has_extension(vk, adapter, VK_EXT_ROBUSTNESS_2_EXTENSION_NAME)) append_feature(chain, &chain->robustness2);
    if (has_extension(vk, adapter, VK_EXT_DEPTH_CLIP_ENABLE_EXTENSION_NAME)) append_feature(chain, &chain->depth_clip);
    if (has_extension(vk, adapter, VK_KHR_MAINTENANCE_5_EXTENSION_NAME)) append_feature(chain, &chain->maintenance5);
}

int32_t doe_js_vk_adapter(DoeVulkan *vk, uint32_t index, uint32_t *words, double *limits, uint8_t *name, uint32_t name_bytes) {
    if (index >= vk->adapter_count) return malformed(vk, "adapter index");
    VkPhysicalDevice adapter = vk->adapters[index];
    VkPhysicalDeviceSubgroupSizeControlProperties subgroups = {.sType = VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_SUBGROUP_SIZE_CONTROL_PROPERTIES};
    VkPhysicalDeviceSubgroupProperties subgroup = {.sType = VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_SUBGROUP_PROPERTIES, .pNext = &subgroups};
    VkPhysicalDeviceMaintenance3Properties maintenance3 = {.sType = VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_MAINTENANCE_3_PROPERTIES, .pNext = &subgroup};
    VkPhysicalDeviceMaintenance4Properties maintenance4 = {.sType = VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_MAINTENANCE_4_PROPERTIES};
    VkPhysicalDeviceRobustness2PropertiesEXT robustness = {.sType = VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_ROBUSTNESS_2_PROPERTIES_EXT};
    if (has_extension(vk, adapter, VK_EXT_ROBUSTNESS_2_EXTENSION_NAME)) subgroups.pNext = &robustness;
    VkPhysicalDeviceProperties2 properties = {.sType = VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_PROPERTIES_2, .pNext = &maintenance3};
    vk->GetPhysicalDeviceProperties2(adapter, &properties);
    /* Only a 1.3 device knows this structure. */
    if (properties.properties.apiVersion >= VK_API_VERSION_1_3) {
        maintenance4.pNext = subgroups.pNext;
        subgroups.pNext = &maintenance4;
    }
    vk->GetPhysicalDeviceProperties2(adapter, &properties);
    const VkPhysicalDeviceProperties *p = &properties.properties;
    memset(words, 0, DOE_VK_ADAPTER_WORDS * sizeof *words);
    memset(limits, 0, DOE_VK_ADAPTER_LIMITS * sizeof *limits);
    uint32_t *w = words;
    *w++ = p->apiVersion; *w++ = p->driverVersion; *w++ = p->vendorID; *w++ = p->deviceID; *w++ = (uint32_t)p->deviceType;
    *w++ = subgroups.minSubgroupSize; *w++ = subgroups.maxSubgroupSize; *w++ = subgroup.supportedStages; *w++ = subgroup.supportedOperations;
    /* A 1.2 device cannot run this driver, and has no features to ask for in the 1.3 structure. */
    if (p->apiVersion >= VK_API_VERSION_1_3) {
        FeatureChain chain;
        link_features(vk, adapter, &chain);
        vk->GetPhysicalDeviceFeatures2(adapter, &chain.core);
        read_features(&chain, w);
    }
    w += DOE_VK_FEATURE_WORDS;
    VkPhysicalDeviceMemoryProperties memory;
    vk->GetPhysicalDeviceMemoryProperties(adapter, &memory);
    *w++ = memory.memoryTypeCount;
    for (uint32_t i = 0; i < VK_MAX_MEMORY_TYPES; ++i) { *w++ = memory.memoryTypes[i].propertyFlags; *w++ = memory.memoryTypes[i].heapIndex; }
    for (uint32_t i = 0; i < VK_MAX_MEMORY_HEAPS; ++i) { *w++ = (uint32_t)memory.memoryHeaps[i].size; *w++ = (uint32_t)(memory.memoryHeaps[i].size >> 32); }
    enum { FAMILIES = 8 };
    uint32_t family_count = FAMILIES;
    VkQueueFamilyProperties families[FAMILIES];
    vk->GetPhysicalDeviceQueueFamilyProperties(adapter, &family_count, families);
    *w++ = family_count;
    for (uint32_t i = 0; i < family_count; ++i) { *w++ = families[i].queueFlags; *w++ = families[i].timestampValidBits; }
    const VkPhysicalDeviceLimits *l = &p->limits;
    const double values[] = {
        l->maxImageDimension1D, l->maxImageDimension2D, l->maxImageDimension3D, l->maxImageDimensionCube, l->maxImageArrayLayers,
        l->maxBoundDescriptorSets, l->maxPerStageDescriptorSamplers, l->maxPerStageDescriptorUniformBuffers,
        l->maxPerStageDescriptorStorageBuffers, l->maxPerStageDescriptorSampledImages, l->maxPerStageDescriptorStorageImages,
        l->maxPerStageResources, l->maxDescriptorSetUniformBuffersDynamic, l->maxDescriptorSetStorageBuffersDynamic,
        l->maxUniformBufferRange, l->maxStorageBufferRange, l->maxPushConstantsSize, (double)l->minUniformBufferOffsetAlignment,
        (double)l->minStorageBufferOffsetAlignment, l->maxVertexInputBindings, l->maxVertexInputAttributes, l->maxVertexInputBindingStride,
        l->maxVertexInputAttributeOffset, l->maxVertexOutputComponents, l->maxFragmentInputComponents, l->maxColorAttachments,
        l->maxComputeSharedMemorySize, l->maxComputeWorkGroupInvocations, l->maxComputeWorkGroupSize[0], l->maxComputeWorkGroupSize[1],
        l->maxComputeWorkGroupSize[2], l->maxComputeWorkGroupCount[0], l->maxComputeWorkGroupCount[1], l->maxComputeWorkGroupCount[2],
        l->maxSamplerAnisotropy, l->timestampPeriod, l->framebufferColorSampleCounts & l->framebufferDepthSampleCounts,
        (double)l->optimalBufferCopyOffsetAlignment, (double)maintenance3.maxMemoryAllocationSize, l->maxFragmentCombinedOutputResources,
        l->maxMemoryAllocationCount, (double)l->bufferImageGranularity, (double)robustness.robustStorageBufferAccessSizeAlignment,
        l->maxDescriptorSetStorageBuffers, (double)maintenance4.maxBufferSize,
    };
    memcpy(limits, values, sizeof values);
    if (name_bytes) {
        const char *end = memchr(p->deviceName, 0, VK_MAX_PHYSICAL_DEVICE_NAME_SIZE);
        const size_t length = end ? (size_t)(end - p->deviceName) : VK_MAX_PHYSICAL_DEVICE_NAME_SIZE;
        const size_t kept = length < name_bytes - 1 ? length : name_bytes - 1;
        memcpy(name, p->deviceName, kept);
        name[kept] = 0;
    }
    return VK_SUCCESS;
}

int32_t doe_js_vk_format(DoeVulkan *vk, uint32_t index, uint32_t format, uint32_t *words) {
    if (index >= vk->adapter_count) return malformed(vk, "adapter index");
    VkFormatProperties properties;
    words[0] = words[1] = words[2] = 0;
    if (format == VK_FORMAT_UNDEFINED) return VK_SUCCESS;
    vk->GetPhysicalDeviceFormatProperties(vk->adapters[index], (VkFormat)format, &properties);
    words[0] = properties.optimalTilingFeatures;
    VkImageFormatProperties image;
    if (words[0] & VK_FORMAT_FEATURE_COLOR_ATTACHMENT_BIT &&
        vk->GetPhysicalDeviceImageFormatProperties(vk->adapters[index], (VkFormat)format, VK_IMAGE_TYPE_2D, VK_IMAGE_TILING_OPTIMAL,
            VK_IMAGE_USAGE_COLOR_ATTACHMENT_BIT, 0, &image) == VK_SUCCESS) words[1] = image.sampleCounts;
    if (words[0] & VK_FORMAT_FEATURE_SAMPLED_IMAGE_BIT)
        words[2] = vk->GetPhysicalDeviceImageFormatProperties(vk->adapters[index], (VkFormat)format, VK_IMAGE_TYPE_3D, VK_IMAGE_TILING_OPTIMAL,
            VK_IMAGE_USAGE_SAMPLED_BIT, 0, &image) == VK_SUCCESS;
    return VK_SUCCESS;
}

int32_t doe_js_vk_device(DoeVulkan *vk, uint32_t index, uint32_t queue_family, const uint32_t *features) {
    if (index >= vk->adapter_count || vk->device) return malformed(vk, "adapter index");
    VkPhysicalDevice adapter = vk->adapters[index];
    FeatureChain chain;
    link_features(vk, adapter, &chain);
    write_features(&chain, features);
    const char *extensions[3];
    uint32_t extension_count = 0;
    if (chain.robustness2.robustBufferAccess2 || chain.robustness2.robustImageAccess2) extensions[extension_count++] = VK_EXT_ROBUSTNESS_2_EXTENSION_NAME;
    else unlink_feature(&chain, &chain.robustness2);
    if (chain.depth_clip.depthClipEnable) extensions[extension_count++] = VK_EXT_DEPTH_CLIP_ENABLE_EXTENSION_NAME;
    else unlink_feature(&chain, &chain.depth_clip);
    if (chain.maintenance5.maintenance5) extensions[extension_count++] = VK_KHR_MAINTENANCE_5_EXTENSION_NAME;
    else unlink_feature(&chain, &chain.maintenance5);
    const float priority = 1;
    const VkDeviceQueueCreateInfo queue = {.sType = VK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO, .queueFamilyIndex = queue_family,
        .queueCount = 1, .pQueuePriorities = &priority};
    const VkDeviceCreateInfo info = {.sType = VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO, .pNext = &chain.core, .queueCreateInfoCount = 1,
        .pQueueCreateInfos = &queue, .enabledExtensionCount = extension_count, .ppEnabledExtensionNames = extensions};
    VkResult result = vk->CreateDevice(adapter, &info, NULL, &vk->device);
    if (result != VK_SUCCESS) return checked(vk, result, "vkCreateDevice");
#define LOAD(NAME) \
    if (!(vk->NAME = (PFN_vk##NAME)vk->GetDeviceProcAddr(vk->device, "vk" #NAME))) return malformed(vk, "vk" #NAME " is missing");
    DEVICE_FUNCTIONS(LOAD)
#undef LOAD
    if (chain.maintenance5.maintenance5)
        vk->CmdBindIndexBuffer2 = (PFN_vkCmdBindIndexBuffer2KHR)vk->GetDeviceProcAddr(vk->device, "vkCmdBindIndexBuffer2KHR");
    vk->has_index_buffer_size = vk->CmdBindIndexBuffer2 != NULL;
    vk->GetDeviceQueue(vk->device, queue_family, 0, &vk->queue);
    VkPhysicalDeviceProperties2 properties = {.sType = VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_PROPERTIES_2};
    vk->GetPhysicalDeviceProperties2(adapter, &properties);
    vk->atom_size = properties.properties.limits.nonCoherentAtomSize;
    const VkPipelineCacheCreateInfo cache = {.sType = VK_STRUCTURE_TYPE_PIPELINE_CACHE_CREATE_INFO};
    result = vk->CreatePipelineCache(vk->device, &cache, NULL, &vk->cache);
    if (result != VK_SUCCESS) return checked(vk, result, "vkCreatePipelineCache");
    const VkSemaphoreTypeCreateInfo type = {.sType = VK_STRUCTURE_TYPE_SEMAPHORE_TYPE_CREATE_INFO, .semaphoreType = VK_SEMAPHORE_TYPE_TIMELINE};
    const VkSemaphoreCreateInfo semaphore = {.sType = VK_STRUCTURE_TYPE_SEMAPHORE_CREATE_INFO, .pNext = &type};
    return checked(vk, vk->CreateSemaphore(vk->device, &semaphore, NULL, &vk->timeline), "vkCreateSemaphore");
}

/* === Memory === */

void doe_js_vk_requirements(DoeVulkan *vk, uint32_t slot, uint32_t *words) {
    VkMemoryDedicatedRequirements dedicated = {.sType = VK_STRUCTURE_TYPE_MEMORY_DEDICATED_REQUIREMENTS};
    VkMemoryRequirements2 result = {.sType = VK_STRUCTURE_TYPE_MEMORY_REQUIREMENTS_2, .pNext = &dedicated};
    if (slot < vk->capacity && vk->kinds[slot] == DOE_VK_BUFFER) {
        const VkBufferMemoryRequirementsInfo2 info = {.sType = VK_STRUCTURE_TYPE_BUFFER_MEMORY_REQUIREMENTS_INFO_2, .buffer = HANDLE(VkBuffer, slot)};
        vk->GetBufferMemoryRequirements2(vk->device, &info, &result);
    } else if (slot < vk->capacity && vk->kinds[slot] == DOE_VK_IMAGE) {
        const VkImageMemoryRequirementsInfo2 info = {.sType = VK_STRUCTURE_TYPE_IMAGE_MEMORY_REQUIREMENTS_INFO_2, .image = HANDLE(VkImage, slot)};
        vk->GetImageMemoryRequirements2(vk->device, &info, &result);
    }
    const VkMemoryRequirements *r = &result.memoryRequirements;
    words[0] = (uint32_t)r->size; words[1] = (uint32_t)(r->size >> 32);
    words[2] = (uint32_t)r->alignment; words[3] = (uint32_t)(r->alignment >> 32);
    words[4] = r->memoryTypeBits;
    words[5] = dedicated.prefersDedicatedAllocation || dedicated.requiresDedicatedAllocation;
}

int32_t doe_js_vk_bind(DoeVulkan *vk, uint32_t slot, uint32_t memory, double offset) {
    if (slot >= vk->capacity) return malformed(vk, "bind slot");
    if (vk->kinds[slot] == DOE_VK_BUFFER)
        return checked(vk, vk->BindBufferMemory(vk->device, HANDLE(VkBuffer, slot), HANDLE(VkDeviceMemory, memory), (VkDeviceSize)offset), "vkBindBufferMemory");
    if (vk->kinds[slot] == DOE_VK_IMAGE)
        return checked(vk, vk->BindImageMemory(vk->device, HANDLE(VkImage, slot), HANDLE(VkDeviceMemory, memory), (VkDeviceSize)offset), "vkBindImageMemory");
    return malformed(vk, "bind slot");
}

static uint8_t *mapping(const DoeVulkan *vk, uint32_t memory, double offset, double length) {
    if (memory >= vk->capacity || !vk->mapped[memory] || !(offset >= 0) || !(length >= 0) || offset + length > (double)vk->sizes[memory]) return NULL;
    return (uint8_t *)vk->mapped[memory] + (size_t)offset;
}
/* The whole atoms around a range of mapped memory. */
static VkMappedMemoryRange atoms_of(const DoeVulkan *vk, uint32_t memory, double offset, double length) {
    const uint64_t first = (uint64_t)offset / vk->atom_size * vk->atom_size;
    const uint64_t end = ((uint64_t)offset + (uint64_t)length + vk->atom_size - 1) / vk->atom_size * vk->atom_size;
    return (VkMappedMemoryRange){.sType = VK_STRUCTURE_TYPE_MAPPED_MEMORY_RANGE, .memory = HANDLE(VkDeviceMemory, memory), .offset = first,
        .size = (end < vk->sizes[memory] ? end : vk->sizes[memory]) - first};
}
static void flush(DoeVulkan *vk, uint32_t memory, double offset, double length) {
    if (!vk->incoherent[memory]) return;
    const VkMappedMemoryRange range = atoms_of(vk, memory, offset, length);
    checked(vk, vk->FlushMappedMemoryRanges(vk->device, 1, &range), "vkFlushMappedMemoryRanges");
}
void doe_js_vk_write(DoeVulkan *vk, uint32_t memory, double offset, const uint8_t *bytes, uint32_t length) {
    uint8_t *target = mapping(vk, memory, offset, length);
    if (!target) return;
    memcpy(target, bytes, length);
    flush(vk, memory, offset, length);
}
void doe_js_vk_read(DoeVulkan *vk, uint32_t memory, double offset, uint8_t *bytes, uint32_t length) {
    const uint8_t *source = mapping(vk, memory, offset, length);
    if (!source) return;
    if (vk->incoherent[memory]) {
        const VkMappedMemoryRange range = atoms_of(vk, memory, offset, length);
        checked(vk, vk->InvalidateMappedMemoryRanges(vk->device, 1, &range), "vkInvalidateMappedMemoryRanges");
    }
    memcpy(bytes, source, length);
}
void doe_js_vk_zero(DoeVulkan *vk, uint32_t memory, double offset, double length) {
    uint8_t *target = mapping(vk, memory, offset, length);
    if (!target) return;
    memset(target, 0, (size_t)length);
    flush(vk, memory, offset, length);
}

/* === Queue === */

static int32_t encode(DoeVulkan *vk, uint32_t command_buffer, VkCommandBufferUsageFlags usage, const uint32_t *words, uint32_t count) {
    VkCommandBuffer commands = HANDLE(VkCommandBuffer, command_buffer);
    if (!commands) return malformed(vk, "submit slot");
    const VkCommandBufferBeginInfo begin = {.sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO, .flags = usage};
    int32_t result = checked(vk, vk->BeginCommandBuffer(commands, &begin), "vkBeginCommandBuffer");
    if (result) return result;
    const int32_t replayed = replay(vk, commands, words, count);
    result = checked(vk, vk->EndCommandBuffer(commands), "vkEndCommandBuffer");
    return replayed ? replayed : result;
}

int32_t doe_js_vk_submit_recorded(DoeVulkan *vk, uint32_t command_buffer, double value) {
    VkCommandBuffer commands = HANDLE(VkCommandBuffer, command_buffer);
    if (!commands) return malformed(vk, "submit slot");
    const uint64_t target = (uint64_t)value;
    const VkTimelineSemaphoreSubmitInfo timeline_info = {.sType = VK_STRUCTURE_TYPE_TIMELINE_SEMAPHORE_SUBMIT_INFO,
        .signalSemaphoreValueCount = 1, .pSignalSemaphoreValues = &target};
    const VkSubmitInfo submit = {.sType = VK_STRUCTURE_TYPE_SUBMIT_INFO, .pNext = &timeline_info, .commandBufferCount = 1,
        .pCommandBuffers = &commands, .signalSemaphoreCount = 1, .pSignalSemaphores = &vk->timeline};
    return checked(vk, vk->QueueSubmit(vk->queue, 1, &submit, VK_NULL_HANDLE), "vkQueueSubmit");
}

int32_t doe_js_vk_record(DoeVulkan *vk, uint32_t command_buffer, const uint32_t *words, uint32_t count) {
    return encode(vk, command_buffer, VK_COMMAND_BUFFER_USAGE_SIMULTANEOUS_USE_BIT, words, count);
}

int32_t doe_js_vk_submit(DoeVulkan *vk, uint32_t command_buffer, double value, const uint32_t *words, uint32_t count) {
    const int32_t result = encode(vk, command_buffer, VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT, words, count);
    return result ? result : doe_js_vk_submit_recorded(vk, command_buffer, value);
}

/* The waiting thread calls these two too, so they read only what doe_js_vk_device set and leave `error` alone. */
double doe_js_vk_completed(DoeVulkan *vk) {
    uint64_t value = 0;
    return vk->GetSemaphoreCounterValue(vk->device, vk->timeline, &value) == VK_SUCCESS ? (double)value : -1;
}

int32_t doe_js_vk_wait(DoeVulkan *vk, double value, double timeout_ns) {
    const uint64_t target = (uint64_t)value;
    const VkSemaphoreWaitInfo info = {.sType = VK_STRUCTURE_TYPE_SEMAPHORE_WAIT_INFO, .semaphoreCount = 1, .pSemaphores = &vk->timeline, .pValues = &target};
    return (int32_t)vk->WaitSemaphores(vk->device, &info, (uint64_t)timeout_ns);
}
