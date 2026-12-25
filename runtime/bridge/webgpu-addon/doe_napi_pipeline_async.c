/* SPDX-License-Identifier: MIT
 * createComputePipelineAsync: Doe's own runtime compiles on its threads, and the
 * promise is settled on the environment's thread. Another provider may deliver
 * only in wgpuInstanceProcessEvents, so there JavaScript creates the pipeline in
 * the call itself. A callback may run after its environment has ended. */
#include "doe_napi_pipeline.h"
#include "doe_napi_library.h"

typedef struct {
    napi_deferred deferred;
    DoeWaker* waker;
    WGPUComputePipeline pipeline;
    uint32_t status;
    char message[DOE_ERROR_BUF_CAP];
} PendingPipeline;

static void pending_pipeline_free(PendingPipeline* pending) {
    if (pending->pipeline) pfn_wgpuComputePipelineRelease(pending->pipeline);
    free(pending);
}

/* An Error with the `reason` that GPUPipelineError takes. */
static napi_value pipeline_error(napi_env env, const PendingPipeline* pending) {
    char text[DOE_ERROR_BUF_CAP + 64];
    const char* reason = pending->status == WGPU_CREATE_PIPELINE_ASYNC_STATUS_VALIDATION_ERROR ? "validation" : "internal";
    snprintf(text, sizeof(text), "GPUDevice.createComputePipelineAsync: %s",
        pending->message[0] ? pending->message : "the provider rejected the descriptor");
    napi_value message, reason_value, error = NULL;
    if (napi_create_string_utf8(env, text, NAPI_AUTO_LENGTH, &message) == napi_ok &&
        napi_create_error(env, NULL, message, &error) == napi_ok &&
        napi_create_string_utf8(env, reason, NAPI_AUTO_LENGTH, &reason_value) == napi_ok)
        napi_set_named_property(env, error, "reason", reason_value);
    return error;
}

static void settle(napi_env env, napi_value unused, void* context, void* data) {
    (void)unused;
    (void)context;
    PendingPipeline* pending = (PendingPipeline*)data;
    if (!env) { /* The environment has ended. */
        pending_pipeline_free(pending);
        return;
    }
    DoeEnvState* state = doe_env_state(env);
    if (--state->pending_pipelines == 0) waker_keep_running(env, state->pipeline_waker, false);
    napi_value pipeline = NULL;
    if (pending->status == WGPU_CREATE_PIPELINE_ASYNC_STATUS_SUCCESS && pending->pipeline) {
        pipeline = wrap_typed_ptr(env, pending->pipeline, DOE_HANDLE_COMPUTE_PIPELINE);
        pending->pipeline = NULL; /* Taken, or released if it could not be wrapped. */
    }
    if (pipeline) napi_resolve_deferred(env, pending->deferred, pipeline);
    else napi_reject_deferred(env, pending->deferred, pipeline_error(env, pending));
    pending_pipeline_free(pending);
}

static void pipeline_created(uint32_t status, WGPUComputePipeline pipeline, WGPUStringView message,
    void* userdata1, void* userdata2) {
    (void)userdata2;
    PendingPipeline* pending = (PendingPipeline*)userdata1;
    DoeWaker* waker = pending->waker;
    pending->status = status;
    pending->pipeline = pipeline;
    copy_string_view_message(message, pending->message, sizeof(pending->message));
    if (!waker_call(waker, pending)) pending_pipeline_free(pending);
    waker_release(waker);
}

/* A promise, or null where the provider creates pipelines only in the call itself. */
napi_value doe_create_compute_pipeline_async(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 6);
    CHECK_LIB_LOADED(env);
    DoeEnvState* state = doe_env_state(env);
    if (!pfn_doeNativeQueueBundle || !pfn_wgpuDeviceCreateComputePipelineAsync || !doe_library_keep())
        NAPI_RETURN_PROVIDER_REJECTED(env);
    if (!state->pipeline_waker) state->pipeline_waker = waker_create(env, NULL, "doe-gpu pipeline", settle);
    if (!state->pipeline_waker) NAPI_THROW(env, "createComputePipelineAsync: the wake-up could not be created");

    ComputePipelineRequest request;
    if (!compute_pipeline_request_read(env, _argc, _args, &request)) return NULL;
    PendingPipeline* pending = (PendingPipeline*)calloc(1, sizeof(*pending));
    napi_value promise = NULL;
    if (!pending || napi_create_promise(env, &pending->deferred, &promise) != napi_ok) {
        free(pending);
        compute_pipeline_request_free(&request);
        NAPI_THROW(env, "createComputePipelineAsync: out of memory");
    }
    pending->waker = waker_retain(state->pipeline_waker);
    if (state->pending_pipelines++ == 0) waker_keep_running(env, state->pipeline_waker, true);
    const WGPUCreateComputePipelineAsyncCallbackInfo callback = {
        .mode = WGPU_CALLBACK_MODE_ALLOW_SPONTANEOUS, .callback = pipeline_created, .userdata1 = pending,
    };
    const WGPUFuture future = pfn_wgpuDeviceCreateComputePipelineAsync(request.device, &request.desc, callback);
    compute_pipeline_request_free(&request);
    if (future.id == 0) /* Refused: the callback will not come. */
        pipeline_created(0, NULL, (WGPUStringView){ .data = NULL, .length = 0 }, pending, NULL);
    return promise;
}
