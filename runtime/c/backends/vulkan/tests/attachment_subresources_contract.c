/* SPDX-License-Identifier: MIT
 * A pass that binds other mips or layers of an attachment's texture: only the
 * attached subresources change layout. A model of every subresource's layout
 * rejects a barrier that names the wrong one. */
#include "../src/render_internal.h"
#include <assert.h>
#include <stdio.h>

enum { MIPS = 3, LAYERS = 4 };
static uint32_t layouts[MIPS][LAYERS];
static unsigned image_barriers;

static void barrier(VkCommandBuffer command, VkFlags source, VkFlags destination, VkFlags flags,
    uint32_t memory_count, const void *memory, uint32_t buffer_count, const void *buffers,
    uint32_t image_count, const void *images) {
    (void)command; (void)source; (void)destination; (void)flags;
    (void)memory_count; (void)memory; (void)buffer_count; (void)buffers;
    const VkImageMemoryBarrier *image = images;
    for (uint32_t i = 0; i < image_count; ++i) {
        const VkImageSubresourceRange *range = &image[i].subresourceRange;
        for (uint32_t mip = range->baseMipLevel; mip < range->baseMipLevel + range->levelCount; ++mip)
            for (uint32_t layer = range->baseArrayLayer; layer < range->baseArrayLayer + range->layerCount; ++layer) {
                assert(mip < MIPS && layer < LAYERS && layouts[mip][layer] == image[i].oldLayout);
                layouts[mip][layer] = image[i].newLayout;
            }
        ++image_barriers;
    }
}
static VkResult create_pass(VkDevice device, const VkRenderPassCreateInfo *info,
    const VkAllocationCallbacks *allocator, VkRenderPass *out) {
    (void)device; (void)info; (void)allocator;
    *out = 1;
    return 0;
}
static VkResult create_framebuffer(VkDevice device, const VkFramebufferCreateInfo *info,
    const VkAllocationCallbacks *allocator, VkFramebuffer *out) {
    (void)device; (void)info; (void)allocator;
    *out = 2;
    return 0;
}
static void destroy_pass(VkDevice device, VkRenderPass pass, const VkAllocationCallbacks *allocator) {
    (void)device; (void)pass; (void)allocator;
}
static void destroy_framebuffer(VkDevice device, VkFramebuffer framebuffer, const VkAllocationCallbacks *allocator) {
    (void)device; (void)framebuffer; (void)allocator;
}

typedef struct fixture {
    doe_vk_context context;
    doe_vk_texture texture;
    uint8_t initialized[MIPS * LAYERS];
} fixture;

static void setup(fixture *f, doe_vk_texture_dimension dimension, doe_vk_texture_format format, uint32_t depth_or_layers) {
    *f = (fixture){.context = {.references = 1}};
    f->context.vk = (doe_vk_functions){.vkCmdPipelineBarrier = barrier, .vkCreateRenderPass = create_pass,
        .vkCreateFramebuffer = create_framebuffer, .vkDestroyRenderPass = destroy_pass,
        .vkDestroyFramebuffer = destroy_framebuffer};
    memset(f->initialized, (int)doe_vk_format_aspects(format), sizeof(f->initialized));
    f->texture = (doe_vk_texture){.context = &f->context, .references = 1, .image = 11,
        .layout = VK_IMAGE_LAYOUT_GENERAL, .subresource_count = MIPS * LAYERS, .initialized = f->initialized,
        .desc = {.dimension = dimension, .format = format, .width = 8, .height = 8,
            .depth_or_layers = depth_or_layers, .mip_levels = MIPS}};
    /* The bound views' descriptors already moved the whole image to GENERAL. */
    for (uint32_t mip = 0; mip < MIPS; ++mip) for (uint32_t layer = 0; layer < LAYERS; ++layer)
        layouts[mip][layer] = VK_IMAGE_LAYOUT_GENERAL;
    image_barriers = 0;
}
static doe_vk_texture_view view_of(fixture *f, uint32_t mip, uint32_t layer) {
    return (doe_vk_texture_view){.texture = &f->texture, .references = 1, .view = 3,
        .aspects = doe_vk_format_aspects(f->texture.desc.format), .format = f->texture.desc.format,
        .desc = {.dimension = DOE_VK_VIEW_2D, .base_mip = mip, .mip_count = 1, .base_layer = layer, .layer_count = 1}};
}
static doe_vk_commands *recording(fixture *f) {
    doe_vk_commands *commands = calloc(1, sizeof(*commands));
    assert(commands != NULL && doe_vk_context_retain(&f->context) == DOE_VK_OK);
    *commands = (doe_vk_commands){.context = &f->context, .state = DOE_VK_RECORDING, .uses_active = true};
    return commands;
}
/* Every subresource except the listed one is in `rest`. */
static void expect(uint32_t attached_mip, uint32_t attached_layer, uint32_t attached, uint32_t rest, uint32_t layers) {
    for (uint32_t mip = 0; mip < MIPS; ++mip) for (uint32_t layer = 0; layer < layers; ++layer)
        assert(layouts[mip][layer] == (mip == attached_mip && layer == attached_layer ? attached : rest));
}

static void color_level_and_layer(void) {
    fixture f;
    setup(&f, DOE_VK_TEXTURE_2D, DOE_VK_FORMAT_RGBA8_UNORM, LAYERS);
    doe_vk_texture_view target = view_of(&f, 1, 2);
    const doe_vk_render_pass_desc desc = {.color = &target};
    doe_vk_render_colors colors;
    assert(doe_vk_render_colors_normalize(&desc, &colors) == DOE_VK_OK);
    const doe_vk_render_bound bound = {.colors = 1};
    doe_vk_commands *commands = recording(&f);
    doe_vk_render_use *use = NULL;
    assert(doe_vk_render_attachments_prepare(commands, &desc, &colors, 4, 4, &bound, &use) == DOE_VK_OK);
    expect(1, 2, VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL, VK_IMAGE_LAYOUT_GENERAL, LAYERS);
    doe_vk_render_attachments_end(commands, use);
    expect(0, 0, VK_IMAGE_LAYOUT_GENERAL, VK_IMAGE_LAYOUT_GENERAL, LAYERS);
    assert(image_barriers == 2 && commands->textures->layout == VK_IMAGE_LAYOUT_GENERAL);
    /* Without a bound view the image moves whole, once, and stays there. */
    const doe_vk_render_bound none = {0};
    assert(doe_vk_render_attachments_prepare(commands, &desc, &colors, 4, 4, &none, &use) == DOE_VK_OK);
    doe_vk_render_attachments_end(commands, use);
    expect(0, 0, VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL, VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL, LAYERS);
    assert(image_barriers == 3);
    assert(doe_vk_commands_release(commands) == DOE_VK_OK && target.references == 1);
}

/* Two attached slices of one 3D mip are one subresource: it moves once. */
static void volume_slices(void) {
    fixture f;
    setup(&f, DOE_VK_TEXTURE_3D, DOE_VK_FORMAT_RGBA8_UNORM, LAYERS);
    doe_vk_texture_view slices[2] = {view_of(&f, 1, 0), view_of(&f, 1, 1)}, other = view_of(&f, 0, 0);
    assert(doe_vk_texture_views_overlap(&slices[0], &slices[1]) && !doe_vk_texture_views_overlap(&slices[0], &other));
    const doe_vk_render_pass_desc desc = {.color_attachment_count = 2,
        .color_attachments = {{.view = &slices[0]}, {.view = &slices[1]}}};
    doe_vk_render_colors colors;
    assert(doe_vk_render_colors_normalize(&desc, &colors) == DOE_VK_OK);
    const doe_vk_render_bound bound = {.colors = 3};
    doe_vk_commands *commands = recording(&f);
    doe_vk_render_use *use = NULL;
    assert(doe_vk_render_attachments_prepare(commands, &desc, &colors, 4, 4, &bound, &use) == DOE_VK_OK);
    expect(1, 0, VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL, VK_IMAGE_LAYOUT_GENERAL, 1);
    doe_vk_render_attachments_end(commands, use);
    expect(0, 0, VK_IMAGE_LAYOUT_GENERAL, VK_IMAGE_LAYOUT_GENERAL, 1);
    assert(image_barriers == 2);
    assert(doe_vk_commands_release(commands) == DOE_VK_OK);
}

static void depth_level(void) {
    fixture f;
    setup(&f, DOE_VK_TEXTURE_2D, DOE_VK_FORMAT_D32_FLOAT_S8_UINT, 1);
    doe_vk_texture_view target = view_of(&f, 2, 0);
    const doe_vk_render_pass_desc desc = {.depth_stencil = &target};
    const doe_vk_render_colors colors = {0};
    const doe_vk_render_bound other_level = {.depth_stencil = true}, same_level = {.depth_stencil_sampled = true};
    doe_vk_commands *commands = recording(&f);
    doe_vk_render_use *use = NULL;
    assert(doe_vk_render_attachments_prepare(commands, &desc, &colors, 2, 2, &other_level, &use) == DOE_VK_OK);
    expect(2, 0, VK_IMAGE_LAYOUT_DEPTH_STENCIL_ATTACHMENT_OPTIMAL, VK_IMAGE_LAYOUT_GENERAL, 1);
    doe_vk_render_attachments_end(commands, use);
    /* Read-only aspects sampled in their own pass keep the image in GENERAL. */
    assert(doe_vk_render_attachments_prepare(commands, &desc, &colors, 2, 2, &same_level, &use) == DOE_VK_OK);
    expect(0, 0, VK_IMAGE_LAYOUT_GENERAL, VK_IMAGE_LAYOUT_GENERAL, 1);
    doe_vk_render_attachments_end(commands, use);
    expect(0, 0, VK_IMAGE_LAYOUT_GENERAL, VK_IMAGE_LAYOUT_GENERAL, 1);
    assert(doe_vk_commands_release(commands) == DOE_VK_OK);
}

int main(void) {
    color_level_and_layer();
    volume_slices();
    depth_level();
    puts("PASS attachment subresources: a color level and layer, two slices of one 3D mip and a depth level move "
        "alone beside bound subresources and rejoin their image; no GPU");
    return 0;
}
