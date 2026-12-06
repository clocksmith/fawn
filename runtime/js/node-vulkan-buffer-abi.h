// Internal Node-API operation handlers, included once by node-vulkan-abi.cpp.
napi_value adapter_operation(Call &c, Op op) {
    auto &objects = c.context.objects;
    auto done = [&]() { return c.number(0); };
    switch (op) {
    case instance:
        require(objects.empty(), "instance already exists");
        return MAKE(VkInstance, 0, Instance, 0, doe_vk_instance(out));
    case physical_devices: {
        auto inst = NATIVE(VkInstance, 0, Instance);
        uint32_t *n = c.words(1, 1);
        if (c.null(2))
            return c.number(doe_vk_physical_devices(inst, n, nullptr));
        require(*n > 0 && *n <= 1024, "invalid physical device count");
        uint64_t *ids = c.ids(2, *n);
        std::vector<VkPhysicalDevice> values(*n);
        auto r = doe_vk_physical_devices(inst, n, values.data());
        if (r == VK_SUCCESS)
            for (uint32_t i = 0; i < *n; ++i)
                ids[i] = c.save(values[i], Gpu, c.big(0));
        return c.number(r);
    }
    case properties: {
        auto gpu = GPU;
        auto *values = c.words(1, 24);
        char name[VK_MAX_PHYSICAL_DEVICE_NAME_SIZE]{};
        auto *output = c.bytes(2, sizeof(name));
        doe_vk_properties(gpu, values, name);
        memcpy(output, name, sizeof(name));
        return done();
    }
    case queue_families: {
        auto gpu = GPU;
        auto *count = c.words(1, 1);
        if (c.null(2)) {
            doe_vk_queue_families(gpu, count, nullptr);
            return done();
        }
        require(*count > 0 && *count <= 1024, "invalid queue family count");
        auto *bytes = c.bytes(2, *count * sizeof(VkQueueFamilyProperties));
        std::vector<VkQueueFamilyProperties> families(*count);
        doe_vk_queue_families(gpu, count, families.data());
        memcpy(bytes, families.data(), *count * sizeof(VkQueueFamilyProperties));
        return done();
    }
    case features:
        return c.number(doe_vk_features(GPU));
    case format_features: {
        auto gpu = GPU;
        return c.number(doe_vk_format_features(gpu, c.word(1)));
    }
    case queue_family_stride:
        return c.number(doe_vk_queue_family_stride());
    case queue_family_flags: {
        size_t count;
        auto *bytes = c.bytes(0, 0, &count);
        uint32_t index = c.word(1);
        require(index < count / sizeof(VkQueueFamilyProperties), "invalid queue family index");
        VkQueueFamilyProperties property;
        memcpy(&property, bytes + index * sizeof(property), sizeof(property));
        return c.number(doe_vk_queue_family_flags(&property, 0));
    }
    case memory_types: {
        auto gpu = GPU;
        return c.number(doe_vk_memory_types(gpu, c.words(1, VK_MAX_MEMORY_TYPES)));
    }
    case device:
    case device_robust: {
        require(!c.context.device, "device already exists");
        auto gpu = GPU;
        uint32_t family = c.word(1), n = 0;
        doe_vk_queue_families(gpu, &n, nullptr);
        require(family < n, "invalid queue family");
        std::vector<VkQueueFamilyProperties> families(n);
        doe_vk_queue_families(gpu, &n, families.data());
        require(families[family].queueCount && (families[family].queueFlags & VK_QUEUE_COMPUTE_BIT),
                "requires a compute queue");
        const bool robust = op == device_robust;
        const uint32_t available = doe_vk_features(gpu);
        require(!robust || (available & DOE_FEATURE_ROBUST2), "robustBufferAccess2 is unavailable");
        auto create = robust ? doe_vk_device_robust : doe_vk_device;
        auto v = MAKE(VkDevice, 2, Device, c.big(0), create(gpu, family, out));
        if (Id d = *c.ids(2, 1)) {
            c.context.device = d;
            c.context.queueFlags = families[family].queueFlags;
            c.context.features = robust ? available : (available & ~DOE_FEATURE_ROBUST2);
            c.get(d, Device).size = family;
        }
        return v;
    }
    case queue: {
        auto d = DEVICE;
        uint32_t family = c.word(1);
        require(family == c.get(c.big(0), Device).size, "wrong queue family");
        uint64_t *id = c.ids(2, 1);
        VkQueue q;
        doe_vk_queue(d, family, &q);
        *id = c.save(q, Queue, c.big(0));
        return done();
    }
    default:
        throw std::logic_error("unexpected Vulkan operation");
    }
}

napi_value mapped_buffer_operation(Call &c, Op op) {
    auto &objects = c.context.objects;
    auto done = [&]() { return c.number(0); };
    switch (op) {
    case buffer: {
        auto d = DEVICE;
        auto size = c.big(1);
        auto usage = c.word(2);
        require(size > 0 && size <= MaxBuffer && (usage & 3) == 3 && (usage & ~0x1f3u) == 0,
                "invalid transfer/storage buffer descriptor");
        auto result = c.make<VkBuffer>(
            3, Buffer, c.big(0), [&](VkBuffer *out) { return doe_vk_buffer(d, size, usage, out); }, size);
        if (Id id = *c.ids(3, 1)) c.get(id, Buffer).usage = usage;
        return result;
    }
    case requirements: {
        auto d = DEVICE;
        auto b = NATIVE(VkBuffer, 1, Buffer);
        auto *size = c.ids(2, 1);
        auto *bits = c.words(3, 1);
        doe_vk_requirements(d, b, size, bits);
        return done();
    }
    case allocate: {
        auto d = DEVICE;
        auto size = c.big(1);
        auto type = c.word(2);
        require(size > 0 && size <= MaxBuffer + (1 << 20), "invalid Vulkan allocation size");
        auto gpu = c.native<VkPhysicalDevice>(c.get(c.big(0), Device).parent, Gpu);
        uint32_t flags[VK_MAX_MEMORY_TYPES];
        uint32_t count = doe_vk_memory_types(gpu, flags);
        require(type < count && (flags[type] & 6) == 6, "requires host-visible coherent memory");
        auto v = c.make<VkDeviceMemory>(
            3, Memory, c.big(0), [&](VkDeviceMemory *out) { return doe_vk_allocate(d, size, type, out); },
            size);
        if (Id id = *c.ids(3, 1))
            c.get(id, Memory).phase = static_cast<int>(type);
        return v;
    }
    case bind: {
        auto d = DEVICE;
        Id b = c.big(1), m = c.big(2);
        auto buffer = c.native<VkBuffer>(b, Buffer);
        auto memory = c.native<VkDeviceMemory>(m, Memory);
        auto &br = c.get(b, Buffer);
        auto &mr = c.get(m, Memory);
        VkDeviceSize size;
        uint32_t bits;
        doe_vk_requirements(d, buffer, &size, &bits);
        require(!br.linked && !c.referenced(m) && mr.size >= size && (bits & (1u << mr.phase)),
                "invalid buffer memory binding");
        auto r = doe_vk_bind(d, buffer, memory);
        if (r == VK_SUCCESS)
            br.linked = m;
        return c.number(r);
    }
    case map: {
        auto d = DEVICE;
        Id m = c.big(1);
        auto memory = c.native<VkDeviceMemory>(m, Memory);
        auto &mr = c.get(m, Memory);
        auto size = c.big(2);
        require(!mr.linked && size > 0 && size <= mr.size, "invalid mapped size or already mapped");
        auto v = c.make<void *>(
            3, Mapping, m, [&](void **out) { return doe_vk_map(d, memory, size, out); }, size);
        if (Id token = *c.ids(3, 1))
            c.get(m, Memory).linked = token;
        return v;
    }
    case unmap: {
        auto d = DEVICE;
        Id m = c.big(1);
        auto memory = c.native<VkDeviceMemory>(m, Memory);
        auto &mr = c.get(m, Memory);
        require(mr.linked != 0, "memory is not mapped");
        doe_vk_unmap(d, memory);
        objects.erase(mr.linked);
        mr.linked = 0;
        return done();
    }
    case zero_mapping:
    case read_mapping:
    case write_mapping: {
        auto &mapping = c.get(c.big(0), Mapping);
        const uint32_t offset = op == zero_mapping ? 0 : c.word(1);
        size_t length;
        uint8_t *source = nullptr;
        if (op == write_mapping)
            source = c.bytes(2, 0, &length);
        else
            length = c.word(op == zero_mapping ? 1 : 2);
        require(offset <= mapping.size && length <= mapping.size - offset,
                "mapped range exceeds allocation");
        auto *dest = reinterpret_cast<uint8_t *>(mapping.value) + offset;
        if (op == read_mapping) {
            napi_value ab, view;
            void *data;
            require(napi_create_arraybuffer(c.env, length, &data, &ab) == napi_ok,
                    "cannot allocate readback");
            if (length)
                memcpy(data, dest, length);
            require(napi_create_typedarray(c.env, napi_uint8_array, length, ab, 0, &view) == napi_ok,
                    "cannot create readback view");
            return view;
        }
        if (length) {
            if (op == write_mapping)
                memcpy(dest, source, length);
            else
                memset(dest, 0, length);
        }
        return done();
    }
    default:
        throw std::logic_error("unexpected Vulkan operation");
    }
}

napi_value commands_operation(Call &c, Op op) {
    auto done = [&]() { return c.number(0); };
    switch (op) {
    case pool: {
        auto d = DEVICE;
        auto family = c.word(1);
        require(family == c.get(c.big(0), Device).size, "invalid pool family");
        return MAKE(VkCommandPool, 2, Pool, c.big(0), doe_vk_pool(d, family, out));
    }
    case command: {
        auto d = DEVICE;
        auto p = NATIVE(VkCommandPool, 1, Pool);
        return MAKE(VkCommandBuffer, 2, Command, c.big(1), doe_vk_command(d, p, out));
    }
    case begin: {
        auto cmd = CMD;
        auto &record = c.get(c.big(0), Command);
        require(record.phase == 0, "command is already used");
        auto r = doe_vk_begin(cmd);
        if (r == VK_SUCCESS)
            record.phase = 1;
        return c.number(r);
    }
    case copy: {
        auto cmd = CMD;
        auto &record = c.get(c.big(0), Command);
        require(record.phase == 1, "command is not recording");
        Id src = c.big(1), dst = c.big(2);
        auto &s = c.get(src, Buffer);
        auto &d = c.get(dst, Buffer);
        uint64_t so = c.big(3), doff = c.big(4), size = c.big(5);
        require(s.linked && d.linked && src != dst && size && !(so % 4 || doff % 4 || size % 4) &&
                    so <= s.size && size <= s.size - so && doff <= d.size && size <= d.size - doff,
                "invalid Vulkan copy range");
        record.refs.push_back(src);
        record.refs.push_back(dst);
        doe_vk_copy(cmd, c.native<VkBuffer>(src, Buffer), c.native<VkBuffer>(dst, Buffer), so, doff, size);
        return done();
    }
    case barrier: {
        auto cmd = CMD;
        require(c.get(c.big(0), Command).phase == 1, "command is not recording");
        doe_vk_barrier(cmd, c.word(1), c.word(2), c.word(3), c.word(4));
        return done();
    }
    case end: {
        auto cmd = CMD;
        auto &r = c.get(c.big(0), Command);
        require(r.phase == 1, "command is not recording");
        auto status = doe_vk_end(cmd);
        if (status == VK_SUCCESS)
            r.phase = 2;
        return c.number(status);
    }
    case fence: {
        auto d = DEVICE;
        return MAKE(VkFence, 1, Fence, c.big(0), doe_vk_fence(d, out));
    }
    case submit: {
        auto q = NATIVE(VkQueue, 0, Queue);
        Id cmd = c.big(1), f = c.big(2);
        auto &cr = c.get(cmd, Command);
        auto &fr = c.get(f, Fence);
        require(cr.phase == 2 && fr.phase == 0, "command or fence is unavailable");
        for (const Id id : cr.initializeImages)
            require(c.get(id, Image).phase == 0, "image was already initialized by another submit");
        auto r = doe_vk_submit(q, c.native<VkCommandBuffer>(cmd, Command), c.native<VkFence>(f, Fence));
        if (r == VK_SUCCESS) {
            for (const Id id : cr.initializeImages) c.get(id, Image).phase = 1;
            cr.phase = 3;
            fr.linked = cmd;
            fr.phase = 1;
        }
        return c.number(r);
    }
    case status: {
        auto d = DEVICE;
        auto f = NATIVE(VkFence, 1, Fence);
        auto &fr = c.get(c.big(1), Fence);
        auto r = doe_vk_status(d, f);
        if (fr.linked && (r == VK_SUCCESS || r == VK_ERROR_DEVICE_LOST)) {
            c.get(fr.linked, Command).phase = 4;
            fr.linked = 0;
            fr.phase = 2;
        }
        return c.number(r);
    }
    default:
        throw std::logic_error("unexpected Vulkan operation");
    }
}
