// Internal Node-API operation handlers, included once by node-vulkan-abi.cpp.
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
        require(count <= 8, "too many descriptor bindings");
        auto *indices = count ? c.words(1, count) : nullptr;
        for (uint32_t i = 0; i < count; i++)
            for (uint32_t j = 0; j < i; j++)
                require(indices[i] != indices[j], "duplicate binding");
        auto v =
            MAKE(VkDescriptorSetLayout, 3, SetLayout, c.big(0), doe_vk_set_layout(d, indices, count, out));
        if (Id id = *c.ids(3, 1); id && count)
            c.get(id, SetLayout).bindings.assign(indices, indices + count);
        return v;
    }
    case pipeline_layout: {
        auto d = DEVICE;
        auto n = c.word(2);
        require(n <= 4, "too many descriptor sets");
        auto layouts = c.handles<VkDescriptorSetLayout>(1, n, SetLayout);
        auto v =
            MAKE(VkPipelineLayout, 3, Layout, c.big(0), doe_vk_pipeline_layout(d, layouts.data(), n, out));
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
        if (Id id = *c.ids(4, 1))
            c.get(id, Pipeline).linked = c.big(3);
        return v;
    }
    case descriptor_pool: {
        auto d = DEVICE;
        auto sets = c.word(1), buffers = c.word(2);
        require(sets > 0 && sets <= 4 && buffers > 0 && buffers <= 8, "invalid descriptor pool size");
        return MAKE(VkDescriptorPool, 3, DescriptorPool, c.big(0),
                    doe_vk_descriptor_pool(d, sets, buffers, out));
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
    case storage: {
        auto d = DEVICE;
        Id set = c.big(1), b = c.big(3);
        auto &sr = c.get(set, Set);
        auto &br = c.get(b, Buffer);
        auto binding = c.word(2);
        uint64_t size = c.big(4);
        auto &bindings = c.get(sr.linked, SetLayout).bindings;
        require(!c.referenced(set) &&
                    std::find(bindings.begin(), bindings.end(), binding) != bindings.end() && br.linked &&
                    size > 0 && size <= br.size,
                "invalid or in-use descriptor binding");
        sr.resources[binding] = b;
        sr.refs.push_back(b);
        doe_vk_storage(d, c.native<VkDescriptorSet>(set, Set), binding, c.native<VkBuffer>(b, Buffer),
                       size);
        return done();
    }
    case bind_pipeline: {
        auto cmd = CMD;
        auto &cr = c.get(c.big(0), Command);
        Id pipeline = c.big(1);
        require(cr.phase == 1, "command is not recording");
        auto p = c.native<VkPipeline>(pipeline, Pipeline);
        cr.linked = pipeline;
        cr.refs.push_back(pipeline);
        cr.bound.clear();
        doe_vk_bind_pipeline(cmd, p);
        return done();
    }
    case bind_sets: {
        auto cmd = CMD;
        auto &cr = c.get(c.big(0), Command);
        Id layout = c.big(1);
        auto count = c.word(3);
        require(cr.phase == 1 && cr.linked && c.get(cr.linked, Pipeline).linked == layout,
                "incompatible compute layout");
        auto &lr = c.get(layout, Layout);
        require(count == lr.refs.size() && count <= 4, "incompatible set count");
        auto sets = c.handles<VkDescriptorSet>(2, count, Set);
        auto *ids = c.ids(2, count);
        for (uint32_t i = 0; i < count; i++) {
            auto &sr = c.get(ids[i], Set);
            require(sr.linked == lr.refs[i] &&
                        sr.resources.size() == c.get(sr.linked, SetLayout).bindings.size(),
                    "uninitialized or incompatible descriptor set");
            cr.refs.push_back(ids[i]);
        }
        cr.bound.assign(ids, ids + count);
        doe_vk_bind_sets(cmd, c.native<VkPipelineLayout>(layout, Layout), sets.data(), count);
        return done();
    }
    case dispatch: {
        auto cmd = CMD;
        auto &cr = c.get(c.big(0), Command);
        require(cr.phase == 1 && cr.linked, "expected a recording compute command");
        auto &lr = c.get(c.get(cr.linked, Pipeline).linked, Layout);
        require(cr.bound.size() == lr.refs.size(), "compute descriptor sets not bound");
        auto x = c.word(1), y = c.word(2), z = c.word(3);
        require(x <= 65535 && y <= 65535 && z <= 65535, "workgroup count exceeds limit");
        doe_vk_dispatch(cmd, x, y, z);
        return done();
    }
    default:
        throw std::logic_error("unexpected Vulkan operation");
    }
}
