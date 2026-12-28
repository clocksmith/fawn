/* SPDX-License-Identifier: MIT */
#include "../src/internal.h"
#include "../src/vk_abi_subgroup.h"
#include <assert.h>
#include <stdio.h>

/* Native procedure boundary only: counts compute pipeline creation and
 * destruction so sharing, bounded retention and teardown are exact. */
static struct {
    unsigned pipelines_created, pipelines_destroyed;
    unsigned layouts_created, layouts_destroyed;
    unsigned sets_created, sets_destroyed;
    unsigned modules_created, modules_destroyed;
    bool fail_pipelines;
    uint32_t expected_subgroup;
    bool varying;
    uint64_t next_handle;
} mock;

static VkResult create_set_layout(VkDevice device, const VkDescriptorSetLayoutCreateInfo *info,
    const VkAllocationCallbacks *allocator, VkDescriptorSetLayout *out) {
    (void)device; (void)info; (void)allocator;
    ++mock.sets_created;
    *out = ++mock.next_handle;
    return 0;
}
static void destroy_set_layout(VkDevice device, VkDescriptorSetLayout layout, const VkAllocationCallbacks *allocator) {
    (void)device; (void)allocator;
    assert(layout != 0);
    ++mock.sets_destroyed;
}
static VkResult create_layout(VkDevice device, const VkPipelineLayoutCreateInfo *info,
    const VkAllocationCallbacks *allocator, VkPipelineLayout *out) {
    (void)device; (void)info; (void)allocator;
    ++mock.layouts_created;
    *out = ++mock.next_handle;
    return 0;
}
static void destroy_layout(VkDevice device, VkPipelineLayout layout, const VkAllocationCallbacks *allocator) {
    (void)device; (void)allocator;
    assert(layout != 0);
    ++mock.layouts_destroyed;
}
static VkResult create_module(VkDevice device, const VkShaderModuleCreateInfo *info,
    const VkAllocationCallbacks *allocator, VkShaderModule *out) {
    (void)device; (void)info; (void)allocator;
    ++mock.modules_created;
    *out = ++mock.next_handle;
    return 0;
}
static void destroy_module(VkDevice device, VkShaderModule module, const VkAllocationCallbacks *allocator) {
    (void)device; (void)allocator;
    assert(module != 0);
    ++mock.modules_destroyed;
}
static VkResult create_pipelines(VkDevice device, VkPipelineCache cache, uint32_t count,
    const VkComputePipelineCreateInfo *info, const VkAllocationCallbacks *allocator, VkPipeline *out) {
    (void)device; (void)cache; (void)info; (void)allocator;
    assert(count == 1);
    const VkPipelineShaderStageRequiredSubgroupSizeCreateInfo *subgroup = info->stage.pNext;
    if (mock.expected_subgroup) {
        assert(subgroup && subgroup->sType == VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_REQUIRED_SUBGROUP_SIZE_CREATE_INFO);
        assert(subgroup->requiredSubgroupSize == mock.expected_subgroup && !subgroup->pNext);
    } else assert(!subgroup);
    assert(info->stage.flags == (mock.varying && !mock.expected_subgroup));
    if (mock.fail_pipelines) return -2; /* VK_ERROR_OUT_OF_DEVICE_MEMORY */
    ++mock.pipelines_created;
    *out = ++mock.next_handle;
    return 0;
}
static void destroy_pipeline(VkDevice device, VkPipeline pipeline, const VkAllocationCallbacks *allocator) {
    (void)device; (void)allocator;
    assert(pipeline != 0);
    ++mock.pipelines_destroyed;
}

static doe_vk_context *context(void) {
    doe_vk_context *value = calloc(1, sizeof(*value));
    assert(value);
    value->references = 1;
    VkPhysicalDeviceLimits *limits = &value->properties.limits;
    limits->maxBoundDescriptorSets = 4;
    limits->maxPerStageResources = 16;
    limits->maxPerStageDescriptorUniformBuffers = limits->maxDescriptorSetUniformBuffers = 8;
    limits->maxPerStageDescriptorStorageBuffers = limits->maxDescriptorSetStorageBuffers = 8;
    value->vk = (doe_vk_functions){
        .vkCreateDescriptorSetLayout = create_set_layout,
        .vkDestroyDescriptorSetLayout = destroy_set_layout,
        .vkCreatePipelineLayout = create_layout,
        .vkDestroyPipelineLayout = destroy_layout,
        .vkCreateShaderModule = create_module,
        .vkDestroyShaderModule = destroy_module,
        .vkCreateComputePipelines = create_pipelines,
        .vkDestroyPipeline = destroy_pipeline
    };
    return value;
}

/* Minimal valid SPIR-V header words; word 5 distinguishes shaders. */
static void shader(uint32_t words[6], uint32_t variant) {
    const uint32_t header[6] = {0x07230203u, 0x00010300u, 0, 8, 0, variant};
    memcpy(words, header, sizeof(header));
}

static doe_vk_pipeline *create(doe_vk_context *ctx, uint32_t variant, const char *entry,
    const doe_vk_binding_layout *layout, size_t count) {
    uint32_t words[6];
    shader(words, variant);
    doe_vk_pipeline *pipeline = NULL;
    assert(doe_vk_pipeline_create(ctx, words, 6, entry, layout, count, &pipeline, NULL) == DOE_VK_OK && pipeline);
    return pipeline;
}

static void subgroup_identity(void) {
    doe_vk_context *ctx = context();
    uint32_t words[6]; shader(words, 1);
    doe_vk_pipeline *default_pipeline = create(ctx, 1, "main", NULL, 0), *sized = NULL, *same = NULL;
    assert(doe_vk_pipeline_create_with_subgroup(ctx, words, 6, "main", NULL, 0, 32, &sized, NULL) == DOE_VK_UNSUPPORTED);
    assert(!sized);
    ctx->caps.subgroup_size_control = true;
    ctx->caps.subgroup_required_stages = 32;
    ctx->caps.subgroup_min_size = 4; ctx->caps.subgroup_max_size = 64;
    mock.expected_subgroup = 32;
    assert(doe_vk_pipeline_create_with_subgroup(ctx, words, 6, "main", NULL, 0, 32, &sized, NULL) == DOE_VK_OK);
    assert(sized != default_pipeline && mock.pipelines_created == 2);
    assert(doe_vk_pipeline_create_with_subgroup(ctx, words, 6, "main", NULL, 0, 32, &same, NULL) == DOE_VK_OK);
    assert(same == sized && mock.pipelines_created == 2);
    doe_vk_pipeline *untouched = default_pipeline;
    assert(doe_vk_pipeline_create_with_subgroup(ctx, words, 6, "main", NULL, 0, 3, &untouched, NULL) == DOE_VK_UNSUPPORTED);
    assert(untouched == default_pipeline);
    mock.expected_subgroup = 0;
    mock.varying = true; /* Without a required size, SubgroupSize tells the size that the driver chose. */
    doe_vk_pipeline_release(create(ctx, 2, "main", NULL, 0));
    doe_vk_pipeline_release(same); doe_vk_pipeline_release(sized); doe_vk_pipeline_release(default_pipeline);
    doe_vk_context_release(ctx);
    assert(mock.pipelines_destroyed == mock.pipelines_created);
    memset(&mock, 0, sizeof(mock));
}

static void storage_access(void) {
    doe_vk_context *ctx = context();
    doe_vk_binding_layout layout[] = {{0, 0, DOE_VK_BINDING_READ_ONLY_STORAGE}, {0, 1, DOE_VK_BINDING_STORAGE}};
    uint32_t words[6];
    shader(words, 1);
    /* Both modes consume the same descriptor budget, but access remains
     * part of pipeline identity even for an otherwise identical request. */
    VkPhysicalDeviceLimits *limits = &ctx->properties.limits;
    limits->maxPerStageDescriptorStorageBuffers = 1;
    doe_vk_pipeline *unused = NULL;
    assert(doe_vk_pipeline_create(ctx, words, 6, "main", layout, 2, &unused, NULL) == DOE_VK_UNSUPPORTED);
    limits->maxPerStageDescriptorStorageBuffers = 2;
    limits->maxDescriptorSetStorageBuffers = 1;
    assert(doe_vk_pipeline_create(ctx, words, 6, "main", layout, 2, &unused, NULL) == DOE_VK_UNSUPPORTED);
    assert(!unused && !mock.sets_created);
    limits->maxDescriptorSetStorageBuffers = 2;
    doe_vk_pipeline *mixed = create(ctx, 1, "main", layout, 2);
    layout[0].kind = DOE_VK_BINDING_STORAGE;
    doe_vk_pipeline *writable = create(ctx, 1, "main", layout, 2);
    assert(mixed != writable && mock.pipelines_created == 2);
    doe_vk_pipeline_release(mixed);
    doe_vk_pipeline_release(writable);
    doe_vk_context_release(ctx);
    assert(mock.pipelines_destroyed == mock.pipelines_created);
    memset(&mock, 0, sizeof(mock));
}

int main(void) {
    subgroup_identity();
    storage_access();
    const doe_vk_binding_layout storage[2] = {{0, 0, DOE_VK_BINDING_STORAGE}, {0, 1, DOE_VK_BINDING_STORAGE}};
    const doe_vk_binding_layout uniform[2] = {{0, 0, DOE_VK_BINDING_UNIFORM}, {0, 1, DOE_VK_BINDING_STORAGE}};
    doe_vk_context *ctx = context();

    /* Identical creation input shares one native pipeline; any difference does not. */
    doe_vk_pipeline *first = create(ctx, 1, "main", storage, 2);
    doe_vk_pipeline *same = create(ctx, 1, "main", storage, 2);
    assert(same == first && first->references == 2 && mock.pipelines_created == 1);
    assert(ctx->references == 2); /* One context reference per native pipeline. */
    doe_vk_pipeline *words = create(ctx, 2, "main", storage, 2);
    doe_vk_pipeline *entry = create(ctx, 1, "other", storage, 2);
    doe_vk_pipeline *layout = create(ctx, 1, "main", uniform, 2);
    doe_vk_pipeline *fewer = create(ctx, 1, "main", storage, 1);
    assert(words != first && entry != first && layout != first && fewer != first);
    assert(mock.pipelines_created == 5);

    /* A fully released pipeline is retained without its context reference and
     * returns, with that reference, for the same input. */
    doe_vk_pipeline_release(same);
    doe_vk_pipeline_release(first);
    assert(mock.pipelines_destroyed == 0 && ctx->retained_pipelines == 1 && ctx->references == 5);
    doe_vk_pipeline *again = create(ctx, 1, "main", storage, 2);
    assert(again == first && again->references == 1 && mock.pipelines_created == 5);
    assert(ctx->retained_pipelines == 0 && ctx->references == 6);
    doe_vk_pipeline_release(again);
    doe_vk_pipeline_release(words);
    doe_vk_pipeline_release(entry);
    doe_vk_pipeline_release(layout);
    doe_vk_pipeline_release(fewer);
    assert(ctx->retained_pipelines == 5 && ctx->references == 1 && mock.pipelines_destroyed == 0);

    /* Retention is bounded: the oldest released pipeline is destroyed first. */
    for (uint32_t variant = 100; variant < 100 + DOE_VK_RETAINED_PIPELINES; ++variant)
        doe_vk_pipeline_release(create(ctx, variant, "main", storage, 2));
    assert(ctx->retained_pipelines == DOE_VK_RETAINED_PIPELINES);
    assert(mock.pipelines_destroyed == 5 && mock.pipelines_created == 5 + DOE_VK_RETAINED_PIPELINES);
    const unsigned created = mock.pipelines_created;
    doe_vk_pipeline_release(create(ctx, 100, "main", storage, 2)); /* Still retained. */
    assert(mock.pipelines_created == created);
    doe_vk_pipeline_release(create(ctx, 1, "main", storage, 2)); /* Evicted earlier. */
    assert(mock.pipelines_created == created + 1 && mock.pipelines_destroyed == 6);

    /* A failed creation is never shared or retained: the same input asks the
     * driver again. */
    {
        uint32_t words[6];
        shader(words, 900);
        doe_vk_pipeline *failed = NULL;
        mock.fail_pipelines = true;
        const unsigned retained = ctx->retained_pipelines, references = ctx->references;
        assert(doe_vk_pipeline_create(ctx, words, 6, "main", storage, 2, &failed, NULL) != DOE_VK_OK && !failed);
        assert(ctx->retained_pipelines == retained && ctx->references == references);
        mock.fail_pipelines = false;
        const unsigned before = mock.pipelines_created;
        doe_vk_pipeline_release(create(ctx, 900, "main", storage, 2));
        assert(mock.pipelines_created == before + 1);
    }

    /* A live pipeline keeps the context; the final context release destroys
     * every retained pipeline with it, so nothing native leaks. */
    doe_vk_pipeline *live = create(ctx, 7, "main", storage, 2);
    doe_vk_context_release(ctx);
    assert(live->context == ctx && live->references == 1 && ctx->references == 1);
    ctx->lost = true; /* A lost context destroys at release instead of retaining. */
    doe_vk_pipeline_release(live); /* Last reference: destroys it and then the context. */
    assert(mock.pipelines_destroyed == mock.pipelines_created);
    assert(mock.layouts_destroyed == mock.layouts_created && mock.sets_destroyed == mock.sets_created);
    assert(mock.modules_destroyed == mock.modules_created);
    puts("pipeline sharing: identical input shares, bounded retention, teardown destroys all");
    return 0;
}
