// Graphics render pass, framebuffer, pipeline and draw calls for the Node Vulkan transport.
// Each call checks registry ownership, attachment compatibility and command state before
// forwarding one Vulkan call. Robust buffer access bounds GPU-addressed vertex fetches.
bool vertex_format(uint32_t format) {
    switch (format) {
    case 16: case 17: case 20: case 21: case 37: case 38: case 41: case 42: case 64:
    case 77: case 78: case 81: case 82: case 83: case 91: case 92: case 95: case 96: case 97:
    case 98: case 99: case 100: case 101: case 102: case 103: case 104: case 105: case 106:
    case 107: case 108: case 109: return true;
    default: return false;
    }
}

// Pass and pipeline compatibility: color count, then format and samples per color, then depth.
std::vector<uint32_t> pass_signature(const uint32_t *attachments, uint32_t count, const uint32_t *refs,
                                     uint32_t colors) {
    std::vector<uint32_t> signature{colors};
    for (uint32_t i = 0; i <= colors; ++i) {
        const uint32_t ref = refs[i == colors ? 2 * colors : i];
        if (ref == VK_ATTACHMENT_UNUSED) signature.insert(signature.end(), {0, 0});
        else {
            require(ref < count, "attachment reference out of range");
            signature.insert(signature.end(), {attachments[6 * ref], attachments[6 * ref + 1]});
        }
    }
    return signature;
}

void require_draw_state(Call &c, Entry &record, bool indexed) {
    require(record.phase == 5 && record.linked, "draw needs an open render pass and graphics pipeline");
    const auto &pipeline = c.get(record.linked, Pipeline);
    require(pipeline.point == VK_PIPELINE_BIND_POINT_GRAPHICS, "bound pipeline is not a graphics pipeline");
    const auto &layout = c.get(pipeline.linked, Layout);
    require_sets(c, record, layout);
    for (const auto slot : pipeline.attachments)
        require(record.vertex.count(slot), "vertex buffer slot is unbound");
    require(!indexed || record.index, "index buffer is unbound");
}

napi_value render_operation(Call &c, Op op) {
    switch (op) {
    case graphics_pass: {
        const auto count = c.word(2), colors = c.word(4);
        require((c.context.queueFlags & VK_QUEUE_GRAPHICS_BIT) && count && count <= 17 && colors <= 8,
                "unsupported render pass shape or queue");
        const uint32_t *attachments = c.words(1, count * 6);
        const uint32_t *refs = c.words(3, colors * 2 + 1);
        for (uint32_t i = 0; i < count; ++i) {
            const uint32_t *a = attachments + 6 * i;
            require(format_info(a[0]).aspects && (a[1] == 1 || a[1] == 4) && a[2] <= 2 && a[3] <= 1 && a[4] <= 2 &&
                        a[5] <= 1,
                    "invalid render pass attachment");
        }
        std::vector<bool> referenced(count, false);
        for (uint32_t i = 0; i < 2 * colors + 1; ++i) {
            if (refs[i] == VK_ATTACHMENT_UNUSED) continue;
            require(refs[i] < count && !referenced[refs[i]], "invalid or repeated attachment reference");
            referenced[refs[i]] = true;
            const auto aspects = format_info(attachments[6 * refs[i]]).aspects;
            require(i == 2 * colors ? aspects != VK_IMAGE_ASPECT_COLOR_BIT : aspects == VK_IMAGE_ASPECT_COLOR_BIT,
                    "attachment aspect does not match its reference");
            if (i >= colors && i < 2 * colors) {
                const uint32_t source = refs[i - colors];
                require(source != VK_ATTACHMENT_UNUSED && attachments[6 * source + 1] == 4 &&
                            attachments[6 * refs[i] + 1] == 1 && attachments[6 * source] == attachments[6 * refs[i]],
                        "invalid resolve attachment");
            }
        }
        uint32_t samples = 0;
        for (uint32_t i = 0; i < count; ++i) require(referenced[i], "unreferenced attachment");
        for (uint32_t i = 0; i < 2 * colors + 1; ++i) {
            if (refs[i] == VK_ATTACHMENT_UNUSED || (i >= colors && i < 2 * colors)) continue;
            const uint32_t value = attachments[6 * refs[i] + 1];
            require(!samples || samples == value, "attachment sample counts differ");
            samples = value;
        }
        auto signature = pass_signature(attachments, count, refs, colors);
        auto result = MAKE(VkRenderPass, 5, RenderPass, c.big(0),
                           doe_vk_graphics_pass(DEVICE, attachments, count, refs, colors, out));
        if (const Id id = *c.ids(5, 1)) {
            auto &pass = c.get(id, RenderPass);
            pass.attachments.assign(attachments, attachments + 6 * count);
            pass.signature = std::move(signature);
            pass.samples = samples;
        }
        return result;
    }
    case framebuffer_views: {
        const Id passId = c.big(1);
        const auto &pass = c.get(passId, RenderPass);
        const auto count = c.word(3), width = c.word(4), height = c.word(5);
        require(count == pass.attachments.size() / 6, "framebuffer view count differs from the render pass");
        const uint64_t *ids = c.ids(2, count);
        std::vector<VkImageView> views;
        for (uint32_t i = 0; i < count; ++i) {
            const auto &view = c.get(ids[i], ImageView);
            const auto &image = c.get(view.parent, Image);
            const uint32_t *a = pass.attachments.data() + 6 * i;
            const auto aspects = format_info(image.format).aspects;
            const uint32_t usage = aspects == VK_IMAGE_ASPECT_COLOR_BIT ? VK_IMAGE_USAGE_COLOR_ATTACHMENT_BIT
                                                                       : VK_IMAGE_USAGE_DEPTH_STENCIL_ATTACHMENT_BIT;
            require(image.linked && (image.imageUsage & usage) && view.range[4] == 1 && view.range[6] == 1 &&
                        view.range[2] == aspects && image.format == a[0] && image.samples == a[1] &&
                        mip_extent(image.width, view.range[3]) == width &&
                        mip_extent(image.height, view.range[3]) == height,
                    "framebuffer view differs from its attachment");
            views.push_back(c.native<VkImageView>(ids[i], ImageView));
        }
        const auto nativePass = c.native<VkRenderPass>(passId, RenderPass);
        auto result = MAKE(VkFramebuffer, 6, Framebuffer, c.big(0),
                           doe_vk_framebuffer_views(DEVICE, nativePass, views.data(), count, width, height, out));
        if (const Id id = *c.ids(6, 1)) {
            auto &fb = c.get(id, Framebuffer);
            fb.linked = passId;
            fb.refs.assign(ids, ids + count);
            fb.width = width;
            fb.height = height;
        }
        return result;
    }
    case begin_pass: {
        auto cmd = CMD;
        auto &record = c.get(c.big(0), Command);
        const Id passId = c.big(1), fbId = c.big(2);
        const auto nativePass = c.native<VkRenderPass>(passId, RenderPass);
        const auto nativeFramebuffer = c.native<VkFramebuffer>(fbId, Framebuffer);
        const auto &fb = c.get(fbId, Framebuffer);
        const auto width = c.word(3), height = c.word(4), count = c.word(6);
        const uint32_t *clears = c.words(5, count * 4);
        require(record.phase == 1 && fb.linked == passId && width == fb.width && height == fb.height &&
                    count == fb.refs.size(),
                "invalid render command state, framebuffer, extent or clear count");
        for (const Id view : fb.refs) {
            const Id image = c.get(view, ImageView).parent;
            require(image_ready(record, c.get(image, Image), image), "attachment image is uninitialized");
        }
        record.refs.push_back(fbId);
        record.linked = 0;
        record.bound.clear();
        record.vertex.clear();
        record.index = 0;
        record.signature = c.get(passId, RenderPass).signature;
        doe_vk_begin_pass(cmd, nativePass, nativeFramebuffer, width, height, clears, count);
        record.phase = 5;
        return c.number(0);
    }
    case end_render: {
        auto cmd = CMD;
        auto &record = c.get(c.big(0), Command);
        require(record.phase == 5, "no render pass is open");
        doe_vk_end_render(cmd);
        record.phase = 1;
        record.linked = 0;
        record.bound.clear();
        return c.number(0);
    }
    case graphics_pipeline: {
        const uint64_t *modules = c.ids(1, 2);
        size_t nameBytes;
        const uint8_t *names = c.bytes(2, 2, &nameBytes);
        const Id layoutId = c.big(3), passId = c.big(4);
        const auto length = c.word(6);
        require(length >= 27 && length <= 512, "invalid graphics pipeline state length");
        const uint32_t *state = c.words(5, length);
        const auto &pass = c.get(passId, RenderPass);
        size_t terminators = 0;
        for (size_t i = 0; i < nameBytes; ++i) terminators += names[i] == 0;
        require(nameBytes <= 256 && names[nameBytes - 1] == 0 && terminators == 2, "invalid entry point names");
        const uint32_t colors = state[25];
        uint32_t at = 26 + colors * 8;
        require(colors <= 8 && length > at, "invalid color state");
        const uint32_t bindings = state[at++];
        require(bindings <= 16 && length > at + bindings * 3, "invalid vertex bindings");
        std::vector<uint32_t> slots;
        for (uint32_t i = 0; i < bindings; ++i, at += 3) {
            require(state[at] < 16 && state[at + 1] <= 2048 && state[at + 2] <= 1 &&
                        std::find(slots.begin(), slots.end(), state[at]) == slots.end(),
                    "invalid vertex binding");
            slots.push_back(state[at]);
        }
        const uint32_t attributes = state[at++];
        require(attributes <= 16 && length == at + attributes * 4, "invalid vertex attributes");
        for (uint32_t i = 0; i < attributes; ++i, at += 4) {
            require(state[at] < 16 && std::find(slots.begin(), slots.end(), state[at + 1]) != slots.end() &&
                        vertex_format(state[at + 2]) && state[at + 3] <= 2048,
                    "invalid vertex attribute");
        }
        const auto &signature = pass.signature;
        const bool hasDepth = signature[1 + 2 * colors] != 0;
        require(signature[0] == colors && state[4] == pass.samples, "pipeline differs from its render pass");
        bool sameBlend = true;
        for (uint32_t i = 1; i < colors; ++i)
            sameBlend = sameBlend && std::equal(state + 26, state + 34, state + 26 + 8 * i);
        require(state[0] <= 4 && state[1] <= 1 && state[2] <= 2 && state[3] <= 1 && state[6] <= 1 &&
                    (hasDepth || (!state[7] && !state[8] && !state[10])) && state[9] <= 7 && state[14] <= 7 &&
                    state[18] <= 7 && state[11] <= 7 && state[12] <= 7 && state[13] <= 7 && state[15] <= 7 &&
                    state[16] <= 7 && state[17] <= 7 && state[24] <= 1 &&
                    (!state[24] || (c.context.features & DOE_FEATURE_DEPTH_CLAMP)) &&
                    (!state[23] || (c.context.features & DOE_FEATURE_DEPTH_BIAS_CLAMP)) &&
                    (sameBlend || (c.context.features & DOE_FEATURE_INDEPENDENT_BLEND)) &&
                    (c.context.features & DOE_FEATURE_ROBUST),
                "invalid graphics pipeline state");
        for (uint32_t i = 0; i < colors; ++i) {
            const uint32_t *b = state + 26 + 8 * i;
            require(b[0] <= 0xf && b[1] <= 1 && b[2] <= 14 && b[3] <= 14 && b[4] <= 4 && b[5] <= 14 && b[6] <= 14 &&
                        b[7] <= 4,
                    "invalid blend state");
        }
        VkShaderModule nativeModules[2] = {c.native<VkShaderModule>(modules[0], Shader),
                                           modules[1] ? c.native<VkShaderModule>(modules[1], Shader) : VK_NULL_HANDLE};
        auto result = MAKE(VkPipeline, 7, Pipeline, c.big(0),
                           doe_vk_graphics_pipeline(DEVICE, nativeModules, reinterpret_cast<const char *>(names),
                                                    c.native<VkPipelineLayout>(layoutId, Layout),
                                                    c.native<VkRenderPass>(passId, RenderPass), state, length, out));
        if (const Id id = *c.ids(7, 1)) {
            auto &pipeline = c.get(id, Pipeline);
            pipeline.linked = layoutId;
            pipeline.point = VK_PIPELINE_BIND_POINT_GRAPHICS;
            pipeline.attachments = slots;
            pipeline.signature = signature;
        }
        return result;
    }
    default: break;
    }

    auto cmd = CMD;
    auto &record = c.get(c.big(0), Command);
    require(record.phase == 5, "command needs an open render pass");
    switch (op) {
    case vertex_buffer: {
        const auto slot = c.word(1);
        const Id buffer = c.big(2);
        const uint64_t offset = c.big(3);
        const auto &b = c.get(buffer, Buffer);
        require(slot < 16 && b.linked && (b.usage & VK_BUFFER_USAGE_VERTEX_BUFFER_BIT) && offset <= b.size,
                "invalid vertex buffer binding");
        record.refs.push_back(buffer);
        record.vertex[slot] = buffer;
        doe_vk_vertex_buffer(cmd, slot, c.native<VkBuffer>(buffer, Buffer), offset);
        break;
    }
    case index_buffer: {
        const Id buffer = c.big(1);
        const uint64_t offset = c.big(2);
        const auto type = c.word(3);
        const auto &b = c.get(buffer, Buffer);
        require(type <= 1 && b.linked && (b.usage & VK_BUFFER_USAGE_INDEX_BUFFER_BIT) && offset <= b.size &&
                    offset % (type ? 4 : 2) == 0,
                "invalid index buffer binding");
        record.refs.push_back(buffer);
        record.index = buffer;
        record.indexCount = (b.size - offset) / (type ? 4 : 2);
        doe_vk_index_buffer(cmd, c.native<VkBuffer>(buffer, Buffer), offset, type);
        break;
    }
    case draw:
        require_draw_state(c, record, false);
        doe_vk_draw(cmd, c.word(1), c.word(2), c.word(3), c.word(4));
        break;
    case draw_indexed: {
        require_draw_state(c, record, true);
        const auto count = c.word(1), first = c.word(3);
        require(static_cast<uint64_t>(first) + count <= record.indexCount, "index range exceeds the index buffer");
        doe_vk_draw_indexed(cmd, count, c.word(2), first, c.sword(4), c.word(5));
        break;
    }
    case draw_indirect:
    case draw_indexed_indirect_robust: {
        const bool indexed = op == draw_indexed_indirect_robust;
        require_draw_state(c, record, indexed);
        const Id buffer = c.big(1);
        const uint64_t offset = c.big(2);
        const auto &b = c.get(buffer, Buffer);
        require(indexed ? (c.context.features & DOE_FEATURE_ROBUST2) != 0 : c.word(3) == 0,
                "raw indexed indirect draws require robustBufferAccess2");
        require((c.context.features & DOE_FEATURE_FIRST_INSTANCE) && b.linked &&
                    (b.usage & VK_BUFFER_USAGE_INDIRECT_BUFFER_BIT) && offset % 4 == 0 && offset <= b.size &&
                    (indexed ? 20u : 16u) <= b.size - offset,
                "invalid indirect draw");
        record.refs.push_back(buffer);
        doe_vk_draw_indirect(cmd, c.native<VkBuffer>(buffer, Buffer), offset, indexed ? 1 : 0);
        break;
    }
    case viewport: {
        const float *v = c.array<float>(1, napi_float32_array, 6);
        for (int i = 0; i < 6; ++i) require(std::isfinite(v[i]), "viewport must be finite");
        require(v[2] > 0 && v[2] <= 32768 && std::fabs(v[3]) <= 32768 && v[4] >= 0 && v[4] <= 1 && v[5] >= 0 &&
                    v[5] <= 1,
                "viewport exceeds limits");
        doe_vk_viewport(cmd, v);
        break;
    }
    case scissor: {
        const uint32_t *r = c.words(1, 4);
        require(r[0] <= INT32_MAX && r[1] <= INT32_MAX && r[2] <= INT32_MAX - r[0] && r[3] <= INT32_MAX - r[1],
                "scissor exceeds limits");
        doe_vk_scissor(cmd, r);
        break;
    }
    case blend_constants:
        doe_vk_blend_constants(cmd, c.array<float>(1, napi_float32_array, 4));
        break;
    case stencil_reference:
        doe_vk_stencil_reference(cmd, c.word(1));
        break;
    default: throw std::logic_error("unexpected Vulkan render operation");
    }
    return c.number(0);
}
