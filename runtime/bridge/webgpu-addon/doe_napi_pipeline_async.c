/* SPDX-License-Identifier: MIT
 * createComputePipelineAsync and createRenderPipelineAsync: Doe's own runtime
 * compiles on its threads, and the promise is settled on the environment's thread.
 * Another provider may deliver only in wgpuInstanceProcessEvents, so there
 * JavaScript creates the pipeline in the call itself. A callback may run after its
 * environment has ended. */
#include "doe_napi_pipeline.h"
#include "doe_napi_library.h"

typedef struct {
    napi_deferred deferred;
    DoeWaker* waker;
    uint32_t kind; /* DOE_HANDLE_COMPUTE_PIPELINE or DOE_HANDLE_RENDER_PIPELINE */
    void* pipeline;
    uint32_t status;
    char message[DOE_ERROR_BUF_CAP];
} PendingPipeline;

static void pending_pipeline_free(PendingPipeline* pending) {
    if (pending->pipeline) {
        if (pending->kind == DOE_HANDLE_RENDER_PIPELINE) pfn_wgpuRenderPipelineRelease(pending->pipeline);
        else pfn_wgpuComputePipelineRelease(pending->pipeline);
    }
    free(pending);
}

/* An Error with the `reason` that GPUPipelineError takes. */
static napi_value pipeline_error(napi_env env, const PendingPipeline* pending) {
    char text[DOE_ERROR_BUF_CAP + 64];
    const char* reason = pending->status == WGPU_CREATE_PIPELINE_ASYNC_STATUS_VALIDATION_ERROR ? "validation" : "internal";
    snprintf(text, sizeof(text), "GPUDevice.create%sPipelineAsync: %s",
        pending->kind == DOE_HANDLE_RENDER_PIPELINE ? "Render" : "Compute",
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
        pipeline = wrap_typed_ptr(env, pending->pipeline, pending->kind);
        pending->pipeline = NULL; /* Taken, or released if it could not be wrapped. */
    }
    if (pipeline) napi_resolve_deferred(env, pending->deferred, pipeline);
    else napi_reject_deferred(env, pending->deferred, pipeline_error(env, pending));
    pending_pipeline_free(pending);
}

static void pipeline_created(uint32_t status, void* pipeline, WGPUStringView message,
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

/* Whether the provider calls back from its own threads; keeps the addon loaded for that. */
static bool creates_later(const void* create) {
    return pfn_doeNativeQueueBundle && create && doe_library_keep();
}

/* The wait for one pipeline and its promise. NULL: a JavaScript exception is pending. */
static PendingPipeline* pending_pipeline_begin(napi_env env, uint32_t kind, napi_value* promise) {
    DoeEnvState* state = doe_env_state(env);
    if (!state->pipeline_waker) state->pipeline_waker = waker_create(env, NULL, "doe-gpu pipeline", settle);
    if (!state->pipeline_waker) NAPI_THROW(env, "GPUDevice: the wake-up for a new pipeline could not be created");
    PendingPipeline* pending = (PendingPipeline*)calloc(1, sizeof(*pending));
    if (!pending || napi_create_promise(env, &pending->deferred, promise) != napi_ok) {
        free(pending);
        NAPI_THROW(env, "GPUDevice: out of memory for a new pipeline");
    }
    pending->kind = kind;
    pending->waker = waker_retain(state->pipeline_waker);
    if (state->pending_pipelines++ == 0) waker_keep_running(env, state->pipeline_waker, true);
    return pending;
}

static WGPUCreateComputePipelineAsyncCallbackInfo created_callback(PendingPipeline* pending) {
    return (WGPUCreateComputePipelineAsyncCallbackInfo){
        .mode = WGPU_CALLBACK_MODE_ALLOW_SPONTANEOUS, .callback = pipeline_created, .userdata1 = pending,
    };
}

/* A refused call has no future, and its callback will not come. */
static void settle_if_refused(PendingPipeline* pending, WGPUFuture future) {
    if (future.id == 0) pipeline_created(0, NULL, (WGPUStringView){ .data = NULL, .length = 0 }, pending, NULL);
}

/* Both return a promise, or null where the provider creates pipelines only in the call itself. */
napi_value doe_create_compute_pipeline_async(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 6);
    CHECK_LIB_LOADED(env);
    if (!creates_later((const void*)pfn_wgpuDeviceCreateComputePipelineAsync)) NAPI_RETURN_PROVIDER_REJECTED(env);
    ComputePipelineRequest request;
    if (!compute_pipeline_request_read(env, _argc, _args, &request)) return NULL;
    napi_value promise = NULL;
    PendingPipeline* pending = pending_pipeline_begin(env, DOE_HANDLE_COMPUTE_PIPELINE, &promise);
    if (pending)
        settle_if_refused(pending,
            pfn_wgpuDeviceCreateComputePipelineAsync(request.device, &request.desc, created_callback(pending)));
    compute_pipeline_request_free(&request);
    return promise;
}

napi_value doe_create_render_pipeline_async(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 2);
    CHECK_LIB_LOADED(env);
    if (!creates_later((const void*)pfn_wgpuDeviceCreateRenderPipelineAsync)) NAPI_RETURN_PROVIDER_REJECTED(env);
    RenderPipelineRequest request;
    if (!render_pipeline_request_read(env, _args, &request)) return NULL;
    napi_value promise = NULL;
    PendingPipeline* pending = pending_pipeline_begin(env, DOE_HANDLE_RENDER_PIPELINE, &promise);
    if (pending)
        settle_if_refused(pending,
            pfn_wgpuDeviceCreateRenderPipelineAsync(request.device, &request.desc, created_callback(pending)));
    render_pipeline_request_free(&request);
    return promise;
}
