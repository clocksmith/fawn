/*
 * doe_napi_queue_poll.c — Non-blocking queue work-done for onSubmittedWorkDone.
 *
 * queueWorkDoneBegin registers one work-done future and returns a handle;
 * queueWorkDonePoll reports completion. JavaScript yields to the event loop
 * between polls, so other work (file reads, parsing, other promises) proceeds
 * while the GPU runs, as Dawn's Node binding does, instead of blocking the
 * thread in queueFlush.
 *
 * With Doe's own runtime the callback runs on the device's progress thread as
 * soon as the work ends (ALLOW_SPONTANEOUS) and wakes the function that
 * queueWorkDoneWakes took, so nothing has to poll. Other providers may only
 * notice completion inside wgpuInstanceProcessEvents, which the poll calls.
 * The handle and the callback share the allocation: the second to end frees it.
 * A callback may run after its environment has ended, so the addon stays loaded.
 */
#include "doe_napi_internal.h"
#include "doe_napi_library.h"
#include "doe_napi_timeout.h"
#include <stdatomic.h>

/* Outlives its environment while callbacks are pending; `wake` is NULL from
 * the environment's cleanup on, before Node finalizes the function itself. */
struct WorkDoneWaker {
    atomic_flag lock;
    napi_threadsafe_function wake;
    _Atomic uint32_t references;
};

typedef struct {
    QueueWorkDoneResult result; /* Read after `ends` shows the callback ran. */
    WGPUInstance instance;
    WorkDoneWaker* waker;       /* NULL: the callback runs only in the poll. */
    uint64_t started_ns;
    _Atomic uint32_t ends;
} PendingWorkDone;

enum { WORK_ENDED = 1, HANDLE_ENDED = 2 };

static void waker_release(WorkDoneWaker* waker) {
    if (waker && atomic_fetch_sub(&waker->references, 1) == 1) free(waker);
}

static void pending_work_done_callback(uint32_t status, WGPUStringView message, void* userdata1, void* userdata2) {
    PendingWorkDone* pending = (PendingWorkDone*)userdata1;
    WorkDoneWaker* waker = pending->waker;
    queue_work_done_callback(status, message, &pending->result, userdata2);
    if (atomic_fetch_or(&pending->ends, WORK_ENDED) & HANDLE_ENDED) free(pending);
    if (!waker) return;
    while (atomic_flag_test_and_set(&waker->lock)) {}
    if (waker->wake) napi_call_threadsafe_function(waker->wake, NULL, napi_tsfn_nonblocking);
    atomic_flag_clear(&waker->lock);
    waker_release(waker);
}

static void pending_work_done_finalize(napi_env env, void* data, void* hint) {
    (void)env;
    (void)hint;
    PendingWorkDone* pending = (PendingWorkDone*)data;
    if (atomic_fetch_or(&pending->ends, HANDLE_ENDED) & WORK_ENDED) free(pending);
}

/* Takes the function to call when submitted work has ended, once for each
 * environment. False: this provider has to be polled. */
napi_value doe_queue_work_done_wakes(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 1);
    CHECK_LIB_LOADED(env);
    DoeEnvState* state = doe_env_state(env);
    napi_value name, result;
    if (pfn_doeNativeQueueBundle && !state->work_done_waker && doe_library_keep()) {
        WorkDoneWaker* waker = (WorkDoneWaker*)calloc(1, sizeof(*waker));
        if (!waker) NAPI_THROW(env, "queueWorkDoneWakes: out of memory");
        atomic_init(&waker->references, 1);
        if (napi_create_string_utf8(env, "doe-gpu work done", NAPI_AUTO_LENGTH, &name) != napi_ok ||
            napi_create_threadsafe_function(env, _args[0], NULL, name, 0, 1, NULL, NULL, NULL,
                js_call_uncaptured_error, &waker->wake) != napi_ok) {
            free(waker);
            NAPI_THROW(env, "queueWorkDoneWakes: the wake-up could not be created");
        }
        napi_unref_threadsafe_function(env, waker->wake);
        state->work_done_waker = waker;
    }
    napi_get_boolean(env, state->work_done_waker != NULL, &result);
    return result;
}

void work_done_waker_end(DoeEnvState* state) {
    WorkDoneWaker* waker = state->work_done_waker;
    if (!waker) return;
    state->work_done_waker = NULL;
    while (atomic_flag_test_and_set(&waker->lock)) {}
    napi_threadsafe_function wake = waker->wake;
    waker->wake = NULL;
    atomic_flag_clear(&waker->lock);
    napi_release_threadsafe_function(wake, napi_tsfn_release);
    waker_release(waker);
}

napi_value doe_queue_work_done_begin(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 2);
    CHECK_LIB_LOADED(env);
    WGPUInstance inst = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_INSTANCE);
    WGPUQueue queue = unwrap_typed_ptr(env, _args[1], DOE_HANDLE_QUEUE);
    if (!queue) NAPI_THROW(env, "queueWorkDoneBegin requires queue");
    if (!inst || !pfn_wgpuInstanceProcessEvents) {
        napi_throw_error(env, "DOE_QUEUE_UNAVAILABLE", "queueWorkDoneBegin requires an instance that processes events");
        return NULL;
    }
    PendingWorkDone* pending = (PendingWorkDone*)calloc(1, sizeof(PendingWorkDone));
    if (!pending) NAPI_THROW(env, "queueWorkDoneBegin: out of memory");
    pending->instance = inst;
    pending->started_ns = monotonic_now_ns();
    pending->waker = doe_env_state(env)->work_done_waker;
    if (pending->waker) atomic_fetch_add(&pending->waker->references, 1);
    WGPUQueueWorkDoneCallbackInfo cb_info = {
        .nextInChain = NULL,
        .mode = pending->waker ? WGPU_CALLBACK_MODE_ALLOW_SPONTANEOUS : WGPU_CALLBACK_MODE_ALLOW_PROCESS_EVENTS,
        .callback = pending_work_done_callback, .userdata1 = pending, .userdata2 = NULL,
    };
    WGPUFuture future = pfn_wgpuQueueOnSubmittedWorkDone(queue, cb_info);
    if (future.id == 0) {
        waker_release(pending->waker);
        free(pending);
        NAPI_THROW(env, "queueWorkDoneBegin: queue work-done future unavailable");
    }
    napi_value handle;
    if (napi_create_external(env, pending, pending_work_done_finalize, NULL, &handle) != napi_ok) {
        pending_work_done_finalize(env, pending, NULL); /* A pending callback still owns the allocation. */
        NAPI_THROW(env, "queueWorkDoneBegin: handle creation failed");
    }
    return handle;
}

/* Returns false while pending and true on success; throws on failure or when
 * an explicit DOE_TIMEOUT_MS/setNativeTimeoutMs deadline passes. */
napi_value doe_queue_work_done_poll(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 1);
    PendingWorkDone* pending = NULL;
    if (napi_get_value_external(env, _args[0], (void**)&pending) != napi_ok || !pending)
        NAPI_THROW(env, "queueWorkDonePoll requires a queueWorkDoneBegin handle");
    if (!pending->waker && !pending->result.done) pfn_wgpuInstanceProcessEvents(pending->instance);
    napi_value result;
    if (!(atomic_load(&pending->ends) & WORK_ENDED)) {
        if (monotonic_now_ns() - pending->started_ns >= gpu_work_timeout_ns(env)) {
            napi_throw_error(env, "DOE_QUEUE_TIMEOUT", "onSubmittedWorkDone: queue wait timed out");
            return NULL;
        }
        napi_get_boolean(env, false, &result);
        return result;
    }
    if (pending->result.status != WGPU_QUEUE_WORK_DONE_STATUS_SUCCESS)
        return throw_status_error(env, "DOE_QUEUE_FLUSH_ERROR", "onSubmittedWorkDone: queue work did not complete",
            pending->result.status, pending->result.message);
    napi_get_boolean(env, true, &result);
    return result;
}
