/* SPDX-License-Identifier: MIT */
#include "internal.h"
#include "surface.h"
#include "metal_frontend.h"
#include "d3d12_frontend.h"
#include "d3d12_texture.h"
#include <stdlib.h>

void native_texture_release(void *userdata, void *handle)
{
    (void)userdata;
    native_texture *payload = handle;
    native_lock(payload->device);
    if (payload->device->backend.kind == WGPUBackendType_Metal) doe_mtl_texture_release(payload->metal);
    else if (payload->device->backend.kind == WGPUBackendType_D3D12) {
#if defined(_WIN32)
        doe_dx_texture_release(payload->d3d12);
#endif
    } else doe_vk_texture_release(payload->texture);
    native_unlock(payload->device);
    free(payload);
}

/* Pure public descriptor admission, shared by validation and creation. Native
 * allocation capabilities/failures remain backend construction obligations. */
static bool texture_descriptor_valid(native_device *device, const WGPUTextureDescriptor *descriptor)
{
    const WGPUChainedStruct *chain = descriptor ? descriptor->nextInChain : NULL;
    if (!descriptor || (chain && (chain->sType != WGPUSType_TextureBindingViewDimension || chain->next)) ||
        (descriptor->viewFormatCount && !descriptor->viewFormats)) {
        native_error(device, WGPUErrorType_Validation, "texture descriptor missing or unsupported");
        return false;
    }
    /* 3D BC textures need texture-compression-bc-sliced-3d as well. */
    if (descriptor && descriptor->dimension == WGPUTextureDimension_3D &&
        descriptor->format >= WGPUTextureFormat_BC1RGBAUnorm && descriptor->format <= WGPUTextureFormat_BC7RGBAUnormSrgb &&
        !native_feature_enabled(device, WGPUFeatureName_TextureCompressionBCSliced3D)) {
        native_error(device, WGPUErrorType_Validation, "3D BC textures need texture-compression-bc-sliced-3d");
        return false;
    }
    if (descriptor && descriptor->dimension == WGPUTextureDimension_3D) {
        bool etc2 = descriptor->format >= WGPUTextureFormat_ETC2RGB8Unorm &&
            descriptor->format <= WGPUTextureFormat_EACRG11Snorm;
        bool astc = descriptor->format >= WGPUTextureFormat_ASTC4x4Unorm &&
            descriptor->format <= WGPUTextureFormat_ASTC12x12UnormSrgb;
        if (etc2 || (astc && !native_feature_enabled(device, WGPUFeatureName_TextureCompressionASTCSliced3D))) {
            native_error(device, WGPUErrorType_Validation, "compressed 3D texture format or sliced-3d feature unsupported");
            return false;
        }
    }
    doe_resource_texture_desc desc = {
        .dimension=descriptor->dimension ? descriptor->dimension : WGPUTextureDimension_2D,
        .format=descriptor->format,.width=descriptor->size.width,.height=descriptor->size.height,
        .depth_or_layers=descriptor->size.depthOrArrayLayers,.mip_levels=descriptor->mipLevelCount,
        .samples=descriptor->sampleCount,.usage=descriptor->usage,
        .view_formats=descriptor->viewFormats,.view_format_count=descriptor->viewFormatCount};
    doe_resource_texture_limits limits = {device->backend.limits.maxTextureDimension1D,
        device->backend.limits.maxTextureDimension2D,device->backend.limits.maxTextureDimension3D,
        device->backend.limits.maxTextureArrayLayers};
    bool valid = doe_resource_texture_validate_with_features(&desc, &limits,
        device->resources.format_features) == DOE_RESOURCE_OK &&
        native_format_feature_enabled(device->features, desc.format);
    for (size_t i = 0; valid && i < desc.view_format_count; ++i)
        valid = native_format_feature_enabled(device->features, desc.view_formats[i]);
    doe_vk_texture_format unused;
    bool depth = native_depth_format(device->features, desc.format, &unused);
    if (valid && (desc.usage & WGPUTextureUsage_RenderAttachment) && !depth)
        valid = native_color_renderable(device->features, desc.format);
    if (!valid) native_error(device, WGPUErrorType_Validation, "texture shape, usage or optional format unsupported");
    return valid;
}

void wgpuDeviceValidateTextureDescriptor(WGPUDevice handle, const WGPUTextureDescriptor *descriptor)
{
    native_device *device = (native_device *)handle;
    if (device && !native_device_dead(device)) (void)texture_descriptor_valid(device, descriptor);
}

WGPUTexture wgpuDeviceCreateTexture(WGPUDevice handle, const WGPUTextureDescriptor *descriptor)
{
    native_device *device = (native_device *)handle;
    if (!device) return NULL;
    if (native_device_dead(device)) return native_lost_texture(device, descriptor);
    if (!texture_descriptor_valid(device, descriptor)) return NULL;
    if (device->backend.kind == WGPUBackendType_Metal) return native_metal_create_texture(device, descriptor);
    if (device->backend.kind == WGPUBackendType_D3D12) return native_d3d12_create_texture(device, descriptor);
    if (device->backend.kind != WGPUBackendType_Vulkan) {
        native_error(device, WGPUErrorType_Validation, "operation not yet composed for selected backend");
        return NULL;
    }
    /* Transient attachments are ordinary device-local attachments here; the
     * resource owner enforces their usage and clear/discard rules. */
    const WGPUTextureUsage supported = WGPUTextureUsage_CopySrc | WGPUTextureUsage_CopyDst |
        WGPUTextureUsage_TextureBinding | WGPUTextureUsage_StorageBinding | WGPUTextureUsage_RenderAttachment |
        WGPUTextureUsage_TransientAttachment;
    if (descriptor->usage & ~supported) {
        native_error(device, WGPUErrorType_Validation, "texture descriptor usage unsupported");
        return NULL;
    }
    /* viewFormats compatibility is the resource owner's rule; the backend owns
     * the native mutable-format list and admits only srgb/unorm pairs. */
    doe_vk_texture_format alternate_format = 0;
    for (size_t i = 0; i < descriptor->viewFormatCount; ++i) {
        if (descriptor->viewFormats[i] == descriptor->format) continue;
        if (!native_texture_format(device->features, descriptor->viewFormats[i], &alternate_format)) {
            native_error(device, WGPUErrorType_Validation, "texture format reinterpretation unsupported");
            return NULL;
        }
        break; /* Admission checked every element; only one distinct alternate is compatible. */
    }
    doe_resource_texture_desc desc = {
        .dimension=descriptor->dimension ? descriptor->dimension : WGPUTextureDimension_2D,
        .format=descriptor->format, .width=descriptor->size.width, .height=descriptor->size.height,
        .depth_or_layers=descriptor->size.depthOrArrayLayers, .mip_levels=descriptor->mipLevelCount,
        .samples=descriptor->sampleCount, .usage=descriptor->usage,
        .view_formats=descriptor->viewFormats, .view_format_count=descriptor->viewFormatCount
    };
    doe_resource_texture_limits limits = {device->backend.limits.maxTextureDimension1D,
        device->backend.limits.maxTextureDimension2D, device->backend.limits.maxTextureDimension3D,
        device->backend.limits.maxTextureArrayLayers};
    doe_vk_texture_desc native = {.width=desc.width, .height=desc.height,
        .depth_or_layers=desc.depth_or_layers, .mip_levels=desc.mip_levels,.sample_count=desc.samples,
        .usage=DOE_VK_TEXTURE_COPY_DST, /* Initialization is internal usage only. */
        .view_formats=alternate_format ? &alternate_format : NULL,.view_format_count=alternate_format ? 1u : 0u};
    const bool depth_stencil = native_depth_format(device->features, desc.format, &native.format);
    if (!depth_stencil && !native_texture_format(device->features, desc.format, &native.format)) {
        native_error(device, WGPUErrorType_Validation, "texture shape or format unsupported");
        return NULL;
    }
    switch (desc.dimension) {
    case WGPUTextureDimension_1D: native.dimension = DOE_VK_TEXTURE_1D; break;
    case WGPUTextureDimension_2D: native.dimension = DOE_VK_TEXTURE_2D; break;
    case WGPUTextureDimension_3D: native.dimension = DOE_VK_TEXTURE_3D; break;
    default: abort(); /* Canonical preflight admitted exactly these dimensions. */
    }
    native.cube_compatible = desc.dimension == WGPUTextureDimension_2D &&
        desc.width == desc.height && desc.depth_or_layers >= 6;
    if (depth_stencil) {
        /* Attachment, copy and sampled usage are admitted; per-format/aspect copy
         * direction and sample types belong to the resource owner. No storage. */
        if (desc.usage & WGPUTextureUsage_StorageBinding) {
            native_error(device, WGPUErrorType_Validation, "depth/stencil storage is unsupported");
            return NULL;
        }
        /* Attachments zero-initialize through real clears; copy-only images need
         * internal transfer-destination usage for their zero uploads instead. */
        native.usage = (desc.usage & WGPUTextureUsage_RenderAttachment) ?
            DOE_VK_TEXTURE_DEPTH_STENCIL_ATTACHMENT : DOE_VK_TEXTURE_COPY_DST;
        if (desc.usage & WGPUTextureUsage_CopyDst) native.usage |= DOE_VK_TEXTURE_COPY_DST;
        /* Cube compatibility only serves sampled cube views of depth. */
        if (!(desc.usage & WGPUTextureUsage_TextureBinding)) native.cube_compatible = false;
    }
    if (desc.samples > 1) {
        /* Resource validation requires RenderAttachment and rejects storage;
         * copy usage serves equal-count whole-subresource texture copies. */
        const WGPUTextureUsage extra = WGPUTextureUsage_TextureBinding | WGPUTextureUsage_CopySrc | WGPUTextureUsage_CopyDst |
            WGPUTextureUsage_TransientAttachment;
        if ((desc.usage & ~extra) != WGPUTextureUsage_RenderAttachment) {
            native_error(device, WGPUErrorType_Validation, "multisample textures need attachment usage and no storage");
            return NULL;
        }
        native.usage = depth_stencil ? DOE_VK_TEXTURE_DEPTH_STENCIL_ATTACHMENT : DOE_VK_TEXTURE_COLOR_ATTACHMENT;
        if (desc.usage & WGPUTextureUsage_CopyDst) native.usage |= DOE_VK_TEXTURE_COPY_DST;
        native.cube_compatible = false;
    }
    if (desc.usage & WGPUTextureUsage_CopySrc) native.usage |= DOE_VK_TEXTURE_COPY_SRC;
    if (desc.usage & WGPUTextureUsage_TextureBinding) native.usage |= DOE_VK_TEXTURE_SAMPLED;
    if (desc.usage & WGPUTextureUsage_StorageBinding) native.usage |= DOE_VK_TEXTURE_STORAGE;
    if (!depth_stencil && (desc.usage & WGPUTextureUsage_RenderAttachment)) native.usage |= DOE_VK_TEXTURE_COLOR_ATTACHMENT;
    native_texture *payload = calloc(1, sizeof(*payload));
    if (!payload) {
        native_error(device, WGPUErrorType_OutOfMemory, "texture payload allocation failed");
        return NULL;
    }
    payload->device = device;
    doe_resource_texture *texture = NULL;
    doe_vk_error error = {0};
    doe_vk_format_caps caps;
    native_lock(device);
    doe_vk_status status = native_device_status(device);
    native_failure failure = native_failure_status(native_from_vulkan(status));
    if (status == DOE_VK_OK) {
        failure = native_settle_routine(device).failure;
        status = native_to_vulkan(failure.status);
    }
    if (status == DOE_VK_OK) status = doe_vk_texture_format_caps(device->backend.value.vulkan.context, native.format, &caps);
    if (status == DOE_VK_OK) {
        status = doe_vk_texture_create(device->backend.value.vulkan.context, &native, &payload->texture, &error);
        failure = native_failure_vulkan(status, &error);
    }
    if (status == DOE_VK_OK) {
        failure = native_queue_texture_initialization(device, payload->texture, &native, &caps);
        status = native_to_vulkan(failure.status);
    }

    doe_resource_status adopted = DOE_RESOURCE_INVALID_ARGUMENT;
    if (status == DOE_VK_OK)
        adopted = doe_resource_texture_create(&device->resources, &desc, &limits,
            (doe_resource_native){payload, NULL, native_texture_release}, &texture);
    native_unlock(device);
    if (!texture) {
        native_texture_release(NULL, payload);
        char message[NATIVE_FAILURE_MESSAGE_CAPACITY];
        if (failure.status == NATIVE_OK) failure = native_failure_status(NATIVE_FAILURE);
        native_failure_format(&failure, "texture creation or proven zero initialization failed", message);
        native_error(device, status != DOE_VK_OK ? native_backend_error(status) : native_resource_error(adopted), message);

    } else native_label(device, texture, descriptor->label);
    return (WGPUTexture)texture;
}

void wgpuTextureAddRef(WGPUTexture texture) { doe_resource_texture_retain((doe_resource_texture *)texture); }
void wgpuTextureRelease(WGPUTexture texture)
{
    native_surface_release_hold hold = native_surface_hold_release((doe_resource_texture *)texture);
    doe_resource_texture_release((doe_resource_texture *)texture);
    native_surface_finish_release(hold);
}
#if defined(_WIN32)
/* Enough to tell large from small: the other levels and the alignment are left out. */
static uint64_t first_level_bytes(const doe_resource_texture *texture)
{
    const doe_resource_texture_desc *desc = doe_resource_texture_description(texture);
    doe_resource_format_properties format;
    if (doe_resource_format_properties_get(desc->format, UINT32_MAX, &format) != DOE_RESOURCE_OK) return 0;
    const uint64_t blocks = (uint64_t)((desc->width + format.block_width - 1) / format.block_width) *
        ((desc->height + format.block_height - 1) / format.block_height);
    return blocks * desc->depth_or_layers * desc->samples * format.block_bytes;
}
#endif

void wgpuTextureDestroy(WGPUTexture handle)
{
    doe_resource_texture *texture = (doe_resource_texture *)handle;
    native_device *device = doe_resource_texture_device(texture);
    if (!device) return;
    native_lock(device);
    doe_resource_texture_destroy(texture);
    /* WebGPU destroy() frees the texture's memory once work using it is done,
     * even while views exist; later uses fail validation (destroyed) and backend
     * recording (evicted). Progress retires finished work without consuming its
     * first failure, which a later public operation reports; the backend then
     * frees at once or when the texture's last command use retires (unknown
     * completion keeps that use). A borrowed (surface) image stays until the
     * last release (BUSY). */
    native_texture *payload = doe_resource_texture_native(texture);
    native_failure flushed = {.status = NATIVE_OK};
    if (device->backend.kind == WGPUBackendType_Vulkan && payload) {
        /* A texture still in the unsubmitted initialization batch would keep
         * its memory until the next submission: submit the batch now, without
         * waiting, so that use retires with the queue's work. */
        flushed = native_flush_initialization(device);
        native_progress_pending(device);
        if (doe_vk_texture_held_bytes(payload->texture) >= NATIVE_RELEASE_SOON_BYTES) native_hand_over_quietly(device);
        doe_vk_status evicted = doe_vk_texture_evict(payload->texture);
        if (evicted != DOE_VK_OK && evicted != DOE_VK_BUSY) abort();
    } else if (device->backend.kind == WGPUBackendType_Metal && payload && payload->metal) {
        /* Metal views share their parent's storage: the backend releases the
         * texture and its native views together, now or when the recording
         * that owns the texture retires. Polling first retires finished work. */
        native_progress_pending(device);
        doe_mtl_status evicted = doe_mtl_texture_evict(payload->metal);
        if (evicted != DOE_MTL_OK && evicted != DOE_MTL_BUSY) abort();
#if defined(_WIN32)
    } else if (device->backend.kind == WGPUBackendType_D3D12 && payload && payload->d3d12 && !payload->shared_memory) {
        native_progress_pending(device);
        native_d3d12_release_soon(device, doe_dx_texture_owner(payload->d3d12), first_level_bytes(texture));
        doe_dx_status evicted = doe_dx_texture_evict(payload->d3d12);
        if (evicted != DOE_DX_OK && evicted != DOE_DX_BUSY) abort();
#endif
    }
    native_unlock(device);
    if (flushed.status != NATIVE_OK) {
        char message[NATIVE_FAILURE_MESSAGE_CAPACITY];
        native_failure_format(&flushed, "texture initialization submission at destroy failed", message);
        native_error(device, native_result_error(flushed.status), message);
    }
}
void wgpuTextureSetLabel(WGPUTexture texture, WGPUStringView label)
{
    native_label(doe_resource_texture_device((doe_resource_texture *)texture), texture, label);
}
uint32_t wgpuTextureGetWidth(WGPUTexture texture)
{
    const doe_resource_texture_desc *desc = doe_resource_texture_description((doe_resource_texture *)texture);
    return desc ? desc->width : 0;
}
uint32_t wgpuTextureGetHeight(WGPUTexture texture)
{
    const doe_resource_texture_desc *desc = doe_resource_texture_description((doe_resource_texture *)texture);
    return desc ? desc->height : 0;
}
uint32_t wgpuTextureGetDepthOrArrayLayers(WGPUTexture texture)
{
    const doe_resource_texture_desc *desc = doe_resource_texture_description((doe_resource_texture *)texture);
    return desc ? desc->depth_or_layers : 0;
}
uint32_t wgpuTextureGetMipLevelCount(WGPUTexture texture)
{
    const doe_resource_texture_desc *desc = doe_resource_texture_description((doe_resource_texture *)texture);
    return desc ? desc->mip_levels : 0;
}
uint32_t wgpuTextureGetSampleCount(WGPUTexture texture)
{
    const doe_resource_texture_desc *desc = doe_resource_texture_description((doe_resource_texture *)texture);
    return desc ? desc->samples : 0;
}
WGPUTextureDimension wgpuTextureGetDimension(WGPUTexture texture)
{
    const doe_resource_texture_desc *desc = doe_resource_texture_description((doe_resource_texture *)texture);
    return desc ? desc->dimension : WGPUTextureDimension_Undefined;
}
WGPUTextureFormat wgpuTextureGetFormat(WGPUTexture texture)
{
    const doe_resource_texture_desc *desc = doe_resource_texture_description((doe_resource_texture *)texture);
    return desc ? desc->format : WGPUTextureFormat_Undefined;
}
WGPUTextureUsage wgpuTextureGetUsage(WGPUTexture texture)
{
    const doe_resource_texture_desc *desc = doe_resource_texture_description((doe_resource_texture *)texture);
    return desc ? desc->usage : WGPUTextureUsage_None;
}
/* Core-mode semantics: the compatibility textureBindingViewDimension is not
 * retained when texture views are flexible, so every texture reports Undefined
 * (matching the reference core implementation), never a guessed default. */
WGPUTextureViewDimension wgpuTextureGetTextureBindingViewDimension(WGPUTexture texture)
{
    (void)texture;
    return WGPUTextureViewDimension_Undefined;
}
