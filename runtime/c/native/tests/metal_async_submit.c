/* SPDX-License-Identifier: MIT
 * Real frontend/pending/backend owners, native CPU call ledger only. */
#include "../src/pending.h"
#include "../../backends/metal/src/internal.h"
#include "../../backends/metal/tests/mock_native.h"
#include "consumer.h"
#include "metal_early_compile_off.h"
#include "lost_device.h"

static mock_native mocks[2];
static doe_mtl_native originals[2];
static unsigned opened, physical_identity;
static atomic_bool automatic_terminal, complete_conflict;
static atomic_bool second_submitted;
static atomic_uint closed;
static doe_thread_id caller_thread;
static atomic_uint race_action;
static WGPUBuffer raced_buffer;
static state *raced_state;
static WGPUFuture raced_future;
static void *wake_command;
static atomic_bool wake_armed, notify_active, notify_lock_seen, notify_finished, wake_returned;
static atomic_uintptr_t notify_mutex;
static atomic_uintptr_t wake_condition;

int __real_pthread_mutex_lock(pthread_mutex_t *);
int __wrap_pthread_mutex_lock(pthread_mutex_t *mutex)
{
    if (atomic_load(&notify_active) && !atomic_load(&notify_lock_seen)) {
        atomic_store(&notify_mutex,(uintptr_t)mutex);
        atomic_store(&notify_lock_seen,true);
    }
    return __real_pthread_mutex_lock(mutex);
}

native_failure __real_native_record_resource_commands(native_command_handle *, doe_resource_commands *);
native_failure __wrap_native_record_resource_commands(native_command_handle *native, doe_resource_commands *resources)
{
    native_failure failure = __real_native_record_resource_commands(native,resources);
    if (failure.status == NATIVE_BUSY && atomic_exchange(&complete_conflict,false))
        atomic_store(&automatic_terminal,true);
    return failure;
}

static void block_hook(mock_native *mock, void *command, uint64_t timeout)
{
    (void)mock;
    /* Only public waits block on a Metal command; the worker never does. */
    assert(doe_thread_equal(doe_thread_current(),caller_thread));
    if (doe_thread_equal(doe_thread_current(),caller_thread)) {
        unsigned action = atomic_exchange(&race_action,0);
        if (action) {
            mock_command_result(command,4,0);
            if (action == 1) {
                WGPUBufferMapCallbackInfo callback = {.mode=WGPUCallbackMode_AllowSpontaneous,
                    .callback=mapped,.userdata1=raced_state};
                raced_future=wgpuBufferMapAsync(raced_buffer,WGPUMapMode_Read,0,16,callback);
                assert(raced_future.id);
            } else wgpuBufferDestroy(raced_buffer);
        }
    }
    if (atomic_load(&automatic_terminal)) mock_command_result(command,4,0);
    else if (timeout) assert(doe_sleep_for(UINT64_C(1000000)).status == DOE_HOST_OK);
}
typedef struct submit_call { WGPUQueue queue; WGPUCommandBuffer command; } submit_call;
static void submit_second(void *userdata)
{
    submit_call *call = userdata;
    wgpuQueueSubmit(call->queue,1,&call->command);
    atomic_store(&second_submitted,true);
}
static bool await_flag(atomic_bool *flag)
{
    struct timespec now, deadline;
    assert(doe_monotonic_now(&now).status == DOE_HOST_OK);
    assert(doe_time_add(&now,UINT64_C(1000000000),&deadline).status == DOE_HOST_OK);
    while (!atomic_load(flag)) {
        assert(doe_monotonic_now(&now).status == DOE_HOST_OK);
        if (doe_time_reached(&now,&deadline)) return false;
        assert(doe_sleep_for(UINT64_C(1000000)).status == DOE_HOST_OK);
    }
    return true;
}
static void notify_at_sleep(void *unused)
{
    (void)unused;
    atomic_store(&notify_active,true);
    mock_command_result(wake_command,4,0);
    atomic_store(&notify_active,false);
    atomic_store(&notify_finished,true);
}
int __real_pthread_cond_timedwait(pthread_cond_t *, pthread_mutex_t *, const struct timespec *);
int __wrap_pthread_cond_timedwait(pthread_cond_t *condition, pthread_mutex_t *mutex,
    const struct timespec *deadline)
{
    if ((uintptr_t)condition != atomic_load(&wake_condition) || !atomic_exchange(&wake_armed,false))
        return __real_pthread_cond_timedwait(condition,mutex,deadline);
    /* The worker reached the actual host sleep, after its final count check.
     * Force a completed handler here, before entering pthread's atomic wait.
     * Old code signals under a different mutex: finish that signal first so
     * the subsequent wait deterministically times out. Correct code holds the
     * same mutex: the notifier signals only when the real wait releases it. */
    doe_thread sender={0};
    assert(doe_thread_create(&sender,notify_at_sleep,NULL).status==DOE_HOST_OK);
    assert(await_flag(&notify_lock_seen));
    if (atomic_load(&notify_mutex)!=(uintptr_t)mutex) assert(await_flag(&notify_finished));
    int result=__real_pthread_cond_timedwait(condition,mutex,deadline);
    assert(doe_thread_join(&sender).status==DOE_HOST_OK);
    assert(result==0); /* Notification, never fallback timeout; no elapsed-time threshold. */
    atomic_store(&wake_returned,true);
    return result;
}
static size_t observe(void *userdata, void *command, bool wait, doe_mtl_error *error)
{
    mock_native *mock = userdata;
    unsigned index = mock == &mocks[0] ? 0u : 1u;
    /* A free-running GPU finishes a queue in order: each command is done once it is asked about. */
    if (atomic_load(&automatic_terminal)) mock_command_result(command,4,0);
    return originals[index].observe(userdata,command,wait,error);
}
static void close_driver(void *userdata)
{
    unsigned index = userdata == &mocks[0] ? 0u : 1u;
    originals[index].close(userdata);
    atomic_fetch_add(&closed,1);
}
doe_mtl_status __wrap_doe_mtl_context_create(doe_mtl_context **out, doe_mtl_error *error)
{
    assert(opened < 2);
    unsigned index = opened++;
    doe_mtl_native driver = mock_driver(&mocks[index]);
    mocks[index].buffer_limit = UINT64_C(1048576); /* Room for the shared staging buffer. */
    originals[index] = driver;
    driver.observe = observe;
    driver.close = close_driver;
    mocks[index].block_hook = block_hook;
    return doe_mtl_context_open(driver,out,error);
}
void *__wrap_doe_mtl_context_device(const doe_mtl_context *context)
{
    (void)context;
    return &physical_identity;
}
static WGPUCommandBuffer copy(state *s, WGPUBuffer source, WGPUBuffer target, WGPUBuffer scratch)
{
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device,NULL);
    if (scratch) wgpuCommandEncoderClearBuffer(encoder,scratch,0,16);
    /* Copies between idle buffers alone would run on the CPU, without a commit. */
    wgpuCommandEncoderClearBuffer(encoder,target,0,16);
    wgpuCommandEncoderCopyBufferToBuffer(encoder,source,0,target,0,16);
    WGPUCommandBuffer command = wgpuCommandEncoderFinish(encoder,NULL);
    wgpuCommandEncoderRelease(encoder);
    assert(command);
    return command;
}
static WGPUCommandBuffer image_copy(state *s, WGPUTexture source, WGPUBuffer target, WGPUBuffer scratch)
{
    WGPUCommandEncoder encoder=wgpuDeviceCreateCommandEncoder(s->device,NULL);
    if (scratch) wgpuCommandEncoderClearBuffer(encoder,scratch,0,16);
    texture_to_buffer(encoder,source,target,0,1,1);
    WGPUCommandBuffer command=wgpuCommandEncoderFinish(encoder,NULL);
    wgpuCommandEncoderRelease(encoder);
    assert(command);
    return command;
}
static WGPUTexture untracked_image(state *s)
{
    mocks[1].untracked_textures=true;
    WGPUTextureDescriptor desc=WGPU_TEXTURE_DESCRIPTOR_INIT;
    desc.format=WGPUTextureFormat_RGBA8Unorm;
    desc.size=(WGPUExtent3D){1,1,1};
    desc.usage=WGPUTextureUsage_CopySrc|WGPUTextureUsage_RenderAttachment;
    WGPUTexture image=wgpuDeviceCreateTexture(s->device,&desc);
    assert(image);
    mocks[1].untracked_textures=false;
    return image;
}
static size_t pending_count(native_device *device,native_pending_kind kind)
{
    size_t count = 0;
    for (native_pending *pending=device->pending;pending;pending=pending->next) if (pending->kind==kind) ++count;
    return count;
}
typedef struct queue_result { unsigned calls; WGPUQueueWorkDoneStatus expected; const char *message; } queue_result;
static void queue_reply(WGPUQueueWorkDoneStatus status,WGPUStringView message,void *one,void *two)
{
    (void)two; queue_result *result=one;
    assert(status==result->expected && ++result->calls==1);
    if (result->message) assert(message.length==strlen(result->message) && !memcmp(message.data,result->message,message.length));
}
static void completion_at_wait_boundary(state *s, WGPUBuffer source, WGPUBuffer target)
{
    native_device *device=(native_device *)s->device;
    WGPUCommandBuffer command=copy(s,source,target,NULL);
    queue_result result={.expected=WGPUQueueWorkDoneStatus_Success};
    WGPUQueueWorkDoneCallbackInfo callback={.mode=WGPUCallbackMode_WaitAnyOnly,
        .callback=queue_reply,.userdata1=&result};
    native_lock(device);
    atomic_store(&automatic_terminal,false);
    wgpuQueueSubmit(s->queue,1,&command);
    atomic_store(&wake_condition,(uintptr_t)&device->pending_changed.native);
    wake_command=mocks[1].last_command;
    WGPUFuture future=wgpuQueueOnSubmittedWorkDone(s->queue,callback);
    assert(future.id);
    atomic_store(&wake_armed,true);
    native_unlock(device);
    assert(await_flag(&wake_returned));
    wait_future(s,future);
    assert(result.calls==1 && atomic_load(&notify_finished));
    wgpuCommandBufferRelease(command);
}
static void unlocked_race(state *s, bool write, bool destroy)
{
    native_device *device = (native_device *)s->device;
    atomic_store(&automatic_terminal,false);
    WGPUBuffer source = buffer(s,16,WGPUBufferUsage_CopySrc|WGPUBufferUsage_CopyDst);
    WGPUBuffer target = buffer(s,16,WGPUBufferUsage_CopyDst|WGPUBufferUsage_MapRead);
    WGPUTexture image=write ? NULL : untracked_image(s);
    WGPUCommandBuffer preceding = image ? image_copy(s,image,target,NULL) : copy(s,source,target,NULL);
    wgpuQueueSubmit(s->queue,1,&preceding);
    wgpuCommandBufferRelease(preceding);
    native_lock(device);
    unsigned committed = mocks[1].commits;
    native_unlock(device);
    unsigned errors = s->errors, maps = s->mapped;
    raced_buffer = target;
    raced_state = s;
    atomic_store(&race_action,destroy ? 2u : 1u);
    if (write) {
        /* Only an explicit upload policy still makes a write wait for running work. */
        const uint32_t input[4] = {11,22,33,44};
        device->backend.upload_policy = DOE_NATIVE_UPLOAD_STAGED_COPY;
        wgpuQueueWriteBuffer(s->queue,target,0,input,sizeof(input));
        device->backend.upload_policy = DOE_NATIVE_UPLOAD_DEFAULT;
    } else {
        WGPUCommandBuffer retry = image_copy(s,image,target,NULL);
        wgpuQueueSubmit(s->queue,1,&retry);
        wgpuCommandBufferRelease(retry);
    }
    assert(!atomic_load(&race_action) && s->errors == errors + 1 && s->last_error == WGPUErrorType_Validation);
    native_lock(device);
    assert(mocks[1].commits==committed && !pending_count(device,NATIVE_PENDING_COMMANDS));
    native_unlock(device);
    if (!destroy) {
        wait_future(s,raced_future);
        assert(s->mapped == maps + 1 && wgpuBufferGetMapState(target) == WGPUBufferMapState_Mapped);
        wgpuBufferUnmap(target);
    }
    wgpuBufferRelease(source); wgpuBufferRelease(target);
    wgpuTextureRelease(image);
}
static void lost(WGPUDevice const *device, WGPUDeviceLostReason reason, WGPUStringView message, void *userdata, void *unused)
{
    const char *expected = "a submission failed on the GPU: Metal: MTLCommandBuffer.error (native=-771): held terminal fault";
    (void)device; (void)unused;
    assert(reason == WGPUDeviceLostReason_Unknown && message.length == strlen(expected));
    assert(!memcmp(message.data, expected, message.length));
    ++*(unsigned *)userdata;
}

int main(void)
{
    caller_thread = doe_thread_current();
    state s = {0};
    s.instance = wgpuCreateInstance(NULL);
    WGPURequestAdapterOptions options = WGPU_REQUEST_ADAPTER_OPTIONS_INIT;
    options.backendType = WGPUBackendType_Metal;
    WGPURequestAdapterCallbackInfo adapter = {.mode=WGPUCallbackMode_AllowSpontaneous,
        .callback=adapter_reply,.userdata1=&s};
    assert(wgpuInstanceRequestAdapter(s.instance,&options,adapter).id && s.adapter);
    WGPUDeviceDescriptor desc = WGPU_DEVICE_DESCRIPTOR_INIT;
    desc.uncapturedErrorCallbackInfo = (WGPUUncapturedErrorCallbackInfo){.callback=error_reply,.userdata1=&s};
    WGPURequestDeviceCallbackInfo requested = {.mode=WGPUCallbackMode_AllowSpontaneous,
        .callback=device_reply,.userdata1=&s};
    assert(wgpuAdapterRequestDevice(s.adapter,&desc,requested).id && s.device);
    s.queue = wgpuDeviceGetQueue(s.device);
    native_device *device = (native_device *)s.device;
    WGPUBuffer source_a = buffer(&s,16,WGPUBufferUsage_CopySrc|WGPUBufferUsage_CopyDst);
    WGPUBuffer target_a = buffer(&s,16,WGPUBufferUsage_CopyDst|WGPUBufferUsage_MapRead);
    WGPUBuffer source_b = buffer(&s,16,WGPUBufferUsage_CopySrc|WGPUBufferUsage_CopyDst);
    WGPUBuffer target_b = buffer(&s,16,WGPUBufferUsage_CopyDst|WGPUBufferUsage_MapRead);
    WGPUBuffer scratch = buffer(&s,16,WGPUBufferUsage_CopyDst);
    WGPUCommandBuffer a = copy(&s,source_a,target_a,NULL), b = copy(&s,source_b,target_b,NULL);
    /* A live device's submissions wake no worker (owner decision 2026-10-31):
     * each commit registers one completed handler, and pending records wait
     * for a public call. Another thread submits while the first is pending. */
    wgpuQueueSubmit(s.queue,1,&a);
    assert(!s.errors); /* Accepted pending work is not an execution error. */
    submit_call call = {s.queue,b};
    doe_thread thread = {0};
    assert(doe_thread_create(&thread,submit_second,&call).status == DOE_HOST_OK);
    bool submitted_unlocked = await_flag(&second_submitted);
    assert(doe_thread_join(&thread).status == DOE_HOST_OK);
    assert(submitted_unlocked);
    native_lock(device);
    assert(pending_count(device,NATIVE_PENDING_COMMANDS)==2 && !pending_count(device,NATIVE_PENDING_ASYNC) && mocks[1].commits == 2 && mocks[1].handlers == 2 &&
        mocks[1].waits == 0 && atomic_load(&mocks[1].blocks) == 0 && !s.errors);
    native_unlock(device);
    wgpuCommandBufferRelease(a); wgpuCommandBufferRelease(b);

    /* A write to a buffer in use heads the next submission: one commit for both. */
    const uint32_t words[4] = {1,2,3,4};
    unsigned passes = mocks[1].copy_passes;
    wgpuQueueWriteBuffer(s.queue,source_a,0,words,sizeof(words));
    WGPUCommandBuffer after_write = copy(&s,source_a,target_a,NULL);
    wgpuQueueSubmit(s.queue,1,&after_write);
    wgpuCommandBufferRelease(after_write);
    native_lock(device);
    assert(mocks[1].commits == 3 && mocks[1].copy_passes == passes + 2 && !device->metal_writes.kind && !s.errors);
    native_unlock(device);

    /* Tracked submitted buffers now overlap safely. An untracked native image
     * remains exclusive: abandon a partially recorded scratch clear before
     * settling its accepted predecessor, then commit exactly one retry. The
     * write at the head of the abandoned recording is committed on its own. */
    WGPUTexture image=untracked_image(&s);
    WGPUBuffer image_target=buffer(&s,256,WGPUBufferUsage_CopyDst|WGPUBufferUsage_MapRead);
    WGPUCommandBuffer image_first=image_copy(&s,image,image_target,NULL);
    wgpuQueueSubmit(s.queue,1,&image_first);
    wgpuCommandBufferRelease(image_first);
    unsigned fills=mocks[1].fills;
    passes = mocks[1].copy_passes;
    wgpuQueueWriteBuffer(s.queue,source_b,0,words,sizeof(words));
    WGPUCommandBuffer shared = image_copy(&s,image,image_target,scratch);
    atomic_store(&complete_conflict,true);
    wgpuQueueSubmit(s.queue,1,&shared);
    native_lock(device);
    assert(mocks[1].commits == 6 && mocks[1].fills == fills + 2 && mocks[1].copy_passes == passes + 2 &&
        !atomic_load(&complete_conflict) && !s.errors);
    native_unlock(device);
    wgpuCommandBufferRelease(shared);
    queue_result completed={.expected=WGPUQueueWorkDoneStatus_Success};
    WGPUQueueWorkDoneCallbackInfo done={.mode=WGPUCallbackMode_WaitAnyOnly,.callback=queue_reply,.userdata1=&completed};
    WGPUFuture complete=wgpuQueueOnSubmittedWorkDone(s.queue,done); assert(complete.id);
    native_lock(device);
    /* Registration no longer visits the blocking wait seam. The GPU controller
     * explicitly completes every disjoint predecessor, not only last_command. */
    for (native_pending *pending=device->pending;pending;pending=pending->next)
        if (pending->kind==NATIVE_PENDING_COMMANDS) mock_command_result(pending->native.value.metal->native,4,0);
    native_unlock(device);
    wait_future(&s,complete); assert(completed.calls==1);
    wgpuTextureRelease(image);
    wgpuBufferRelease(image_target);
    completion_at_wait_boundary(&s,source_a,target_a);
    unlocked_race(&s,false,false);
    unlocked_race(&s,false,true);
    unlocked_race(&s,true,false);
    unlocked_race(&s,true,true);

    /* Before the failure: the worker may report the loss as soon as it is there,
     * and a callback set later is not called. */
    unsigned losses = 0;
    wgpuDeviceSetDeviceLostCallback(s.device, lost, &losses, NULL);
    atomic_store(&automatic_terminal,false);
    native_lock(device);
    mocks[1].unknown_commit = true;
    native_unlock(device);
    WGPUCommandBuffer unknown = copy(&s,source_a,target_a,NULL);
    wgpuQueueSubmit(s.queue,1,&unknown);
    wgpuCommandBufferRelease(unknown);
    queue_result terminal={.expected=WGPUQueueWorkDoneStatus_Error,
        .message="Metal: MTLCommandBuffer.error (native=-771): held terminal fault"};
    done.userdata1=&terminal;
    WGPUFuture unknown_future=wgpuQueueOnSubmittedWorkDone(s.queue,done); assert(unknown_future.id);
    WGPUFutureWaitInfo wait={.future=unknown_future};
    assert(wgpuInstanceWaitAny(s.instance,1,&wait,0)==WGPUWaitStatus_TimedOut && !wait.completed && !terminal.calls);
    native_lock(device);
    assert(pending_count(device,NATIVE_PENDING_COMMANDS)==1 && pending_count(device,NATIVE_PENDING_ASYNC)==1);
    native_pending *command=device->pending;
    while (command && command->kind!=NATIVE_PENDING_COMMANDS) command=command->next;
    assert(command); strcpy(mocks[1].completion_message,"held terminal fault");
    mock_command_result(command->native.value.metal->native,5,-771);
    native_queue_settlement failure=native_poll_pending(device);
    assert(failure.failure.status==NATIVE_FAILURE && failure.failure.native_code==-771);
    assert(!pending_count(device,NATIVE_PENDING_COMMANDS) && pending_count(device,NATIVE_PENDING_ASYNC)==1);
    strcpy(mocks[1].completion_message,"later text must not escape");
    mocks[1].unknown_commit=false; native_unlock(device);
    wait_future(&s,unknown_future); assert(terminal.calls==1);
    wgpuInstanceProcessEvents(s.instance);
    assert(losses == 1);
    expect_lost_and_go_on(s.device);

    /* Fresh disjoint resources survive all public handles going away. Device
     * destruction arms the worker; the command's completed handler wakes it,
     * and its device lease alone retires them when terminal. */
    WGPUBuffer last_source = buffer(&s,16,WGPUBufferUsage_CopySrc|WGPUBufferUsage_CopyDst);
    WGPUBuffer last_target = buffer(&s,16,WGPUBufferUsage_CopyDst);
    WGPUCommandBuffer last = copy(&s,last_source,last_target,NULL);
    wgpuQueueSubmit(s.queue,1,&last);
    wgpuCommandBufferRelease(last);
    wgpuBufferRelease(last_source); wgpuBufferRelease(last_target);
    wgpuBufferRelease(source_a); wgpuBufferRelease(target_a);
    wgpuBufferRelease(source_b); wgpuBufferRelease(target_b); wgpuBufferRelease(scratch);
    wgpuDeviceDestroy(s.device); /* Loss never implies GPU completion. */
    wgpuQueueRelease(s.queue); wgpuDeviceRelease(s.device); wgpuAdapterRelease(s.adapter);
    wgpuInstanceRelease(s.instance);
    assert(atomic_load(&closed) == 0);
    /* The fake GPU owns completion, independently of which waiter happens to
     * run. Its status is held pending until this explicit controller signal;
     * that pending record still pins device storage while we take its mutex. */
    native_lock(device);
    assert(pending_count(device,NATIVE_PENDING_COMMANDS)==1 && !pending_count(device,NATIVE_PENDING_ASYNC) && native_metal_completion_armed(device));
    mock_command_result(device->pending->native.value.metal->native,4,0);
    native_unlock(device);
    struct timespec now, deadline;
    assert(doe_monotonic_now(&now).status == DOE_HOST_OK);
    assert(doe_time_add(&now,UINT64_C(5000000000),&deadline).status == DOE_HOST_OK);
    while (atomic_load(&closed) != 2) {
        assert(doe_monotonic_now(&now).status == DOE_HOST_OK && !doe_time_reached(&now,&deadline));
        assert(doe_sleep_for(UINT64_C(1000000)).status == DOE_HOST_OK);
    }
    puts("PASS Metal asynchronous disjoint/shared submit, rollback, unknown/failure, early public drops (CPU call ledger)");
    return 0;
}
