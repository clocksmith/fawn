/* SPDX-License-Identifier: MIT
 * Actual private queue gate plus public operations; GPU output is independent. */
#include "../src/pending.h"
#include "../src/d3d12_frontend.h"
#include "../include/doe_native_snapshot.h"
#include "../../common/include/doe_sha256.h"
#include "../../backends/d3d12/src/internal.h"
#include "../../backends/d3d12/src/windows_internal.h"
#include "consumer.h"
#include <d3d12sdklayers.h>

#if defined(DOE_TEST_SIGNAL_FAULT)
/* Link only this control against the official SDK implementation with two
 * private C entries renamed. No COM vtable or GPU object is replaced. */
static atomic_bool fail_signal, fail_hold;
static atomic_uint failed_signals, retried_signals, failed_holds;
static _Atomic(doe_dx_context *) signal_context;
doe_dx_status fawn_real_native_signal(doe_dx_native_context *,uint64_t,doe_dx_error *);
doe_dx_status doe_dx_native_signal(doe_dx_native_context *context,uint64_t value,doe_dx_error *error)
{
    doe_dx_context *owner=atomic_load(&signal_context);
    if (owner && context==owner->native) {
        if (atomic_exchange(&fail_signal,false)) {
            assert(owner->pending && owner->pending->state==DOE_DX_SUBMITTED &&
                owner->pending->work_executed && !owner->pending->fence);
            atomic_fetch_add(&failed_signals,1);
            return doe_dx_fail(DOE_DX_NATIVE_FAILURE,(int32_t)E_FAIL,"ID3D12CommandQueue.Signal",error);
        }
        atomic_fetch_add(&retried_signals,1);
    }
    return fawn_real_native_signal(context,value,error);
}
doe_dx_status fawn_real_native_progress_hold(doe_dx_native_context *,uint64_t,doe_dx_wait_record **,doe_dx_error *);
doe_dx_status doe_dx_native_progress_hold(doe_dx_native_context *context,uint64_t value,
    doe_dx_wait_record **out,doe_dx_error *error)
{
    doe_dx_context *owner=atomic_load(&signal_context);
    if (owner && context==owner->native && atomic_exchange(&fail_hold,false)) {
        atomic_fetch_add(&failed_holds,1);
        return doe_dx_fail(DOE_DX_OUT_OF_MEMORY,(int32_t)E_OUTOFMEMORY,"ID3D12Fence.SetEventOnCompletion.lease",error);
    }
    return fawn_real_native_progress_hold(context,value,out,error);
}
#endif

typedef struct gate_case {
    state *state;
    ID3D12Fence *gate;
    WGPUBuffer a, b, ephemeral, readback;
    WGPUCommandBuffer independent, dependent, before_rewrite;
    HANDLE accepted, map_started, map_done, dependent_started, dependent_done, stop;
    atomic_bool watchdog_fired;
    WGPUMapAsyncStatus map_status;
    WGPUFuture map_future;
} gate_case;

static void watchdog(void *identity)
{
    gate_case *test = identity;
    if (WaitForSingleObject(test->stop, 3000) == WAIT_TIMEOUT) {
        atomic_store(&test->watchdog_fired, true);
        assert(SUCCEEDED(ID3D12Fence_Signal(test->gate, 1)));
    }
}

static void writes_and_submit(void *identity)
{
    gate_case *test = identity;
    uint32_t initial = 10, a = 41, b = 1;
    wgpuQueueWriteBuffer(test->state->queue, test->a, 0, &initial, sizeof(initial));
    wgpuQueueWriteBuffer(test->state->queue, test->b, 0, &b, sizeof(b));
    wgpuQueueWriteBuffer(test->state->queue, test->ephemeral, 0, &a, sizeof(a));
    wgpuBufferRelease(test->ephemeral);
    wgpuQueueSubmit(test->state->queue, 1, &test->before_rewrite);
    wgpuCommandBufferRelease(test->before_rewrite);
    wgpuQueueWriteBuffer(test->state->queue, test->a, 0, &a, sizeof(a));
    wgpuQueueSubmit(test->state->queue, 1, &test->independent);
    wgpuCommandBufferRelease(test->independent);
    assert(SetEvent(test->accepted));
}

static void map_reply(WGPUMapAsyncStatus status, WGPUStringView message, void *identity, void *unused)
{
    (void)message; (void)unused;
    ((gate_case *)identity)->map_status = status;
}

static void map_while_pending(void *identity)
{
    gate_case *test = identity;
    WGPUBufferMapCallbackInfo callback = {.mode=WGPUCallbackMode_WaitAnyOnly,
        .callback=map_reply,.userdata1=test};
    assert(SetEvent(test->map_started));
    test->map_future = wgpuBufferMapAsync(test->readback,WGPUMapMode_Read,0,4,callback);
    assert(SetEvent(test->map_done));
}

static void dependent_submit(void *identity)
{
    gate_case *test = identity;
    assert(SetEvent(test->dependent_started));
    wgpuQueueSubmit(test->state->queue, 1, &test->dependent);
    wgpuCommandBufferRelease(test->dependent);
    assert(SetEvent(test->dependent_done));
}

static WGPUCommandBuffer dispatch_copy(state *s, WGPUComputePipeline program,
    WGPUBindGroup bindings, WGPUBuffer output, WGPUBuffer readback)
{
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    WGPUComputePassEncoder pass = wgpuCommandEncoderBeginComputePass(encoder, NULL);
    wgpuComputePassEncoderSetPipeline(pass, program);
    wgpuComputePassEncoderSetBindGroup(pass, 0, bindings, 0, NULL);
    wgpuComputePassEncoderDispatchWorkgroups(pass, 1, 1, 1);
    wgpuComputePassEncoderEnd(pass);
    wgpuComputePassEncoderRelease(pass);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, output, 0, readback, 0, 4);
    WGPUCommandBuffer result = wgpuCommandEncoderFinish(encoder, NULL);
    assert(result);
    wgpuCommandEncoderRelease(encoder);
    return result;
}

static void expect_value(state *s, WGPUBuffer readback, uint32_t expected)
{
    WGPUBufferMapCallbackInfo callback = {.mode=WGPUCallbackMode_AllowSpontaneous,
        .callback=mapped,.userdata1=s};
    unsigned before = s->mapped;
    wait_future(s,wgpuBufferMapAsync(readback,WGPUMapMode_Read,0,4,callback));
    assert(s->mapped == before + 1);
    const uint32_t *value = wgpuBufferGetConstMappedRange(readback, 0, 4);
    assert(value && *value == expected);
    wgpuBufferUnmap(readback);
}

static void ordered_work(void)
{
    state s = {0};
    consumer_init(&s);
    native_device *device = (native_device *)s.device;
    doe_dx_context *context = device->backend.value.d3d12.context;
    WGPUBuffer a = buffer(&s, 4, WGPUBufferUsage_Storage | WGPUBufferUsage_CopyDst);
    WGPUBuffer b = buffer(&s, 4, WGPUBufferUsage_Storage | WGPUBufferUsage_CopyDst);
    WGPUBuffer ephemeral = buffer(&s, 4, WGPUBufferUsage_CopyDst);
    WGPUBuffer output = buffer(&s, 4, WGPUBufferUsage_Storage | WGPUBufferUsage_CopySrc);
    WGPUBuffer readback = buffer(&s, 4, WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst);
    WGPUBuffer final = buffer(&s, 4, WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst);
    WGPUBuffer intermediate = buffer(&s, 4, WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst);
    WGPUComputePipeline first = pipeline(&s,
        "@group(0) @binding(0) var<storage,read_write> o:array<u32>;"
        "@compute @workgroup_size(1) fn main(){o[0]=7u;}");
    WGPUBindGroupEntry first_entry = {.binding=0,.buffer=output,.size=4};
    WGPUBindGroup first_group = group(&s, first, &first_entry, 1);
    WGPUComputePipeline second = pipeline(&s,
        "@group(0) @binding(0) var<storage,read> a:array<u32>;"
        "@group(0) @binding(1) var<storage,read> b:array<u32>;"
        "@group(0) @binding(2) var<storage,read_write> o:array<u32>;"
        "@compute @workgroup_size(1) fn main(){o[0]=a[0]+b[0];}");
    WGPUBindGroupEntry entries[3] = {{.binding=0,.buffer=a,.size=4},
        {.binding=1,.buffer=b,.size=4},{.binding=2,.buffer=output,.size=4}};
    WGPUBindGroup second_group = group(&s, second, entries, 3);
    gate_case test = {.state=&s,.a=a,.b=b,.ephemeral=ephemeral,.readback=readback,
        .independent=dispatch_copy(&s,first,first_group,output,readback),
        .dependent=dispatch_copy(&s,second,second_group,output,final),
        .before_rewrite=dispatch_copy(&s,second,second_group,output,intermediate),
        .map_status=WGPUMapAsyncStatus_Force32};
    HANDLE *events[] = {&test.accepted,&test.map_started,&test.map_done,
        &test.dependent_started,&test.dependent_done,&test.stop};
    for (size_t i = 0; i < sizeof(events) / sizeof(*events); ++i) {
        *events[i] = CreateEventW(NULL, TRUE, FALSE, NULL);
        assert(*events[i]);
    }
    atomic_init(&test.watchdog_fired, false);
    assert(SUCCEEDED(ID3D12Device_CreateFence(context->native->device, 0,
        D3D12_FENCE_FLAG_NONE, &IID_ID3D12Fence, (void **)&test.gate)));
    assert(SUCCEEDED(ID3D12CommandQueue_Wait(context->native->queue, test.gate, 1)));
    doe_thread guard = {0}, writer = {0}, mapper = {0}, dependent = {0};
    assert(doe_thread_create(&guard, watchdog, &test).status == DOE_HOST_OK);
    assert(doe_thread_create(&writer, writes_and_submit, &test).status == DOE_HOST_OK);
    bool accepted_before_gate = WaitForSingleObject(test.accepted, 2000) == WAIT_OBJECT_0;
    if (!accepted_before_gate) assert(SUCCEEDED(ID3D12Fence_Signal(test.gate, 1)));
    assert(doe_thread_join(&writer).status == DOE_HOST_OK);
    assert(doe_thread_create(&mapper, map_while_pending, &test).status == DOE_HOST_OK);
    assert(WaitForSingleObject(test.map_started, 1000) == WAIT_OBJECT_0);
    bool mapper_returned=WaitForSingleObject(test.map_done,1000)==WAIT_OBJECT_0;
    if (!mapper_returned) assert(SUCCEEDED(ID3D12Fence_Signal(test.gate,1)));
    assert(doe_thread_join(&mapper).status==DOE_HOST_OK);
    bool pending_map=wgpuBufferGetMapState(readback)==WGPUBufferMapState_Pending;
    WGPUFutureWaitInfo early={.future=test.map_future};
    bool timed_out=test.map_future.id && wgpuInstanceWaitAny(s.instance,1,&early,0)==WGPUWaitStatus_TimedOut && !early.completed;
    wgpuBufferUnmap(readback);
    if (test.map_future.id) wait_future(&s,test.map_future);
    bool cancelled_before_gpu=test.map_status==WGPUMapAsyncStatus_Aborted && ID3D12Fence_GetCompletedValue(test.gate)==0;
    native_lock(device);
    native_buffer *payload = doe_resource_buffer_native((doe_resource_buffer *)readback);
    doe_dx_commands *owner = doe_dx_buffer_owner(payload->handle.d3d12->allocation);
    doe_dx_wait_lease lease = {0};
    bool held = owner && doe_dx_commands_hold(owner, &lease, NULL) == DOE_DX_OK;
    native_unlock(device);
    doe_dx_status observed = held ? doe_dx_commands_block(&lease, 1, NULL) : DOE_DX_INVALID_STATE;
    native_lock(device);
    if (held) assert(doe_dx_commands_unhold(&lease, NULL) == DOE_DX_OK);
    native_unlock(device);
    assert(doe_thread_create(&dependent, dependent_submit, &test).status == DOE_HOST_OK);
    assert(WaitForSingleObject(test.dependent_started, 1000) == WAIT_OBJECT_0);
    for (unsigned attempt = 0; attempt < 10; ++attempt) {
        WGPULimits limits = WGPU_LIMITS_INIT;
        assert(wgpuDeviceGetLimits(s.device, &limits) == WGPUStatus_Success);
        Sleep(1);
    }
    bool dependent_accepted = WaitForSingleObject(test.dependent_done, 1000) == WAIT_OBJECT_0;
    assert(SUCCEEDED(ID3D12Fence_Signal(test.gate, 1)));
    assert(SetEvent(test.stop));
    assert(doe_thread_join(&dependent).status == DOE_HOST_OK);
    assert(doe_thread_join(&guard).status == DOE_HOST_OK);
    /* All gates are open and work is terminal before reporting an assertion. */
    expect_value(&s, intermediate, 11);
    expect_value(&s, readback, 7);
    expect_value(&s, final, 42);
    native_lock(device);
    doe_dx_buffer *staging = context->upload_staging;
    assert(staging && staging->references == 1 && !staging->owner && !staging->pending);
    native_unlock(device);
    uint32_t later = 99;
    wgpuQueueWriteBuffer(s.queue,a,0,&later,sizeof(later));
    WGPUCommandBuffer reused = dispatch_copy(&s,second,second_group,output,final);
    wgpuQueueSubmit(s.queue,1,&reused);
    wgpuCommandBufferRelease(reused);
    expect_value(&s,final,100);
    native_lock(device);
    assert(context->upload_staging == staging && staging->references == 1 &&
        !staging->owner && !staging->pending);
    native_unlock(device);
    bool valid = accepted_before_gate && pending_map && held && observed == DOE_DX_PENDING &&
        dependent_accepted && !atomic_load(&test.watchdog_fired) && test.map_future.id &&
        mapper_returned && timed_out && cancelled_before_gpu;
    wgpuBufferRelease(a); wgpuBufferRelease(b); wgpuBufferRelease(output);
    wgpuBufferRelease(readback); wgpuBufferRelease(final); wgpuBufferRelease(intermediate);
    wgpuBindGroupRelease(first_group); wgpuBindGroupRelease(second_group);
    wgpuComputePipelineRelease(first); wgpuComputePipelineRelease(second);
    ID3D12Fence_Release(test.gate);
    for (size_t i = 0; i < sizeof(events) / sizeof(*events); ++i) assert(CloseHandle(*events[i]));
    consumer_finish(&s);
    printf("gated acceptance: exact11/7/42 then idle-staging reuse100; writes=%u pendingMap=%u lease=%u waitStatus=%u dependent=%u watchdog=%u mapFuture=%u mapStatus=%u\n",
        (unsigned)accepted_before_gate,(unsigned)pending_map,(unsigned)held,(unsigned)observed,
        (unsigned)dependent_accepted,(unsigned)atomic_load(&test.watchdog_fired),
        (unsigned)(test.map_future.id!=0),(unsigned)test.map_status);
    printf("map registration returned=%u zeroWaitTimeout=%u cancelledBeforeGPU=%u\n",
        (unsigned)mapper_returned,(unsigned)timed_out,(unsigned)cancelled_before_gpu);
    fflush(stdout);
    assert(valid);
}

#if defined(DOE_TEST_SIGNAL_FAULT)
typedef struct signal_case {
    gate_case gate;
    WGPUFuture future;
    bool map_request;
    unsigned calls;
    WGPUQueueWorkDoneStatus queue_status;
    char message[192];
} signal_case;
static void signal_queue_reply(WGPUQueueWorkDoneStatus status,WGPUStringView message,void *one,void *two)
{
    (void)two; signal_case *test=one; test->queue_status=status; ++test->calls;
    size_t bytes=message.length<sizeof(test->message)-1 ? message.length : sizeof(test->message)-1;
    memcpy(test->message,message.data,bytes); test->message[bytes]=0;
}
static void signal_map_reply(WGPUMapAsyncStatus status,WGPUStringView message,void *one,void *two)
{
    (void)message; (void)two; signal_case *test=one; test->gate.map_status=status; ++test->calls;
}
static void register_failed_signal(void *identity)
{
    signal_case *test=identity; state *s=test->gate.state;
    if (test->map_request) {
        WGPUBufferMapCallbackInfo info={.mode=WGPUCallbackMode_WaitAnyOnly,.callback=signal_map_reply,.userdata1=test};
        test->future=wgpuBufferMapAsync(test->gate.readback,WGPUMapMode_Read,0,4,info);
    } else {
        WGPUQueueWorkDoneCallbackInfo info={.mode=WGPUCallbackMode_WaitAnyOnly,.callback=signal_queue_reply,.userdata1=test};
        test->future=wgpuQueueOnSubmittedWorkDone(s->queue,info);
    }
    assert(SetEvent(test->gate.accepted));
}
static void failed_signal_registration(bool map_request)
{
    state s={0}; consumer_init(&s); native_device *device=(native_device *)s.device;
    doe_dx_context *context=device->backend.value.d3d12.context;
    WGPUBuffer target=buffer(&s,4,WGPUBufferUsage_MapRead|WGPUBufferUsage_CopyDst);
    signal_case test={.gate={.state=&s,.readback=target,.map_status=WGPUMapAsyncStatus_Force32},.map_request=map_request};
    test.gate.accepted=CreateEventW(NULL,TRUE,FALSE,NULL); test.gate.stop=CreateEventW(NULL,TRUE,FALSE,NULL);
    assert(test.gate.accepted && test.gate.stop);
    assert(ID3D12Device_CreateFence(context->native->device,0,D3D12_FENCE_FLAG_NONE,
        &IID_ID3D12Fence,(void **)&test.gate.gate)==S_OK);
    assert(ID3D12CommandQueue_Wait(context->native->queue,test.gate.gate,1)==S_OK);
    uint32_t value=42; wgpuQueueWriteBuffer(s.queue,target,0,&value,sizeof(value));
    native_lock(device); atomic_store(&signal_context,context); atomic_store(&failed_signals,0);
    atomic_store(&retried_signals,0); atomic_store(&fail_signal,true); native_unlock(device);
    doe_thread guard={0},registration={0};
    assert(doe_thread_create(&guard,watchdog,&test.gate).status==DOE_HOST_OK);
    assert(doe_thread_create(&registration,register_failed_signal,&test).status==DOE_HOST_OK);
    bool returned=WaitForSingleObject(test.gate.accepted,1000)==WAIT_OBJECT_0;
    if (!returned) assert(ID3D12Fence_Signal(test.gate.gate,1)==S_OK);
    assert(doe_thread_join(&registration).status==DOE_HOST_OK);
    /* Drive real readiness under serialization: an old stored-error fast path
     * must not detach a Map obligation while its actual GPU owner is pending. */
    if (map_request) {
        native_lock(device); assert(native_async_take_ready(device)==NULL); native_unlock(device);
    }
    WGPUFutureWaitInfo early={.future=test.future};
    bool timeout=test.future.id && wgpuInstanceWaitAny(s.instance,1,&early,0)==WGPUWaitStatus_TimedOut && !early.completed;
    native_lock(device);
    native_buffer *payload=doe_resource_buffer_native((doe_resource_buffer *)target);
    doe_dx_commands *owner=doe_dx_buffer_owner(payload->handle.d3d12->allocation);
    bool retained=owner && doe_dx_commands_result(owner,NULL)==DOE_DX_PENDING && owner->work_executed && owner->fence;
    bool retried=atomic_load(&failed_signals)==1 && atomic_load(&retried_signals)>=1;
    native_unlock(device);
    bool closed=ID3D12Fence_GetCompletedValue(test.gate.gate)==0;
    if (map_request) { wgpuBufferUnmap(target); wait_future(&s,test.future); }
    bool cancelled=!map_request || (test.calls==1 && test.gate.map_status==WGPUMapAsyncStatus_Aborted);
    assert(ID3D12Fence_Signal(test.gate.gate,1)==S_OK && SetEvent(test.gate.stop));
    assert(doe_thread_join(&guard).status==DOE_HOST_OK);
    if (!map_request) wait_future(&s,test.future);
    bool typed=map_request || (test.calls==1 && test.queue_status==WGPUQueueWorkDoneStatus_Error &&
        strstr(test.message,"ID3D12CommandQueue.Signal") && strstr(test.message,"native=-2147467259"));
    expect_value(&s,target,42);
    native_lock(device); atomic_store(&signal_context,NULL); native_unlock(device);
    ID3D12Fence_Release(test.gate.gate); assert(CloseHandle(test.gate.accepted) && CloseHandle(test.gate.stop));
    wgpuBufferRelease(target); consumer_finish(&s);
    printf("failed Signal %s: returned=%u future=%u zeroWaitTimeout=%u gateClosed=%u retained=%u retry=%u cancel=%u typed=%u watchdog=%u %s\n",
        map_request ? "MapAsync" : "WorkDone",(unsigned)returned,(unsigned)(test.future.id!=0),(unsigned)timeout,
        (unsigned)closed,(unsigned)retained,(unsigned)retried,(unsigned)cancelled,(unsigned)typed,
        (unsigned)atomic_load(&test.gate.watchdog_fired),adapter_class_scope()); fflush(stdout);
    assert(returned && test.future.id && timeout && closed && retained && retried && cancelled && typed &&
        !atomic_load(&test.gate.watchdog_fired));
}

/* Shared-upload & CoW Signal / SetEventOnCompletion faults must stay linked on
 * device->pending so pending_progress retires them and final device destroy/
 * release closes native_d3d12_close cleanly with zero subsequent submissions. */
static void shared_upload_fault_close_case(int mode)
{
    /* mode 0: shared upload Signal fault; mode 1: shared upload SetEventOnCompletion fault; mode 2: CoW Signal fault. */
    state s={0}; consumer_init(&s);
    native_device *device=(native_device *)s.device;
    doe_dx_context *context=device->backend.value.d3d12.context;
    const size_t size=65536u;
    unsigned char *bytes=malloc(size); assert(bytes);
    memset(bytes,(int)(0x41+mode),size);
    uint8_t hash[32]; doe_common_sha256(bytes,size,hash);
    doeNativeShareListedUploads(hash,1);

    WGPUBuffer target=buffer(&s,size,WGPUBufferUsage_Storage|WGPUBufferUsage_CopyDst|WGPUBufferUsage_CopySrc);
    /* Materialize any deferred zero first so the fault hits the shared-upload or CoW command itself. */
    if (mode == 2) {
        wgpuQueueWriteBuffer(s.queue,target,0,bytes,size);
        assert(!s.errors);
    } else {
        native_lock(device);
        assert(native_d3d12_prepare_recording(device).status == NATIVE_OK);
        native_drain_pending(device);
        native_unlock(device);
    }
    ID3D12Fence *gate=NULL;
    if (mode == 1) {
        assert(ID3D12Device_CreateFence(context->native->device,0,D3D12_FENCE_FLAG_NONE,
            &IID_ID3D12Fence,(void **)&gate)==S_OK);
        assert(ID3D12CommandQueue_Wait(context->native->queue,gate,1)==S_OK);
    }
    native_lock(device);
    atomic_store(&signal_context,context);
    atomic_store(&failed_signals,0);
    atomic_store(&retried_signals,0);
    atomic_store(&failed_holds,0);
    atomic_store(&fail_signal,mode != 1);
    atomic_store(&fail_hold,mode == 1);
    native_unlock(device);

    if (mode == 2) {
        const uint32_t patch=0xdeadbeefu;
        wgpuQueueWriteBuffer(s.queue,target,0,&patch,sizeof(patch));
    } else {
        wgpuQueueWriteBuffer(s.queue,target,0,bytes,size);
    }
    assert(s.errors >= 1);
    if (mode == 1) {
        assert(atomic_load(&failed_holds) == 1);
        assert(ID3D12Fence_Signal(gate,1) == S_OK);
    } else {
        assert(atomic_load(&failed_signals) == 1);
    }
    /* Zero subsequent submissions: pending_progress must autonomously retire
     * device->pending (retrying Signal if needed) before final device close. */
    bool drained=false;
    for (unsigned attempt=0; attempt<2000 && !drained; ++attempt) {
        native_lock(device);
        drained = device->pending == NULL;
        native_unlock(device);
        if (!drained) Sleep(5);
    }
    assert(drained);
    if (mode != 1) assert(atomic_load(&retried_signals) >= 1);

    native_lock(device); atomic_store(&signal_context,NULL); native_unlock(device);
    if (gate) ID3D12Fence_Release(gate);
    wgpuBufferRelease(target);
    wgpuDeviceDestroy(s.device);
    wgpuQueueRelease(s.queue);
    wgpuDeviceRelease(s.device); /* Executes native_d3d12_close synchronously: must not abort()! */
    wgpuAdapterRelease(s.adapter);
    wgpuInstanceRelease(s.instance);
    doeNativeShareListedUploads(NULL,0);
    free(bytes);
}
#endif

typedef struct initialization_case {
    gate_case gate;
    WGPUBuffer full,partial,padding;
    bool cpu_zeroes;
} initialization_case;

static void initialize_while_closed(void *identity)
{
    initialization_case *test=identity;
    state *s=test->gate.state;
    native_device *device=(native_device *)s->device;
    WGPUBuffer source=buffer(s,260,WGPUBufferUsage_CopySrc|WGPUBufferUsage_CopyDst);
    test->full=buffer(s,260,WGPUBufferUsage_MapRead|WGPUBufferUsage_CopyDst);
    test->partial=buffer(s,260,WGPUBufferUsage_MapRead|WGPUBufferUsage_CopyDst);
    const unsigned char *zero=map(s,test->partial,260);
    test->cpu_zeroes=true;
    for(size_t i=0;i<260;++i) if(zero[i]) test->cpu_zeroes=false;
    wgpuBufferUnmap(test->partial);
    const uint32_t update[2]={0x12345678u,0x9abcdef0u};
    wgpuQueueWriteBuffer(s->queue,source,60,update,sizeof(update));
    WGPUCommandEncoder encoder=wgpuDeviceCreateCommandEncoder(s->device,NULL);
    wgpuCommandEncoderCopyBufferToBuffer(encoder,source,0,test->full,0,260);
    wgpuCommandEncoderCopyBufferToBuffer(encoder,source,60,test->partial,60,sizeof(update));
    WGPUCommandBuffer commands=wgpuCommandEncoderFinish(encoder,NULL);
    assert(commands); wgpuCommandEncoderRelease(encoder);
    wgpuQueueSubmit(s->queue,1,&commands);
    wgpuCommandBufferRelease(commands);
    wgpuBufferRelease(source); /* Both accepted initialization and copies retain it. */

    WGPUBuffer uniform=buffer(s,13,WGPUBufferUsage_Uniform|WGPUBufferUsage_CopySrc);
    test->padding=buffer(s,256,WGPUBufferUsage_MapRead|WGPUBufferUsage_CopyDst);
    /* Backend-private padding oracle: the public logical source is only13
     * bytes, while its initialized physical CBV allocation is256 bytes. */
    native_lock(device);
    native_buffer *from=doe_resource_buffer_native((doe_resource_buffer *)uniform);
    native_buffer *to=doe_resource_buffer_native((doe_resource_buffer *)test->padding);
    assert(from->handle.d3d12->allocation_size == 256);
    native_command_handle native={0};
    /* Internal recordings, like every frontend one, first submit deferred fills. */
    assert(native_d3d12_materialize_zero(device).status == NATIVE_OK);
    assert(native_command_create(&device->backend,&native).status == NATIVE_OK);
    assert(doe_dx_commands_copy(native.value.d3d12.commands,from->handle.d3d12->allocation,
        0,to->handle.d3d12->allocation,0,256,NULL) == DOE_DX_OK);
    assert(native_submit_backend_commands_async(device,native).status == NATIVE_OK);
    native_unlock(device);
    wgpuBufferRelease(uniform);
    assert(SetEvent(test->gate.accepted));
}

static void initialization_ordering(bool debug)
{
    state s={0}; consumer_init(&s);
    native_device *device=(native_device *)s.device;
    doe_dx_context *context=device->backend.value.d3d12.context;
    ID3D12InfoQueue *messages=NULL;
    if (debug) assert(SUCCEEDED(ID3D12Device_QueryInterface(context->native->device,
        &IID_ID3D12InfoQueue,(void **)&messages)));
    initialization_case test={.gate={.state=&s}};
    test.gate.accepted=CreateEventW(NULL,TRUE,FALSE,NULL);
    test.gate.stop=CreateEventW(NULL,TRUE,FALSE,NULL);
    assert(test.gate.accepted && test.gate.stop);
    atomic_init(&test.gate.watchdog_fired,false);
    assert(SUCCEEDED(ID3D12Device_CreateFence(context->native->device,0,
        D3D12_FENCE_FLAG_NONE,&IID_ID3D12Fence,(void **)&test.gate.gate)));
    assert(SUCCEEDED(ID3D12CommandQueue_Wait(context->native->queue,test.gate.gate,1)));
    doe_thread guard={0}, creator={0};
    assert(doe_thread_create(&guard,watchdog,&test.gate).status == DOE_HOST_OK);
    assert(doe_thread_create(&creator,initialize_while_closed,&test).status == DOE_HOST_OK);
    const bool accepted=WaitForSingleObject(test.gate.accepted,2000) == WAIT_OBJECT_0;
    assert(SUCCEEDED(ID3D12Fence_Signal(test.gate.gate,1)));
    assert(SetEvent(test.gate.stop));
    assert(doe_thread_join(&creator).status == DOE_HOST_OK);
    assert(doe_thread_join(&guard).status == DOE_HOST_OK);
    unsigned char expected[260]={0};
    const uint32_t update[2]={0x12345678u,0x9abcdef0u};
    memcpy(expected+60,update,sizeof(update));
    assert(!memcmp(map(&s,test.full,sizeof(expected)),expected,sizeof(expected)));
    wgpuBufferUnmap(test.full);
    assert(!memcmp(map(&s,test.partial,sizeof(expected)),expected,sizeof(expected)));
    wgpuBufferUnmap(test.partial);
    const unsigned char *padding=map(&s,test.padding,256);
    for(size_t i=0;i<256;++i) assert(padding[i] == 0);
    wgpuBufferUnmap(test.padding);
    wgpuBufferRelease(test.full); wgpuBufferRelease(test.partial); wgpuBufferRelease(test.padding);
    ID3D12Fence_Release(test.gate.gate);
    assert(CloseHandle(test.gate.accepted) && CloseHandle(test.gate.stop));
    if (messages) {
        bool clean=true;
        unsigned state_advisories=0,range_advisories=0;
        const UINT64 count=ID3D12InfoQueue_GetNumStoredMessagesAllowedByRetrievalFilter(messages);
        for (UINT64 i=0;i<count;++i) {
            SIZE_T size=0;
            assert(SUCCEEDED(ID3D12InfoQueue_GetMessage(messages,i,NULL,&size)));
            D3D12_MESSAGE *message=malloc(size);
            assert(message && SUCCEEDED(ID3D12InfoQueue_GetMessage(messages,i,message,&size)));
            if (message->Severity <= D3D12_MESSAGE_SEVERITY_WARNING) {
                fprintf(stderr,"D3D12 debug message %u: %s\n",(unsigned)message->ID,message->pDescription);
                /* The SDK explicitly permits CPU writes to READBACK. Keep the
                 * truthful written range for tooling; do not hide those writes
                 * merely to avoid this low-utility advisory. A committed DEFAULT
                 * initial state is also an advisory (buffers implicitly start
                 * COMMON); these <=1 MiB buffers are placed and must emit none. */
                if (message->Severity == D3D12_MESSAGE_SEVERITY_WARNING &&
                    message->ID == D3D12_MESSAGE_ID_UNMAP_RANGE_NOT_EMPTY) range_advisories++;
                else if (message->Severity == D3D12_MESSAGE_SEVERITY_WARNING &&
                    message->ID == D3D12_MESSAGE_ID_CREATERESOURCE_STATE_IGNORED) state_advisories++;
                else clean=false;
            }
            free(message);
        }
        ID3D12InfoQueue_Release(messages);
        /* These READBACK buffers take never-placed slots of a new heap, which
         * D3D12 zeroed at creation: no CPU zero write, so no range advisory. */
        assert(clean && state_advisories == 0 && range_advisories == 0);
        puts("D3D12 initialization debug layer: no errors/corruption/unexpected warnings; "
            "placed buffers emit no state advisory; D3D12-zeroed READBACK placements need no CPU write");
    }
    consumer_finish(&s);
    printf("gated initialization: accepted=%u CPUzero=%u watchdog=%u; complete260-byte/partial-cacheline/256-byte-CBV-padding oracles\n",
        (unsigned)accepted,(unsigned)test.cpu_zeroes,(unsigned)atomic_load(&test.gate.watchdog_fired));
    fflush(stdout);
    assert(accepted && test.cpu_zeroes && !atomic_load(&test.gate.watchdog_fired));
}

static void terminal_loss(void)
{
    state s = {0};
    consumer_init(&s);
    native_device *device = (native_device *)s.device;
    doe_dx_context *context = device->backend.value.d3d12.context;
    ID3D12Fence *gate = NULL;
    assert(SUCCEEDED(ID3D12Device_CreateFence(context->native->device, 0,
        D3D12_FENCE_FLAG_NONE, &IID_ID3D12Fence, (void **)&gate)));
    assert(SUCCEEDED(ID3D12CommandQueue_Wait(context->native->queue, gate, 1)));
    /* Construction itself is now accepted behind the closed GPU gate. Loss
     * below must retire that initialization lease, not publish success. */
    WGPUBuffer source = buffer(&s, 4, WGPUBufferUsage_CopySrc | WGPUBufferUsage_CopyDst);
    WGPUBuffer readback = buffer(&s, 4, WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst);
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s.device, NULL);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, source, 0, readback, 0, 4);
    WGPUCommandBuffer commands = wgpuCommandEncoderFinish(encoder, NULL);
    assert(commands);
    wgpuCommandEncoderRelease(encoder);
    wgpuQueueSubmit(s.queue, 1, &commands);
    wgpuCommandBufferRelease(commands);
    wgpuBufferRelease(source);
    native_lock(device);
    native_buffer *payload = doe_resource_buffer_native((doe_resource_buffer *)readback);
    doe_dx_commands *owner = doe_dx_buffer_owner(payload->handle.d3d12->allocation);
    doe_dx_wait_lease lease = {0};
    assert(owner && doe_dx_commands_hold(owner, &lease, NULL) == DOE_DX_OK);
    native_unlock(device);
    assert(doe_dx_commands_block(&lease, 1, NULL) == DOE_DX_PENDING);
    ID3D12Device5 *extended = NULL;
    assert(SUCCEEDED(ID3D12Device_QueryInterface(context->native->device,
        &IID_ID3D12Device5, (void **)&extended)));
    /* Remove only this test-owned device. Monitored fences become terminal;
     * neither an event nor UINT64_MAX may become successful readback. */
    ID3D12Device5_RemoveDevice(extended);
    assert(doe_dx_commands_block(&lease, 1000, NULL) == DOE_DX_DEVICE_LOST);
    native_lock(device);
    assert(doe_dx_commands_unhold(&lease, NULL) == DOE_DX_OK);
    assert(doe_dx_context_poll(context, 0, NULL) == DOE_DX_DEVICE_LOST);
    native_unlock(device);
    gate_case observed = {.map_status=WGPUMapAsyncStatus_Force32};
    WGPUBufferMapCallbackInfo callback = {.mode=WGPUCallbackMode_AllowSpontaneous,
        .callback=map_reply,.userdata1=&observed};
    wait_future(&s,wgpuBufferMapAsync(readback,WGPUMapMode_Read,0,4,callback));
    assert(observed.map_status == WGPUMapAsyncStatus_Aborted);
    native_lock(device);
    native_drain_pending(device);
    assert(!device->pending);
    native_unlock(device);
    ID3D12Device5_Release(extended);
    ID3D12Fence_Release(gate);
    wgpuBufferRelease(readback);
    consumer_finish(&s);
}

/* A later record's backend poll retires every command its fence covers, so an
 * earlier record can be terminal yet still linked once a poll walk returns
 * incomplete. The pending owner must observe that completion, not report the
 * still-linked record as a conflict (WorkDone then published no future). The
 * device mutex is held throughout, so the progress worker cannot settle it. */
static void stale_terminal_owner(void)
{
    state s = {0};
    consumer_init(&s);
    native_device *device = (native_device *)s.device;
    doe_dx_context *context = device->backend.value.d3d12.context;
    WGPUBuffer target = buffer(&s, 4, WGPUBufferUsage_CopyDst | WGPUBufferUsage_CopySrc);
    uint32_t value = 1;
    wgpuQueueWriteBuffer(s.queue, target, 0, &value, sizeof(value));
    native_lock(device);
    native_drain_pending(device);
    assert(!device->pending);
    ID3D12Fence *gate = NULL;
    assert(SUCCEEDED(ID3D12Device_CreateFence(context->native->device, 0,
        D3D12_FENCE_FLAG_NONE, &IID_ID3D12Fence, (void **)&gate)));
    /* Queue writes record into one open command; each flush submits one record. */
    assert(SUCCEEDED(ID3D12CommandQueue_Wait(context->native->queue, gate, 1)));
    wgpuQueueWriteBuffer(s.queue, target, 0, &value, sizeof(value));
    assert(!device->pending && native_d3d12_flush_writes(device).status == NATIVE_OK);
    assert(SUCCEEDED(ID3D12CommandQueue_Wait(context->native->queue, gate, 2)));
    wgpuQueueWriteBuffer(s.queue, target, 0, &value, sizeof(value));
    assert(native_d3d12_flush_writes(device).status == NATIVE_OK);
    native_pending *first = device->pending;
    assert(first && first->next && !first->next->next);
    doe_dx_commands *earlier = first->native.value.d3d12.commands;
    const uint64_t earlier_fence = earlier->fence;
    assert(earlier_fence && first->next->native.value.d3d12.commands->fence > earlier_fence);
    assert(SUCCEEDED(ID3D12Fence_Signal(gate, 1)));
    uint64_t completed = 0;
    for (unsigned attempt = 0; attempt < 5000 && completed < earlier_fence; ++attempt) {
        assert(doe_dx_native_completed(context->native, &completed, NULL) == DOE_DX_OK);
        if (completed < earlier_fence) Sleep(1);
    }
    assert(completed >= earlier_fence);
    /* The backend poll a later record would issue: earlier retires in the
     * backend while its frontend record stays linked behind running work. */
    assert(doe_dx_context_poll(context, 0, NULL) == DOE_DX_PENDING);
    assert(device->pending == first && !native_command_in_flight(&first->native));
    struct timespec now, deadline;
    assert(doe_monotonic_now(&now).status == DOE_HOST_OK &&
        doe_time_add(&now, UINT64_C(5000000000), &deadline).status == DOE_HOST_OK);
    native_failure waited = native_d3d12_wait_owner(device, earlier, &deadline);
    const bool observed = device->pending && device->pending != first &&
        native_command_in_flight(&device->pending->native) && !device->pending->next;
    assert(SUCCEEDED(ID3D12Fence_Signal(gate, 2)));
    native_unlock(device);
    printf("stale terminal owner: wait=%d observed=%u\n", (int)waited.status, (unsigned)observed);
    fflush(stdout);
    assert(waited.status == NATIVE_OK && observed);
    WGPUBuffer readback = buffer(&s, 4, WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst);
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s.device, NULL);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, target, 0, readback, 0, 4);
    WGPUCommandBuffer commands = wgpuCommandEncoderFinish(encoder, NULL);
    assert(commands);
    wgpuCommandEncoderRelease(encoder);
    wgpuQueueSubmit(s.queue, 1, &commands);
    wgpuCommandBufferRelease(commands);
    expect_value(&s, readback, 1);
    ID3D12Fence_Release(gate);
    wgpuBufferRelease(readback);
    wgpuBufferRelease(target);
    consumer_finish(&s);
}

int main(int argc,char **argv)
{
#if defined(DOE_TEST_SIGNAL_FAULT)
    if (argc==3 && !strcmp(argv[1],"--signal-fault") && !strcmp(argv[2],"--warp")) {
        assert(_putenv_s("DOE_C_TEST_BACKEND","d3d12")==0 && _putenv_s("DOE_C_TEST_ADAPTER","software")==0);
        failed_signal_registration(false); failed_signal_registration(true);
        shared_upload_fault_close_case(0);
        shared_upload_fault_close_case(1);
        shared_upload_fault_close_case(2);
        printf("PASS failed Signal/SetEventOnCompletion registration, shared-upload/CoW pending retirement and clean close %s\n",adapter_class_scope());
        return 0;
    }
#endif
    if (argc == 2 && !strcmp(argv[1],"--initialization-debug")) {
        ID3D12Debug *debug=NULL;
        assert(SUCCEEDED(D3D12GetDebugInterface(&IID_ID3D12Debug,(void **)&debug)));
        ID3D12Debug_EnableDebugLayer(debug);
        ID3D12Debug_Release(debug);
        initialization_ordering(true);
        return 0;
    }
    assert(argc == 1);
    ordered_work();
    stale_terminal_owner();
    initialization_ordering(false);
    terminal_loss();
    printf("PASS actual gated D3D12 queue: distinct/reused writes and dependent compute accepted before GPU release, unlocked concurrent map, timeout/cancel/early release, exact11/7/42 readback, own-device terminal loss and teardown %s\n", adapter_class_scope());
    return 0;
}
