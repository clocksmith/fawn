// Internal Node-API operation handlers, included once by node-vulkan-abi.cpp.
// Descriptor layouts, pools and writes are typed; bindings are checked against them.
bool descriptor_type(uint32_t type) {
    return type <= 3 || (type >= 6 && type <= 9);
}
bool buffer_descriptor(uint32_t type) { return type >= 6 && type <= 9; }
bool dynamic_descriptor(uint32_t type) { return type == 8 || type == 9; }

// Every non-empty set of the bound pipeline's layout needs a compatible bound descriptor set.
void require_sets(Call &c, const Entry &record, const Entry &layout) {
    for (size_t i = 0; i < layout.refs.size(); ++i) {
        if (c.get(layout.refs[i], SetLayout).bindings.empty()) continue;
        require(i < record.bound.size() && record.bound[i] &&
                    c.get(record.bound[i], Set).linked == layout.refs[i],
                "descriptor sets are unbound or incompatible");
    }
}

napi_value compute_operation(Call &c, Op op) {
    auto done = [&]() { return c.number(0); };
    switch (op) {
    case shader: {
        auto d = DEVICE;
        auto length = c.big(2);
        require(length >= 20 && length <= 4 * 1024 * 1024 && !(length % 4), "invalid SPIR-V length");
        auto *code = c.words(1, length / 4);
        require(code[0] == 0x07230203, "invalid SPIR-V header");
        return MAKE(VkShaderModule, 3, Shader, c.big(0), doe_vk_shader(d, code, length, out));
    }
    case set_layout: {
        auto d = DEVICE;
        auto count = c.word(2);
        require(count <= 32, "too many descriptor bindings");
        auto *entries = count ? c.words(1, count * 3) : nullptr;
        for (uint32_t i = 0; i < count; i++) {
            const uint32_t *e = entries + 3 * i;
            require(e[0] < 1000 && descriptor_type(e[1]) && e[2] && !(e[2] & ~0x31u) &&
                        (e[1] != 3 || !(e[2] & VK_SHADER_STAGE_VERTEX_BIT) ||
                         (c.context.features & DOE_FEATURE_VERTEX_STORES)),
                    "invalid descriptor binding");
            for (uint32_t j = 0; j < i; j++) require(e[0] != entries[3 * j], "duplicate binding");
        }
        auto v = MAKE(VkDescriptorSetLayout, 3, SetLayout, c.big(0), doe_vk_set_layout(d, entries, count, out));
        if (Id id = *c.ids(3, 1); id && count) {
            auto &layout = c.get(id, SetLayout);
            for (uint32_t i = 0; i < count; i++) {
                layout.bindings.push_back(entries[3 * i]);
                layout.types.push_back(entries[3 * i + 1]);
            }
        }
        return v;
    }
    case pipeline_layout: {
        auto d = DEVICE;
        auto n = c.word(2);
        require(n <= 4, "too many descriptor sets");
        auto layouts = c.handles<VkDescriptorSetLayout>(1, n, SetLayout);
        auto v = MAKE(VkPipelineLayout, 3, Layout, c.big(0), doe_vk_pipeline_layout(d, layouts.data(), n, out));
        if (Id id = *c.ids(3, 1); id && n) {
            auto *ids = c.ids(1, n);
            c.get(id, Layout).refs.assign(ids, ids + n);
        }
        return v;
    }
    case compute_pipeline: {
        auto d = DEVICE;
        auto shader = NATIVE(VkShaderModule, 1, Shader);
        auto layout = NATIVE(VkPipelineLayout, 3, Layout);
        size_t n;
        auto *name = c.bytes(2, 1, &n);
        require(n <= 128 && name[n - 1] == 0, "invalid shader entry point");
        auto v = MAKE(VkPipeline, 4, Pipeline, c.big(0),
                      doe_vk_compute_pipeline(d, shader, reinterpret_cast<char *>(name), layout, out));
        if (Id id = *c.ids(4, 1)) {
            auto &pipeline = c.get(id, Pipeline);
            pipeline.linked = c.big(3);
            pipeline.point = VK_PIPELINE_BIND_POINT_COMPUTE;
        }
        return v;
    }
    case descriptor_pool: {
        auto d = DEVICE;
        auto sets = c.word(1), count = c.word(3);
        require(sets > 0 && sets <= 64 && count > 0 && count <= 16, "invalid descriptor pool size");
        auto *sizes = c.words(2, count * 2);
        for (uint32_t i = 0; i < count; i++)
            require(descriptor_type(sizes[2 * i]) && sizes[2 * i + 1] && sizes[2 * i + 1] <= 1024,
                    "invalid descriptor pool entry");
        return MAKE(VkDescriptorPool, 4, DescriptorPool, c.big(0),
                    doe_vk_descriptor_pool(d, sets, sizes, count, out));
    }
    case sets: {
        auto d = DEVICE;
        Id pool = c.big(1);
        auto p = c.native<VkDescriptorPool>(pool, DescriptorPool);
        auto count = c.word(3);
        require(count > 0 && count <= 4, "invalid descriptor set count");
        auto layouts = c.handles<VkDescriptorSetLayout>(2, count, SetLayout);
        auto *ids = c.ids(4, count);
        auto *layout_ids = c.ids(2, count);
        std::vector<VkDescriptorSet> result(count);
        auto r = doe_vk_sets(d, p, layouts.data(), count, result.data());
        if (r == VK_SUCCESS)
            for (uint32_t i = 0; i < count; i++) {
                ids[i] = c.save(result[i], Set, pool);
                c.get(ids[i], Set).linked = layout_ids[i];
            }
        return c.number(r);
    }
    case write_buffer:
    case write_image: {
        auto d = DEVICE;
        Id set = c.big(1);
        auto &sr = c.get(set, Set);
        auto binding = c.word(2), type = c.word(3);
        const auto &layout = c.get(sr.linked, SetLayout);
        const auto at = std::find(layout.bindings.begin(), layout.bindings.end(), binding);
        require(!c.referenced(set) && at != layout.bindings.end() &&
                    layout.types[at - layout.bindings.begin()] == type,
                "invalid or in-use descriptor binding");
        if (op == write_buffer) {
            Id b = c.big(4);
            auto &br = c.get(b, Buffer);
            const uint64_t offset = c.big(5), size = c.big(6);
            const bool uniform = type == 6 || type == 8;
            require(buffer_descriptor(type) && br.linked && size > 0 && offset % 256 == 0 && offset <= br.size &&
                        size <= br.size - offset &&
                        (br.usage & (uniform ? VK_BUFFER_USAGE_UNIFORM_BUFFER_BIT
                                             : VK_BUFFER_USAGE_STORAGE_BUFFER_BIT)) &&
                        (!uniform || size <= 65536),
                    "invalid buffer descriptor");
            sr.resources[binding] = b;
            sr.refs.push_back(b);
            if (dynamic_descriptor(type)) sr.dynamic[binding] = {offset, size, br.size};
            doe_vk_write_buffer(d, c.native<VkDescriptorSet>(set, Set), binding, type, c.native<VkBuffer>(b, Buffer),
                                offset, size);
            return done();
        }
        const Id viewId = c.big(4), samplerId = c.big(5);
        VkImageView view = VK_NULL_HANDLE;
        VkSampler sampler = VK_NULL_HANDLE;
        require(!buffer_descriptor(type) && (viewId != 0) == (type != 0) && (samplerId != 0) == (type <= 1),
                "invalid image descriptor resources");
        if (viewId) {
            view = c.native<VkImageView>(viewId, ImageView);
            const auto &range = c.get(viewId, ImageView).range;
            const auto &image = c.get(c.get(viewId, ImageView).parent, Image);
            const uint32_t usage = type == 3 ? VK_IMAGE_USAGE_STORAGE_BIT : VK_IMAGE_USAGE_SAMPLED_BIT;
            require(image.linked && (image.imageUsage & usage) &&
                        (range[2] == VK_IMAGE_ASPECT_COLOR_BIT || range[2] == VK_IMAGE_ASPECT_DEPTH_BIT ||
                         range[2] == VK_IMAGE_ASPECT_STENCIL_BIT) &&
                        (type != 3 || range[4] == 1),
                    "invalid image descriptor view");
            sr.refs.push_back(viewId);
        }
        if (samplerId) {
            sampler = c.native<VkSampler>(samplerId, Sampler);
            sr.refs.push_back(samplerId);
        }
        sr.resources[binding] = viewId ? viewId : samplerId;
        doe_vk_write_image(d, c.native<VkDescriptorSet>(set, Set), binding, type, view, sampler);
        return done();
    }
    case bind_pipeline: {
        auto cmd = CMD;
        auto &cr = c.get(c.big(0), Command);
        const auto point = c.word(1);
        Id pipeline = c.big(2);
        auto p = c.native<VkPipeline>(pipeline, Pipeline);
        const auto &pr = c.get(pipeline, Pipeline);
        const bool graphics = point == VK_PIPELINE_BIND_POINT_GRAPHICS;
        require(pr.point == point && (graphics ? cr.phase == 5 && pr.signature == cr.signature : cr.phase == 1),
                "pipeline is incompatible with the command state");
        if (pipeline != cr.linked) cr.bound.clear();
        cr.linked = pipeline;
        cr.refs.push_back(pipeline);
        doe_vk_bind_pipeline(cmd, point, p);
        return done();
    }
    case bind_sets: {
        auto cmd = CMD;
        auto &cr = c.get(c.big(0), Command);
        const auto point = c.word(1);
        Id layout = c.big(2);
        const auto first = c.word(3), count = c.word(5), offsetCount = c.word(7);
        require((cr.phase == 1 || cr.phase == 5) && cr.linked && c.get(cr.linked, Pipeline).point == point &&
                    c.get(cr.linked, Pipeline).linked == layout,
                "descriptor sets need the bound pipeline's layout");
        auto &lr = c.get(layout, Layout);
        require(count && first < lr.refs.size() && count <= lr.refs.size() - first && offsetCount <= 32,
                "incompatible set range");
        auto sets = c.handles<VkDescriptorSet>(4, count, Set);
        auto *ids = c.ids(4, count);
        const uint32_t *offsets = offsetCount ? c.words(6, offsetCount) : nullptr;
        uint32_t consumed = 0;
        if (cr.bound.size() < lr.refs.size()) cr.bound.resize(lr.refs.size(), 0);
        for (uint32_t i = 0; i < count; i++) {
            auto &sr = c.get(ids[i], Set);
            const auto &sl = c.get(sr.linked, SetLayout);
            require(sr.linked == lr.refs[first + i] && sr.resources.size() == sl.bindings.size(),
                    "uninitialized or incompatible descriptor set");
            // Vulkan consumes dynamic offsets in binding order within each set.
            std::vector<uint32_t> dynamicBindings;
            for (size_t j = 0; j < sl.bindings.size(); ++j)
                if (dynamic_descriptor(sl.types[j])) dynamicBindings.push_back(sl.bindings[j]);
            std::sort(dynamicBindings.begin(), dynamicBindings.end());
            for (const auto binding : dynamicBindings) {
                require(consumed < offsetCount, "missing dynamic offset");
                const auto &range = sr.dynamic.at(binding);
                const uint64_t offset = offsets[consumed++];
                require(offset % 256 == 0 && range[0] + offset + range[1] <= range[2], "dynamic offset out of range");
            }
            cr.refs.push_back(ids[i]);
            cr.bound[first + i] = ids[i];
        }
        require(consumed == offsetCount, "unexpected dynamic offsets");
        doe_vk_bind_sets(cmd, point, c.native<VkPipelineLayout>(layout, Layout), first, sets.data(), count, offsets,
                         offsetCount);
        return done();
    }
    case dispatch: {
        auto cmd = CMD;
        auto &cr = c.get(c.big(0), Command);
        require(cr.phase == 1 && cr.linked && c.get(cr.linked, Pipeline).point == VK_PIPELINE_BIND_POINT_COMPUTE,
                "expected a recording compute command");
        auto &lr = c.get(c.get(cr.linked, Pipeline).linked, Layout);
        require_sets(c, cr, lr);
        auto x = c.word(1), y = c.word(2), z = c.word(3);
        require(x <= 65535 && y <= 65535 && z <= 65535, "workgroup count exceeds limit");
        doe_vk_dispatch(cmd, x, y, z);
        return done();
    }
    default:
        throw std::logic_error("unexpected Vulkan operation");
    }
}
