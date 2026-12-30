/* SPDX-License-Identifier: MIT */
/* Creates and destroys table objects from words. Included by vulkan-abi.c. */
#include "vulkan-internal-abi.h"

/* Grow one parallel array of the table with zeros. */
static bool grow(void **array, uint32_t from, uint32_t to, size_t item) {
    uint8_t *grown = realloc(*array, to * item);
    if (!grown) return false;
    memset(grown + from * item, 0, (to - from) * item);
    *array = grown;
    return true;
}

int32_t doe_js_vk_reserve(DoeVulkan *vk, uint32_t slots) {
    const uint32_t from = vk->capacity;
    if (slots <= from) return VK_SUCCESS;
    if (!grow((void **)&vk->handles, from, slots, sizeof *vk->handles) || !grow((void **)&vk->mapped, from, slots, sizeof *vk->mapped) ||
        !grow((void **)&vk->sizes, from, slots, sizeof *vk->sizes) ||
        !grow((void **)&vk->incoherent, from, slots, sizeof *vk->incoherent) || !grow((void **)&vk->kinds, from, slots, sizeof *vk->kinds))
        return checked(vk, VK_ERROR_OUT_OF_HOST_MEMORY, "handle table");
    vk->capacity = slots;
    return VK_SUCCESS;
}

static void destroy_slot(DoeVulkan *vk, uint32_t slot) {
    if (slot == 0 || slot >= vk->capacity) return;
#define DESTROY(KIND, NAME, TYPE) case KIND: vk->Destroy##NAME(vk->device, HANDLE(TYPE, slot), NULL); break;
    switch (vk->kinds[slot]) {
    DESTROY(DOE_VK_PIPELINE, Pipeline, VkPipeline)
    DESTROY(DOE_VK_SHADER, ShaderModule, VkShaderModule)
    DESTROY(DOE_VK_PIPELINE_LAYOUT, PipelineLayout, VkPipelineLayout)
    DESTROY(DOE_VK_SET_LAYOUT, DescriptorSetLayout, VkDescriptorSetLayout)
    DESTROY(DOE_VK_DESCRIPTOR_POOL, DescriptorPool, VkDescriptorPool)
    DESTROY(DOE_VK_VIEW, ImageView, VkImageView)
    DESTROY(DOE_VK_SAMPLER, Sampler, VkSampler)
    DESTROY(DOE_VK_QUERY_POOL, QueryPool, VkQueryPool)
    DESTROY(DOE_VK_BUFFER, Buffer, VkBuffer)
    DESTROY(DOE_VK_IMAGE, Image, VkImage)
    DESTROY(DOE_VK_COMMAND_POOL, CommandPool, VkCommandPool)
    case DOE_VK_MEMORY: vk->FreeMemory(vk->device, HANDLE(VkDeviceMemory, slot), NULL); break; /* also unmaps */
    default: break; /* sets and command buffers go with their pool */
    }
#undef DESTROY
    vk->handles[slot] = 0;
    vk->mapped[slot] = NULL;
    vk->sizes[slot] = 0;
    vk->kinds[slot] = DOE_VK_NONE;
}

void doe_js_vk_destroy(DoeVulkan *vk, const uint32_t *slots, uint32_t count) {
    for (uint32_t i = 0; i < count; ++i) destroy_slot(vk, slots[i]);
}

#define PUBLISH(KIND, TYPE, CALL, NAME) \
    do { TYPE made = VK_NULL_HANDLE; const VkResult result = CALL; \
        return publish(vk, slot, KIND, (uint64_t)(uintptr_t)made, result, NAME); } while (0)

static int32_t create_pipeline_layout(DoeVulkan *vk, uint32_t slot, const uint32_t *w, uint32_t count) {
    enum { HEADER = 3, MAX_SETS = 8 };
    if (count < HEADER || w[0] > MAX_SETS || count != HEADER + w[0]) return malformed(vk, "pipeline layout words");
    VkDescriptorSetLayout sets[MAX_SETS];
    for (uint32_t i = 0; i < w[0]; ++i) sets[i] = HANDLE(VkDescriptorSetLayout, w[HEADER + i]);
    const VkPushConstantRange range = {.stageFlags = w[2], .size = w[1]};
    const VkPipelineLayoutCreateInfo info = {.sType = VK_STRUCTURE_TYPE_PIPELINE_LAYOUT_CREATE_INFO, .setLayoutCount = w[0], .pSetLayouts = sets,
        .pushConstantRangeCount = w[1] != 0, .pPushConstantRanges = &range};
    PUBLISH(DOE_VK_PIPELINE_LAYOUT, VkPipelineLayout, vk->CreatePipelineLayout(vk->device, &info, NULL, &made), "vkCreatePipelineLayout");
}

static int32_t create_set_layout(DoeVulkan *vk, uint32_t slot, const uint32_t *w, uint32_t count) {
    enum { RECORD = 3 };
    if (count < 1 || (count - 1) / RECORD != w[0] || (count - 1) % RECORD) return malformed(vk, "set layout words");
    VkDescriptorSetLayoutBinding *bindings = calloc(w[0] ? w[0] : 1, sizeof *bindings);
    if (!bindings) return checked(vk, VK_ERROR_OUT_OF_HOST_MEMORY, "set layout");
    for (uint32_t i = 0; i < w[0]; ++i) {
        const uint32_t *r = w + 1 + i * RECORD;
        bindings[i] = (VkDescriptorSetLayoutBinding){.binding = r[0], .descriptorType = (VkDescriptorType)r[1], .descriptorCount = 1, .stageFlags = r[2]};
    }
    const VkDescriptorSetLayoutCreateInfo info = {.sType = VK_STRUCTURE_TYPE_DESCRIPTOR_SET_LAYOUT_CREATE_INFO, .bindingCount = w[0], .pBindings = bindings};
    VkDescriptorSetLayout made = VK_NULL_HANDLE;
    const VkResult result = vk->CreateDescriptorSetLayout(vk->device, &info, NULL, &made);
    free(bindings);
    return publish(vk, slot, DOE_VK_SET_LAYOUT, (uint64_t)(uintptr_t)made, result, "vkCreateDescriptorSetLayout");
}

static int32_t create_descriptor_pool(DoeVulkan *vk, uint32_t slot, const uint32_t *w, uint32_t count) {
    enum { HEADER = 2, MAX_SIZES = 8 };
    if (count < HEADER || w[1] > MAX_SIZES || count != HEADER + 2 * w[1]) return malformed(vk, "descriptor pool words");
    VkDescriptorPoolSize sizes[MAX_SIZES];
    for (uint32_t i = 0; i < w[1]; ++i) sizes[i] = (VkDescriptorPoolSize){(VkDescriptorType)w[HEADER + 2 * i], w[HEADER + 2 * i + 1]};
    const VkDescriptorPoolCreateInfo info = {.sType = VK_STRUCTURE_TYPE_DESCRIPTOR_POOL_CREATE_INFO, .maxSets = w[0], .poolSizeCount = w[1], .pPoolSizes = sizes};
    PUBLISH(DOE_VK_DESCRIPTOR_POOL, VkDescriptorPool, vk->CreateDescriptorPool(vk->device, &info, NULL, &made), "vkCreateDescriptorPool");
}

static int32_t create_view(DoeVulkan *vk, uint32_t slot, const uint32_t *w, uint32_t count) {
    if (count != 13) return malformed(vk, "view words");
    const VkImageViewUsageCreateInfo usage = {.sType = VK_STRUCTURE_TYPE_IMAGE_VIEW_USAGE_CREATE_INFO, .usage = w[12]};
    const VkImageViewCreateInfo info = {.sType = VK_STRUCTURE_TYPE_IMAGE_VIEW_CREATE_INFO, .pNext = &usage, .image = HANDLE(VkImage, w[0]),
        .viewType = (VkImageViewType)w[1], .format = (VkFormat)w[2],
        .components = {(VkComponentSwizzle)w[8], (VkComponentSwizzle)w[9], (VkComponentSwizzle)w[10], (VkComponentSwizzle)w[11]},
        .subresourceRange = {.aspectMask = w[3], .baseMipLevel = w[4], .levelCount = w[5], .baseArrayLayer = w[6], .layerCount = w[7]}};
    PUBLISH(DOE_VK_VIEW, VkImageView, vk->CreateImageView(vk->device, &info, NULL, &made), "vkCreateImageView");
}

static int32_t create_sampler(DoeVulkan *vk, uint32_t slot, const uint32_t *w, uint32_t count) {
    if (count != 11) return malformed(vk, "sampler words");
    const float anisotropy = real(w[8]);
    const VkSamplerCreateInfo info = {.sType = VK_STRUCTURE_TYPE_SAMPLER_CREATE_INFO, .magFilter = (VkFilter)w[0], .minFilter = (VkFilter)w[1],
        .mipmapMode = (VkSamplerMipmapMode)w[2], .addressModeU = (VkSamplerAddressMode)w[3], .addressModeV = (VkSamplerAddressMode)w[4],
        .addressModeW = (VkSamplerAddressMode)w[5], .anisotropyEnable = anisotropy > 0, .maxAnisotropy = anisotropy,
        .compareEnable = w[6], .compareOp = (VkCompareOp)w[7], .minLod = real(w[9]), .maxLod = real(w[10])};
    PUBLISH(DOE_VK_SAMPLER, VkSampler, vk->CreateSampler(vk->device, &info, NULL, &made), "vkCreateSampler");
}

static int32_t create_image(DoeVulkan *vk, uint32_t slot, const uint32_t *w, uint32_t count) {
    enum { HEADER = 11, MAX_VIEW_FORMATS = 16 };
    if (count < HEADER || w[10] > MAX_VIEW_FORMATS || count != HEADER + w[10]) return malformed(vk, "image words");
    VkFormat formats[MAX_VIEW_FORMATS];
    for (uint32_t i = 0; i < w[10]; ++i) formats[i] = (VkFormat)w[HEADER + i];
    const VkImageFormatListCreateInfo list = {.sType = VK_STRUCTURE_TYPE_IMAGE_FORMAT_LIST_CREATE_INFO, .viewFormatCount = w[10], .pViewFormats = formats};
    const VkImageCreateInfo info = {.sType = VK_STRUCTURE_TYPE_IMAGE_CREATE_INFO, .pNext = w[10] ? &list : NULL, .flags = w[0],
        .imageType = (VkImageType)w[1], .format = (VkFormat)w[2], .extent = {w[3], w[4], w[5]}, .mipLevels = w[6], .arrayLayers = w[7],
        .samples = (VkSampleCountFlagBits)w[8], .tiling = VK_IMAGE_TILING_OPTIMAL, .usage = w[9], .initialLayout = VK_IMAGE_LAYOUT_UNDEFINED};
    PUBLISH(DOE_VK_IMAGE, VkImage, vk->CreateImage(vk->device, &info, NULL, &made), "vkCreateImage");
}

static int32_t create_memory(DoeVulkan *vk, uint32_t slot, const uint32_t *w, uint32_t count) {
    if (count != 6) return malformed(vk, "memory words");
    const VkMemoryDedicatedAllocateInfo dedicated = {.sType = VK_STRUCTURE_TYPE_MEMORY_DEDICATED_ALLOCATE_INFO,
        .buffer = HANDLE(VkBuffer, w[4]), .image = HANDLE(VkImage, w[5])};
    const VkMemoryAllocateInfo info = {.sType = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO, .pNext = w[4] || w[5] ? &dedicated : NULL,
        .allocationSize = wide(w), .memoryTypeIndex = w[2]};
    VkDeviceMemory made = VK_NULL_HANDLE;
    VkResult result = vk->AllocateMemory(vk->device, &info, NULL, &made);
    if (result != VK_SUCCESS) return checked(vk, result, "vkAllocateMemory");
    void *address = NULL;
    if (w[3]) result = vk->MapMemory(vk->device, made, 0, VK_WHOLE_SIZE, 0, &address);
    if (result != VK_SUCCESS) {
        vk->FreeMemory(vk->device, made, NULL);
        return checked(vk, result, "vkMapMemory");
    }
    vk->mapped[slot] = address;
    vk->sizes[slot] = address ? wide(w) : 0;
    vk->incoherent[slot] = w[3] == 2;
    return publish(vk, slot, DOE_VK_MEMORY, (uint64_t)(uintptr_t)made, result, "vkAllocateMemory");
}

int32_t doe_js_vk_create(DoeVulkan *vk, uint32_t kind, uint32_t slot, const uint32_t *w, uint32_t count) {
    if (!vk->device || !is_free(vk, slot)) return malformed(vk, "create slot");
    switch (kind) {
    case DOE_VK_PIPELINE_LAYOUT: return create_pipeline_layout(vk, slot, w, count);
    case DOE_VK_SET_LAYOUT: return create_set_layout(vk, slot, w, count);
    case DOE_VK_DESCRIPTOR_POOL: return create_descriptor_pool(vk, slot, w, count);
    case DOE_VK_VIEW: return create_view(vk, slot, w, count);
    case DOE_VK_SAMPLER: return create_sampler(vk, slot, w, count);
    case DOE_VK_IMAGE: return create_image(vk, slot, w, count);
    case DOE_VK_MEMORY: return create_memory(vk, slot, w, count);
    case DOE_VK_QUERY_POOL: {
        if (count != 2) return malformed(vk, "query pool words");
        const VkQueryPoolCreateInfo info = {.sType = VK_STRUCTURE_TYPE_QUERY_POOL_CREATE_INFO, .queryType = (VkQueryType)w[0], .queryCount = w[1]};
        PUBLISH(DOE_VK_QUERY_POOL, VkQueryPool, vk->CreateQueryPool(vk->device, &info, NULL, &made), "vkCreateQueryPool");
    }
    case DOE_VK_BUFFER: {
        if (count != 3) return malformed(vk, "buffer words");
        const VkBufferCreateInfo info = {.sType = VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO, .size = wide(w), .usage = w[2]};
        PUBLISH(DOE_VK_BUFFER, VkBuffer, vk->CreateBuffer(vk->device, &info, NULL, &made), "vkCreateBuffer");
    }
    case DOE_VK_COMMAND_POOL: {
        if (count != 1) return malformed(vk, "command pool words");
        const VkCommandPoolCreateInfo info = {.sType = VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO,
            .flags = VK_COMMAND_POOL_CREATE_RESET_COMMAND_BUFFER_BIT, .queueFamilyIndex = w[0]};
        PUBLISH(DOE_VK_COMMAND_POOL, VkCommandPool, vk->CreateCommandPool(vk->device, &info, NULL, &made), "vkCreateCommandPool");
    }
    case DOE_VK_COMMAND_BUFFER: {
        if (count != 1) return malformed(vk, "command buffer words");
        const VkCommandBufferAllocateInfo info = {.sType = VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO, .commandPool = HANDLE(VkCommandPool, w[0]),
            .level = VK_COMMAND_BUFFER_LEVEL_PRIMARY, .commandBufferCount = 1};
        PUBLISH(DOE_VK_COMMAND_BUFFER, VkCommandBuffer, vk->AllocateCommandBuffers(vk->device, &info, &made), "vkAllocateCommandBuffers");
    }
    default: return malformed(vk, "object kind");
    }
}

/* === Descriptor sets === */

int32_t doe_js_vk_allocate_sets(DoeVulkan *vk, uint32_t pool, uint32_t layout, const uint32_t *slots, uint32_t count) {
    if (count == 0 || count > WRITE_BATCH) return malformed(vk, "descriptor set count");
    VkDescriptorSetLayout layouts[WRITE_BATCH];
    VkDescriptorSet sets[WRITE_BATCH];
    for (uint32_t i = 0; i < count; ++i) {
        if (!is_free(vk, slots[i])) return malformed(vk, "descriptor set slot");
        layouts[i] = HANDLE(VkDescriptorSetLayout, layout);
    }
    const VkDescriptorSetAllocateInfo info = {.sType = VK_STRUCTURE_TYPE_DESCRIPTOR_SET_ALLOCATE_INFO, .descriptorPool = HANDLE(VkDescriptorPool, pool),
        .descriptorSetCount = count, .pSetLayouts = layouts};
    const VkResult result = vk->AllocateDescriptorSets(vk->device, &info, sets);
    if (result != VK_SUCCESS) return checked(vk, result, "vkAllocateDescriptorSets");
    for (uint32_t i = 0; i < count; ++i) publish(vk, slots[i], DOE_VK_SET, (uint64_t)(uintptr_t)sets[i], result, "vkAllocateDescriptorSets");
    return VK_SUCCESS;
}

void doe_js_vk_write_sets(DoeVulkan *vk, const uint32_t *words, uint32_t count) {
    enum { RECORD = 8 };
    VkWriteDescriptorSet writes[WRITE_BATCH];
    VkDescriptorBufferInfo buffers[WRITE_BATCH];
    VkDescriptorImageInfo images[WRITE_BATCH];
    for (uint32_t done = 0; done < count / RECORD;) {
        uint32_t n = 0;
        for (; n < WRITE_BATCH && done < count / RECORD; ++n, ++done) {
            const uint32_t *w = words + done * RECORD;
            const VkDescriptorType type = (VkDescriptorType)w[2];
            writes[n] = (VkWriteDescriptorSet){.sType = VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET, .dstSet = HANDLE(VkDescriptorSet, w[0]),
                .dstBinding = w[1], .descriptorCount = 1, .descriptorType = type, .pBufferInfo = &buffers[n], .pImageInfo = &images[n]};
            buffers[n] = (VkDescriptorBufferInfo){0};
            images[n] = (VkDescriptorImageInfo){.imageLayout = VK_IMAGE_LAYOUT_GENERAL};
            if (type == VK_DESCRIPTOR_TYPE_SAMPLER) images[n].sampler = HANDLE(VkSampler, w[3]);
            else if (type == VK_DESCRIPTOR_TYPE_SAMPLED_IMAGE || type == VK_DESCRIPTOR_TYPE_STORAGE_IMAGE) images[n].imageView = HANDLE(VkImageView, w[3]);
            else buffers[n] = (VkDescriptorBufferInfo){HANDLE(VkBuffer, w[3]), wide(w + 4), wide(w + 6)};
        }
        vk->UpdateDescriptorSets(vk->device, n, writes, 0, NULL);
    }
}
