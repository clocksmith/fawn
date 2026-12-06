// Typed Node transport for a single-mip RGBA8 2D image and its linear buffer copies.
napi_value texture_operation(Call &c, Op op) {
    switch (op) {
    case image:
    case render_image: {
        const uint32_t width = c.word(1), height = c.word(2);
        require(width && width <= 4096 && height && height <= 4096, "invalid image extent");
        const uint32_t usage = op == render_image ? c.word(3) : 7;
        const uint32_t renderUsage = VK_IMAGE_USAGE_TRANSFER_DST_BIT | VK_IMAGE_USAGE_COLOR_ATTACHMENT_BIT;
        if (op == render_image) {
            require((c.context.queueFlags & VK_QUEUE_GRAPHICS_BIT) && (usage & renderUsage) == renderUsage &&
                    !(usage & ~(renderUsage | VK_IMAGE_USAGE_SAMPLED_BIT | VK_IMAGE_USAGE_TRANSFER_SRC_BIT)),
                    "invalid RGBA8 render image usage or queue");
        }
        const int slot = op == render_image ? 4 : 3;
        auto result = MAKE(VkImage, slot, Image, c.big(0), doe_vk_render_image(DEVICE, width, height, usage, out));
        if (const Id id = *c.ids(slot, 1)) {
            auto &entry = c.get(id, Image);
            entry.imageUsage = usage;
            entry.width = width;
            entry.height = height;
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
        uint64_t expected; uint32_t bits;
        doe_vk_image_requirements(d, image, &expected, &bits);
        require(bytes == expected && type < 32 && (bits & (1u << type)), "invalid image memory requirements");
        const Id parent = c.big(1);
        auto value = c.make<VkDeviceMemory>(4, ImageMemory, c.big(0),
            [&](VkDeviceMemory *out) { return doe_vk_allocate(d, bytes, type, out); }, bytes);
        if (const Id id = *c.ids(4, 1)) c.get(id, ImageMemory).imageOwner = parent;
        return value;
    }
    case bind_image: {
        const Id id = c.big(1), memory = c.big(2);
        auto &entry = c.get(id, Image);
        require(!entry.linked && c.get(memory, ImageMemory).imageOwner == id, "invalid image memory binding");
        auto result = doe_vk_bind_image(DEVICE, NATIVE(VkImage, 1, Image), NATIVE(VkDeviceMemory, 2, ImageMemory));
        if (result == VK_SUCCESS) entry.linked = memory;
        return c.number(result);
    }
    case image_view: {
        require(c.get(c.big(1), Image).linked != 0, "unbound image");
        return MAKE(VkImageView, 2, ImageView, c.big(1), doe_vk_image_view(DEVICE, NATIVE(VkImage, 1, Image), out));
    }
    case sampler:
        return MAKE(VkSampler, 1, Sampler, c.big(0), doe_vk_sampler(DEVICE, out));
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
    require(record.phase == 1, "command is not recording");
    const bool copy = op == buffer_to_image || op == image_to_buffer;
    const Id id = c.big(copy ? 2 : 1);
    auto &image = c.get(id, Image);
    require(image.linked != 0, "unbound image");
    const auto native = c.native<VkImage>(id, Image);
    const bool initialized = image.phase != 0 ||
        std::find(record.initializeImages.begin(), record.initializeImages.end(), id) != record.initializeImages.end();
    if (op == image_barrier) {
        const uint32_t stage = c.word(5), access = c.word(7);
        const bool transfer = stage == VK_PIPELINE_STAGE_TRANSFER_BIT && access == VK_ACCESS_TRANSFER_WRITE_BIT;
        const bool color = stage == VK_PIPELINE_STAGE_COLOR_ATTACHMENT_OUTPUT_BIT &&
            access == VK_ACCESS_COLOR_ATTACHMENT_WRITE_BIT && (image.imageUsage & VK_IMAGE_USAGE_COLOR_ATTACHMENT_BIT);
        require(!initialized && c.word(2) == 0 && c.word(3) == 1 && c.word(4) == 1 &&
                c.word(6) == 0 && (transfer || color), "invalid initial image transition");
        record.refs.push_back(id);
        record.initializeImages.push_back(id);
        doe_vk_image_barrier(cmd, native, 0, 1, 1, stage, 0, access);
    } else if (op == clear_color) {
        require(initialized, "image must be in GENERAL layout");
        record.refs.push_back(id);
        doe_vk_clear_color(cmd, native);
    } else {
        const auto requiredUsage = op == buffer_to_image ? VK_IMAGE_USAGE_TRANSFER_DST_BIT : VK_IMAGE_USAGE_TRANSFER_SRC_BIT;
        require(copy && initialized && (image.imageUsage & requiredUsage), "invalid image copy layout or usage");
        const Id buffer = c.big(1);
        const auto &b = c.get(buffer, Buffer);
        const uint64_t offset = c.big(3);
        const uint32_t stride = c.word(4), x = c.word(5), y = c.word(6), width = c.word(7), height = c.word(8);
        require(width && height && x <= image.width && width <= image.width-x &&
            y <= image.height && height <= image.height-y && stride >= width &&
            offset % 4 == 0 && offset <= b.size && b.linked, "invalid image copy region");
        const uint64_t span = (static_cast<uint64_t>(height-1)*stride + width)*4;
        require(span <= b.size - offset, "image copy exceeds buffer");
        record.refs.push_back(id);
        record.refs.push_back(buffer);
        const auto issue = op == buffer_to_image ? doe_vk_buffer_to_image : doe_vk_image_to_buffer;
        issue(cmd, c.native<VkBuffer>(buffer, Buffer), native, offset, stride, x, y, width, height);
    }
    return c.number(0);
}
