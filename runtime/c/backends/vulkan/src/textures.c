/* SPDX-License-Identifier: MIT */
#include "texture_internal.h"
#include "../include/doe_vk_external.h"
#include <math.h>

uint32_t doe_vk_format_aspects(doe_vk_texture_format format) {
    switch (format) {
        case DOE_VK_FORMAT_D16_UNORM:
        case DOE_VK_FORMAT_D32_FLOAT: return VK_IMAGE_ASPECT_DEPTH_BIT;
        case DOE_VK_FORMAT_S8_UINT: return VK_IMAGE_ASPECT_STENCIL_BIT;
        case DOE_VK_FORMAT_D24_UNORM_S8_UINT:
        case DOE_VK_FORMAT_D32_FLOAT_S8_UINT:
            return VK_IMAGE_ASPECT_DEPTH_BIT | VK_IMAGE_ASPECT_STENCIL_BIT;
        default: return VK_IMAGE_ASPECT_COLOR_BIT;
    }
}

doe_vk_status doe_vk_texture_aspects(const doe_vk_texture *texture, doe_vk_texture_aspect aspect, uint32_t *out) {
    if (aspect != DOE_VK_ASPECT_ALL && aspect != DOE_VK_ASPECT_DEPTH && aspect != DOE_VK_ASPECT_STENCIL)
        return DOE_VK_INVALID_ARGUMENT;
    uint32_t aspects = doe_vk_format_aspects(texture->desc.format);
    uint32_t selected = aspect == DOE_VK_ASPECT_ALL ? aspects : (uint32_t)aspect;
    if ((selected & ~aspects) != 0) return DOE_VK_INVALID_ARGUMENT;
    *out = selected;
    return DOE_VK_OK;
}

static bool block_compressed(doe_vk_texture_format format) {
    return format >= DOE_VK_FORMAT_BC1_RGBA_UNORM && format <= DOE_VK_FORMAT_ASTC_12x12_SRGB;
}
_Static_assert((int)DOE_VK_FORMAT_RG11B10_UFLOAT == (int)VK_FORMAT_B10G11R11_UFLOAT_PACK32, "rg11b10");
_Static_assert((int)DOE_VK_FORMAT_R8_SNORM == (int)VK_FORMAT_R8_SNORM, "r8snorm");
_Static_assert((int)DOE_VK_FORMAT_R8_UINT == (int)VK_FORMAT_R8_UINT, "r8uint");
_Static_assert((int)DOE_VK_FORMAT_R8_SINT == (int)VK_FORMAT_R8_SINT, "r8sint");
_Static_assert((int)DOE_VK_FORMAT_RG8_SNORM == (int)VK_FORMAT_R8G8_SNORM, "rg8snorm");
_Static_assert((int)DOE_VK_FORMAT_RG8_UINT == (int)VK_FORMAT_R8G8_UINT, "rg8uint");
_Static_assert((int)DOE_VK_FORMAT_RG8_SINT == (int)VK_FORMAT_R8G8_SINT, "rg8sint");
_Static_assert((int)DOE_VK_FORMAT_R16_UNORM == (int)VK_FORMAT_R16_UNORM, "r16unorm");
_Static_assert((int)DOE_VK_FORMAT_R16_SNORM == (int)VK_FORMAT_R16_SNORM, "r16snorm");
_Static_assert((int)DOE_VK_FORMAT_RG16_UNORM == (int)VK_FORMAT_R16G16_UNORM, "rg16unorm");
_Static_assert((int)DOE_VK_FORMAT_RG16_SNORM == (int)VK_FORMAT_R16G16_SNORM, "rg16snorm");
_Static_assert((int)DOE_VK_FORMAT_RGBA16_UNORM == (int)VK_FORMAT_R16G16B16A16_UNORM, "rgba16unorm");
_Static_assert((int)DOE_VK_FORMAT_RGBA16_SNORM == (int)VK_FORMAT_R16G16B16A16_SNORM, "rgba16snorm");
_Static_assert((int)DOE_VK_FORMAT_R16_UINT == (int)VK_FORMAT_R16_UINT, "r16uint");
_Static_assert((int)DOE_VK_FORMAT_R16_SINT == (int)VK_FORMAT_R16_SINT, "r16sint");
_Static_assert((int)DOE_VK_FORMAT_RG16_UINT == (int)VK_FORMAT_R16G16_UINT, "rg16uint");
_Static_assert((int)DOE_VK_FORMAT_RG16_SINT == (int)VK_FORMAT_R16G16_SINT, "rg16sint");
_Static_assert((int)DOE_VK_FORMAT_RGB10A2_UNORM == (int)VK_FORMAT_A2B10G10R10_UNORM_PACK32, "rgb10a2unorm");
_Static_assert((int)DOE_VK_FORMAT_RGB10A2_UINT == (int)VK_FORMAT_A2B10G10R10_UINT_PACK32, "rgb10a2uint");
_Static_assert((int)DOE_VK_FORMAT_RGB9E5_UFLOAT == (int)VK_FORMAT_E5B9G9R9_UFLOAT_PACK32, "rgb9e5ufloat");
_Static_assert((int)DOE_VK_FORMAT_BC1_RGBA_UNORM == (int)VK_FORMAT_BC1_RGBA_UNORM_BLOCK, "bc1");
_Static_assert((int)DOE_VK_FORMAT_BC1_RGBA_SRGB == (int)VK_FORMAT_BC1_RGBA_SRGB_BLOCK, "bc1 srgb");
_Static_assert((int)DOE_VK_FORMAT_BC2_RGBA_UNORM == (int)VK_FORMAT_BC2_UNORM_BLOCK, "bc2");
_Static_assert((int)DOE_VK_FORMAT_BC2_RGBA_SRGB == (int)VK_FORMAT_BC2_SRGB_BLOCK, "bc2 srgb");
_Static_assert((int)DOE_VK_FORMAT_BC3_RGBA_UNORM == (int)VK_FORMAT_BC3_UNORM_BLOCK, "bc3");
_Static_assert((int)DOE_VK_FORMAT_BC3_RGBA_SRGB == (int)VK_FORMAT_BC3_SRGB_BLOCK, "bc3 srgb");
_Static_assert((int)DOE_VK_FORMAT_BC4_R_UNORM == (int)VK_FORMAT_BC4_UNORM_BLOCK, "bc4");
_Static_assert((int)DOE_VK_FORMAT_BC4_R_SNORM == (int)VK_FORMAT_BC4_SNORM_BLOCK, "bc4 snorm");
_Static_assert((int)DOE_VK_FORMAT_BC5_RG_UNORM == (int)VK_FORMAT_BC5_UNORM_BLOCK, "bc5");
_Static_assert((int)DOE_VK_FORMAT_BC5_RG_SNORM == (int)VK_FORMAT_BC5_SNORM_BLOCK, "bc5 snorm");
_Static_assert((int)DOE_VK_FORMAT_BC6H_RGB_UFLOAT == (int)VK_FORMAT_BC6H_UFLOAT_BLOCK, "bc6h");
_Static_assert((int)DOE_VK_FORMAT_BC6H_RGB_FLOAT == (int)VK_FORMAT_BC6H_SFLOAT_BLOCK, "bc6h float");
_Static_assert((int)DOE_VK_FORMAT_BC7_RGBA_UNORM == (int)VK_FORMAT_BC7_UNORM_BLOCK, "bc7");
_Static_assert((int)DOE_VK_FORMAT_BC7_RGBA_SRGB == (int)VK_FORMAT_BC7_SRGB_BLOCK, "bc7 srgb");

uint32_t doe_vk_format_block_extent(doe_vk_texture_format format, uint32_t axis) {
    if (format >= DOE_VK_FORMAT_ASTC_4x4_UNORM && format <= DOE_VK_FORMAT_ASTC_12x12_SRGB) {
        static const uint8_t extents[][2] = {
            {4,4}, {5,4}, {5,5}, {6,5}, {6,6}, {8,5}, {8,6},
            {8,8}, {10,5}, {10,6}, {10,8}, {10,10}, {12,10}, {12,12}
        };
        return axis < 2 ? extents[((unsigned)format - DOE_VK_FORMAT_ASTC_4x4_UNORM) / 2][axis] : 1;
    }
    return block_compressed(format) ? 4 : 1;
}

/* Bytes of one texel block (one texel for uncompressed formats). */
static uint32_t texel_bytes(doe_vk_texture_format format) {
    switch (format) {
        case DOE_VK_FORMAT_ETC2_RGB8_UNORM: return 8;
        case DOE_VK_FORMAT_ETC2_RGB8_SRGB: return 8;
        case DOE_VK_FORMAT_ETC2_RGB8A1_UNORM: return 8;
        case DOE_VK_FORMAT_ETC2_RGB8A1_SRGB: return 8;
        case DOE_VK_FORMAT_ETC2_RGBA8_UNORM: return 16;
        case DOE_VK_FORMAT_ETC2_RGBA8_SRGB: return 16;
        case DOE_VK_FORMAT_EAC_R11_UNORM: return 8;
        case DOE_VK_FORMAT_EAC_R11_SNORM: return 8;
        case DOE_VK_FORMAT_EAC_RG11_UNORM: return 16;
        case DOE_VK_FORMAT_EAC_RG11_SNORM: return 16;
        case DOE_VK_FORMAT_ASTC_4x4_UNORM: return 16;
        case DOE_VK_FORMAT_ASTC_4x4_SRGB: return 16;
        case DOE_VK_FORMAT_ASTC_5x4_UNORM: return 16;
        case DOE_VK_FORMAT_ASTC_5x4_SRGB: return 16;
        case DOE_VK_FORMAT_ASTC_5x5_UNORM: return 16;
        case DOE_VK_FORMAT_ASTC_5x5_SRGB: return 16;
        case DOE_VK_FORMAT_ASTC_6x5_UNORM: return 16;
        case DOE_VK_FORMAT_ASTC_6x5_SRGB: return 16;
        case DOE_VK_FORMAT_ASTC_6x6_UNORM: return 16;
        case DOE_VK_FORMAT_ASTC_6x6_SRGB: return 16;
        case DOE_VK_FORMAT_ASTC_8x5_UNORM: return 16;
        case DOE_VK_FORMAT_ASTC_8x5_SRGB: return 16;
        case DOE_VK_FORMAT_ASTC_8x6_UNORM: return 16;
        case DOE_VK_FORMAT_ASTC_8x6_SRGB: return 16;
        case DOE_VK_FORMAT_ASTC_8x8_UNORM: return 16;
        case DOE_VK_FORMAT_ASTC_8x8_SRGB: return 16;
        case DOE_VK_FORMAT_ASTC_10x5_UNORM: return 16;
        case DOE_VK_FORMAT_ASTC_10x5_SRGB: return 16;
        case DOE_VK_FORMAT_ASTC_10x6_UNORM: return 16;
        case DOE_VK_FORMAT_ASTC_10x6_SRGB: return 16;
        case DOE_VK_FORMAT_ASTC_10x8_UNORM: return 16;
        case DOE_VK_FORMAT_ASTC_10x8_SRGB: return 16;
        case DOE_VK_FORMAT_ASTC_10x10_UNORM: return 16;
        case DOE_VK_FORMAT_ASTC_10x10_SRGB: return 16;
        case DOE_VK_FORMAT_ASTC_12x10_UNORM: return 16;
        case DOE_VK_FORMAT_ASTC_12x10_SRGB: return 16;
        case DOE_VK_FORMAT_ASTC_12x12_UNORM: return 16;
        case DOE_VK_FORMAT_ASTC_12x12_SRGB: return 16;
        case DOE_VK_FORMAT_BC1_RGBA_UNORM:
        case DOE_VK_FORMAT_BC1_RGBA_SRGB:
        case DOE_VK_FORMAT_BC4_R_UNORM:
        case DOE_VK_FORMAT_BC4_R_SNORM: return 8;
        case DOE_VK_FORMAT_BC2_RGBA_UNORM:
        case DOE_VK_FORMAT_BC2_RGBA_SRGB:
        case DOE_VK_FORMAT_BC3_RGBA_UNORM:
        case DOE_VK_FORMAT_BC3_RGBA_SRGB:
        case DOE_VK_FORMAT_BC5_RG_UNORM:
        case DOE_VK_FORMAT_BC5_RG_SNORM:
        case DOE_VK_FORMAT_BC6H_RGB_UFLOAT:
        case DOE_VK_FORMAT_BC6H_RGB_FLOAT:
        case DOE_VK_FORMAT_BC7_RGBA_UNORM:
        case DOE_VK_FORMAT_BC7_RGBA_SRGB: return 16;
        case DOE_VK_FORMAT_S8_UINT:
        case DOE_VK_FORMAT_R8_UNORM:
        case DOE_VK_FORMAT_R8_SNORM:
        case DOE_VK_FORMAT_R8_UINT:
        case DOE_VK_FORMAT_R8_SINT: return 1;
        case DOE_VK_FORMAT_RG8_UNORM:
        case DOE_VK_FORMAT_RG8_SNORM:
        case DOE_VK_FORMAT_RG8_UINT:
        case DOE_VK_FORMAT_RG8_SINT:
        case DOE_VK_FORMAT_R16_UNORM:
        case DOE_VK_FORMAT_R16_SNORM:
        case DOE_VK_FORMAT_R16_UINT:
        case DOE_VK_FORMAT_R16_SINT:
        case DOE_VK_FORMAT_D16_UNORM:
        case DOE_VK_FORMAT_R16_FLOAT: return 2;
        case DOE_VK_FORMAT_D32_FLOAT:
        case DOE_VK_FORMAT_D24_UNORM_S8_UINT:
        case DOE_VK_FORMAT_RGBA8_UNORM:
        case DOE_VK_FORMAT_RGBA8_SNORM:
        case DOE_VK_FORMAT_RGBA8_UINT:
        case DOE_VK_FORMAT_RGBA8_SINT:
        case DOE_VK_FORMAT_RGBA8_SRGB:
        case DOE_VK_FORMAT_BGRA8_UNORM:
        case DOE_VK_FORMAT_BGRA8_SRGB:
        case DOE_VK_FORMAT_RG16_FLOAT:
        case DOE_VK_FORMAT_R32_UINT:
        case DOE_VK_FORMAT_R32_SINT:
        case DOE_VK_FORMAT_R32_FLOAT:
        case DOE_VK_FORMAT_RG16_UNORM:
        case DOE_VK_FORMAT_RG16_SNORM:
        case DOE_VK_FORMAT_RG16_UINT:
        case DOE_VK_FORMAT_RG16_SINT:
        case DOE_VK_FORMAT_RGB10A2_UNORM:
        case DOE_VK_FORMAT_RGB10A2_UINT:
        case DOE_VK_FORMAT_RGB9E5_UFLOAT:
        case DOE_VK_FORMAT_RG11B10_UFLOAT: return 4;
        case DOE_VK_FORMAT_D32_FLOAT_S8_UINT:
        case DOE_VK_FORMAT_RGBA16_UNORM:
        case DOE_VK_FORMAT_RGBA16_SNORM:
        case DOE_VK_FORMAT_RGBA16_UINT:
        case DOE_VK_FORMAT_RGBA16_SINT:
        case DOE_VK_FORMAT_RGBA16_FLOAT:
        case DOE_VK_FORMAT_RG32_UINT:
        case DOE_VK_FORMAT_RG32_SINT:
        case DOE_VK_FORMAT_RG32_FLOAT: return 8;
        case DOE_VK_FORMAT_RGBA32_UINT:
        case DOE_VK_FORMAT_RGBA32_SINT:
        case DOE_VK_FORMAT_RGBA32_FLOAT: return 16;
    }
    return 0;
}

doe_vk_status doe_vk_texture_format_caps(doe_vk_context *context,
    doe_vk_texture_format format, doe_vk_format_caps *out) {
    if (context == NULL || out == NULL) return DOE_VK_INVALID_ARGUMENT;
    if (context->lost) return DOE_VK_DEVICE_LOST;
    uint32_t bytes = texel_bytes(format);
    if (bytes == 0) return DOE_VK_UNSUPPORTED;
    /* BC formats exist for this context only with textureCompressionBC enabled. */
    if (format >= DOE_VK_FORMAT_BC1_RGBA_UNORM && format <= DOE_VK_FORMAT_BC7_RGBA_SRGB &&
        !context->caps.texture_compression_bc) return DOE_VK_UNSUPPORTED;
    if (format >= DOE_VK_FORMAT_ETC2_RGB8_UNORM && format <= DOE_VK_FORMAT_EAC_RG11_SNORM &&
        !context->caps.texture_compression_etc2) return DOE_VK_UNSUPPORTED;
    if (format >= DOE_VK_FORMAT_ASTC_4x4_UNORM && format <= DOE_VK_FORMAT_ASTC_12x12_SRGB &&
        !context->caps.texture_compression_astc) return DOE_VK_UNSUPPORTED;
    VkFormatProperties properties = {0};
    context->vk.vkGetPhysicalDeviceFormatProperties(context->physical, (uint32_t)format, &properties);
    uint32_t flags = properties.optimalTilingFeatures;
    doe_vk_format_caps caps = {
        .texel_bytes = bytes,
        .block_width = doe_vk_format_block_extent(format, 0),
        .block_height = doe_vk_format_block_extent(format, 1),
        .sampled = (flags & VK_FORMAT_FEATURE_SAMPLED_IMAGE_BIT) != 0,
        .storage = (flags & VK_FORMAT_FEATURE_STORAGE_IMAGE_BIT) != 0,
        .color_attachment = (flags & VK_FORMAT_FEATURE_COLOR_ATTACHMENT_BIT) != 0,
        .blendable = (flags & VK_FORMAT_FEATURE_COLOR_ATTACHMENT_BLEND_BIT) != 0,
        .filterable = (flags & VK_FORMAT_FEATURE_SAMPLED_IMAGE_FILTER_LINEAR_BIT) != 0,
        .copy_src = (flags & VK_FORMAT_FEATURE_TRANSFER_SRC_BIT) != 0,
        .copy_dst = (flags & VK_FORMAT_FEATURE_TRANSFER_DST_BIT) != 0,
        .depth_stencil_attachment = (flags & VK_FORMAT_FEATURE_DEPTH_STENCIL_ATTACHMENT_BIT) != 0,
        .aspects = doe_vk_format_aspects(format)
    };
    if (caps.color_attachment || caps.depth_stencil_attachment) {
        doe_vk_status status = doe_vk_attachment_samples(context, format, &caps.attachment_sample_counts);
        if (status != DOE_VK_OK) return status;
    }
    if (caps.sampled && caps.copy_src && caps.copy_dst && caps.aspects == VK_IMAGE_ASPECT_COLOR_BIT) {
        VkImageFormatProperties volume;
        const doe_vk_texture_desc probe = {.dimension = DOE_VK_TEXTURE_3D, .format = format,
            .usage = DOE_VK_TEXTURE_SAMPLED | DOE_VK_TEXTURE_COPY_SRC | DOE_VK_TEXTURE_COPY_DST};
        caps.volume = context->vk.vkGetPhysicalDeviceImageFormatProperties(context->physical, (uint32_t)format,
            (uint32_t)probe.dimension, VK_IMAGE_TILING_OPTIMAL, probe.usage, 0, &volume) == 0;
    }
    *out = caps;
    return DOE_VK_OK;
}

static doe_vk_status validate_texture(doe_vk_context *context,
    const doe_vk_texture_desc *desc, uint32_t *bytes) {
    if (desc == NULL || desc->dimension < DOE_VK_TEXTURE_1D || desc->dimension > DOE_VK_TEXTURE_3D ||
        desc->width == 0 || desc->height == 0 || desc->depth_or_layers == 0 ||
        desc->mip_levels == 0 || desc->usage == 0 || (desc->usage & ~UINT32_C(63)) != 0)
        return DOE_VK_INVALID_ARGUMENT;
    uint32_t samples = doe_vk_samples(desc->sample_count);
    if (samples > 64 || (samples & (samples - 1)) != 0) return DOE_VK_INVALID_ARGUMENT;
    /* Multisample images: one 2D attachment, optionally also sampled (shader
     * textureLoad per sample) and image-to-image copied; never storage. The
     * native image-format query below checks the exact combined sample support. */
    const uint32_t attachment = desc->usage &
        ~(uint32_t)(DOE_VK_TEXTURE_SAMPLED | DOE_VK_TEXTURE_COPY_SRC | DOE_VK_TEXTURE_COPY_DST);
    if (samples != 1 && (desc->dimension != DOE_VK_TEXTURE_2D || desc->mip_levels != 1 ||
        desc->depth_or_layers != 1 || desc->cube_compatible ||
        (attachment != DOE_VK_TEXTURE_COLOR_ATTACHMENT && attachment != DOE_VK_TEXTURE_DEPTH_STENCIL_ATTACHMENT)))
        return DOE_VK_UNSUPPORTED;
    *bytes = texel_bytes(desc->format);
    if (*bytes == 0) return DOE_VK_UNSUPPORTED;
    if (desc->view_format_count != 0 && desc->view_formats == NULL) return DOE_VK_INVALID_ARGUMENT;
    for (uint32_t i = 0; i < desc->view_format_count; ++i) {
        if (desc->view_formats[i] == desc->format) continue;
        if (desc->view_formats[i] != doe_vk_srgb_pair(desc->format) || doe_vk_srgb_pair(desc->format) == 0) return DOE_VK_UNSUPPORTED;
    }
    bool depth_stencil = doe_vk_format_aspects(desc->format) != VK_IMAGE_ASPECT_COLOR_BIT;
    const uint32_t depth_usage = DOE_VK_TEXTURE_DEPTH_STENCIL_ATTACHMENT |
        DOE_VK_TEXTURE_COPY_SRC | DOE_VK_TEXTURE_COPY_DST | DOE_VK_TEXTURE_SAMPLED;
    if (depth_stencil && (desc->dimension != DOE_VK_TEXTURE_2D || (desc->usage & ~depth_usage) != 0 ||
        (desc->cube_compatible && !(desc->usage & DOE_VK_TEXTURE_SAMPLED))))
        return DOE_VK_UNSUPPORTED;
    if (!depth_stencil && (desc->usage & DOE_VK_TEXTURE_DEPTH_STENCIL_ATTACHMENT))
        return DOE_VK_INVALID_ARGUMENT;
    const VkPhysicalDeviceLimits *limits = &context->properties.limits;
    uint32_t max_dimension = limits->maxImageDimension2D;
    uint32_t largest = desc->width > desc->height ? desc->width : desc->height;
    if (desc->dimension == DOE_VK_TEXTURE_1D) {
        if (desc->height != 1) return DOE_VK_INVALID_ARGUMENT;
        max_dimension = limits->maxImageDimension1D;
    } else if (desc->dimension == DOE_VK_TEXTURE_3D) {
        max_dimension = limits->maxImageDimension3D;
        if (desc->depth_or_layers > max_dimension) return DOE_VK_UNSUPPORTED;
        if (desc->depth_or_layers > largest) largest = desc->depth_or_layers;
    }
    if (desc->width > max_dimension || desc->height > max_dimension ||
        (desc->dimension != DOE_VK_TEXTURE_3D && desc->depth_or_layers > limits->maxImageArrayLayers))
        return DOE_VK_UNSUPPORTED;
    uint32_t mips = 0;
    for (uint32_t value = largest; value != 0; value >>= 1) ++mips;
    if (desc->mip_levels > mips) return DOE_VK_INVALID_ARGUMENT;
    if (desc->cube_compatible && (desc->dimension != DOE_VK_TEXTURE_2D ||
        desc->width != desc->height || desc->depth_or_layers < 6)) return DOE_VK_INVALID_ARGUMENT;
    if (desc->cube_compatible && desc->width > limits->maxImageDimensionCube) return DOE_VK_UNSUPPORTED;
    doe_vk_format_caps caps;
    doe_vk_status status = doe_vk_texture_format_caps(context, desc->format, &caps);
    if (status != DOE_VK_OK) return status;
    if (((desc->usage & DOE_VK_TEXTURE_SAMPLED) && !caps.sampled) ||
        ((desc->usage & DOE_VK_TEXTURE_STORAGE) && !caps.storage) ||
        ((desc->usage & DOE_VK_TEXTURE_COLOR_ATTACHMENT) && !caps.color_attachment) ||
        ((desc->usage & DOE_VK_TEXTURE_DEPTH_STENCIL_ATTACHMENT) && !caps.depth_stencil_attachment) ||
        ((desc->usage & DOE_VK_TEXTURE_COPY_SRC) && !caps.copy_src) ||
        ((desc->usage & DOE_VK_TEXTURE_COPY_DST) && !caps.copy_dst)) return DOE_VK_UNSUPPORTED;
    /* 2D views of 3D slices (render attachments) are core from Vulkan 1.1. */
    if (doe_vk_texture_slice_renderable(desc) && context->caps.api_version < VK_API_VERSION_1_1)
        return DOE_VK_UNSUPPORTED;
    VkImageFormatProperties image;
    status = doe_vk_image_format_properties(context, desc, &image);
    if (status != DOE_VK_OK) return status;
    uint32_t depth = desc->dimension == DOE_VK_TEXTURE_3D ? desc->depth_or_layers : 1;
    uint32_t layers = desc->dimension == DOE_VK_TEXTURE_3D ? 1 : desc->depth_or_layers;
    if (desc->width > image.maxExtent.width || desc->height > image.maxExtent.height ||
        depth > image.maxExtent.depth || layers > image.maxArrayLayers || desc->mip_levels > image.maxMipLevels ||
        !(image.sampleCounts & samples)) return DOE_VK_UNSUPPORTED;
    return DOE_VK_OK;
}

doe_vk_status doe_vk_texture_create(doe_vk_context *context,
    const doe_vk_texture_desc *desc, doe_vk_texture **out, doe_vk_error *error) {
    if (context == NULL || out == NULL) return doe_vk_fail(DOE_VK_INVALID_ARGUMENT, "texture descriptor", error);
    if (context->lost) return doe_vk_fail(DOE_VK_DEVICE_LOST, "texture context", error);
    uint32_t bytes = 0;
    doe_vk_status status = validate_texture(context, desc, &bytes);
    if (status != DOE_VK_OK) return doe_vk_fail(status, "texture admission", error);
    doe_vk_texture *texture = calloc(1, sizeof(*texture));
    if (texture == NULL) return doe_vk_fail(DOE_VK_OUT_OF_MEMORY, "texture owner", error);
    status = doe_vk_context_retain(context);
    if (status != DOE_VK_OK) {
        free(texture);
        return doe_vk_fail(status, "texture context retain", error);
    }
    texture->context = context;
    texture->references = 1;
    texture->desc = *desc;
    texture->desc.sample_count = doe_vk_samples(desc->sample_count);
    texture->texel_bytes = bytes;
    for (uint32_t i = 0; i < desc->view_format_count; ++i)
        if (desc->view_formats[i] != desc->format) {
            texture->view_formats[0] = desc->format;
            texture->view_formats[1] = desc->view_formats[i];
            texture->view_format_count = 2;
        }
    /* The descriptor's borrowed list does not outlive creation. */
    texture->desc.view_formats = NULL;
    texture->desc.view_format_count = 0;
    const VkImageFormatListCreateInfo format_list = {
        .sType = VK_STRUCTURE_TYPE_IMAGE_FORMAT_LIST_CREATE_INFO,
        .viewFormatCount = texture->view_format_count, .pViewFormats = (const uint32_t *)texture->view_formats
    };
    uint64_t layers = desc->dimension == DOE_VK_TEXTURE_3D ? 1 : desc->depth_or_layers;
    uint64_t subresources = layers * desc->mip_levels;
    if (subresources > SIZE_MAX) {
        status = doe_vk_fail(DOE_VK_OUT_OF_MEMORY, "texture subresource state", error);
        goto failed;
    }
    texture->subresource_count = (size_t)subresources;
    texture->initialized = calloc(texture->subresource_count, 1);
    if (texture->initialized == NULL) {
        status = doe_vk_fail(DOE_VK_OUT_OF_MEMORY, "texture subresource state", error);
        goto failed;
    }
    const VkImageCreateInfo image = {
        .sType = VK_STRUCTURE_TYPE_IMAGE_CREATE_INFO,
        .pNext = texture->view_format_count != 0 ? &format_list : NULL,
        .flags = (desc->cube_compatible ? VK_IMAGE_CREATE_CUBE_COMPATIBLE_BIT : 0) |
            (texture->view_format_count != 0 ? VK_IMAGE_CREATE_MUTABLE_FORMAT_BIT : 0) |
            (doe_vk_texture_slice_renderable(desc) ? VK_IMAGE_CREATE_2D_ARRAY_COMPATIBLE_BIT : 0),
        .imageType = (uint32_t)desc->dimension,
        .format = (uint32_t)desc->format,
        .extent = { desc->width, desc->height, desc->dimension == DOE_VK_TEXTURE_3D ? desc->depth_or_layers : 1 },
        .mipLevels = desc->mip_levels,
        .arrayLayers = desc->dimension == DOE_VK_TEXTURE_3D ? 1 : desc->depth_or_layers,
        .samples = texture->desc.sample_count,
        .tiling = VK_IMAGE_TILING_OPTIMAL,
        .usage = desc->usage,
        .initialLayout = VK_IMAGE_LAYOUT_UNDEFINED
    };
    status = doe_vk_result(context, context->vk.vkCreateImage(context->device, &image, NULL, &texture->image), "vkCreateImage", error);
    if (status != DOE_VK_OK) goto failed;
    VkMemoryRequirements requirements = {0};
    context->vk.vkGetImageMemoryRequirements(context->device, texture->image, &requirements);
    if (requirements.size == 0) {
        status = doe_vk_fail(DOE_VK_NATIVE_FAILURE, "image memory requirements", error);
        goto failed;
    }
    uint32_t index = 0;
    status = doe_vk_memory_type(&context->memory, requirements.memoryTypeBits,
        VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT, 0, &index);
    if (status != DOE_VK_OK) {
        (void)doe_vk_fail(status, "image memory type", error);
        goto failed;
    }
    const VkMemoryAllocateInfo allocate = {
        .sType = VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO,
        .allocationSize = requirements.size,
        .memoryTypeIndex = index
    };
    status = doe_vk_result(context, context->vk.vkAllocateMemory(context->device, &allocate, NULL, &texture->memory), "vkAllocateMemory image", error);
    if (status != DOE_VK_OK) goto failed;
    texture->memory_bytes = requirements.size;
    status = doe_vk_result(context, context->vk.vkBindImageMemory(context->device, texture->image, texture->memory, 0), "vkBindImageMemory", error);
    if (status != DOE_VK_OK) goto failed;
    *out = texture;
    return doe_vk_fail(DOE_VK_OK, "texture ready", error);
failed:
    doe_vk_texture_release(texture);
    return status;
}

doe_vk_status doe_vk_texture_retain(doe_vk_texture *texture) {
    if (texture == NULL) return DOE_VK_INVALID_ARGUMENT;
    if (texture->references == UINT32_MAX) return DOE_VK_OUT_OF_MEMORY;
    ++texture->references;
    return DOE_VK_OK;
}

void doe_vk_texture_release(doe_vk_texture *texture) {
    if (texture == NULL || --texture->references != 0) return;
    doe_vk_context *context = texture->context;
    if (texture->image != 0 && !texture->borrowed_image) context->vk.vkDestroyImage(context->device, texture->image, NULL);
    if (texture->memory != 0) context->vk.vkFreeMemory(context->device, texture->memory, NULL);
    if (texture->imported) {
        texture->external_acquired = false;
        doe_vk_texture_external_reset(texture);
    }
    free(texture->initialized);
    free(texture);
    doe_vk_context_release(context);
}

static void free_image(doe_vk_texture *texture) {
    doe_vk_context *context = texture->context;
    doe_vk_descriptor_evict(context, texture);
    if (texture->image != 0) context->vk.vkDestroyImage(context->device, texture->image, NULL);
    texture->image = 0;
    if (texture->memory != 0) context->vk.vkFreeMemory(context->device, texture->memory, NULL);
    texture->memory = 0;
    texture->evicted = true;
}

doe_vk_status doe_vk_texture_evict(doe_vk_texture *texture) {
    if (texture == NULL) return DOE_VK_INVALID_ARGUMENT;
    if (texture->borrowed_image || texture->imported || texture->external_owner != NULL) return DOE_VK_BUSY;
    if (texture->evicted) return DOE_VK_OK;
    if (texture->command_uses != 0) {
        texture->evict_requested = true;
        return DOE_VK_OK;
    }
    free_image(texture);
    return DOE_VK_OK;
}

uint64_t doe_vk_texture_held_bytes(const doe_vk_texture *texture) {
    return texture != NULL && !texture->evicted && texture->command_uses != 0 ? texture->memory_bytes : 0;
}

void doe_vk_texture_use_released(doe_vk_texture *texture) {
    if (--texture->command_uses == 0 && texture->evict_requested && !texture->evicted) free_image(texture);
}

static doe_vk_status validate_view(doe_vk_texture *texture, const doe_vk_texture_view_desc *desc,
    uint32_t *aspects, doe_vk_texture_format *format) {
    if (desc == NULL) return DOE_VK_INVALID_ARGUMENT;
    *format = desc->format != 0 ? desc->format : texture->desc.format;
    if (*format != texture->desc.format &&
        (texture->view_format_count == 0 || *format != texture->view_formats[1])) return DOE_VK_INVALID_ARGUMENT;
    if (doe_vk_texture_aspects(texture, desc->aspect, aspects) != DOE_VK_OK ||
        desc->dimension < DOE_VK_VIEW_1D || desc->dimension > DOE_VK_VIEW_CUBE_ARRAY ||
        desc->mip_count == 0 || desc->layer_count == 0 ||
        !doe_vk_range(texture->desc.mip_levels, desc->base_mip, desc->mip_count)) return DOE_VK_INVALID_ARGUMENT;
    if (texture->borrowed_image && !texture->external_alive) return DOE_VK_INVALID_STATE;
    if (texture->content_status != DOE_VK_OK) return texture->content_status;
    uint32_t layers = texture->desc.dimension == DOE_VK_TEXTURE_3D ? 1 : texture->desc.depth_or_layers;
    /* A 2D view of one slice of a 3D mip is a render attachment only: its
     * layer is the depth slice (2D_ARRAY_COMPATIBLE image, Vulkan 1.1). */
    const bool slice = texture->desc.dimension == DOE_VK_TEXTURE_3D && desc->dimension == DOE_VK_VIEW_2D;
    if (slice) {
        uint32_t depth = texture->desc.depth_or_layers >> desc->base_mip;
        if (!doe_vk_texture_slice_renderable(&texture->desc) || desc->mip_count != 1 ||
            doe_vk_texture_view_swizzled_desc(desc)) return DOE_VK_INVALID_ARGUMENT;
        layers = depth != 0 ? depth : 1;
    }
    if (!doe_vk_range(layers, desc->base_layer, desc->layer_count)) return DOE_VK_INVALID_ARGUMENT;
    if (slice) {
    } else if (texture->desc.dimension == DOE_VK_TEXTURE_1D) {
        if (desc->dimension != DOE_VK_VIEW_1D && desc->dimension != DOE_VK_VIEW_1D_ARRAY)
            return DOE_VK_INVALID_ARGUMENT;
    } else if (texture->desc.dimension == DOE_VK_TEXTURE_3D) {
        if (desc->dimension != DOE_VK_VIEW_3D) return DOE_VK_INVALID_ARGUMENT;
    } else if (desc->dimension != DOE_VK_VIEW_2D && desc->dimension != DOE_VK_VIEW_2D_ARRAY &&
        desc->dimension != DOE_VK_VIEW_CUBE && desc->dimension != DOE_VK_VIEW_CUBE_ARRAY) return DOE_VK_INVALID_ARGUMENT;
    if (desc->dimension == DOE_VK_VIEW_CUBE_ARRAY) {
        if (!texture->context->caps.image_cube_array) return DOE_VK_UNSUPPORTED;
        if (!texture->desc.cube_compatible || desc->layer_count % 6 != 0) return DOE_VK_INVALID_ARGUMENT;
    }
    if (desc->dimension == DOE_VK_VIEW_CUBE && (!texture->desc.cube_compatible || desc->layer_count != 6))
        return DOE_VK_INVALID_ARGUMENT;
    if ((desc->dimension == DOE_VK_VIEW_1D || desc->dimension == DOE_VK_VIEW_2D || desc->dimension == DOE_VK_VIEW_3D) && desc->layer_count != 1)
        return DOE_VK_INVALID_ARGUMENT;
    for (uint32_t i = 0; i < 4; ++i)
        if (desc->swizzle[i] < DOE_VK_SWIZZLE_IDENTITY || desc->swizzle[i] > DOE_VK_SWIZZLE_A) return DOE_VK_INVALID_ARGUMENT;
    return DOE_VK_OK;
}

_Static_assert((int)DOE_VK_SWIZZLE_IDENTITY == (int)VK_COMPONENT_SWIZZLE_IDENTITY, "swizzle identity");
_Static_assert((int)DOE_VK_SWIZZLE_ZERO == (int)VK_COMPONENT_SWIZZLE_ZERO, "swizzle zero");
_Static_assert((int)DOE_VK_SWIZZLE_ONE == (int)VK_COMPONENT_SWIZZLE_ONE, "swizzle one");
_Static_assert((int)DOE_VK_SWIZZLE_R == (int)VK_COMPONENT_SWIZZLE_R, "swizzle r");
_Static_assert((int)DOE_VK_SWIZZLE_G == (int)VK_COMPONENT_SWIZZLE_G, "swizzle g");
_Static_assert((int)DOE_VK_SWIZZLE_B == (int)VK_COMPONENT_SWIZZLE_B, "swizzle b");
_Static_assert((int)DOE_VK_SWIZZLE_A == (int)VK_COMPONENT_SWIZZLE_A, "swizzle a");

bool doe_vk_texture_view_swizzled_desc(const doe_vk_texture_view_desc *desc) {
    for (uint32_t i = 0; i < 4; ++i) if (desc->swizzle[i] != DOE_VK_SWIZZLE_IDENTITY) return true;
    return false;
}

bool doe_vk_texture_view_swizzled(const doe_vk_texture_view *view) {
    return doe_vk_texture_view_swizzled_desc(&view->desc);
}

bool doe_vk_texture_slice_renderable(const doe_vk_texture_desc *desc) {
    return desc->dimension == DOE_VK_TEXTURE_3D && (desc->usage & DOE_VK_TEXTURE_COLOR_ATTACHMENT) != 0;
}

uint32_t doe_vk_texture_view_usage(const doe_vk_texture_view *view) {
    const doe_vk_texture_desc *parent = &view->texture->desc;
    /* Only the linear member of a storable sRGB/unorm pair admits storage.
     * Its alternate view still admits the parent's sampled/attachment usages. */
    if (view->desc.format && view->desc.format != parent->format)
        return parent->usage & ~(uint32_t)DOE_VK_TEXTURE_STORAGE;
    return parent->usage;
}

bool doe_vk_texture_view_is_slice(const doe_vk_texture_view *view) {
    return view->texture->desc.dimension == DOE_VK_TEXTURE_3D && view->desc.dimension == DOE_VK_VIEW_2D;
}

doe_vk_status doe_vk_texture_view_create(doe_vk_texture *texture,
    const doe_vk_texture_view_desc *desc, doe_vk_texture_view **out, doe_vk_error *error) {
    if (texture == NULL || out == NULL) return doe_vk_fail(DOE_VK_INVALID_ARGUMENT, "texture view descriptor", error);
    if (texture->context->lost) return doe_vk_fail(DOE_VK_DEVICE_LOST, "texture view context", error);
    uint32_t aspects = 0;
    doe_vk_texture_format format = 0;
    doe_vk_status status = validate_view(texture, desc, &aspects, &format);
    if (status != DOE_VK_OK) return doe_vk_fail(status, "texture view admission", error);
    doe_vk_texture_view *view = calloc(1, sizeof(*view));
    if (view == NULL) return doe_vk_fail(DOE_VK_OUT_OF_MEMORY, "texture view owner", error);
    status = doe_vk_texture_retain(texture);
    if (status != DOE_VK_OK) {
        free(view);
        return doe_vk_fail(status, "texture view parent retain", error);
    }
    view->texture = texture;
    view->references = 1;
    view->desc = *desc;
    view->aspects = aspects;
    view->format = format;
    const VkImageViewUsageCreateInfo usage = {
        .sType = VK_STRUCTURE_TYPE_IMAGE_VIEW_USAGE_CREATE_INFO,
        .usage = doe_vk_texture_view_usage(view)
    };
    const VkImageViewCreateInfo info = {
        .pNext = usage.usage != texture->desc.usage ? &usage : NULL,
        .sType = VK_STRUCTURE_TYPE_IMAGE_VIEW_CREATE_INFO,
        .image = texture->image,
        .viewType = (uint32_t)desc->dimension,
        .format = (uint32_t)format,
        .components = { (uint32_t)desc->swizzle[0], (uint32_t)desc->swizzle[1], (uint32_t)desc->swizzle[2],
            (uint32_t)desc->swizzle[3] },
        .subresourceRange = { aspects, desc->base_mip, desc->mip_count, desc->base_layer, desc->layer_count }
    };
    doe_vk_context *context = texture->context;
    /* WebGPU admits views of any texture; one without sampled, storage or
     * attachment usage can never be bound or rendered (both check usage), and
     * Vulkan forbids an image view of it, so it has no native view. */
    const uint32_t viewable = DOE_VK_TEXTURE_SAMPLED | DOE_VK_TEXTURE_STORAGE |
        DOE_VK_TEXTURE_COLOR_ATTACHMENT | DOE_VK_TEXTURE_DEPTH_STENCIL_ATTACHMENT;
    /* A view of a destroyed (evicted) texture has no image to view; every use
     * of it is rejected. */
    if (!(usage.usage & viewable) || texture->evicted) {
        *out = view;
        return doe_vk_fail(DOE_VK_OK, "texture view ready without a native view", error);
    }
    status = doe_vk_result(context, context->vk.vkCreateImageView(context->device, &info, NULL, &view->view), "vkCreateImageView", error);
    if (status != DOE_VK_OK) {
        doe_vk_texture_view_release(view);
        return status;
    }
    *out = view;
    return doe_vk_fail(DOE_VK_OK, "texture view ready", error);
}

doe_vk_status doe_vk_texture_view_slice_create(doe_vk_texture_view *volume, uint32_t slice,
    doe_vk_texture_view **out, doe_vk_error *error) {
    if (volume == NULL || volume->desc.dimension != DOE_VK_VIEW_3D || volume->desc.mip_count != 1)
        return doe_vk_fail(DOE_VK_INVALID_ARGUMENT, "3D slice view source", error);
    doe_vk_texture_view_desc desc = volume->desc;
    desc.dimension = DOE_VK_VIEW_2D;
    desc.base_layer = slice;
    desc.layer_count = 1;
    desc.format = volume->format;
    return doe_vk_texture_view_create(volume->texture, &desc, out, error);
}

doe_vk_status doe_vk_texture_view_retain(doe_vk_texture_view *view) {
    if (view == NULL) return DOE_VK_INVALID_ARGUMENT;
    if (view->references == UINT32_MAX) return DOE_VK_OUT_OF_MEMORY;
    ++view->references;
    return DOE_VK_OK;
}

void doe_vk_texture_view_release(doe_vk_texture_view *view) {
    if (view == NULL || --view->references != 0) return;
    doe_vk_texture *texture = view->texture;
    doe_vk_context *context = texture->context;
    doe_vk_descriptor_evict(context, view);
    if (view->view != 0) context->vk.vkDestroyImageView(context->device, view->view, NULL);
    free(view);
    doe_vk_texture_release(texture);
}

doe_vk_status doe_vk_sampler_create(doe_vk_context *context,
    const doe_vk_sampler_desc *desc, doe_vk_sampler **out, doe_vk_error *error) {
    if (context == NULL || desc == NULL || out == NULL ||
        desc->min_filter < DOE_VK_FILTER_NEAREST || desc->min_filter > DOE_VK_FILTER_LINEAR ||
        desc->mag_filter < DOE_VK_FILTER_NEAREST || desc->mag_filter > DOE_VK_FILTER_LINEAR ||
        desc->mipmap_filter < DOE_VK_FILTER_NEAREST || desc->mipmap_filter > DOE_VK_FILTER_LINEAR ||
        desc->address_u < DOE_VK_ADDRESS_REPEAT || desc->address_u > DOE_VK_ADDRESS_CLAMP ||
        desc->address_v < DOE_VK_ADDRESS_REPEAT || desc->address_v > DOE_VK_ADDRESS_CLAMP ||
        desc->address_w < DOE_VK_ADDRESS_REPEAT || desc->address_w > DOE_VK_ADDRESS_CLAMP ||
        !isfinite(desc->min_lod) || !isfinite(desc->max_lod) || desc->min_lod < 0 ||
        desc->max_lod < desc->min_lod || desc->compare_operation > 7 ||
        (desc->max_anisotropy > 1 && (desc->min_filter != DOE_VK_FILTER_LINEAR ||
            desc->mag_filter != DOE_VK_FILTER_LINEAR || desc->mipmap_filter != DOE_VK_FILTER_LINEAR)))
        return doe_vk_fail(DOE_VK_INVALID_ARGUMENT, "sampler descriptor", error);
    if (context->lost) return doe_vk_fail(DOE_VK_DEVICE_LOST, "sampler context", error);
    const bool anisotropic = desc->max_anisotropy > 1;
    if (anisotropic && !context->caps.sampler_anisotropy)
        return doe_vk_fail(DOE_VK_UNSUPPORTED, "samplerAnisotropy not enabled", error);
    float anisotropy = anisotropic ? (float)desc->max_anisotropy : 1.0f;
    if (anisotropy > context->caps.max_sampler_anisotropy && anisotropic) anisotropy = context->caps.max_sampler_anisotropy;
    doe_vk_sampler *sampler = calloc(1, sizeof(*sampler));
    if (sampler == NULL) return doe_vk_fail(DOE_VK_OUT_OF_MEMORY, "sampler owner", error);
    doe_vk_status status = doe_vk_context_retain(context);
    if (status != DOE_VK_OK) {
        free(sampler);
        return doe_vk_fail(status, "sampler context retain", error);
    }
    sampler->context = context;
    sampler->references = 1;
    const VkSamplerCreateInfo create = {
        .sType = VK_STRUCTURE_TYPE_SAMPLER_CREATE_INFO,
        .magFilter = (uint32_t)desc->mag_filter,
        .minFilter = (uint32_t)desc->min_filter,
        .mipmapMode = (uint32_t)desc->mipmap_filter,
        .addressModeU = (uint32_t)desc->address_u,
        .addressModeV = (uint32_t)desc->address_v,
        .addressModeW = (uint32_t)desc->address_w,
        .anisotropyEnable = anisotropic,
        .maxAnisotropy = anisotropy,
        .compareEnable = desc->compare_enabled,
        .compareOp = desc->compare_operation,
        .minLod = desc->min_lod,
        .maxLod = desc->max_lod
    };
    status = doe_vk_result(context, context->vk.vkCreateSampler(context->device, &create, NULL, &sampler->sampler), "vkCreateSampler", error);
    if (status != DOE_VK_OK) {
        doe_vk_sampler_release(sampler);
        return status;
    }
    *out = sampler;
    return doe_vk_fail(DOE_VK_OK, "sampler ready", error);
}

doe_vk_status doe_vk_sampler_retain(doe_vk_sampler *sampler) {
    if (sampler == NULL) return DOE_VK_INVALID_ARGUMENT;
    if (sampler->references == UINT32_MAX) return DOE_VK_OUT_OF_MEMORY;
    ++sampler->references;
    return DOE_VK_OK;
}

void doe_vk_sampler_release(doe_vk_sampler *sampler) {
    if (sampler == NULL || --sampler->references != 0) return;
    doe_vk_context *context = sampler->context;
    doe_vk_descriptor_evict(context, sampler);
    if (sampler->sampler != 0) context->vk.vkDestroySampler(context->device, sampler->sampler, NULL);
    free(sampler);
    doe_vk_context_release(context);
}
