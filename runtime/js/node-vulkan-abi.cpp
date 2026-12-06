// Typed Node-API transport for the same Vulkan ABI used by Bun. JavaScript
// sees opaque registry IDs, copied typed arrays and bounded mapping operations.
#include <node_api.h>
#include <uv.h>
#include "vulkan-abi.h"
#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <limits>
#include <stdexcept>
#include <unordered_map>
#include <vector>

namespace {
using Id = uint64_t;
constexpr uint64_t MaxBuffer = 64 * 1024 * 1024;
enum Kind {
    Instance,
    Gpu,
    Device,
    Queue,
    Buffer,
    Memory,
    Mapping,
    Image, ImageMemory, ImageView, Sampler, RenderPass, Framebuffer,
    Pool,
    Command,
    Fence,
    Shader,
    SetLayout,
    Layout,
    Pipeline,
    DescriptorPool,
    Set
};
struct Entry {
    Kind kind;
    uintptr_t value;
    Id parent;
    uint64_t size = 0;
    Id linked = 0;
    int phase = 0;
    std::vector<Id> refs;
    std::vector<uint32_t> bindings;
    std::unordered_map<uint32_t, Id> resources;
    std::vector<Id> bound;
    uint32_t width = 0, height = 0;
    Id imageOwner = 0;
    std::vector<Id> initializeImages;
    VkImageUsageFlags imageUsage = 0;
};
struct Context {
    std::unordered_map<Id, Entry> objects;
    Id device = 0;
    VkQueueFlags queueFlags = 0;
    bool closed = false;
    unsigned owners = 2; // JS wrapper and the asynchronous environment cleanup hook.
    bool retiring = false;
    uv_loop_t *loop = nullptr;
    uv_work_t work{};
    napi_async_cleanup_hook_handle cleanup_hook{};
};
std::atomic<Id> next_id{1};
void require(bool condition, const char *message) {
    if (!condition)
        throw std::invalid_argument(message);
}

struct Call {
    napi_env env;
    Context &context;
    napi_value *args;
    napi_value number(int64_t n) {
        napi_value v;
        napi_create_int64(env, n, &v);
        return v;
    }
    bool null(size_t i) {
        napi_valuetype t;
        return napi_typeof(env, args[i], &t) == napi_ok && t == napi_null;
    }
    uint32_t word(size_t i) {
        double n;
        require(napi_get_value_double(env, args[i], &n) == napi_ok && std::isfinite(n) && n >= 0 &&
                    n <= UINT32_MAX && std::floor(n) == n,
                "expected uint32");
        return static_cast<uint32_t>(n);
    }
    uint64_t big(size_t i) {
        uint64_t out;
        bool exact;
        require(napi_get_value_bigint_uint64(env, args[i], &out, &exact) == napi_ok && exact,
                "expected unsigned 64-bit value");
        return out;
    }
    template <class T>
    T *array(size_t i, napi_typedarray_type wanted, size_t min, size_t *length = nullptr) {
        napi_typedarray_type type;
        size_t count, offset;
        void *data;
        napi_value backing;
        require(napi_get_typedarray_info(env, args[i], &type, &count, &data, &backing, &offset) ==
                        napi_ok &&
                    type == wanted && count >= min && (data || count == 0),
                "typed array has wrong type or length");
        bool ordinary = false;
        require(napi_is_arraybuffer(env, backing, &ordinary) == napi_ok && ordinary,
                "shared backing stores are not accepted by the Vulkan transport");
        if (length)
            *length = count;
        return static_cast<T *>(data);
    }
    uint32_t *words(size_t i, size_t min) { return array<uint32_t>(i, napi_uint32_array, min); }
    uint64_t *ids(size_t i, size_t min) { return array<uint64_t>(i, napi_biguint64_array, min); }
    uint8_t *bytes(size_t i, size_t min, size_t *length = nullptr) {
        return array<uint8_t>(i, napi_uint8_array, min, length);
    }
    Entry &get(Id id, Kind kind) {
        auto it = context.objects.find(id);
        require(it != context.objects.end() && it->second.kind == kind,
                "invalid or released Vulkan handle");
        return it->second;
    }
    template <class T> T native(Id id, Kind kind) { return reinterpret_cast<T>(get(id, kind).value); }
    template <class T> Id save(T value, Kind kind, Id parent, uint64_t size = 0) {
        require(value != nullptr, "Vulkan returned a null handle");
        Id id = next_id.fetch_add(1);
        context.objects.emplace(
            id, Entry{kind, reinterpret_cast<uintptr_t>(value), parent, size, 0, 0, {}, {}, {}, {}, 0, 0, 0, {}});
        return id;
    }
    template <class T, class F>
    napi_value make(size_t out, Kind kind, Id parent, F create, uint64_t size = 0) {
        uint64_t *slot = ids(out, 1);
        T h{};
        VkResult r = create(&h);
        *slot = r == VK_SUCCESS ? save(h, kind, parent, size) : 0;
        return number(r);
    }
    bool referenced(Id id) const {
        for (const auto &[key, r] : context.objects) {
            if (key != id && (r.parent == id || r.linked == id ||
                              std::find(r.refs.begin(), r.refs.end(), id) != r.refs.end()))
                return true;
        }
        return false;
    }
    void idle(Id id) { require(!referenced(id), "Vulkan resource remains in use"); }
    template <class T> std::vector<T> handles(size_t i, uint32_t count, Kind kind) {
        if (!count)
            return {};
        uint64_t *input = ids(i, count);
        std::vector<T> result;
        for (uint32_t n = 0; n < count; ++n)
            result.push_back(native<T>(input[n], kind));
        return result;
    }
};

#define NATIVE(TYPE, INDEX, KIND) c.native<TYPE>(c.big(INDEX), KIND)
#define MAKE(TYPE, OUT, KIND, PARENT, EXPR)                                                                \
    c.make<TYPE>(OUT, KIND, PARENT, [&](TYPE *out) { return (EXPR); })
#define DEVICE NATIVE(VkDevice, 0, Device)
#define CMD NATIVE(VkCommandBuffer, 0, Command)
#define GPU NATIVE(VkPhysicalDevice, 0, Gpu)

enum Op {
    instance,
    destroy_instance,
    physical_devices,
    properties,
    queue_families,
    queue_family_stride,
    queue_family_flags,
    memory_types,
    device,
    destroy_device,
    queue,
    buffer,
    destroy_buffer,
    requirements,
    allocate,
    free_memory,
    bind,
    map,
    unmap,
    pool,
    destroy_pool,
    command,
    free_command,
    begin,
    copy,
    barrier,
    end,
    fence,
    destroy_fence,
    submit,
    status,
    shader,
    destroy_shader,
    set_layout,
    destroy_set_layout,
    pipeline_layout,
    destroy_pipeline_layout,
    compute_pipeline,
    destroy_pipeline,
    descriptor_pool,
    destroy_descriptor_pool,
    sets,
    storage,
    bind_pipeline,
    bind_sets,
    dispatch,
    zero_mapping,
    read_mapping,
    write_mapping,
    image, destroy_image, image_requirements, image_allocate, free_image_memory, bind_image, image_view, destroy_view, sampler, destroy_sampler, image_barrier, clear_color, buffer_to_image, image_to_buffer,
    render_image, render_pass, destroy_render_pass, framebuffer, destroy_framebuffer, begin_render, end_render,
    close_transport
};

#include "node-vulkan-buffer-abi.h"
#include "node-vulkan-compute-abi.h"
#include "node-vulkan-texture-abi.h"
#include "node-vulkan-render-abi.h"

napi_value release_operation(Call &c, Op op) {
    auto &objects = c.context.objects;
    auto done = [&]() { return c.number(0); };
    switch (op) {
    case destroy_buffer:
    case free_memory:
    case destroy_pool:
    case destroy_fence:
    case destroy_shader:
    case destroy_set_layout:
    case destroy_pipeline_layout:
    case destroy_pipeline: {
        auto d = DEVICE;
        Id id = c.big(1);
        c.idle(id);
        switch (op) {
        case destroy_buffer:
            doe_vk_destroy_buffer(d, c.native<VkBuffer>(id, Buffer));
            break;
        case free_memory:
            require(!c.get(id, Memory).linked, "memory is mapped");
            doe_vk_free(d, c.native<VkDeviceMemory>(id, Memory));
            break;
        case destroy_pool:
            doe_vk_destroy_pool(d, c.native<VkCommandPool>(id, Pool));
            break;
        case destroy_fence:
            require(!c.get(id, Fence).linked, "fence in flight");
            doe_vk_destroy_fence(d, c.native<VkFence>(id, Fence));
            break;
        case destroy_shader:
            doe_vk_destroy_shader(d, c.native<VkShaderModule>(id, Shader));
            break;
        case destroy_set_layout:
            doe_vk_destroy_set_layout(d, c.native<VkDescriptorSetLayout>(id, SetLayout));
            break;
        case destroy_pipeline_layout:
            doe_vk_destroy_pipeline_layout(d, c.native<VkPipelineLayout>(id, Layout));
            break;
        case destroy_pipeline:
            doe_vk_destroy_pipeline(d, c.native<VkPipeline>(id, Pipeline));
            break;
        default:
            break;
        }
        objects.erase(id);
        return done();
    }
    case free_command: {
        auto d = DEVICE;
        auto pool = NATIVE(VkCommandPool, 1, Pool);
        Id cmd = c.big(2);
        auto &cr = c.get(cmd, Command);
        require(cr.parent == c.big(1) && cr.phase != 3, "command in flight or wrong pool");
        c.idle(cmd);
        doe_vk_free_command(d, pool, c.native<VkCommandBuffer>(cmd, Command));
        objects.erase(cmd);
        return done();
    }
    case destroy_descriptor_pool: {
        auto d = DEVICE;
        Id id = c.big(1);
        auto p = c.native<VkDescriptorPool>(id, DescriptorPool);
        std::vector<Id> children;
        for (const auto &[key, r] : objects)
            if (r.parent == id) {
                c.idle(key);
                children.push_back(key);
            }
        doe_vk_destroy_descriptor_pool(d, p);
        for (auto key : children)
            objects.erase(key);
        objects.erase(id);
        return done();
    }
    case destroy_device: {
        Id id = c.big(0);
        auto d = DEVICE;
        for (const auto &[key, r] : objects)
            if (r.parent == id)
                require(r.kind == Queue, "device owns live resources");
        doe_vk_destroy_device(d);
        for (auto it = objects.begin(); it != objects.end();) {
            if (it->second.parent == id || it->first == id)
                it = objects.erase(it);
            else
                ++it;
        }
        c.context.device = 0;
        return done();
    }
    case destroy_instance: {
        auto i = NATIVE(VkInstance, 0, Instance);
        require(!c.context.device, "instance owns a device");
        doe_vk_destroy_instance(i);
        objects.clear();
        return done();
    }
    case close_transport: {
        require(objects.empty(), "transport still owns native objects");
        c.context.closed = true;
        return done();
    }
    default:
        throw std::logic_error("unexpected Vulkan operation");
    }
}

struct Method {
    const char *name;
    Op op;
    size_t argc;
    napi_value (*invoke)(Call &, Op);
};
#define METHOD(name, n, family) {#name, name, n, family##_operation}
const Method methods[] = {METHOD(instance, 1, adapter),
                          METHOD(destroy_instance, 1, release),
                          METHOD(physical_devices, 3, adapter),
                          METHOD(properties, 3, adapter),
                          METHOD(queue_families, 3, adapter),
                          METHOD(queue_family_stride, 0, adapter),
                          METHOD(queue_family_flags, 2, adapter),
                          METHOD(memory_types, 2, adapter),
                          METHOD(device, 3, adapter),
                          METHOD(destroy_device, 1, release),
                          METHOD(queue, 3, adapter),
                          METHOD(buffer, 4, mapped_buffer),
                          METHOD(destroy_buffer, 2, release),
                          METHOD(requirements, 4, mapped_buffer),
                          METHOD(allocate, 4, mapped_buffer),
                          {"free", free_memory, 2, release_operation},
                          METHOD(bind, 3, mapped_buffer),
                          METHOD(map, 4, mapped_buffer),
                          METHOD(unmap, 2, mapped_buffer),
                          METHOD(pool, 3, commands),
                          METHOD(destroy_pool, 2, release),
                          METHOD(command, 3, commands),
                          METHOD(free_command, 3, release),
                          METHOD(begin, 1, commands),
                          METHOD(copy, 6, commands),
                          METHOD(barrier, 5, commands),
                          METHOD(end, 1, commands),
                          METHOD(fence, 2, commands),
                          METHOD(destroy_fence, 2, release),
                          METHOD(submit, 3, commands),
                          METHOD(status, 2, commands),
                          METHOD(shader, 4, compute),
                          METHOD(destroy_shader, 2, release),
                          METHOD(set_layout, 4, compute),
                          METHOD(destroy_set_layout, 2, release),
                          METHOD(pipeline_layout, 4, compute),
                          METHOD(destroy_pipeline_layout, 2, release),
                          METHOD(compute_pipeline, 5, compute),
                          METHOD(destroy_pipeline, 2, release),
                          METHOD(descriptor_pool, 4, compute),
                          METHOD(destroy_descriptor_pool, 2, release),
                          METHOD(sets, 5, compute),
                          METHOD(storage, 5, compute),
                          METHOD(bind_pipeline, 2, compute),
                          METHOD(bind_sets, 4, compute),
                          METHOD(dispatch, 4, compute),
                          METHOD(zero_mapping, 2, mapped_buffer),
                          METHOD(read_mapping, 3, mapped_buffer),
                          METHOD(write_mapping, 3, mapped_buffer),
                          METHOD(render_image, 5, texture),
                          METHOD(render_pass, 5, render),
                          METHOD(destroy_render_pass, 2, render),
                          METHOD(framebuffer, 6, render),
                          METHOD(destroy_framebuffer, 2, render),
                          METHOD(begin_render, 6, render),
                          METHOD(end_render, 1, render),
                          METHOD(image, 4, texture),
                          METHOD(destroy_image, 2, texture),
                          METHOD(image_requirements, 4, texture),
                          METHOD(image_allocate, 5, texture),
                          METHOD(free_image_memory, 2, texture),
                          METHOD(bind_image, 3, texture),
                          METHOD(image_view, 3, texture),
                          METHOD(destroy_view, 2, texture),
                          METHOD(sampler, 2, texture),
                          METHOD(destroy_sampler, 2, texture),
                          METHOD(image_barrier, 8, texture),
                          METHOD(clear_color, 2, texture),
                          METHOD(buffer_to_image, 9, texture),
                          METHOD(image_to_buffer, 9, texture),
                          METHOD(close_transport, 0, release)};

napi_type_tag transport_tag{0x4caf878892d74a00, 0xb5bf663dea11ab04};
napi_value invoke(napi_env env, napi_callback_info info) {
    try {
        napi_value args[10], receiver;
        void *data;
        size_t argc = 10;
        require(napi_get_cb_info(env, info, &argc, args, &receiver, &data) == napi_ok, "invalid call");
        bool tagged = false;
        require(napi_check_object_type_tag(env, receiver, &transport_tag, &tagged) == napi_ok && tagged,
                "invalid transport receiver");
        Context *ctx = nullptr;
        require(napi_unwrap(env, receiver, reinterpret_cast<void **>(&ctx)) == napi_ok && ctx &&
                    !ctx->closed,
                "closed Vulkan transport");
        const Method &method = *static_cast<const Method *>(data);
        require(argc == method.argc, "wrong number of arguments");
        Call call_args{env, *ctx, args};
        return method.invoke(call_args, method.op);
    } catch (const std::exception &e) {
        napi_throw_error(env, nullptr, e.what());
        return nullptr;
    }
}
void retire_native(Context *ctx) {
    if (ctx->device) {
        auto device = reinterpret_cast<VkDevice>(ctx->objects.at(ctx->device).value);
        vkDeviceWaitIdle(device);
        // A Vulkan device requires all destroyable children to be released.
        const Kind order[] = {Pool, Framebuffer, RenderPass, DescriptorPool,   Fence,  Pipeline, Layout,
                              SetLayout, Shader, ImageView, Sampler, Image, ImageMemory, Buffer, Mapping, Memory};
        for (Kind k : order)
            for (auto &[id, r] : ctx->objects)
                if (r.kind == k) {
                    switch (k) {
                    case DescriptorPool:
                        doe_vk_destroy_descriptor_pool(device, reinterpret_cast<VkDescriptorPool>(r.value));
                        break;
                    case Pool:
                        doe_vk_destroy_pool(device, reinterpret_cast<VkCommandPool>(r.value));
                        break;
                    case Fence:
                        doe_vk_destroy_fence(device, reinterpret_cast<VkFence>(r.value));
                        break;
                    case Pipeline:
                        doe_vk_destroy_pipeline(device, reinterpret_cast<VkPipeline>(r.value));
                        break;
                    case Layout:
                        doe_vk_destroy_pipeline_layout(device, reinterpret_cast<VkPipelineLayout>(r.value));
                        break;
                    case SetLayout:
                        doe_vk_destroy_set_layout(device, reinterpret_cast<VkDescriptorSetLayout>(r.value));
                        break;
                    case Shader:
                        doe_vk_destroy_shader(device, reinterpret_cast<VkShaderModule>(r.value));
                        break;
                    case Buffer:
                        doe_vk_destroy_buffer(device, reinterpret_cast<VkBuffer>(r.value));
                        break;
                    case Framebuffer:
                        doe_vk_destroy_framebuffer(device, reinterpret_cast<VkFramebuffer>(r.value)); break;
                    case RenderPass:
                        doe_vk_destroy_render_pass(device, reinterpret_cast<VkRenderPass>(r.value)); break;
                    case ImageView:
                        doe_vk_destroy_view(device, reinterpret_cast<VkImageView>(r.value)); break;
                    case Sampler:
                        doe_vk_destroy_sampler(device, reinterpret_cast<VkSampler>(r.value)); break;
                    case Image:
                        doe_vk_destroy_image(device, reinterpret_cast<VkImage>(r.value)); break;
                    case ImageMemory:
                        doe_vk_free(device, reinterpret_cast<VkDeviceMemory>(r.value)); break;
                    case Mapping:
                        doe_vk_unmap(device,
                                     reinterpret_cast<VkDeviceMemory>(ctx->objects.at(r.parent).value));
                        break;
                    case Memory:
                        doe_vk_free(device, reinterpret_cast<VkDeviceMemory>(r.value));
                        break;
                    default:
                        break;
                    }
                }
        doe_vk_destroy_device(device);
    }
    for (const auto &[id, r] : ctx->objects)
        if (r.kind == Instance)
            doe_vk_destroy_instance(reinterpret_cast<VkInstance>(r.value));
    ctx->objects.clear();
    ctx->device = 0;
}
void release_owner(Context *ctx) {
    if (--ctx->owners == 0)
        delete ctx;
}
void retire_hook(Context *ctx) {
    napi_remove_async_cleanup_hook(ctx->cleanup_hook);
    release_owner(ctx);
}
void start_retirement(Context *ctx) {
    if (ctx->retiring)
        return;
    ctx->retiring = true;
    ctx->closed = true;
    if (ctx->objects.empty()) {
        retire_hook(ctx);
        return;
    }
    // Normal explicit destruction has already drained the fences. If a caller
    // abandons a live device, wait and tear it down off the JS event loop.
    ctx->work.data = ctx;
    const int queued = uv_queue_work(
        ctx->loop, &ctx->work, [](uv_work_t *w) { retire_native(static_cast<Context *>(w->data)); },
        [](uv_work_t *w, int) { retire_hook(static_cast<Context *>(w->data)); });
    if (queued != 0) {
        retire_native(ctx);
        retire_hook(ctx);
    }
}
void finalize(napi_env, void *data, void *) {
    auto *ctx = static_cast<Context *>(data);
    start_retirement(ctx);
    release_owner(ctx);
}

napi_value open(napi_env env, napi_callback_info) {
    napi_value host;
    napi_create_object(env, &host);
    auto *ctx = new Context;
    if (napi_get_uv_event_loop(env, &ctx->loop) != napi_ok ||
        napi_add_async_cleanup_hook(
            env,
            [](napi_async_cleanup_hook_handle, void *state) {
                start_retirement(static_cast<Context *>(state));
            },
            ctx, &ctx->cleanup_hook) != napi_ok) {
        delete ctx;
        napi_throw_error(env, nullptr, "cannot initialize Vulkan transport cleanup");
        return nullptr;
    }
    napi_wrap(env, host, ctx, finalize, nullptr, nullptr);
    napi_type_tag_object(env, host, &transport_tag);
    for (const auto &method : methods) {
        napi_value fn;
        napi_create_function(env, method.name, NAPI_AUTO_LENGTH, invoke, const_cast<Method *>(&method),
                             &fn);
        napi_set_named_property(env, host, method.name, fn);
    }
    return host;
}
} // namespace
NAPI_MODULE_INIT() {
    napi_value factory;
    napi_create_function(env, "openTransport", NAPI_AUTO_LENGTH, open, nullptr, &factory);
    napi_set_named_property(env, exports, "openTransport", factory);
    return exports;
}
