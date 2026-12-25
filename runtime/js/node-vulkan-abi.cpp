// Node-API binding of the Vulkan transport in vulkan-abi.h. It converts arguments, checks every typed-array length
// against what the C function reads or writes, and holds no policy. Node, Bun and Deno load the same file.
//
// A second thread waits for the device, so that JavaScript neither polls nor blocks. More threads make pipelines, because
// drivers compile the shader then. They use no libuv, which Bun lacks.
#include <node_api.h>
#include <cmath>
#include <condition_variable>
#include <cstdint>
#include <mutex>
#include <new>
#include <thread>
#include <tuple>
#include <type_traits>
#include <utility>
#include "node-ranges-abi.h"
#include "node-workers-abi.h"
#include "vulkan-abi.h"

namespace {
constexpr size_t MaxArguments = 6;
constexpr double WaitSliceNs = 100e6; // how long close() may have to wait for the thread
constexpr int32_t VkTimeout = 2;
// How many elements an array argument must hold: a fixed count, or the value of another argument.
constexpr int32_t count_in(int32_t argument) { return -1 - argument; }

// Waits for the timeline on a thread of its own and wakes JavaScript when it reaches the armed value.
class Waiter {
public:
    void start(DoeVulkan *device, napi_threadsafe_function callback) {
        vk = device;
        wake = callback;
        thread = std::thread([this] { run(); });
    }
    void arm(double value) {
        { std::lock_guard<std::mutex> lock(mutex); target = value; }
        changed.notify_one();
    }
    void stop() {
        if (!thread.joinable()) return;
        { std::lock_guard<std::mutex> lock(mutex); stopping = true; }
        changed.notify_one();
        thread.join();
    }

private:
    void run() {
        std::unique_lock<std::mutex> lock(mutex);
        for (;;) {
            changed.wait(lock, [this] { return stopping || target > 0; });
            if (stopping) return;
            const double value = target;
            lock.unlock();
            const int32_t result = doe_js_vk_wait(vk, value, WaitSliceNs);
            lock.lock();
            if (result == VkTimeout) continue; // look at `stopping` and `target` again
            if (target == value) target = 0;
            // Reached, or the device is lost: JavaScript asks which.
            napi_call_threadsafe_function(wake, nullptr, napi_tsfn_nonblocking);
        }
    }
    DoeVulkan *vk = nullptr;
    napi_threadsafe_function wake = nullptr;
    std::thread thread;
    std::mutex mutex;
    std::condition_variable changed;
    double target = 0;
    bool stopping = false;
};

// Makes one pipeline. Its transport outlives it.
struct PipelineJob final : doe::Job {
    PipelineJob(DoeVulkan *device, DoeVulkanPipeline *begun) : vk(device), pipeline(begun) {}
    ~PipelineJob() override { if (pipeline) doe_js_vk_pipeline_end(vk, pipeline, 0); }
    void run() override { doe_js_vk_pipeline_make(pipeline); }
    DoeVulkan *vk;
    DoeVulkanPipeline *pipeline;
};

struct Method;
struct Transport {
    DoeVulkan *vk = nullptr;
    napi_env env = nullptr;
    napi_threadsafe_function wake = nullptr;
    Waiter waiter;
    doe::WorkerPool workers;
};
struct Call {
    napi_env env;
    Transport *transport;
    const Method *method;
    napi_value args[MaxArguments];
    bool failed = false;
    void fail(const char *message) {
        if (!failed) napi_throw_type_error(env, "DOE_JS_ABI", message);
        failed = true;
    }
    double number(size_t i) {
        double value = 0;
        if (napi_get_value_double(env, args[i], &value) != napi_ok || !std::isfinite(value)) fail("expected a finite number");
        return value;
    }
    uint32_t word(size_t i) {
        uint32_t value = 0;
        if (napi_get_value_uint32(env, args[i], &value) != napi_ok) fail("expected an unsigned 32-bit number");
        return value;
    }
    void *array(size_t i, napi_typedarray_type wanted);
};
using Invoke = napi_value (*)(Call &);
struct Method {
    const char *name;
    Invoke invoke;
    int32_t lengths[MaxArguments];
};

void *Call::array(size_t i, napi_typedarray_type wanted) {
    napi_typedarray_type type;
    size_t count = 0;
    void *data = nullptr;
    const int32_t rule = method->lengths[i];
    const double needed = rule < 0 ? number(static_cast<size_t>(-1 - rule)) : rule;
    // Never ask for the ArrayBuffer here. In Bun that moves a small array's storage and leaves `data` stale.
    if (napi_get_typedarray_info(env, args[i], &type, &count, &data, nullptr, nullptr) != napi_ok || type != wanted ||
        !(needed >= 0) || static_cast<double>(count) < needed) {
        fail("typed array has the wrong type or length");
        return nullptr;
    }
    return data;
}

template <class T> T read(Call &c, size_t i) {
    if constexpr (std::is_same_v<T, double>) return c.number(i);
    else if constexpr (std::is_same_v<T, uint32_t>) return c.word(i);
    else {
        using Element = std::remove_const_t<std::remove_pointer_t<T>>;
        constexpr napi_typedarray_type type = std::is_same_v<Element, uint32_t> ? napi_uint32_array
            : std::is_same_v<Element, double> ? napi_float64_array : napi_uint8_array;
        return static_cast<T>(c.array(i, type));
    }
}
template <class T> napi_value write(napi_env env, T value) {
    napi_value result = nullptr;
    if constexpr (std::is_same_v<T, double>) napi_create_double(env, value, &result);
    else if constexpr (std::is_same_v<T, uint32_t>) napi_create_uint32(env, value, &result);
    else if constexpr (std::is_same_v<T, int32_t>) napi_create_int32(env, value, &result);
    else napi_create_string_utf8(env, value, NAPI_AUTO_LENGTH, &result);
    return result;
}
template <auto Function> struct Bind;
template <class Result, class... Args, Result (*Function)(DoeVulkan *, Args...)> struct Bind<Function> {
    static_assert(sizeof...(Args) <= MaxArguments);
    template <size_t... I> static napi_value call(Call &c, std::index_sequence<I...>) {
        // Braced initialization reads the arguments in order.
        const std::tuple<Args...> values{read<Args>(c, I)...};
        if (c.failed) return nullptr;
        if constexpr (std::is_void_v<Result>) { Function(c.transport->vk, std::get<I>(values)...); return nullptr; }
        else return write<Result>(c.env, Function(c.transport->vk, std::get<I>(values)...));
    }
    static napi_value invoke(Call &c) { return call(c, std::index_sequence_for<Args...>{}); }
};

// Call once, after device() succeeded.
napi_value on_wake(Call &c) {
    napi_value name;
    napi_create_string_utf8(c.env, "doe-vulkan-completion", NAPI_AUTO_LENGTH, &name);
    if (c.transport->wake || napi_create_threadsafe_function(c.env, c.args[0], nullptr, name, 0, 1, nullptr, nullptr, nullptr, nullptr,
                                                             &c.transport->wake) != napi_ok) {
        c.fail("expected one completion callback");
        return nullptr;
    }
    // Only a pending wait keeps the process alive.
    napi_unref_threadsafe_function(c.env, c.transport->wake);
    c.transport->waiter.start(c.transport->vk, c.transport->wake);
    c.transport->workers.start([](void *wake) {
        napi_call_threadsafe_function(static_cast<napi_threadsafe_function>(wake), nullptr, napi_tsfn_nonblocking);
    }, c.transport->wake);
    return nullptr;
}
napi_value arm(Call &c) {
    const double value = c.number(0);
    if (!c.failed) c.transport->waiter.arm(value);
    return nullptr;
}
napi_value hold(Call &c) {
    if (c.word(0)) napi_ref_threadsafe_function(c.env, c.transport->wake);
    else napi_unref_threadsafe_function(c.env, c.transport->wake);
    return nullptr;
}
// The number of the job that makes the pipeline, or 0 when no thread can.
napi_value pipeline_later(Call &c) {
    const uint32_t kind = c.word(0), count = c.word(2), name_bytes = c.word(4);
    const auto *words = read<const uint32_t *>(c, 1);
    const auto *names = read<const uint8_t *>(c, 3);
    if (c.failed) return nullptr;
    DoeVulkan *vk = c.transport->vk;
    DoeVulkanPipeline *begun = doe_js_vk_pipeline_begin(vk, kind, words, count, names, name_bytes);
    return write<uint32_t>(c.env, begun ? c.transport->workers.add(std::make_shared<PipelineJob>(vk, begun)) : 0);
}
napi_value job_ended(Call &c) {
    const uint32_t job = c.word(0);
    return c.failed ? nullptr : write<uint32_t>(c.env, c.transport->workers.has_ended(job));
}
// Puts the pipeline of an open job in a slot, which may mean waiting for it.
napi_value pipeline_made(Call &c) {
    const uint32_t number = c.word(0), slot = c.word(1);
    if (c.failed) return nullptr;
    const auto job = std::static_pointer_cast<PipelineJob>(c.transport->workers.take(number));
    if (!job) { c.fail("unknown job"); return nullptr; }
    return write<int32_t>(c.env, doe_js_vk_pipeline_end(c.transport->vk, std::exchange(job->pipeline, nullptr), slot));
}
napi_value stop_jobs(Call &c) {
    c.transport->workers.stop();
    return nullptr;
}

void shut(Transport &transport) {
    if (!transport.vk) return;
    transport.waiter.stop();
    transport.workers.stop();
    if (transport.wake) napi_release_threadsafe_function(transport.wake, napi_tsfn_abort);
    doe_js_vk_close(transport.vk);
    transport.vk = nullptr;
    transport.wake = nullptr;
}
napi_value close(Call &c) {
    shut(*c.transport);
    return nullptr;
}

#define METHOD(NAME, ...) {#NAME, Bind<doe_js_vk_##NAME>::invoke, {__VA_ARGS__}}
const Method methods[] = {
    METHOD(error), METHOD(adapter_count), METHOD(adapter, 0, DOE_VK_ADAPTER_WORDS, DOE_VK_ADAPTER_LIMITS, count_in(4)),
    METHOD(format, 0, 0, 3), METHOD(device, 0, 0, DOE_VK_FEATURE_WORDS), METHOD(reserve), METHOD(create, 0, 0, count_in(3)),
    METHOD(destroy, count_in(1)), METHOD(shader, 0, count_in(2)), METHOD(pipeline, 0, 0, count_in(3), 0, count_in(5)),
    METHOD(allocate_sets, 0, 0, count_in(3)), METHOD(write_sets, count_in(1)),
    METHOD(requirements, 0, 6), METHOD(bind), METHOD(write, 0, 0, count_in(3)), METHOD(read, 0, 0, count_in(3)), METHOD(zero),
    METHOD(submit, 0, 0, count_in(3)), METHOD(record, 0, count_in(2)), METHOD(submit_recorded), METHOD(completed), METHOD(wait),
    {"on_wake", on_wake, {}}, {"arm", arm, {}}, {"hold", hold, {}}, {"close", close, {}},
    {"pipeline_later", pipeline_later, {0, count_in(2), 0, count_in(4)}}, {"pipeline_made", pipeline_made, {}},
    {"job_ended", job_ended, {}}, {"stop_jobs", stop_jobs, {}},
};
constexpr size_t MethodCount = sizeof(methods) / sizeof(methods[0]);

struct Binding { Transport *transport; const Method *method; };
struct Session { Transport transport; Binding bindings[MethodCount]; };

napi_value dispatch(napi_env env, napi_callback_info info) {
    Call call{};
    size_t count = MaxArguments;
    void *data;
    napi_get_cb_info(env, info, &count, call.args, nullptr, &data);
    const auto *binding = static_cast<Binding *>(data);
    call.env = env;
    call.transport = binding->transport;
    call.method = binding->method;
    if (!call.transport->vk) { call.fail("the Vulkan transport is closed"); return nullptr; }
    return binding->method->invoke(call);
}

// Returns null when this machine has no usable Vulkan.
napi_value open_transport(napi_env env, napi_callback_info) {
    napi_value result;
    DoeVulkan *vk = doe_js_vk_open();
    if (!vk) {
        napi_get_null(env, &result);
        return result;
    }
    auto *session = new (std::nothrow) Session{};
    if (!session) {
        doe_js_vk_close(vk);
        napi_throw_error(env, "DOE_JS_OUT_OF_MEMORY", "Vulkan transport allocation failed");
        return nullptr;
    }
    session->transport.vk = vk;
    session->transport.env = env;
    napi_create_object(env, &result);
    for (size_t i = 0; i < MethodCount; i++) {
        session->bindings[i] = {&session->transport, &methods[i]};
        napi_value function;
        napi_create_function(env, methods[i].name, NAPI_AUTO_LENGTH, dispatch, &session->bindings[i], &function);
        napi_set_named_property(env, result, methods[i].name, function);
    }
    add_range_functions(env, result);
    // The methods may outlive close(), so the session lives as long as the environment.
    napi_add_env_cleanup_hook(env, [](void *data) {
        auto *owned = static_cast<Session *>(data);
        shut(owned->transport);
        delete owned;
    }, session);
    return result;
}

napi_value initialize(napi_env env, napi_value exports) {
    napi_value function;
    napi_create_function(env, "openTransport", NAPI_AUTO_LENGTH, open_transport, nullptr, &function);
    napi_set_named_property(env, exports, "openTransport", function);
    return exports;
}
} // namespace

NAPI_MODULE(doe_js_vulkan, initialize)
