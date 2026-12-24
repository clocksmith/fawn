/* SPDX-License-Identifier: MIT
 * GPU-produced arguments pass through the actual public indirect entrypoint. */
#include "../src/internal.h"
#include "consumer.h"
#include "lost_device.h"

static doe_vk_status injected;
doe_vk_status __real_doe_vk_dispatch_validator_create(doe_vk_context *,
    const doe_vk_dispatch_validator_desc *, doe_vk_dispatch_validator **, doe_vk_error *);
doe_vk_status __wrap_doe_vk_dispatch_validator_create(doe_vk_context *context,
    const doe_vk_dispatch_validator_desc *descriptor, doe_vk_dispatch_validator **out, doe_vk_error *error)
{
    if (injected != DOE_VK_OK) return injected;
    return __real_doe_vk_dispatch_validator_create(context,descriptor,out,error);
}
static void error_type(WGPUPopErrorScopeStatus status, WGPUErrorType type,
    WGPUStringView message, void *userdata, void *unused)
{
    (void)message; (void)unused;
    assert(status == WGPUPopErrorScopeStatus_Success && type == *(WGPUErrorType *)userdata);
    *(WGPUErrorType *)userdata = WGPUErrorType_NoError;
}
static void pop_error(state *s, WGPUErrorType expected)
{
    WGPUPopErrorScopeCallbackInfo callback = {.mode=WGPUCallbackMode_AllowSpontaneous,
        .callback=error_type,.userdata1=&expected};
    assert(wgpuDevicePopErrorScope(s->device,callback).id && expected == WGPUErrorType_NoError);
}
static void rejected_record(state *s, WGPUComputePipeline program, WGPUBindGroup bindings,
    WGPUBuffer arguments, uint64_t offset)
{
    wgpuDevicePushErrorScope(s->device,WGPUErrorFilter_Validation);
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device,NULL);
    WGPUComputePassEncoder pass = wgpuCommandEncoderBeginComputePass(encoder,NULL);
    wgpuComputePassEncoderSetPipeline(pass,program);
    wgpuComputePassEncoderSetBindGroup(pass,0,bindings,0,NULL);
    wgpuComputePassEncoderDispatchWorkgroupsIndirect(pass,arguments,offset);
    wgpuComputePassEncoderEnd(pass);
    wgpuComputePassEncoderRelease(pass);
    finish_invalid(encoder);
    wgpuCommandEncoderRelease(encoder);
    expect_validation(s);
}
typedef struct recording {
    WGPUComputePipeline producer, counter, inspect;
    WGPUBindGroup producer_group, counter_group, inspect_group;
    WGPUBuffer arguments, result, readback;
    WGPUProcComputePassEncoderDispatchWorkgroupsIndirect indirect;
} recording;
/* One complete produce/count/inspect submission's command buffer. */
static WGPUCommandBuffer encode(state *s, const recording *r)
{
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device,NULL);
    WGPUComputePassEncoder pass = wgpuCommandEncoderBeginComputePass(encoder,NULL);
    wgpuComputePassEncoderSetPipeline(pass,r->producer);
    wgpuComputePassEncoderSetBindGroup(pass,0,r->producer_group,0,NULL);
    wgpuComputePassEncoderDispatchWorkgroups(pass,1,1,1);
    wgpuComputePassEncoderSetPipeline(pass,r->counter);
    wgpuComputePassEncoderSetBindGroup(pass,0,r->counter_group,0,NULL);
    const uint64_t offsets[] = {4,20,36,52,68,4};
    for (size_t i=0;i<sizeof(offsets)/sizeof(*offsets);++i) r->indirect(pass,r->arguments,offsets[i]);
    wgpuComputePassEncoderSetPipeline(pass,r->inspect);
    wgpuComputePassEncoderSetBindGroup(pass,0,r->inspect_group,0,NULL);
    wgpuComputePassEncoderDispatchWorkgroups(pass,1,1,1);
    wgpuComputePassEncoderEnd(pass);
    wgpuComputePassEncoderRelease(pass);
    wgpuCommandEncoderCopyBufferToBuffer(encoder,r->result,0,r->readback,0,84);
    WGPUCommandBuffer commands = wgpuCommandEncoderFinish(encoder,NULL);
    assert(commands);
    wgpuCommandEncoderRelease(encoder);
    return commands;
}
int main(void)
{
    state s = {0};
    consumer_init(&s);
    WGPULimits limits = WGPU_LIMITS_INIT;
    assert(wgpuDeviceGetLimits(s.device,&limits) == WGPUStatus_Success);
    assert(limits.maxComputeWorkgroupsPerDimension < UINT32_MAX);
    char source[1400];
    int length = snprintf(source,sizeof(source),
        "@group(0) @binding(0) var<storage,read_write> args:array<u32>;"
        "@compute @workgroup_size(1) fn main(){"
        "for(var i=0u;i<20u;i++){args[i]=0xa5a5a5a5u;}"
        "args[1]=2u;args[2]=1u;args[3]=1u;"
        "args[5]=%uu;args[6]=1u;args[7]=1u;"
        "args[9]=1u;args[10]=%uu;args[11]=1u;"
        "args[13]=1u;args[14]=1u;args[15]=%uu;"
        "args[17]=0u;args[18]=1u;args[19]=1u;}",
        limits.maxComputeWorkgroupsPerDimension+1,limits.maxComputeWorkgroupsPerDimension+1,
        limits.maxComputeWorkgroupsPerDimension+1);
    assert(length > 0 && (size_t)length < sizeof(source));
    WGPUComputePipeline producer = pipeline(&s,source);
    WGPUComputePipeline counter = pipeline(&s,
        "@group(0) @binding(0) var<storage,read_write> value:atomic<u32>;"
        "@compute @workgroup_size(1) fn main(){atomicAdd(&value,1u);}");
    WGPUComputePipeline inspect = pipeline(&s,
        "@group(0) @binding(0) var<storage,read> args:array<u32>;"
        "@group(0) @binding(1) var<storage,read_write> out:array<u32>;"
        "@compute @workgroup_size(1) fn main(){for(var i=0u;i<20u;i++){out[i+1u]=args[i];}}");
    WGPUBuffer arguments = buffer(&s,80,WGPUBufferUsage_Storage|WGPUBufferUsage_Indirect);
    WGPUBuffer result = buffer(&s,84,WGPUBufferUsage_Storage|WGPUBufferUsage_CopySrc);
    WGPUBuffer readback = buffer(&s,88,WGPUBufferUsage_MapRead|WGPUBufferUsage_CopyDst);
    assert(wgpuBufferGetUsage(arguments) == (WGPUBufferUsage_Storage|WGPUBufferUsage_Indirect));
    WGPUBindGroupEntry argument_entry = {.binding=0,.buffer=arguments,.size=80};
    WGPUBindGroupEntry counter_entry = {.binding=0,.buffer=result,.size=84};
    WGPUBindGroupEntry inspect_entries[] = {argument_entry,{.binding=1,.buffer=result,.size=84}};
    WGPUBindGroup producer_group = group(&s,producer,&argument_entry,1);
    WGPUBindGroup counter_group = group(&s,counter,&counter_entry,1);
    WGPUBindGroup inspect_group = group(&s,inspect,inspect_entries,2);
    rejected_record(&s,counter,counter_group,arguments,2);
    rejected_record(&s,counter,counter_group,arguments,72);
    rejected_record(&s,counter,counter_group,result,0); /* Missing public Indirect usage. */
    rejected_record(&s,producer,producer_group,arguments,4); /* Writable/indirect scope conflict. */
    WGPUProcComputePassEncoderDispatchWorkgroupsIndirect indirect =
        (WGPUProcComputePassEncoderDispatchWorkgroupsIndirect)wgpuGetProcAddress(
            (WGPUStringView){"wgpuComputePassEncoderDispatchWorkgroupsIndirect",WGPU_STRLEN});
    assert(indirect);
    const recording r = {producer,counter,inspect,producer_group,counter_group,inspect_group,arguments,result,
        readback,indirect};
    /* A command buffer is single-use whatever happens to its submission: after
     * each injected backend failure (typed OOM/internal at that submit, which
     * loses the device), its resubmission is one validation error and a freshly encoded buffer proves
     * recovery of the guard. */
    const struct { doe_vk_status injected; WGPUErrorFilter filter; WGPUErrorType type; } failures[2] = {
        {DOE_VK_OUT_OF_MEMORY,WGPUErrorFilter_OutOfMemory,WGPUErrorType_OutOfMemory},
        {DOE_VK_NATIVE_FAILURE,WGPUErrorFilter_Internal,WGPUErrorType_Internal}};
    for (size_t i = 0; i < 2; ++i) {
        WGPUCommandBuffer failed = encode(&s,&r);
        injected = failures[i].injected;
        wgpuDevicePushErrorScope(s.device,failures[i].filter);
        wgpuQueueSubmit(s.queue,1,&failed);
        pop_error(&s,failures[i].type);
        assert(!((native_device *)s.device)->dispatch_validator);
        injected = DOE_VK_OK;
        expect_lost_and_go_on(s.device);
        const unsigned before = s.errors; /* uncaptured: counts every error */
        wgpuQueueSubmit(s.queue,1,&failed);
        assert(s.errors == before + 1 && s.last_error == WGPUErrorType_Validation);
        s.errors = before;
        wgpuCommandBufferRelease(failed);
    }
    WGPUCommandBuffer commands = encode(&s,&r);
    wgpuComputePipelineRelease(producer);
    wgpuComputePipelineRelease(counter);
    wgpuComputePipelineRelease(inspect);
    wgpuBindGroupRelease(producer_group);
    wgpuBindGroupRelease(counter_group);
    wgpuBindGroupRelease(inspect_group);
    wgpuBufferRelease(arguments);
    wgpuBufferRelease(result);
    wgpuQueueSubmit(s.queue,1,&commands);
    wgpuCommandBufferRelease(commands);
    assert(((native_device *)s.device)->dispatch_validator);
    const uint32_t *words = map(&s,readback,88);
    uint32_t expected[] = {0xa5a5a5a5,2,1,1,0xa5a5a5a5,limits.maxComputeWorkgroupsPerDimension+1,1,1,
        0xa5a5a5a5,1,limits.maxComputeWorkgroupsPerDimension+1,1,
        0xa5a5a5a5,1,1,limits.maxComputeWorkgroupsPerDimension+1,0xa5a5a5a5,0,1,1};
    assert(words[0] == 4 && words[21] == 0);
    assert(!memcmp(words+1,expected,sizeof(expected)));
    wgpuBufferUnmap(readback);
    wgpuBufferRelease(readback);
    consumer_finish(&s);
    printf("PASS public indirect compute: same-command GPU-produced valid/overlimit XYZ/zero/valid counts, four actual atomic invocations, unchanged arguments/padding without public CopySrc, typed guard failures, one validation error for each failed buffer's resubmission, recovery with fresh buffers and early releases %s\n", adapter_class_scope());
}
