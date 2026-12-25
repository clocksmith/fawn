// Node-API binding of the Vulkan transport in vulkan-abi.h. Node, Bun and Deno load the same file.
//
// A second thread waits for the device, so that JavaScript neither polls nor blocks. More threads make pipelines, because
// drivers compile the shader then. They use no libuv, which Bun lacks.
#include <algorithm>
#include <condition_variable>
#include <mutex>
#include <thread>
#include "node-workers-abi.h"
#include "vulkan-abi.h"
#define DOE_TRANSPORT DoeVulkan
#define DOE_FUNCTION(NAME) doe_js_vk_##NAME
#include "node-calls-abi.h"

namespace {
constexpr double WaitSliceNs = 100e6; // how long close() may have to wait for the thread
constexpr int32_t VkTimeout = 2;

// Waits for the timeline on a thread of its own and wakes JavaScript when it reaches the armed value.
//
// JavaScript may arm an earlier value while the thread waits for a later one. So the thread waits for one submission after
// the other. A second semaphore to interrupt it would cost a processor core where the driver can only poll two of them.
class Waiter {
public:
    void start(DoeVulkan *device, napi_threadsafe_function callback) {
        vk = device;
        wake = callback;
        thread = std::thread([this] { run(); });
    }
    /** Whether the timeline has reached `value` already. Otherwise JavaScript is woken when it does. */
    bool arm(double value) {
        {
            std::lock_guard<std::mutex> lock(mutex);
            if (awaited > value) return true;
            target = value;
        }
        changed.notify_one();
        return false;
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
            const double value = target, completed = doe_js_vk_completed(vk);
            awaited = completed < 0 ? value : std::min(value, completed + 1);
            const double next = awaited;
            lock.unlock();
            const int32_t result = doe_js_vk_wait(vk, next, WaitSliceNs);
            lock.lock();
            awaited = 0;
            if (result == VkTimeout || (!result && next < value)) continue; // look at `stopping` and `target` again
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
    double target = 0;  // what JavaScript asked for, or 0
    double awaited = 0; // what the thread waits for, or 0: everything before it has completed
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

struct VulkanTransport : Transport {
    Waiter waiter;
    doe::WorkerPool workers;
};
VulkanTransport &vulkan(Call &c) { return *static_cast<VulkanTransport *>(c.transport); }

// Call once, after device() succeeded.
napi_value on_wake(Call &c) {
    if (!take_wake(c)) return nullptr;
    vulkan(c).waiter.start(c.transport->native, c.transport->wake);
    vulkan(c).workers.start([](void *wake) {
        napi_call_threadsafe_function(static_cast<napi_threadsafe_function>(wake), nullptr, napi_tsfn_nonblocking);
    }, c.transport->wake);
    return nullptr;
}
napi_value arm(Call &c) {
    const double value = c.number(0);
    return c.failed ? nullptr : write<uint32_t>(c.env, vulkan(c).waiter.arm(value));
}
// The number of the job that makes the pipeline, or 0 when no thread can.
napi_value pipeline_later(Call &c) {
    const uint32_t kind = c.word(0), count = c.word(2), name_bytes = c.word(4);
    const auto *words = read<const uint32_t *>(c, 1);
    const auto *names = read<const uint8_t *>(c, 3);
    if (c.failed) return nullptr;
    DoeVulkan *vk = c.transport->native;
    DoeVulkanPipeline *begun = doe_js_vk_pipeline_begin(vk, kind, words, count, names, name_bytes);
    return write<uint32_t>(c.env, begun ? vulkan(c).workers.add(std::make_shared<PipelineJob>(vk, begun)) : 0);
}
napi_value job_ended(Call &c) {
    const uint32_t job = c.word(0);
    return c.failed ? nullptr : write<uint32_t>(c.env, vulkan(c).workers.has_ended(job));
}
// Puts the pipeline of an open job in a slot, which may mean waiting for it.
napi_value pipeline_made(Call &c) {
    const uint32_t number = c.word(0), slot = c.word(1);
    if (c.failed) return nullptr;
    const auto job = std::static_pointer_cast<PipelineJob>(vulkan(c).workers.take(number));
    if (!job) { c.fail("unknown job"); return nullptr; }
    return write<int32_t>(c.env, doe_js_vk_pipeline_end(c.transport->native, std::exchange(job->pipeline, nullptr), slot));
}
napi_value stop_jobs(Call &c) {
    vulkan(c).workers.stop();
    return nullptr;
}

void shut(VulkanTransport &transport) {
    if (!transport.native) return;
    transport.waiter.stop();
    transport.workers.stop();
    if (transport.wake) napi_release_threadsafe_function(transport.wake, napi_tsfn_abort);
    doe_js_vk_close(transport.native);
    transport.native = nullptr;
    transport.wake = nullptr;
}
napi_value close(Call &c) {
    shut(vulkan(c));
    return nullptr;
}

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

struct Session { VulkanTransport transport; Binding bindings[MethodCount]; };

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
    session->transport.native = vk;
    session->transport.env = env;
    result = transport_object(&session->transport, session->bindings, methods, MethodCount);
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
