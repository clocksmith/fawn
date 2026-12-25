/* SPDX-License-Identifier: MIT */
#include "internal.h"
#include "jobs.h"
#include "pipeline_copy.h"
#include "program_journal.h"
#include <stdlib.h>
#include <string.h>

/* A pipeline that an asynchronous call creates on another thread. The caller's
 * descriptor ends with the call, so the job has a copy. */
typedef struct pipeline_job {
    native_job job;
    native_device *device;
    doe_callback_event *event;
    bool is_render, is_copy; /* Without a copy the job runs in the call. */
    union {
        const WGPUComputePipelineDescriptor *compute;
        const WGPURenderPipelineDescriptor *render;
        WGPUComputePipelineDescriptor *compute_copy;
        WGPURenderPipelineDescriptor *render_copy;
    } descriptor;
    union {
        WGPUCreateComputePipelineAsyncCallbackInfo compute;
        WGPUCreateRenderPipelineAsyncCallbackInfo render;
    } callback;
    union {
        WGPUComputePipeline compute;
        WGPURenderPipeline render;
    } pipeline;
    WGPUCreatePipelineAsyncStatus status;
    char message[NATIVE_FAILURE_MESSAGE_CAPACITY];
} pipeline_job;

/* An embedder's blob store is called in the creating call, a snapshot and the
 * journal follow the order of the calls, and nothing is created on a dead device. */
static bool may_wait(native_device *device)
{
    native_lock(device);
    const bool store = device->pipeline_blobs.load != NULL;
    native_unlock(device);
    return !store && !device->snapshot && !native_journal_enabled() && !native_device_dead(device);
}

static void copy_descriptor(pipeline_job *job)
{
    if (!may_wait(job->device)) return;
    if (job->is_render) {
        WGPURenderPipelineDescriptor *copy = native_render_descriptor_copy(job->descriptor.render);
        if (copy) job->descriptor.render_copy = copy;
        job->is_copy = copy != NULL;
    } else {
        WGPUComputePipelineDescriptor *copy = native_compute_descriptor_copy(job->descriptor.compute);
        if (copy) job->descriptor.compute_copy = copy;
        job->is_copy = copy != NULL;
    }
}

static void free_descriptor(pipeline_job *job)
{
    if (!job->is_copy) return;
    if (job->is_render) native_render_descriptor_free(job->descriptor.render_copy);
    else native_compute_descriptor_free(job->descriptor.compute_copy);
}

static bool create_compute(pipeline_job *job, native_pipeline_error *error)
{
    native_device *device = job->device;
    const WGPUComputePipelineDescriptor *descriptor = job->descriptor.compute;
    WGPUComputePipeline pipeline = NULL;
    *error = (native_pipeline_error){WGPUErrorType_Internal, "compute pipeline creation failed"};
    if (!native_device_dead(device)) pipeline = native_create_compute_pipeline(device, descriptor, error);
    /* A lost device resolves with its invalid pipeline, never an error. */
    if (!pipeline && native_device_dead(device))
        pipeline = native_lost_compute_pipeline(device, descriptor ? descriptor->label : (WGPUStringView){NULL, 0});
    job->pipeline.compute = pipeline;
    return pipeline != NULL;
}

static bool create_render(pipeline_job *job, native_pipeline_error *error)
{
    native_device *device = job->device;
    const WGPURenderPipelineDescriptor *descriptor = job->descriptor.render;
    WGPURenderPipeline pipeline = NULL;
    *error = (native_pipeline_error){WGPUErrorType_Internal, "render pipeline creation failed"};
    if (!native_device_dead(device)) pipeline = native_create_render_pipeline(device, descriptor, error);
    if (!pipeline && native_device_dead(device))
        pipeline = native_lost_render_pipeline(device, descriptor ? descriptor->label : (WGPUStringView){NULL, 0});
    job->pipeline.render = pipeline;
    return pipeline != NULL;
}

static bool create_pipeline(pipeline_job *job, native_pipeline_error *error)
{
    const bool created = job->is_render ? create_render(job, error) : create_compute(job, error);
    (void)native_loss_report(job->device);
    return created;
}

static void release_pipeline(const pipeline_job *job)
{
    if (job->is_render) wgpuRenderPipelineRelease(job->pipeline.render);
    else wgpuComputePipelineRelease(job->pipeline.compute);
}

static void run_job(native_job *identity)
{
    pipeline_job *job = (pipeline_job *)identity;
    native_device *device = job->device;
    native_pipeline_error error;
    const bool created = create_pipeline(job, &error);
    job->status = created ? WGPUCreatePipelineAsyncStatus_Success :
        error.type == WGPUErrorType_Validation ? WGPUCreatePipelineAsyncStatus_ValidationError :
        WGPUCreatePipelineAsyncStatus_InternalError;
    if (!created) memcpy(job->message, error.message, sizeof(job->message));
    free_descriptor(job);
    native_device_release(device);
    doe_callback_mark_ready(job->event); /* May deliver and free the job. */
}

static void start_job(doe_callback_event *event, void *userdata)
{
    pipeline_job *job = userdata;
    job->event = event;
    if (!job->is_copy || !native_job_start(&job->job)) run_job(&job->job);
}

static void copy_job(void *destination, const void *source)
{
    *(pipeline_job **)destination = *(pipeline_job *const *)source;
}

static void deliver_job(void *context)
{
    pipeline_job *job = *(pipeline_job **)context;
    const WGPUStringView message = native_string(job->message);
    if (job->is_render && job->callback.render.callback)
        job->callback.render.callback(job->status, job->pipeline.render, message,
            job->callback.render.userdata1, job->callback.render.userdata2);
    else if (!job->is_render && job->callback.compute.callback)
        job->callback.compute.callback(job->status, job->pipeline.compute, message,
            job->callback.compute.userdata1, job->callback.compute.userdata2);
    else release_pipeline(job);
    free(job);
}

static WGPUFuture request_pipeline(const pipeline_job *request, WGPUCallbackMode mode)
{
    native_device *device = request->device;
    pipeline_job *job = malloc(sizeof(*job));
    if (!job) {
        native_callback_refused(device, DOE_CALLBACK_OUT_OF_MEMORY);
        return (WGPUFuture){0};
    }
    *job = *request;
    job->job.run = run_job;
    native_device_retain(device); /* This call's. */
    native_device_retain(device); /* The job's. */
    copy_descriptor(job);
    doe_callback_status admitted;
    WGPUFuture future = native_callback_publish_admit(device->instance, mode, &job,
        sizeof(job), _Alignof(pipeline_job *), copy_job, deliver_job, start_job, job, &admitted);
    if (!future.id) {
        /* No callback tells of an error in the descriptor, so the device does. */
        native_pipeline_error error;
        if (!create_pipeline(job, &error)) native_error(device, error.type, error.message);
        else {
            native_callback_refused(device, admitted);
            release_pipeline(job);
        }
        free_descriptor(job);
        free(job);
        native_device_release(device);
    }
    native_device_release(device);
    return future;
}

WGPUFuture wgpuDeviceCreateComputePipelineAsync(WGPUDevice handle,
    const WGPUComputePipelineDescriptor *descriptor, WGPUCreateComputePipelineAsyncCallbackInfo callback)
{
    if (!handle || callback.nextInChain) return (WGPUFuture){0};
    return request_pipeline(&(pipeline_job){.device = (native_device *)handle, .descriptor.compute = descriptor,
        .callback.compute = callback}, callback.mode);
}

WGPUFuture wgpuDeviceCreateRenderPipelineAsync(WGPUDevice handle,
    const WGPURenderPipelineDescriptor *descriptor, WGPUCreateRenderPipelineAsyncCallbackInfo callback)
{
    if (!handle || callback.nextInChain) return (WGPUFuture){0};
    return request_pipeline(&(pipeline_job){.device = (native_device *)handle, .is_render = true,
        .descriptor.render = descriptor, .callback.render = callback}, callback.mode);
}

typedef struct compilation_delivery {
    WGPUCompilationInfoCallbackInfo callback;
    doe_resource_shader *shader;
} compilation_delivery;
static void copy_compilation(void *destination, const void *source)
{
    *(compilation_delivery *)destination = *(const compilation_delivery *)source;
}
static void deliver_compilation(void *context)
{
    compilation_delivery value = *(compilation_delivery *)context;
    native_shader *shader = doe_resource_shader_native(value.shader);
    WGPUCompilationMessage message = {0};
    WGPUCompilationInfo info = {0};
    /* A module of a lost device has no compilation and reports no messages. */
    if (shader && (shader->module || shader->messages)) {
        info.messageCount = shader->message_count;
        info.messages = shader->messages;
    } else if (shader && !shader->imported.data) {
        const DoeCompilerDiagnostic *diagnostic = &shader->error.diagnostic;
        message = (WGPUCompilationMessage){.message=native_string(diagnostic->message),
            .type=WGPUCompilationMessageType_Error, .lineNum=diagnostic->line,
            .linePos=diagnostic->column, .offset=diagnostic->offset};
        info.messageCount = 1;
        info.messages = &message;
    }
    if (value.callback.callback)
        value.callback.callback(WGPUCompilationInfoRequestStatus_Success, &info,
            value.callback.userdata1, value.callback.userdata2);
    doe_resource_shader_release(value.shader);
}
WGPUFuture wgpuShaderModuleGetCompilationInfo(WGPUShaderModule handle, WGPUCompilationInfoCallbackInfo callback)
{
    doe_resource_shader *shader = (doe_resource_shader *)handle;
    native_device *device = doe_resource_shader_device(shader);
    if (!device || callback.nextInChain) return (WGPUFuture){0};
    doe_resource_shader_retain(shader);
    compilation_delivery delivery = {callback, shader};
    doe_callback_status admitted;
    WGPUFuture future = native_callback_admit(device->instance, callback.mode, &delivery,
        sizeof(delivery), _Alignof(compilation_delivery), copy_compilation, deliver_compilation, &admitted);
    if (!future.id) {
        doe_resource_shader_release(shader);
        native_callback_refused(device, admitted);
    }
    return future;
}
