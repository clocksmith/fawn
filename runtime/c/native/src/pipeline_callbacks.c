/* SPDX-License-Identifier: MIT */
#include "internal.h"
#include "jobs.h"
#include "program_journal.h"
#include <stdlib.h>
#include <string.h>

/* A pipeline that wgpuDeviceCreateComputePipelineAsync creates on another
 * thread. The caller's descriptor ends with the call, so the job has a copy. */
typedef struct compute_job {
    native_job job;
    native_device *device;
    doe_callback_event *event;
    WGPUCreateComputePipelineAsyncCallbackInfo callback;
    WGPUComputePipelineDescriptor copy;
    const WGPUComputePipelineDescriptor *descriptor; /* The copy, or the caller's: then it runs in the call. */
    WGPUComputePipeline pipeline;
    WGPUCreatePipelineAsyncStatus status;
    char message[NATIVE_FAILURE_MESSAGE_CAPACITY];
    WGPUConstantEntry constants[];
} compute_job;

/* Adds the length of a text; an absent one stays absent. */
static bool add_length(WGPUStringView text, size_t *total)
{
    size_t length = 0;
    if (!native_string_size(text, &length) || length > SIZE_MAX - *total) return false;
    *total += length;
    return true;
}

static void copy_text(WGPUStringView *text, char **at)
{
    size_t length = 0;
    if (!text->data || !native_string_size(*text, &length)) return;
    if (length) memcpy(*at, text->data, length);
    *text = (WGPUStringView){*at, length};
    *at += length;
}

/* The bytes that a copy needs besides the job. False: the descriptor has parts that
 * only its validation understands, so it is not copied. */
static bool copy_size(const WGPUComputePipelineDescriptor *descriptor, size_t *size)
{
    if (!descriptor || descriptor->nextInChain || descriptor->compute.nextInChain) return false;
    const WGPUComputeState *stage = &descriptor->compute;
    if ((stage->constantCount && !stage->constants) ||
        stage->constantCount > SIZE_MAX / 2 / sizeof(*stage->constants)) return false;
    *size = stage->constantCount * sizeof(*stage->constants);
    if (!add_length(descriptor->label, size) || !add_length(stage->entryPoint, size)) return false;
    for (size_t i = 0; i < stage->constantCount; ++i)
        if (stage->constants[i].nextInChain || !add_length(stage->constants[i].key, size)) return false;
    return *size < SIZE_MAX - sizeof(compute_job);
}

static void copy_descriptor(compute_job *job, const WGPUComputePipelineDescriptor *descriptor)
{
    job->copy = *descriptor;
    WGPUComputeState *stage = &job->copy.compute;
    char *text = (char *)&job->constants[stage->constantCount];
    copy_text(&job->copy.label, &text);
    copy_text(&stage->entryPoint, &text);
    for (size_t i = 0; i < stage->constantCount; ++i) {
        job->constants[i] = stage->constants[i];
        copy_text(&job->constants[i].key, &text);
    }
    if (stage->constantCount) stage->constants = job->constants;
    if (stage->module) wgpuShaderModuleAddRef(stage->module);
    if (job->copy.layout) wgpuPipelineLayoutAddRef(job->copy.layout);
    job->descriptor = &job->copy;
}

static void release_descriptor(compute_job *job)
{
    if (job->descriptor != &job->copy) return;
    if (job->copy.compute.module) wgpuShaderModuleRelease(job->copy.compute.module);
    if (job->copy.layout) wgpuPipelineLayoutRelease(job->copy.layout);
}

/* An embedder's blob store is called in the creating call, a snapshot and the
 * journal follow the order of the calls, and nothing is created on a dead device. */
static bool may_wait(native_device *device)
{
    native_lock(device);
    const bool store = device->pipeline_blobs.load != NULL;
    native_unlock(device);
    return !store && !device->snapshot && !native_journal_enabled() && !native_device_dead(device);
}

static WGPUComputePipeline create_pipeline(native_device *device,
    const WGPUComputePipelineDescriptor *descriptor, native_pipeline_error *error)
{
    WGPUComputePipeline pipeline = NULL;
    *error = (native_pipeline_error){WGPUErrorType_Internal, "compute pipeline creation failed"};
    if (!native_device_dead(device)) pipeline = native_create_compute_pipeline(device, descriptor, error);
    /* A lost device resolves with its invalid pipeline, never an error. */
    if (!pipeline && native_device_dead(device))
        pipeline = native_lost_compute_pipeline(device, descriptor ? descriptor->label : (WGPUStringView){NULL, 0});
    (void)native_loss_report(device);
    return pipeline;
}

static void run_job(native_job *identity)
{
    compute_job *job = (compute_job *)identity;
    native_device *device = job->device;
    native_pipeline_error error;
    job->pipeline = create_pipeline(device, job->descriptor, &error);
    job->status = job->pipeline ? WGPUCreatePipelineAsyncStatus_Success :
        error.type == WGPUErrorType_Validation ? WGPUCreatePipelineAsyncStatus_ValidationError :
        WGPUCreatePipelineAsyncStatus_InternalError;
    if (!job->pipeline) memcpy(job->message, error.message, sizeof(job->message));
    release_descriptor(job);
    native_device_release(device);
    doe_callback_mark_ready(job->event); /* May deliver and free the job. */
}

static void start_job(doe_callback_event *event, void *userdata)
{
    compute_job *job = userdata;
    job->event = event;
    if (job->descriptor != &job->copy || !native_job_start(&job->job)) run_job(&job->job);
}

static void copy_job(void *destination, const void *source)
{
    *(compute_job **)destination = *(compute_job *const *)source;
}

static void deliver_job(void *context)
{
    compute_job *job = *(compute_job **)context;
    if (job->callback.callback)
        job->callback.callback(job->status, job->pipeline, native_string(job->message),
            job->callback.userdata1, job->callback.userdata2);
    else wgpuComputePipelineRelease(job->pipeline);
    free(job);
}

WGPUFuture wgpuDeviceCreateComputePipelineAsync(WGPUDevice handle,
    const WGPUComputePipelineDescriptor *descriptor, WGPUCreateComputePipelineAsyncCallbackInfo callback)
{
    native_device *device = (native_device *)handle;
    if (!device || callback.nextInChain) return (WGPUFuture){0};
    size_t extra = 0;
    const bool copied = copy_size(descriptor, &extra) && may_wait(device);
    compute_job *job = calloc(1, sizeof(*job) + (copied ? extra : 0));
    if (!job) {
        native_callback_refused(device, DOE_CALLBACK_OUT_OF_MEMORY);
        return (WGPUFuture){0};
    }
    native_device_retain(device); /* This call's. */
    native_device_retain(device); /* The job's. */
    job->job.run = run_job;
    job->device = device;
    job->callback = callback;
    job->descriptor = descriptor;
    if (copied) copy_descriptor(job, descriptor);
    doe_callback_status admitted;
    WGPUFuture future = native_callback_publish_admit(device->instance, callback.mode, &job,
        sizeof(job), _Alignof(compute_job *), copy_job, deliver_job, start_job, job, &admitted);
    if (!future.id) {
        release_descriptor(job);
        free(job);
        native_device_release(device);
        /* No callback tells of an error in the descriptor, so the device does. */
        native_pipeline_error error;
        WGPUComputePipeline pipeline = create_pipeline(device, descriptor, &error);
        if (!pipeline) native_error(device, error.type, error.message);
        else native_callback_refused(device, admitted);
        wgpuComputePipelineRelease(pipeline);
    }
    native_device_release(device);
    return future;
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
