/* SPDX-License-Identifier: MIT */
/* Node-API binding of the Vulkan transport in vulkan-abi.h. Node, Bun and Deno load the same file.
 *
 * A second thread waits for the device, so that JavaScript neither polls nor blocks. More threads make pipelines, because
 * drivers compile the shader then. They use no libuv, which Bun lacks. */
/* glibc needs this before the first system header for MAP_ANONYMOUS in strict C11. */
#if defined(__linux__) && !defined(_DEFAULT_SOURCE)
#define _DEFAULT_SOURCE
#endif
#define DOE_WORKERS_IMPLEMENTATION
#include "node-workers-abi.h"
#include "vulkan-abi.h"
#define DOE_TRANSPORT DoeVulkan
#define DOE_FUNCTION(NAME) doe_js_vk_##NAME
#include "node-calls-abi.h"

#define DOE_VK_WAIT_SLICE_NS 100e6 /* how long close() may have to wait for the thread */
#define DOE_VK_TIMEOUT 2

/* Waits for the timeline on a thread of its own and wakes JavaScript when it reaches the armed value.
 *
 * JavaScript may arm an earlier value while the thread waits for a later one. So the thread waits for one submission after
 * the other. A second semaphore to interrupt it would cost a processor core where the driver can only poll two of them. */
typedef struct DoeVkWaiter {
    DoeVulkan *vk;
    napi_threadsafe_function wake;
    DoeThread thread;
    bool running;
    DoeMutex mutex;
    DoeCond changed;
    double target;  /* what JavaScript asked for, or 0 */
    double awaited; /* what the thread waits for, or 0: everything before it has completed */
    bool stopping;
} DoeVkWaiter;

#if defined(_WIN32)
static unsigned __stdcall doe_waiter_thread(void *arg)
#else
static void *doe_waiter_thread(void *arg)
#endif
{
    DoeVkWaiter *w = (DoeVkWaiter *)arg;
    doe_mutex_lock(&w->mutex);
    for (;;) {
        while (!w->stopping && !(w->target > 0.0)) {
            doe_cond_wait(&w->changed, &w->mutex);
        }
        if (w->stopping) {
            doe_mutex_unlock(&w->mutex);
            return 0;
        }
        const double value = w->target;
        const double completed = doe_js_vk_completed(w->vk);
        double step = value;
        if (!(completed < 0.0) && completed + 1.0 < step) step = completed + 1.0;
        w->awaited = step;
        doe_mutex_unlock(&w->mutex);

        const int32_t result = doe_js_vk_wait(w->vk, step, DOE_VK_WAIT_SLICE_NS);

        doe_mutex_lock(&w->mutex);
        w->awaited = 0.0;
        if (result == DOE_VK_TIMEOUT || (!result && step < value)) continue; /* look at `stopping` and `target` again */
        if (w->target == value) w->target = 0.0;
        /* Reached, or the device is lost: JavaScript asks which. */
        napi_call_threadsafe_function(w->wake, NULL, napi_tsfn_nonblocking);
    }
}

static void doe_waiter_init(DoeVkWaiter *w)
{
    doe_mutex_init(&w->mutex);
    doe_cond_init(&w->changed);
}

static void doe_waiter_start(DoeVkWaiter *w, DoeVulkan *device, napi_threadsafe_function callback)
{
    w->vk = device;
    w->wake = callback;
#if defined(_WIN32)
    uintptr_t handle = _beginthreadex(NULL, 0, doe_waiter_thread, w, 0, NULL);
    if (handle) {
        w->thread = (HANDLE)handle;
        w->running = true;
    }
#else
    if (pthread_create(&w->thread, NULL, doe_waiter_thread, w) == 0) {
        w->running = true;
    }
#endif
}

/* Whether the timeline has reached `value` already. Otherwise JavaScript is woken when it does. */
static bool doe_waiter_arm(DoeVkWaiter *w, double value)
{
    doe_mutex_lock(&w->mutex);
    if (w->awaited > value) {
        doe_mutex_unlock(&w->mutex);
        return true;
    }
    w->target = value;
    doe_cond_signal(&w->changed);
    doe_mutex_unlock(&w->mutex);
    return false;
}

static void doe_waiter_stop(DoeVkWaiter *w)
{
    if (!w->running) return;
    doe_mutex_lock(&w->mutex);
    w->stopping = true;
    doe_cond_signal(&w->changed);
    doe_mutex_unlock(&w->mutex);
    doe_workers_join_one(w->thread);
    w->running = false;
    w->stopping = false;
}

/* Makes one pipeline. Its transport outlives it. */
typedef struct DoePipelineJob {
    DoeVulkan *vk;
    DoeVulkanPipeline *pipeline;
} DoePipelineJob;

static void doe_pipeline_job_run(void *arg)
{
    DoePipelineJob *job = (DoePipelineJob *)arg;
    doe_js_vk_pipeline_make(job->pipeline);
}

static void doe_pipeline_job_free(void *arg)
{
    DoePipelineJob *job = (DoePipelineJob *)arg;
    if (!job) return;
    if (job->pipeline) doe_js_vk_pipeline_end(job->vk, job->pipeline, 0);
    free(job);
}

typedef struct DoeVulkanTransport {
    DoeTransport base;
    DoeVkWaiter waiter;
    DoeWorkerPool workers;
} DoeVulkanTransport;

static DoeVulkanTransport *doe_vk_of(DoeCall *c)
{
    return (DoeVulkanTransport *)c->transport;
}

static void doe_vk_worker_wake(void *wake)
{
    napi_call_threadsafe_function((napi_threadsafe_function)wake, NULL, napi_tsfn_nonblocking);
}

/* Call once, after device() succeeded. */
static napi_value doe_vk_on_wake(DoeCall *c)
{
    if (!doe_take_wake(c)) return NULL;
    DoeVulkanTransport *vt = doe_vk_of(c);
    doe_waiter_start(&vt->waiter, c->transport->native, c->transport->wake);
    doe_workers_start(&vt->workers, doe_vk_worker_wake, c->transport->wake);
    return NULL;
}

static napi_value doe_vk_arm(DoeCall *c)
{
    const double value = doe_call_number(c, 0);
    return c->failed ? NULL : doe_write_u32(c->env, doe_waiter_arm(&doe_vk_of(c)->waiter, value) ? 1u : 0u);
}

/* The number of the job that makes the pipeline, or 0 when no thread can. */
static napi_value doe_vk_pipeline_later(DoeCall *c)
{
    const uint32_t kind = doe_call_word(c, 0);
    const uint32_t *words = (const uint32_t *)doe_call_array(c, 1, napi_uint32_array);
    const uint32_t count = doe_call_word(c, 2);
    const uint8_t *names = (const uint8_t *)doe_call_array(c, 3, napi_uint8_array);
    const uint32_t name_bytes = doe_call_word(c, 4);
    if (c->failed) return NULL;
    DoeVulkan *vk = c->transport->native;
    DoeVulkanPipeline *begun = doe_js_vk_pipeline_begin(vk, kind, words, count, names, name_bytes);
    if (!begun) return doe_write_u32(c->env, 0);
    DoePipelineJob *job = (DoePipelineJob *)calloc(1, sizeof(*job));
    if (!job) {
        doe_js_vk_pipeline_end(vk, begun, 0);
        return doe_write_u32(c->env, 0);
    }
    job->vk = vk;
    job->pipeline = begun;
    return doe_write_u32(c->env, doe_workers_add(&doe_vk_of(c)->workers, job, doe_pipeline_job_run, doe_pipeline_job_free));
}

static napi_value doe_vk_job_ended(DoeCall *c)
{
    const uint32_t job = doe_call_word(c, 0);
    return c->failed ? NULL : doe_write_u32(c->env, doe_workers_has_ended(&doe_vk_of(c)->workers, job) ? 1u : 0u);
}

/* Puts the pipeline of an open job in a slot, which may mean waiting for it. */
static napi_value doe_vk_pipeline_made(DoeCall *c)
{
    const uint32_t number = doe_call_word(c, 0);
    const uint32_t slot = doe_call_word(c, 1);
    if (c->failed) return NULL;
    DoePipelineJob *job = (DoePipelineJob *)doe_workers_take(&doe_vk_of(c)->workers, number);
    if (!job) {
        doe_call_fail(c, "unknown job");
        return NULL;
    }
    DoeVulkanPipeline *pipeline = job->pipeline;
    job->pipeline = NULL;
    free(job);
    return doe_write_i32(c->env, doe_js_vk_pipeline_end(c->transport->native, pipeline, slot));
}

static napi_value doe_vk_stop_jobs(DoeCall *c)
{
    doe_workers_stop(&doe_vk_of(c)->workers);
    return NULL;
}

static void doe_vk_shut(DoeVulkanTransport *transport)
{
    if (!transport->base.native) return;
    doe_waiter_stop(&transport->waiter);
    doe_workers_stop(&transport->workers);
    if (transport->base.wake) napi_release_threadsafe_function(transport->base.wake, napi_tsfn_abort);
    doe_js_vk_close(transport->base.native);
    transport->base.native = NULL;
    transport->base.wake = NULL;
}

static napi_value doe_vk_close(DoeCall *c)
{
    doe_vk_shut(doe_vk_of(c));
    return NULL;
}

DOE_BIND0(error, S)
DOE_BIND0(adapter_count, U)
DOE_BIND5(adapter, I, U, MW, MD, MB, U)
DOE_BIND3(format, I, U, U, MW)
DOE_BIND3(device, I, U, U, CW)
DOE_BIND1(reserve, I, U)
DOE_BIND4(create, I, U, U, CW, U)
DOE_BIND2(destroy, V, CW, U)
DOE_BIND3(shader, I, U, CW, U)
DOE_BIND6(pipeline, I, U, U, CW, U, CB, U)
DOE_BIND4(allocate_sets, I, U, U, CW, U)
DOE_BIND2(write_sets, V, CW, U)
DOE_BIND2(requirements, V, U, MW)
DOE_BIND3(bind, I, U, U, D)
DOE_BIND4(write, V, U, D, CB, U)
DOE_BIND4(read, V, U, D, MB, U)
DOE_BIND3(zero, V, U, D, D)
DOE_BIND4(submit, I, U, D, CW, U)
DOE_BIND3(record, I, U, CW, U)
DOE_BIND2(submit_recorded, I, U, D)
DOE_BIND0(completed, D)
DOE_BIND2(wait, I, D, D)

static const DoeMethod doe_vulkan_methods[] = {
    DOE_METHOD(error, 0), DOE_METHOD(adapter_count, 0),
    DOE_METHOD(adapter, 0, DOE_VK_ADAPTER_WORDS, DOE_VK_ADAPTER_LIMITS, DOE_COUNT_IN(4)),
    DOE_METHOD(format, 0, 0, 3), DOE_METHOD(device, 0, 0, DOE_VK_FEATURE_WORDS), DOE_METHOD(reserve, 0),
    DOE_METHOD(create, 0, 0, DOE_COUNT_IN(3)), DOE_METHOD(destroy, DOE_COUNT_IN(1)),
    DOE_METHOD(shader, 0, DOE_COUNT_IN(2)),
    DOE_METHOD(pipeline, 0, 0, DOE_COUNT_IN(3), 0, DOE_COUNT_IN(5)),
    DOE_METHOD(allocate_sets, 0, 0, DOE_COUNT_IN(3)), DOE_METHOD(write_sets, DOE_COUNT_IN(1)),
    DOE_METHOD(requirements, 0, 6), DOE_METHOD(bind, 0),
    DOE_METHOD(write, 0, 0, DOE_COUNT_IN(3)), DOE_METHOD(read, 0, 0, DOE_COUNT_IN(3)), DOE_METHOD(zero, 0),
    DOE_METHOD(submit, 0, 0, DOE_COUNT_IN(3)), DOE_METHOD(record, 0, DOE_COUNT_IN(2)), DOE_METHOD(submit_recorded, 0),
    DOE_METHOD(completed, 0), DOE_METHOD(wait, 0),
    {"on_wake", doe_vk_on_wake, {0}}, {"arm", doe_vk_arm, {0}}, {"hold", doe_call_hold, {0}}, {"close", doe_vk_close, {0}},
    {"pipeline_later", doe_vk_pipeline_later, {0, DOE_COUNT_IN(2), 0, DOE_COUNT_IN(4)}},
    {"pipeline_made", doe_vk_pipeline_made, {0}},
    {"job_ended", doe_vk_job_ended, {0}}, {"stop_jobs", doe_vk_stop_jobs, {0}},
};

#define DOE_VK_METHOD_COUNT (sizeof(doe_vulkan_methods) / sizeof(doe_vulkan_methods[0]))

typedef struct DoeVulkanSession {
    DoeVulkanTransport transport;
    DoeBinding bindings[DOE_VK_METHOD_COUNT];
} DoeVulkanSession;

static void doe_vk_session_cleanup(void *data)
{
    DoeVulkanSession *owned = (DoeVulkanSession *)data;
    doe_vk_shut(&owned->transport);
    doe_cond_destroy(&owned->transport.waiter.changed);
    doe_mutex_destroy(&owned->transport.waiter.mutex);
    doe_cond_destroy(&owned->transport.workers.ended);
    doe_cond_destroy(&owned->transport.workers.added);
    doe_mutex_destroy(&owned->transport.workers.lock);
    free(owned);
}

/* Returns null when this machine has no usable Vulkan. */
static napi_value doe_vk_open_transport(napi_env env, napi_callback_info info)
{
    napi_value result = NULL;
    (void)info;
    DoeVulkan *vk = doe_js_vk_open();
    if (!vk) {
        napi_get_null(env, &result);
        return result;
    }
    DoeVulkanSession *session = (DoeVulkanSession *)calloc(1, sizeof(*session));
    if (!session) {
        doe_js_vk_close(vk);
        napi_throw_error(env, "DOE_JS_OUT_OF_MEMORY", "Vulkan transport allocation failed");
        return NULL;
    }
    doe_waiter_init(&session->transport.waiter);
    doe_workers_init(&session->transport.workers);
    session->transport.base.native = vk;
    session->transport.base.env = env;
    result = doe_transport_object(&session->transport.base, session->bindings, doe_vulkan_methods, DOE_VK_METHOD_COUNT);
    /* The methods may outlive close(), so the session lives as long as the environment. */
    napi_add_env_cleanup_hook(env, doe_vk_session_cleanup, session);
    return result;
}

static napi_value doe_vk_initialize(napi_env env, napi_value exports)
{
    napi_value function = NULL;
    napi_create_function(env, "openTransport", NAPI_AUTO_LENGTH, doe_vk_open_transport, NULL, &function);
    napi_set_named_property(env, exports, "openTransport", function);
    return exports;
}

NAPI_MODULE(doe_js_vulkan, doe_vk_initialize)
