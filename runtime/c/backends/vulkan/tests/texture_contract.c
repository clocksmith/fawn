/* SPDX-License-Identifier: MIT */
#include "../src/texture_internal.h"
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static void transfer_only_format(VkPhysicalDevice device, uint32_t format, VkFormatProperties *out) {
    (void)device;
    assert(format == DOE_VK_FORMAT_RGBA8_UNORM);
    out->optimalTilingFeatures = VK_FORMAT_FEATURE_TRANSFER_SRC_BIT | VK_FORMAT_FEATURE_TRANSFER_DST_BIT;
}

static void format_admission(void) {
    doe_vk_context context = { .references = 1 };
    context.vk.vkGetPhysicalDeviceFormatProperties = transfer_only_format;
    context.properties.limits.maxImageDimension2D = 64;
    context.properties.limits.maxImageArrayLayers = 1;
    doe_vk_format_caps caps;
    assert(doe_vk_texture_format_caps(&context, DOE_VK_FORMAT_RGBA8_UNORM, &caps) == DOE_VK_OK);
    assert(caps.texel_bytes == 4 && caps.copy_src && caps.copy_dst && !caps.sampled && !caps.storage);
    doe_vk_format_caps before = caps;
    assert(doe_vk_texture_format_caps(&context, (doe_vk_texture_format)999, &caps) == DOE_VK_UNSUPPORTED);
    assert(memcmp(&before, &caps, sizeof(caps)) == 0);
    doe_vk_texture_desc desc = { .dimension = DOE_VK_TEXTURE_2D,
        .format = DOE_VK_FORMAT_RGBA8_UNORM, .width = 4, .height = 4,
        .depth_or_layers = 1, .mip_levels = 1, .usage = DOE_VK_TEXTURE_SAMPLED };
    doe_vk_texture *texture = NULL;
    assert(doe_vk_texture_create(&context, &desc, &texture, NULL) == DOE_VK_UNSUPPORTED);
    assert(texture == NULL && context.references == 1);
    desc.usage = DOE_VK_TEXTURE_STORAGE;
    assert(doe_vk_texture_create(&context, &desc, &texture, NULL) == DOE_VK_UNSUPPORTED);
    context.lost = true;
    assert(doe_vk_texture_format_caps(&context, DOE_VK_FORMAT_RGBA8_UNORM, &caps) == DOE_VK_DEVICE_LOST);
    assert(memcmp(&before, &caps, sizeof(caps)) == 0);
}

static void bounds_and_pitch(void) {
    doe_vk_texture texture = {
        .desc = { .dimension = DOE_VK_TEXTURE_2D, .width = 8, .height = 4,
            .depth_or_layers = 3, .mip_levels = 3 },
        .texel_bytes = 4
    };
    doe_vk_texture_region region = { .mip = 1, .origin = {0, 0, 1}, .extent = {4, 2, 2} };
    doe_vk_texture_buffer_layout layout = {16, 256, 3};
    VkBufferImageCopy copy = {0};
    uint64_t minimum = 16 + 256 * 3 + 256 + 16;
    assert(doe_vk_texture_copy_region(&texture, region, minimum, layout, &copy) == DOE_VK_OK);
    assert(copy.bufferRowLength == 64 && copy.bufferImageHeight == 3);
    assert(copy.imageSubresource.baseArrayLayer == 1 && copy.imageSubresource.layerCount == 2);
    assert(copy.imageOffset.z == 0 && copy.imageExtent.depth == 1);
    VkBufferImageCopy before = copy;
    assert(doe_vk_texture_copy_region(&texture, region, minimum - 1, layout, &copy) == DOE_VK_INVALID_ARGUMENT);
    assert(memcmp(&before, &copy, sizeof(copy)) == 0);
    layout.offset = UINT64_MAX - 3;
    assert(doe_vk_texture_copy_region(&texture, region, UINT64_MAX, layout, &copy) == DOE_VK_INVALID_ARGUMENT);
    layout = (doe_vk_texture_buffer_layout){ 0, UINT32_MAX - 3, UINT32_MAX };
    region = (doe_vk_texture_region){ .extent = {8, 4, 3} };
    assert(doe_vk_texture_copy_region(&texture, region, UINT64_MAX, layout, &copy) == DOE_VK_INVALID_ARGUMENT);
    layout = (doe_vk_texture_buffer_layout){0};
    texture.desc.dimension = DOE_VK_TEXTURE_3D;
    texture.desc.depth_or_layers = 8;
    region = (doe_vk_texture_region){ .mip = 1, .origin = {0, 0, 1}, .extent = {4, 2, 2} };
    assert(doe_vk_texture_copy_region(&texture, region, 64, layout, &copy) == DOE_VK_OK);
    assert(copy.imageSubresource.layerCount == 1 && copy.imageSubresource.baseArrayLayer == 0);
    assert(copy.imageOffset.z == 1 && copy.imageExtent.depth == 2);
    region.mip = 32;
    assert(doe_vk_texture_copy_region(&texture, region, UINT64_MAX, layout, &copy) == DOE_VK_INVALID_ARGUMENT);
}

static void queue_transfer_granularity(void) {
    doe_vk_context context = { .transfer_granularity = {4, 4, 1} };
    doe_vk_texture texture = { .desc = { .dimension = DOE_VK_TEXTURE_2D,
        .width = 10, .height = 10, .depth_or_layers = 2, .mip_levels = 1 } };
    doe_vk_texture_region region = { .origin = {4, 4, 1}, .extent = {6, 6, 1} };
    assert(doe_vk_texture_transfer_region(&context, &texture, region) == DOE_VK_OK);
    region.origin[0] = 2;
    assert(doe_vk_texture_transfer_region(&context, &texture, region) == DOE_VK_UNSUPPORTED);
    region.origin[0] = 4;
    region.extent[0] = 2;
    assert(doe_vk_texture_transfer_region(&context, &texture, region) == DOE_VK_UNSUPPORTED);
    context.transfer_granularity = (VkExtent3D){0};
    region = (doe_vk_texture_region){ .extent = {10, 10, 2} };
    assert(doe_vk_texture_transfer_region(&context, &texture, region) == DOE_VK_OK);
    region.extent[1] = 8;
    assert(doe_vk_texture_transfer_region(&context, &texture, region) == DOE_VK_UNSUPPORTED);
}

static void layout_and_initialization_transaction(void) {
    doe_vk_context context = { .references = 1 };
    doe_vk_texture texture = {
        .context = &context,
        .references = 1,
        .desc = { .dimension = DOE_VK_TEXTURE_2D, .width = 4, .height = 4,
            .depth_or_layers = 2, .mip_levels = 2 },
        .subresource_count = 4
    };
    uint8_t initialized[4] = {0};
    texture.initialized = initialized;
    doe_vk_commands first = { .context = &context };
    doe_vk_commands second = { .context = &context };
    doe_vk_texture_use *use = NULL;
    assert(doe_vk_use_texture(&first, &texture, &use) == DOE_VK_OK);
    use->layout = VK_IMAGE_LAYOUT_GENERAL;
    use->initialized[1] = 1;
    assert(texture.layout == VK_IMAGE_LAYOUT_UNDEFINED && initialized[1] == 0);
    doe_vk_texture_use *other = NULL;
    assert(doe_vk_use_texture(&second, &texture, &other) == DOE_VK_BUSY);
    doe_vk_textures_release(&first);
    assert(texture.references == 1 && texture.recording_owner == NULL);
    assert(texture.layout == VK_IMAGE_LAYOUT_UNDEFINED && initialized[1] == 0);
    assert(doe_vk_use_texture(&first, &texture, &use) == DOE_VK_OK);
    use->layout = VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL;
    use->initialized[2] = 1;
    doe_vk_textures_complete(&first, DOE_VK_OK);
    assert(texture.layout == VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL && initialized[2] == 1);
    assert(doe_vk_use_texture(&second, &texture, &other) == DOE_VK_OK);
    assert(other->layout == VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL && other->initialized[2] == 1);
    doe_vk_textures_release(&first);
    assert(texture.recording_owner == &second);
    doe_vk_textures_complete(&second, DOE_VK_OUT_OF_MEMORY);
    assert(texture.content_status == DOE_VK_OUT_OF_MEMORY);
    doe_vk_textures_release(&second);
    assert(doe_vk_use_texture(&first, &texture, &use) == DOE_VK_OUT_OF_MEMORY);
    assert(texture.references == 1 && texture.recording_owner == NULL);
}

/* Accepted submission publishes layout and initialization (queue order makes
 * them the next recording's start); completion of committed work never
 * overwrites later state, and a terminal failure still poisons. */
static void submission_publication(void) {
    doe_vk_context context = { .references = 1 };
    doe_vk_texture texture = { .context = &context, .references = 1,
        .desc = { .dimension = DOE_VK_TEXTURE_2D, .width = 4, .height = 4, .depth_or_layers = 1, .mip_levels = 1 },
        .subresource_count = 1 };
    uint8_t initialized[1] = {0};
    texture.initialized = initialized;
    doe_vk_commands first = { .context = &context };
    doe_vk_commands second = { .context = &context };
    doe_vk_texture_use *use = NULL, *other = NULL;
    assert(doe_vk_use_texture(&first, &texture, &use) == DOE_VK_OK);
    use->layout = VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL;
    use->initialized[0] = 1;
    doe_vk_textures_complete(&first, DOE_VK_OK); /* What queue_submit does once accepted. */
    first.committed = true;
    assert(texture.recording_owner == NULL && texture.layout == VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL && initialized[0] == 1);
    assert(texture.references == 2); /* The in-flight recording keeps its lease. */
    assert(doe_vk_use_texture(&second, &texture, &other) == DOE_VK_OK);
    assert(other->layout == VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL && other->initialized[0] == 1);
    other->layout = VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL;
    doe_vk_textures_complete(&second, DOE_VK_OK);
    second.committed = true;
    doe_vk_textures_complete(&first, DOE_VK_OK); /* The earlier fence signals later. */
    assert(texture.layout == VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL);
    doe_vk_textures_complete(&first, DOE_VK_DEVICE_LOST);
    assert(texture.content_status == DOE_VK_DEVICE_LOST);
    doe_vk_textures_release(&first);
    doe_vk_textures_release(&second);
    assert(texture.references == 1);
}

/* Cube-array views need the enabled imageCubeArray capability, a cube-compatible
 * image and whole cubes. Rejection precedes any native view creation. */
static void cube_array_admission(void) {
    doe_vk_context context = { .references = 1 };
    doe_vk_texture texture = { .context = &context, .references = 1,
        .desc = { .dimension = DOE_VK_TEXTURE_2D, .format = DOE_VK_FORMAT_RGBA8_UNORM, .width = 2, .height = 2,
            .depth_or_layers = 12, .mip_levels = 1, .usage = DOE_VK_TEXTURE_SAMPLED, .cube_compatible = true } };
    doe_vk_texture_view_desc desc = { DOE_VK_VIEW_CUBE_ARRAY, 0, 1, 0, 12, DOE_VK_ASPECT_ALL, 0, {0} };
    doe_vk_texture_view *view = (doe_vk_texture_view *)&context;
    assert(doe_vk_texture_view_create(&texture, &desc, &view, NULL) == DOE_VK_UNSUPPORTED);
    assert(view == (doe_vk_texture_view *)&context && texture.references == 1);
    context.caps.image_cube_array = true;
    desc.layer_count = 8;
    assert(doe_vk_texture_view_create(&texture, &desc, &view, NULL) == DOE_VK_INVALID_ARGUMENT);
    desc.layer_count = 12;
    texture.desc.cube_compatible = false;
    assert(doe_vk_texture_view_create(&texture, &desc, &view, NULL) == DOE_VK_INVALID_ARGUMENT);
    assert(view == (doe_vk_texture_view *)&context && texture.references == 1 && context.references == 1);
}

static VkSamplerCreateInfo created_sampler;
static unsigned sampler_creates;
static VkResult create_sampler(VkDevice device, const VkSamplerCreateInfo *info,
    const VkAllocationCallbacks *allocator, VkSampler *out) {
    (void)device; (void)allocator;
    created_sampler = *info;
    ++sampler_creates;
    *out = 5;
    return 0;
}
static void destroy_sampler(VkDevice device, VkSampler sampler, const VkAllocationCallbacks *allocator) {
    (void)device; (void)allocator;
    assert(sampler == 5);
}

/* Anisotropy needs linear filters and enabled samplerAnisotropy; the native
 * value clamps to the device maximum. Rejections make no native call. */
static void sampler_anisotropy(void) {
    doe_vk_context context = {.references = 1};
    context.vk.vkCreateSampler = create_sampler;
    context.vk.vkDestroySampler = destroy_sampler;
    doe_vk_sampler_desc desc = {.min_filter = DOE_VK_FILTER_LINEAR, .mag_filter = DOE_VK_FILTER_LINEAR,
        .mipmap_filter = DOE_VK_FILTER_LINEAR, .max_lod = 1, .max_anisotropy = 8};
    doe_vk_sampler *sampler = NULL;
    assert(doe_vk_sampler_create(&context, &desc, &sampler, NULL) == DOE_VK_UNSUPPORTED && !sampler);
    context.caps.sampler_anisotropy = true;
    context.caps.max_sampler_anisotropy = 4.0f;
    desc.mipmap_filter = DOE_VK_FILTER_NEAREST;
    assert(doe_vk_sampler_create(&context, &desc, &sampler, NULL) == DOE_VK_INVALID_ARGUMENT && !sampler);
    assert(sampler_creates == 0 && context.references == 1);
    desc.mipmap_filter = DOE_VK_FILTER_LINEAR;
    assert(doe_vk_sampler_create(&context, &desc, &sampler, NULL) == DOE_VK_OK && sampler);
    assert(created_sampler.anisotropyEnable == 1 && created_sampler.maxAnisotropy == 4.0f);
    doe_vk_sampler_release(sampler);
    desc.max_anisotropy = 1; /* One disables the feature even when filters are nearest. */
    desc.min_filter = DOE_VK_FILTER_NEAREST;
    assert(doe_vk_sampler_create(&context, &desc, &sampler, NULL) == DOE_VK_OK);
    assert(created_sampler.anisotropyEnable == 0 && created_sampler.maxAnisotropy == 1.0f);
    doe_vk_sampler_release(sampler);
    assert(sampler_creates == 2 && context.references == 1);
}

static uint32_t created_view_format, restricted_usage;
static VkComponentMapping created_components;
static VkResult create_view(VkDevice device, const VkImageViewCreateInfo *info,
    const VkAllocationCallbacks *allocator, VkImageView *out) {
    (void)device; (void)allocator;
    const VkImageViewUsageCreateInfo *usage = info->pNext;
    assert(!usage || usage->sType == VK_STRUCTURE_TYPE_IMAGE_VIEW_USAGE_CREATE_INFO);
    restricted_usage = usage ? usage->usage : 0;
    created_view_format = info->format;
    created_components = info->components;
    *out = 77;
    return 0;
}
static void destroy_view(VkDevice device, VkImageView view, const VkAllocationCallbacks *allocator) {
    (void)device; (void)allocator;
    assert(view == 77);
}
/* srgb/unorm reinterpretation: pair table, creation admission before native
 * calls, and the exact native view format of an admitted mutable image. */
static void view_format_admission(void) {
    assert(doe_vk_srgb_pair(DOE_VK_FORMAT_RGBA8_UNORM) == DOE_VK_FORMAT_RGBA8_SRGB);
    assert(doe_vk_srgb_pair(DOE_VK_FORMAT_BGRA8_SRGB) == DOE_VK_FORMAT_BGRA8_UNORM);
    assert(doe_vk_srgb_pair(DOE_VK_FORMAT_R32_FLOAT) == 0);
    doe_vk_context context = { .references = 1 };
    context.vk.vkCreateImageView = create_view;
    context.vk.vkDestroyImageView = destroy_view;
    doe_vk_texture_format list[2] = {DOE_VK_FORMAT_RGBA8_UNORM, DOE_VK_FORMAT_RG8_UNORM};
    doe_vk_texture_desc desc = { .dimension = DOE_VK_TEXTURE_2D, .format = DOE_VK_FORMAT_RGBA8_UNORM,
        .width = 4, .height = 4, .depth_or_layers = 1, .mip_levels = 1, .usage = DOE_VK_TEXTURE_SAMPLED,
        .view_formats = list, .view_format_count = 2 };
    doe_vk_texture *texture = (doe_vk_texture *)&context;
    assert(doe_vk_texture_create(&context, &desc, &texture, NULL) == DOE_VK_UNSUPPORTED); /* not the pair */
    desc.view_formats = NULL;
    assert(doe_vk_texture_create(&context, &desc, &texture, NULL) == DOE_VK_INVALID_ARGUMENT);
    assert(texture == (doe_vk_texture *)&context && context.references == 1);
    uint8_t initialized = 1;
    doe_vk_texture image = { .context = &context, .references = 1, .subresource_count = 1, .initialized = &initialized,
        .desc = { .dimension = DOE_VK_TEXTURE_2D, .format = DOE_VK_FORMAT_RGBA8_UNORM, .width = 4, .height = 4,
            .depth_or_layers = 1, .mip_levels = 1, .usage = DOE_VK_TEXTURE_SAMPLED } };
    doe_vk_texture_view_desc view_desc = { DOE_VK_VIEW_2D, 0, 1, 0, 1, DOE_VK_ASPECT_ALL, DOE_VK_FORMAT_RGBA8_SRGB, {0} };
    doe_vk_texture_view *view = (doe_vk_texture_view *)&context;
    assert(doe_vk_texture_view_create(&image, &view_desc, &view, NULL) == DOE_VK_INVALID_ARGUMENT); /* immutable */
    image.desc.usage |= DOE_VK_TEXTURE_STORAGE;
    image.view_formats[0] = DOE_VK_FORMAT_RGBA8_UNORM;
    image.view_formats[1] = DOE_VK_FORMAT_RGBA8_SRGB;
    image.view_format_count = 2;
    view_desc.format = DOE_VK_FORMAT_BGRA8_SRGB;
    assert(doe_vk_texture_view_create(&image, &view_desc, &view, NULL) == DOE_VK_INVALID_ARGUMENT); /* unlisted */
    assert(view == (doe_vk_texture_view *)&context && image.references == 1);
    view_desc.format = DOE_VK_FORMAT_RGBA8_SRGB;
    assert(doe_vk_texture_view_create(&image, &view_desc, &view, NULL) == DOE_VK_OK);
    assert(restricted_usage == DOE_VK_TEXTURE_SAMPLED && doe_vk_texture_view_usage(view) == restricted_usage);
    assert(created_view_format == DOE_VK_FORMAT_RGBA8_SRGB && view->format == DOE_VK_FORMAT_RGBA8_SRGB);
    doe_vk_texture_view_release(view);
    view_desc.format = 0;
    assert(doe_vk_texture_view_create(&image, &view_desc, &view, NULL) == DOE_VK_OK);
    assert(restricted_usage == 0 && doe_vk_texture_view_usage(view) == image.desc.usage);
    assert(created_view_format == DOE_VK_FORMAT_RGBA8_UNORM && view->format == DOE_VK_FORMAT_RGBA8_UNORM);
    assert(created_components.r == 0 && created_components.g == 0 && created_components.b == 0 &&
        created_components.a == 0 && !doe_vk_texture_view_swizzled(view));
    doe_vk_texture_view_release(view);
    /* Swizzles reach VkComponentMapping exactly; out-of-range sources reject. */
    const doe_vk_swizzle swizzle[4] = {DOE_VK_SWIZZLE_B, DOE_VK_SWIZZLE_ONE, DOE_VK_SWIZZLE_ZERO, DOE_VK_SWIZZLE_R};
    memcpy(view_desc.swizzle, swizzle, sizeof(swizzle));
    assert(doe_vk_texture_view_create(&image, &view_desc, &view, NULL) == DOE_VK_OK);
    assert(created_components.r == 5 && created_components.g == 2 && created_components.b == 1 &&
        created_components.a == 3 && doe_vk_texture_view_swizzled(view));
    doe_vk_texture_view_release(view);
    view_desc.swizzle[3] = (doe_vk_swizzle)7;
    view = (doe_vk_texture_view *)&context;
    assert(doe_vk_texture_view_create(&image, &view_desc, &view, NULL) == DOE_VK_INVALID_ARGUMENT);
    assert(view == (doe_vk_texture_view *)&context && image.references == 1);
}

static unsigned destroyed_images, freed_memory, destroyed_views;
static void count_destroy_image(VkDevice device, VkImage image, const VkAllocationCallbacks *allocator) {
    (void)device; (void)allocator;
    assert(image == 41);
    ++destroyed_images;
}
static void count_free_memory(VkDevice device, VkDeviceMemory memory, const VkAllocationCallbacks *allocator) {
    (void)device; (void)allocator;
    assert(memory == 42);
    ++freed_memory;
}
static void count_destroy_view(VkDevice device, VkImageView view, const VkAllocationCallbacks *allocator) {
    (void)device; (void)allocator;
    assert(view == 77);
    ++destroyed_views;
}
/* destroy() eviction frees image and memory once while a view still retains
 * the object, deferred to the last command use; the view keeps its own native
 * view, a later view has none, a command use fails, and the last release frees
 * nothing twice. A borrowed image refuses eviction without change. */
static void destroy_eviction(void) {
    doe_vk_context context = { .references = 2 };
    context.vk.vkCreateImageView = create_view;
    context.vk.vkDestroyImageView = count_destroy_view;
    context.vk.vkDestroyImage = count_destroy_image;
    context.vk.vkFreeMemory = count_free_memory;
    doe_vk_texture *texture = calloc(1, sizeof(*texture));
    assert(texture != NULL);
    *texture = (doe_vk_texture){ .context = &context, .references = 1, .subresource_count = 1,
        .initialized = calloc(1, 1), .image = 41, .memory = 42,
        .desc = { .dimension = DOE_VK_TEXTURE_2D, .format = DOE_VK_FORMAT_RGBA8_UNORM, .width = 4, .height = 4,
            .depth_or_layers = 1, .mip_levels = 1, .usage = DOE_VK_TEXTURE_SAMPLED } };
    const doe_vk_texture_view_desc view_desc = { DOE_VK_VIEW_2D, 0, 1, 0, 1, DOE_VK_ASPECT_ALL, 0, {0} };
    doe_vk_texture_view *held = NULL;
    assert(doe_vk_texture_view_create(texture, &view_desc, &held, NULL) == DOE_VK_OK && held->view == 77);
    texture->borrowed_image = true;
    assert(doe_vk_texture_evict(texture) == DOE_VK_BUSY && texture->memory == 42 && !texture->evicted);
    texture->borrowed_image = false;
    /* A command use (recorded, queued or running) defers the free to its release. */
    texture->command_uses = 2;
    assert(doe_vk_texture_evict(texture) == DOE_VK_OK && texture->evict_requested);
    assert(texture->image == 41 && destroyed_images == 0 && !texture->evicted);
    doe_vk_texture_use_released(texture);
    assert(texture->image == 41 && destroyed_images == 0);
    doe_vk_texture_use_released(texture);
    assert(destroyed_images == 1 && freed_memory == 1 && texture->image == 0 && texture->memory == 0);
    assert(doe_vk_texture_evict(texture) == DOE_VK_OK && destroyed_images == 1 && freed_memory == 1);
    doe_vk_texture_view *late = NULL;
    assert(doe_vk_texture_view_create(texture, &view_desc, &late, NULL) == DOE_VK_OK && late->view == 0);
    doe_vk_commands commands = { .context = &context };
    doe_vk_texture_use *use = NULL;
    assert(doe_vk_use_texture(&commands, texture, &use) == DOE_VK_INVALID_STATE && use == NULL);
    assert(texture->references == 3); /* owner, held view, late view */
    doe_vk_texture_release(texture);
    assert(texture->references == 2);
    doe_vk_texture_view_release(late);
    assert(destroyed_views == 0);
    doe_vk_texture_view_release(held);
    assert(destroyed_views == 1 && destroyed_images == 1 && freed_memory == 1 && context.references == 1);
}

int main(void) {
    format_admission();
    destroy_eviction();
    view_format_admission();
    cube_array_admission();
    sampler_anisotropy();
    bounds_and_pitch();
    queue_transfer_granularity();
    layout_and_initialization_transaction();
    submission_publication();
    puts("PASS texture last-byte/mip/layer/overflow checks, srgb/unorm view-format pair/creation/view admission with exact native view formats, exact view component swizzles, cube-array feature/compatibility/whole-cube view admission, speculative layout/initialization rollback, publication at accepted submission without completion overwrite, concurrent owner exclusion and failed output; destroy eviction frees once under held views, waits for the last command use, refuses borrowed/presentation images, and rejects later uses; sampler anisotropy feature gate, linear-filter rule and device-maximum clamp");
    return 0;
}
