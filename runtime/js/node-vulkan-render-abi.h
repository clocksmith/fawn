// Fixed single-color render pass calls for the Node Vulkan transport.
napi_value render_operation(Call &c, Op op) {
    switch (op) {
    case render_pass: {
        const auto load = c.word(1), store = c.word(2), layout = c.word(3);
        require((c.context.queueFlags & VK_QUEUE_GRAPHICS_BIT) &&
                    (load == VK_ATTACHMENT_LOAD_OP_CLEAR || load == VK_ATTACHMENT_LOAD_OP_LOAD) &&
                    (store == VK_ATTACHMENT_STORE_OP_STORE || store == VK_ATTACHMENT_STORE_OP_DONT_CARE) &&
                    layout == VK_IMAGE_LAYOUT_GENERAL,
                "unsupported color render pass descriptor");
        return MAKE(VkRenderPass, 4, RenderPass, c.big(0), doe_vk_render_pass(DEVICE, load, store, layout, out));
    }
    case framebuffer: {
        const Id pass = c.big(1), view = c.big(2);
        const auto nativePass = c.native<VkRenderPass>(pass, RenderPass);
        const auto nativeView = c.native<VkImageView>(view, ImageView);
        const auto &image = c.get(c.get(view, ImageView).parent, Image);
        const auto width = c.word(3), height = c.word(4);
        require((image.imageUsage & VK_IMAGE_USAGE_COLOR_ATTACHMENT_BIT) && image.linked &&
                    width == image.width && height == image.height,
                "framebuffer requires a bound color attachment of the matching extent");
        auto result = MAKE(VkFramebuffer, 5, Framebuffer, c.big(0),
                           doe_vk_framebuffer(DEVICE, nativePass, nativeView, width, height, out));
        if (const Id id = *c.ids(5, 1)) {
            auto &fb = c.get(id, Framebuffer);
            fb.linked = pass;
            fb.refs.push_back(view);
        }
        return result;
    }
    case begin_render: {
        auto cmd = CMD;
        auto &record = c.get(c.big(0), Command);
        const Id pass = c.big(1), fb = c.big(2);
        const auto nativePass = c.native<VkRenderPass>(pass, RenderPass);
        const auto nativeFramebuffer = c.native<VkFramebuffer>(fb, Framebuffer);
        const auto &frame = c.get(fb, Framebuffer);
        const Id imageId = c.get(frame.refs.at(0), ImageView).parent;
        const auto &image = c.get(imageId, Image);
        const bool initialized = image.phase || std::find(record.initializeImages.begin(),
            record.initializeImages.end(), imageId) != record.initializeImages.end();
        const auto width = c.word(3), height = c.word(4);
        const auto *color = c.array<float>(5, napi_float32_array, 4);
        require(record.phase == 1 && initialized && pass == frame.linked && width == image.width &&
                    height == image.height, "invalid render command state, framebuffer or extent");
        // The framebuffer retains its pass/view and the view retains its image.
        record.refs.push_back(fb);
        doe_vk_begin_render(cmd, nativePass, nativeFramebuffer, width, height, color);
        record.phase = 5;
        return c.number(0);
    }
    case end_render: {
        auto cmd = CMD;
        auto &record = c.get(c.big(0), Command);
        require(record.phase == 5, "no render pass is open");
        doe_vk_end_render(cmd);
        record.phase = 1;
        return c.number(0);
    }
    case destroy_framebuffer:
    case destroy_render_pass: {
        auto device = DEVICE;
        const Id id = c.big(1);
        c.idle(id);
        if (op == destroy_framebuffer) doe_vk_destroy_framebuffer(device, c.native<VkFramebuffer>(id, Framebuffer));
        else doe_vk_destroy_render_pass(device, c.native<VkRenderPass>(id, RenderPass));
        c.context.objects.erase(id);
        return c.number(0);
    }
    default: throw std::logic_error("unexpected Vulkan render operation");
    }
}
