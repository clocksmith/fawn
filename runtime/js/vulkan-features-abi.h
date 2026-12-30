/* SPDX-License-Identifier: MIT */
/* Device features the JavaScript driver can ask for. Bit n of the feature words is entry n of this list, and
 * vulkan-adapter.js names the bits in the same order. */
#ifndef DOE_JS_VULKAN_FEATURES_ABI_H
#define DOE_JS_VULKAN_FEATURES_ABI_H
#include "vulkan-internal-abi.h"

typedef struct FeatureChain {
    VkPhysicalDeviceFeatures2 core;
    VkPhysicalDeviceVulkan11Features v11;
    VkPhysicalDeviceVulkan12Features v12;
    VkPhysicalDeviceVulkan13Features v13;
    VkPhysicalDeviceRobustness2FeaturesEXT robustness2;
    VkPhysicalDeviceDepthClipEnableFeaturesEXT depth_clip;
    VkPhysicalDeviceMaintenance5FeaturesKHR maintenance5;
} FeatureChain;

#define FEATURES(X) \
    X(core.features.robustBufferAccess) X(core.features.fullDrawIndexUint32) X(core.features.imageCubeArray) \
    X(core.features.independentBlend) X(core.features.sampleRateShading) X(core.features.dualSrcBlend) \
    X(core.features.drawIndirectFirstInstance) X(core.features.depthClamp) X(core.features.depthBiasClamp) \
    X(core.features.samplerAnisotropy) X(core.features.textureCompressionETC2) X(core.features.textureCompressionASTC_LDR) \
    X(core.features.textureCompressionBC) X(core.features.vertexPipelineStoresAndAtomics) X(core.features.fragmentStoresAndAtomics) \
    X(core.features.shaderStorageImageExtendedFormats) X(core.features.shaderStorageImageReadWithoutFormat) \
    X(core.features.shaderStorageImageWriteWithoutFormat) X(core.features.shaderClipDistance) X(core.features.geometryShader) \
    X(core.features.shaderInt16) X(v11.storageBuffer16BitAccess) X(v11.uniformAndStorageBuffer16BitAccess) \
    X(v11.storageInputOutput16) X(v11.storagePushConstant16) X(v12.shaderFloat16) X(v12.timelineSemaphore) \
    X(v12.shaderSubgroupExtendedTypes) X(v13.robustImageAccess) X(v13.dynamicRendering) \
    X(v13.shaderZeroInitializeWorkgroupMemory) X(v13.shaderDemoteToHelperInvocation) X(v13.subgroupSizeControl) \
    X(v13.computeFullSubgroups) X(v13.shaderIntegerDotProduct) X(v13.maintenance4) X(robustness2.robustBufferAccess2) \
    X(robustness2.robustImageAccess2) X(depth_clip.depthClipEnable) X(maintenance5.maintenance5)

static void link_core_features(FeatureChain *chain) {
    memset(chain, 0, sizeof *chain);
    chain->core.sType = VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_FEATURES_2;
    chain->v11.sType = VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_VULKAN_1_1_FEATURES;
    chain->v12.sType = VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_VULKAN_1_2_FEATURES;
    chain->v13.sType = VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_VULKAN_1_3_FEATURES;
    chain->robustness2.sType = VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_ROBUSTNESS_2_FEATURES_EXT;
    chain->depth_clip.sType = VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_DEPTH_CLIP_ENABLE_FEATURES_EXT;
    chain->maintenance5.sType = VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_MAINTENANCE_5_FEATURES_KHR;
    chain->core.pNext = &chain->v11;
    chain->v11.pNext = &chain->v12;
    chain->v12.pNext = &chain->v13;
}

/* Extension structures may only be chained when their extension is there. */
static void append_feature(FeatureChain *chain, void *structure) {
    VkBaseOutStructure *last = (VkBaseOutStructure *)&chain->core;
    while (last->pNext) last = last->pNext;
    last->pNext = structure;
}
static void unlink_feature(FeatureChain *chain, void *structure) {
    for (VkBaseOutStructure *item = (VkBaseOutStructure *)&chain->core; item->pNext; item = item->pNext) {
        if (item->pNext != structure) continue;
        item->pNext = item->pNext->pNext;
        return;
    }
}

static void read_features(const FeatureChain *chain, uint32_t *words) {
    uint32_t bit = 0;
#define READ(FIELD) if (chain->FIELD) words[bit / 32] |= UINT32_C(1) << bit % 32; ++bit;
    FEATURES(READ)
#undef READ
}
static void write_features(FeatureChain *chain, const uint32_t *words) {
    uint32_t bit = 0;
#define WRITE(FIELD) chain->FIELD = words[bit / 32] >> bit % 32 & 1; ++bit;
    FEATURES(WRITE)
#undef WRITE
    _Static_assert(DOE_VK_FEATURE_WORDS == 2, "the feature list must fit its words");
}
#endif
