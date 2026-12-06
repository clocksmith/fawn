// Typed Node transport for images, views, samplers and buffer/image copies.
// Images stay in GENERAL after one whole-image UNDEFINED transition per image.
struct FormatInfo {
    uint32_t aspects = 0, bytes = 0;
};
FormatInfo format_info(uint32_t format) {
    switch (format) {
    case 9: case 10: case 13: case 14: return {1, 1};
    case 16: case 17: case 20: case 21: case 74: case 75: case 76: return {1, 2};
    case 37: case 38: case 41: case 42: case 43: case 44: case 50: case 64: case 68: case 122: case 123:
    case 81: case 82: case 83: case 98: case 99: case 100: return {1, 4};
    case 95: case 96: case 97: case 101: case 102: case 103: return {1, 8};
    case 107: case 108: case 109: return {1, 16};
    case 124: case 125: case 126: return {VK_IMAGE_ASPECT_DEPTH_BIT, 0};
    case 127: return {VK_IMAGE_ASPECT_STENCIL_BIT, 0};
    case 129: case 130: return {VK_IMAGE_ASPECT_DEPTH_BIT | VK_IMAGE_ASPECT_STENCIL_BIT, 0};
    default: return {};
    }
}
uint32_t copy_bytes(uint32_t format, uint32_t aspect) {
    const auto info = format_info(format);
    if (aspect == VK_IMAGE_ASPECT_COLOR_BIT) return info.aspects == 1 ? info.bytes : 0;
    if (!(info.aspects & aspect)) return 0;
    if (aspect == VK_IMAGE_ASPECT_STENCIL_BIT) return 1;
    if (aspect == VK_IMAGE_ASPECT_DEPTH_BIT) return format == 124 ? 2 : format == 126 || format == 130 ? 4 : 0;
    return 0;
}
uint32_t mip_extent(uint32_t size, uint32_t level) { return std::max(1u, size >> level); }
// range: aspect, base mip, mip count, base layer, layer count.
void check_range(const Entry &image, const uint32_t *r) {
    const uint32_t aspects = format_info(image.format).aspects;
    require(r[0] && (r[0] & aspects) == r[0] && r[2] && r[1] < image.mips && r[2] <= image.mips - r[1] && r[4] &&
                r[3] < image.layers && r[4] <= image.layers - r[3],
            "invalid image subresource range");
}
bool whole_image(const Entry &image, const uint32_t *r) {
    return r[0] == format_info(image.format).aspects && r[1] == 0 && r[2] == image.mips && r[3] == 0 &&
           r[4] == image.layers;
}
bool image_ready(const Entry &record, const Entry &image, Id id) {
    return image.phase || std::find(record.initializeImages.begin(), record.initializeImages.end(), id) !=
                              record.initializeImages.end();
}

napi_value texture_operation(Call &c, Op op) {
    switch (op) {
    case texture_image: {
        const Id deviceId = c.big(0);
        auto gpu = c.native<VkPhysicalDevice>(c.get(deviceId, Device).parent, Gpu);
        const uint32_t *d = c.words(1, 9);
        const uint32_t type = d[0], format = d[1], width = d[2], height = d[3], extra = d[4], mips = d[5],
                       samples = d[6], usage = d[7], flags = d[8];
        const auto info = format_info(format);
        const uint32_t attach = info.aspects == 1 ? VK_IMAGE_USAGE_COLOR_ATTACHMENT_BIT
                                                  : VK_IMAGE_USAGE_DEPTH_STENCIL_ATTACHMENT_BIT;
        const uint32_t allowed = VK_IMAGE_USAGE_TRANSFER_SRC_BIT | VK_IMAGE_USAGE_TRANSFER_DST_BIT |
                                 VK_IMAGE_USAGE_SAMPLED_BIT | attach |
                                 (info.aspects == 1 ? VK_IMAGE_USAGE_STORAGE_BIT : 0);
        uint32_t largest = std::max(width, height), levels = 0;
        if (type == VK_IMAGE_TYPE_3D) largest = std::max(largest, extra);
        while (largest >> levels) ++levels;
        require(info.aspects && type <= VK_IMAGE_TYPE_3D && width && height && extra && mips && mips <= levels &&
                    (type != VK_IMAGE_TYPE_1D || (height == 1 && extra == 1)) &&
                    (info.aspects == 1 || type == VK_IMAGE_TYPE_2D) && (usage & 3) == 3 && !(usage & ~allowed) &&
                    (samples == 1 || (samples == 4 && type == VK_IMAGE_TYPE_2D && mips == 1 && extra == 1 &&
                                      (usage & attach) && !(usage & VK_IMAGE_USAGE_STORAGE_BIT))) &&
                    (!(usage & attach) || (c.context.queueFlags & VK_QUEUE_GRAPHICS_BIT)) &&
                    (flags == 0 || (flags == VK_IMAGE_CREATE_CUBE_COMPATIBLE_BIT && type == VK_IMAGE_TYPE_2D &&
                                    width == height && extra >= 6)) &&
                    doe_vk_image_supported(gpu, d) == VK_SUCCESS,
                "invalid or unsupported image descriptor");
        auto result = MAKE(VkImage, 2, Image, deviceId, doe_vk_texture_image(DEVICE, d, out));
        if (const Id id = *c.ids(2, 1)) {
            auto &entry = c.get(id, Image);
            entry.imageUsage = usage;
            entry.width = width;
            entry.height = height;
            entry.depth = type == VK_IMAGE_TYPE_3D ? extra : 1;
            entry.layers = type == VK_IMAGE_TYPE_3D ? 1 : extra;
            entry.mips = mips;
            entry.samples = samples;
            entry.format = format;
            entry.imageType = type;
            entry.imageFlags = flags;
        }
        return result;
    }
    case image_requirements:
        doe_vk_image_requirements(DEVICE, NATIVE(VkImage, 1, Image), c.ids(2, 1), c.words(3, 1));
        return c.number(0);
    case image_allocate: {
        auto d = DEVICE;
        const auto image = NATIVE(VkImage, 1, Image);
        const uint64_t bytes = c.big(2);
        const uint32_t type = c.word(3);
        uint64_t expected;
        uint32_t bits;
        doe_vk_image_requirements(d, image, &expected, &bits);
        require(bytes == expected && type < 32 && (bits & (1u << type)), "invalid image memory requirements");
        const Id parent = c.big(1);
        auto value = c.make<VkDeviceMemory>(
            4, ImageMemory, c.big(0), [&](VkDeviceMemory *out) { return doe_vk_allocate(d, bytes, type, out); },
            bytes);
        if (const Id id = *c.ids(4, 1)) c.get(id, ImageMemory).imageOwner = parent;
        return value;
    }
    case bind_image: {
        const Id id = c.big(1), memory = c.big(2);
        auto &entry = c.get(id, Image);
        require(!entry.linked && c.get(memory, ImageMemory).imageOwner == id, "invalid image memory binding");
        auto result =
            doe_vk_bind_image(DEVICE, NATIVE(VkImage, 1, Image), NATIVE(VkDeviceMemory, 2, ImageMemory));
        if (result == VK_SUCCESS) entry.linked = memory;
        return c.number(result);
    }
    case texture_view: {
        const Id imageId = c.big(1);
        const auto &image = c.get(imageId, Image);
        const uint32_t *d = c.words(2, 7);
        const uint32_t viewType = d[0];
        const uint32_t r[5] = {d[2], d[3], d[4], d[5], d[6]};
        check_range(image, r);
        const bool layered = viewType == VK_IMAGE_VIEW_TYPE_2D_ARRAY || viewType == VK_IMAGE_VIEW_TYPE_CUBE ||
                             viewType == VK_IMAGE_VIEW_TYPE_CUBE_ARRAY;
        const bool cube = viewType == VK_IMAGE_VIEW_TYPE_CUBE || viewType == VK_IMAGE_VIEW_TYPE_CUBE_ARRAY;
        const bool compatible = (image.imageType == VK_IMAGE_TYPE_1D && viewType == VK_IMAGE_VIEW_TYPE_1D) ||
                                (image.imageType == VK_IMAGE_TYPE_3D && viewType == VK_IMAGE_VIEW_TYPE_3D) ||
                                (image.imageType == VK_IMAGE_TYPE_2D &&
                                 (viewType == VK_IMAGE_VIEW_TYPE_2D || layered));
        require(image.linked && compatible && d[1] == image.format && (layered || d[6] == 1) &&
                    (!cube || ((image.imageFlags & VK_IMAGE_CREATE_CUBE_COMPATIBLE_BIT) && d[6] % 6 == 0 &&
                               (viewType == VK_IMAGE_VIEW_TYPE_CUBE_ARRAY || d[6] == 6) &&
                               (viewType == VK_IMAGE_VIEW_TYPE_CUBE ||
                                (c.context.features & DOE_FEATURE_CUBE_ARRAY)))),
                "invalid image view descriptor");
        auto result =
            MAKE(VkImageView, 3, ImageView, imageId, doe_vk_texture_view(DEVICE, NATIVE(VkImage, 1, Image), d, out));
        if (const Id id = *c.ids(3, 1)) c.get(id, ImageView).range.assign(d, d + 7);
        return result;
    }
    case texture_sampler: {
        const uint32_t *d = c.words(1, 9);
        const float *lod = c.array<float>(2, napi_float32_array, 3);
        require(d[0] <= 1 && d[1] <= 1 && d[2] <= 1 && d[3] <= 2 && d[4] <= 2 && d[5] <= 2 && d[6] <= 1 &&
                    d[7] <= 7 && d[8] <= 1 && std::isfinite(lod[0]) && std::isfinite(lod[1]) && lod[0] >= 0 &&
                    lod[1] >= lod[0] && lod[2] >= 1 && lod[2] <= 16 &&
                    (!d[8] || (c.context.features & DOE_FEATURE_ANISOTROPY)),
                "invalid sampler descriptor");
        return MAKE(VkSampler, 3, Sampler, c.big(0), doe_vk_texture_sampler(DEVICE, d, lod, out));
    }
    case destroy_image:
    case destroy_view:
    case destroy_sampler:
    case free_image_memory: {
        auto d = DEVICE;
        const Id id = c.big(1);
        c.idle(id);
        if (op == destroy_image) doe_vk_destroy_image(d, c.native<VkImage>(id, Image));
        else if (op == destroy_view) doe_vk_destroy_view(d, c.native<VkImageView>(id, ImageView));
        else if (op == destroy_sampler) doe_vk_destroy_sampler(d, c.native<VkSampler>(id, Sampler));
        else doe_vk_free(d, c.native<VkDeviceMemory>(id, ImageMemory));
        c.context.objects.erase(id);
        return c.number(0);
    }
    default: break;
    }

    auto cmd = CMD;
    auto &record = c.get(c.big(0), Command);
    require(record.phase == 1, "command is not recording outside a render pass");
    const bool copy = op == copy_buffer_image;
    const Id id = c.big(copy ? 2 : 1);
    auto &image = c.get(id, Image);
    require(image.linked != 0, "unbound image");
    const auto native = c.native<VkImage>(id, Image);
    const bool ready = image_ready(record, image, id);
    if (op == subresource_barrier) {
        const uint32_t *d = c.words(2, 11);
        check_range(image, d + 6);
        const bool first = d[0] == VK_IMAGE_LAYOUT_UNDEFINED && d[1] == VK_IMAGE_LAYOUT_GENERAL && !ready &&
                           whole_image(image, d + 6) && d[4] == 0;
        const bool general = d[0] == VK_IMAGE_LAYOUT_GENERAL && d[1] == VK_IMAGE_LAYOUT_GENERAL && ready;
        require((first || general) && d[2] && d[3], "invalid image layout transition");
        record.refs.push_back(id);
        if (first) record.initializeImages.push_back(id);
        doe_vk_subresource_barrier(cmd, native, d);
    } else if (op == clear_image) {
        const uint32_t *r = c.words(2, 5);
        check_range(image, r);
        const bool color = r[0] == VK_IMAGE_ASPECT_COLOR_BIT;
        require(ready && (image.imageUsage & VK_IMAGE_USAGE_TRANSFER_DST_BIT) &&
                    (color || !(r[0] & VK_IMAGE_ASPECT_COLOR_BIT)),
                "image must be initialized and clearable");
        record.refs.push_back(id);
        doe_vk_clear_image(cmd, native, r);
    } else {
        const uint32_t upload = c.word(3);
        const uint32_t *d = c.words(4, 14);
        const Id buffer = c.big(1);
        const auto &b = c.get(buffer, Buffer);
        const uint64_t offset = static_cast<uint64_t>(d[0]) | static_cast<uint64_t>(d[1]) << 32;
        const uint32_t rowLength = d[2], imageHeight = d[3], aspect = d[4], mip = d[5], baseLayer = d[6],
                       layers = d[7], x = d[8], y = d[9], z = d[10], width = d[11], height = d[12], depth = d[13];
        const uint32_t texel = copy_bytes(image.format, aspect);
        const auto requiredUsage = upload ? VK_IMAGE_USAGE_TRANSFER_DST_BIT : VK_IMAGE_USAGE_TRANSFER_SRC_BIT;
        require(upload <= 1 && ready && texel && (image.imageUsage & requiredUsage) && image.samples == 1 &&
                    mip < image.mips && layers && baseLayer < image.layers && layers <= image.layers - baseLayer &&
                    width && height && depth && x <= mip_extent(image.width, mip) &&
                    width <= mip_extent(image.width, mip) - x && y <= mip_extent(image.height, mip) &&
                    height <= mip_extent(image.height, mip) - y && z <= mip_extent(image.depth, mip) &&
                    depth <= mip_extent(image.depth, mip) - z && rowLength >= width && imageHeight >= height &&
                    offset % 4 == 0 && offset % texel == 0 && b.linked,
                "invalid image copy region");
        const uint64_t slices = static_cast<uint64_t>(depth) * layers;
        const uint64_t span =
            (((slices - 1) * imageHeight + (height - 1)) * static_cast<uint64_t>(rowLength) + width) * texel;
        require(offset <= b.size && span <= b.size - offset, "image copy exceeds buffer");
        record.refs.push_back(id);
        record.refs.push_back(buffer);
        doe_vk_copy_buffer_image(cmd, c.native<VkBuffer>(buffer, Buffer), native, upload, d);
    }
    return c.number(0);
}
