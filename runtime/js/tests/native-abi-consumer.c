/* SPDX-License-Identifier: MIT
 * C11 consumer exercising the expanded webgpu.h C ABI hosted by Doe JS. */
#include "webgpu.h"
#include <assert.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct test_state {
    WGPUAdapter adapter;
    WGPUDevice device;
    WGPUComputePipeline async_pipeline;
    unsigned adapter_calls;
    unsigned device_calls;
    unsigned map_calls;
    unsigned work_done_calls;
    unsigned scope_calls;
    unsigned async_pipeline_calls;
    unsigned lost_calls;
    unsigned error_calls;
    WGPUMapAsyncStatus last_map_status;
    WGPUErrorType last_scope_error;
    WGPUDeviceLostReason last_lost_reason;
} test_state;

static void on_adapter(WGPURequestAdapterStatus status, WGPUAdapter adapter, WGPUStringView msg, void *u1, void *u2)
{
    (void)msg;
    (void)u2;
    test_state *s = (test_state *)u1;
    assert(status == WGPURequestAdapterStatus_Success && adapter);
    s->adapter = adapter;
    s->adapter_calls++;
}

static void on_device(WGPURequestDeviceStatus status, WGPUDevice device, WGPUStringView msg, void *u1, void *u2)
{
    (void)msg;
    (void)u2;
    test_state *s = (test_state *)u1;
    assert(status == WGPURequestDeviceStatus_Success && device);
    s->device = device;
    s->device_calls++;
}

static void on_device_refused(WGPURequestDeviceStatus status, WGPUDevice device, WGPUStringView msg,
                              void *calls, void *unused)
{
    (void)unused;
    assert(status == WGPURequestDeviceStatus_Error && !device && msg.length);
    ++*(unsigned *)calls;
}

static void on_uncaptured(WGPUDevice const *device, WGPUErrorType type, WGPUStringView msg, void *user, void *unused)
{
    (void)unused;
    test_state *s = user;
    assert(device && *device == s->device && type == WGPUErrorType_Validation && msg.length);
    ++s->error_calls;
}

static void on_lost(WGPUDevice const *device, WGPUDeviceLostReason reason, WGPUStringView msg, void *u1, void *u2)
{
    (void)msg;
    (void)u2;
    test_state *s = (test_state *)u1;
    assert(device && *device == s->device);
    s->lost_calls++;
    s->last_lost_reason = reason;
}

static void on_map(WGPUMapAsyncStatus status, WGPUStringView msg, void *u1, void *u2)
{
    (void)msg;
    (void)u2;
    test_state *s = (test_state *)u1;
    s->map_calls++;
    s->last_map_status = status;
}

static void on_work_done(WGPUQueueWorkDoneStatus status, WGPUStringView msg, void *u1, void *u2)
{
    (void)msg;
    (void)u2;
    test_state *s = (test_state *)u1;
    assert(status == WGPUQueueWorkDoneStatus_Success);
    s->work_done_calls++;
}

static void on_pop_scope(WGPUPopErrorScopeStatus status, WGPUErrorType type, WGPUStringView msg, void *u1, void *u2)
{
    (void)msg;
    (void)u2;
    test_state *s = (test_state *)u1;
    assert(status == WGPUPopErrorScopeStatus_Success);
    s->scope_calls++;
    s->last_scope_error = type;
}

static void on_pipeline_async(WGPUCreatePipelineAsyncStatus status, WGPUComputePipeline pipeline,
                              WGPUStringView msg, void *u1, void *u2)
{
    (void)msg;
    (void)u2;
    test_state *s = (test_state *)u1;
    assert(status == WGPUCreatePipelineAsyncStatus_Success && pipeline);
    s->async_pipeline = pipeline;
    s->async_pipeline_calls++;
}

static void on_compilation_info(WGPUCompilationInfoRequestStatus status, const WGPUCompilationInfo *info,
                                void *expected_prefix, void *calls)
{
    assert(status == WGPUCompilationInfoRequestStatus_Success && info);
    ++*(unsigned *)calls;
    if (!expected_prefix) {
        assert(info->messageCount == 0);
        return;
    }
    assert(info->messageCount == 1);
    const WGPUCompilationMessage *m = info->messages;
    const char *prefix = expected_prefix;
    const char *line = strrchr(prefix, '\n') + 1;
    assert(m->type == WGPUCompilationMessageType_Error && m->message.length > 0);
    assert(m->lineNum == 2 && m->offset == strlen(prefix) && m->linePos == strlen(line) + 1 && m->length == 1);
}

static void wait_one(WGPUInstance instance, WGPUFuture f)
{
    assert(f.id != 0);
    WGPUFutureWaitInfo info = {.future = f};
    assert(wgpuInstanceWaitAny(instance, 1, &info, UINT64_C(5000000000)) == WGPUWaitStatus_Success);
    assert(info.completed);
}

int main(void)
{
    test_state s = {0};

    /* Verify dynamic procedure table lookup. */
    WGPUProcCreateInstance create_instance = (WGPUProcCreateInstance)wgpuGetProcAddress(
        (WGPUStringView){"wgpuCreateInstance", WGPU_STRLEN});
    assert(create_instance == wgpuCreateInstance);
    assert(wgpuGetProcAddress((WGPUStringView){"wgpuDeviceCreateComputePipeline", WGPU_STRLEN}) ==
           (WGPUProc)wgpuDeviceCreateComputePipeline);
    assert(wgpuGetProcAddress((WGPUStringView){"wgpuDevicePushErrorScope", WGPU_STRLEN}) ==
           (WGPUProc)wgpuDevicePushErrorScope);
    assert(wgpuGetProcAddress((WGPUStringView){"wgpuQueueOnSubmittedWorkDone", WGPU_STRLEN}) ==
           (WGPUProc)wgpuQueueOnSubmittedWorkDone);
    assert(!wgpuGetProcAddress((WGPUStringView){"doe_vk_context_create", WGPU_STRLEN}));

    WGPUInstance instance = create_instance(NULL);
    assert(instance);
    wgpuInstanceAddRef(instance);
    wgpuInstanceRelease(instance);

    WGPURequestAdapterOptions adapter_opts = WGPU_REQUEST_ADAPTER_OPTIONS_INIT;
    adapter_opts.forceFallbackAdapter = WGPU_TRUE;
    WGPURequestAdapterCallbackInfo adapter_cb = {
        .mode = WGPUCallbackMode_AllowProcessEvents,
        .callback = on_adapter,
        .userdata1 = &s,
    };
    WGPUFuture adapter_future = wgpuInstanceRequestAdapter(instance, &adapter_opts, adapter_cb);
    assert(adapter_future.id && s.adapter_calls == 0);
    wgpuInstanceProcessEvents(instance);
    assert(s.adapter_calls == 1 && s.adapter);

    WGPUAdapterInfo info = WGPU_ADAPTER_INFO_INIT;
    assert(wgpuAdapterGetInfo(s.adapter, &info) == WGPUStatus_Success);
    assert(info.description.length > 0);
    wgpuAdapterInfoFreeMembers(info);

    WGPULimits adapter_limits = WGPU_LIMITS_INIT;
    assert(wgpuAdapterGetLimits(s.adapter, &adapter_limits) == WGPUStatus_Success);
    assert(adapter_limits.maxBindGroups >= 4);

    WGPUDeviceDescriptor dev_desc = WGPU_DEVICE_DESCRIPTOR_INIT;
    dev_desc.uncapturedErrorCallbackInfo = (WGPUUncapturedErrorCallbackInfo){.callback = on_uncaptured, .userdata1 = &s};
    dev_desc.deviceLostCallbackInfo = (WGPUDeviceLostCallbackInfo){
        .mode = WGPUCallbackMode_AllowSpontaneous,
        .callback = on_lost,
        .userdata1 = &s,
    };
    WGPURequestDeviceCallbackInfo device_cb = {
        .mode = WGPUCallbackMode_WaitAnyOnly,
        .callback = on_device,
        .userdata1 = &s,
    };
    unsigned refusals = 0;
    WGPURequestDeviceCallbackInfo refused_cb = {
        .mode = WGPUCallbackMode_WaitAnyOnly, .callback = on_device_refused, .userdata1 = &refusals,
    };
    WGPULimits required = WGPU_LIMITS_INIT;
    required.maxBindGroups = adapter_limits.maxBindGroups + 1;
    dev_desc.requiredLimits = &required;
    wait_one(instance, wgpuAdapterRequestDevice(s.adapter, &dev_desc, refused_cb));
    required.maxBindGroups = 1;
    /* The first standard feature this adapter lacks: every real one lacks some. */
    WGPUFeatureName feature = WGPUFeatureName_CoreFeaturesAndLimits;
    size_t present = 0;
    for (uint32_t name = 1; name <= WGPUFeatureName_AtomicVec2uMinMax; ++name) present += wgpuAdapterHasFeature(s.adapter, (WGPUFeatureName)name);
    while (wgpuAdapterHasFeature(s.adapter, feature)) feature = (WGPUFeatureName)(feature + 1);
    assert(feature <= WGPUFeatureName_AtomicVec2uMinMax);
    WGPUSupportedFeatures supported;
    wgpuAdapterGetFeatures(s.adapter, &supported);
    assert(supported.featureCount == present);
    for (size_t i = 0; i < supported.featureCount; ++i) assert(wgpuAdapterHasFeature(s.adapter, supported.features[i]));
    wgpuSupportedFeaturesFreeMembers(supported);
    dev_desc.requiredFeatures = &feature;
    dev_desc.requiredFeatureCount = 1;
    refused_cb.mode = WGPUCallbackMode_AllowSpontaneous;
    wgpuAdapterRequestDevice(s.adapter, &dev_desc, refused_cb);
    assert(refusals == 2);
    dev_desc.requiredFeatures = NULL;
    dev_desc.requiredFeatureCount = 0;
    dev_desc.label = (WGPUStringView){"fixture device", WGPU_STRLEN};
    dev_desc.defaultQueue.label = (WGPUStringView){"queue", 5};
    WGPUFuture dev_future = wgpuAdapterRequestDevice(s.adapter, &dev_desc, device_cb);
    assert(s.device_calls == 0);
    wait_one(instance, dev_future);
    assert(s.device_calls == 1 && s.device);
    /* A device has only what was asked for, and always the core feature. */
    assert(wgpuDeviceHasFeature(s.device, WGPUFeatureName_CoreFeaturesAndLimits) && !wgpuDeviceHasFeature(s.device, feature));

    test_state other = {0};
    adapter_cb.userdata1 = &other;
    wait_one(instance, wgpuInstanceRequestAdapter(instance, &adapter_opts, adapter_cb));
    dev_desc.uncapturedErrorCallbackInfo.userdata1 = &other;
    dev_desc.deviceLostCallbackInfo.userdata1 = &other;
    device_cb.userdata1 = &other;
    wait_one(instance, wgpuAdapterRequestDevice(other.adapter, &dev_desc, device_cb));
    assert(other.device && s.device != other.device);

    WGPULimits device_limits = WGPU_LIMITS_INIT;
    assert(wgpuDeviceGetLimits(s.device, &device_limits) == WGPUStatus_Success);
    assert(device_limits.maxComputeWorkgroupsPerDimension >= 65535);

    WGPUQueue queue = wgpuDeviceGetQueue(s.device);
    assert(queue);

    /* Shader + explicit bind group layout + compute pipeline. */
    const char *wgsl =
        "@group(0) @binding(0) var<storage, read> src: array<u32>;\n"
        "@group(0) @binding(1) var<storage, read_write> dst: array<u32>;\n"
        "override multiplier: u32 = 1u; @id(7) override bias: u32 = 0u;\n"
        "@compute @workgroup_size(1) fn transform(@builtin(global_invocation_id) gid: vec3<u32>) {\n"
        "  dst[gid.x] = src[gid.x] * multiplier + bias;\n"
        "}\n";
    WGPUShaderSourceWGSL wgsl_src = WGPU_SHADER_SOURCE_WGSL_INIT;
    wgsl_src.code = (WGPUStringView){wgsl, WGPU_STRLEN};
    WGPUShaderModuleDescriptor shader_desc = {.nextInChain = &wgsl_src.chain};
    WGPUShaderModule shader = wgpuDeviceCreateShaderModule(s.device, &shader_desc);
    assert(shader);

    /* A multibyte comment distinguishes the C byte columns from JS UTF-16. */
    unsigned info_calls = 0;
    WGPUCompilationInfoCallbackInfo info_cb = {
        .mode = WGPUCallbackMode_WaitAnyOnly, .callback = on_compilation_info, .userdata2 = &info_calls,
    };
    wait_one(instance, wgpuShaderModuleGetCompilationInfo(shader, info_cb));
    char prefix[] = "// start\n/* café ☃ */ ";
    char invalid[sizeof(prefix) + 1];
    snprintf(invalid, sizeof(invalid), "%s?", prefix);
    wgsl_src.code = (WGPUStringView){invalid, WGPU_STRLEN};
    WGPUShaderModule invalid_shader = wgpuDeviceCreateShaderModule(s.device, &shader_desc);
    info_cb.userdata1 = prefix;
    WGPUFuture info_future = wgpuShaderModuleGetCompilationInfo(invalid_shader, info_cb);
    wgpuShaderModuleRelease(invalid_shader);
    wait_one(instance, info_future);
    assert(info_calls == 2 && s.error_calls == 1 && other.error_calls == 0);
    WGPUShaderModule other_invalid = wgpuDeviceCreateShaderModule(other.device, &shader_desc);
    wgpuShaderModuleRelease(other_invalid);
    wgpuInstanceProcessEvents(instance);
    assert(s.error_calls == 1 && other.error_calls == 1);
    wgpuDeviceDestroy(other.device);
    wgpuDeviceDestroy(other.device);
    assert(other.lost_calls == 1 && s.lost_calls == 0);
    wgpuDeviceRelease(other.device);
    wgpuAdapterRelease(other.adapter);

    WGPUBindGroupLayoutEntry bgl_entries[2] = {
        {.binding = 0, .visibility = WGPUShaderStage_Compute, .buffer = {.type = WGPUBufferBindingType_ReadOnlyStorage}},
        {.binding = 1, .visibility = WGPUShaderStage_Compute, .buffer = {.type = WGPUBufferBindingType_Storage}},
    };
    WGPUBindGroupLayoutDescriptor bgl_desc = {.entryCount = 2, .entries = bgl_entries};
    WGPUBindGroupLayout bgl = wgpuDeviceCreateBindGroupLayout(s.device, &bgl_desc);
    assert(bgl);

    WGPUPipelineLayoutDescriptor pl_desc = {.bindGroupLayoutCount = 1, .bindGroupLayouts = &bgl};
    WGPUPipelineLayout pl = wgpuDeviceCreatePipelineLayout(s.device, &pl_desc);
    assert(pl);

    WGPUComputePipelineDescriptor cp_desc = WGPU_COMPUTE_PIPELINE_DESCRIPTOR_INIT;
    cp_desc.layout = pl;
    WGPUConstantEntry constants[] = {
        {.key = {"multiplier", WGPU_STRLEN}, .value = 3},
        {.key = {"7", 1}, .value = 7},
    };
    cp_desc.compute.module = shader;
    cp_desc.compute.constantCount = 2;
    cp_desc.compute.constants = constants;
    cp_desc.compute.entryPoint = (WGPUStringView){"transform", 9};
    WGPUComputePipeline pipeline = wgpuDeviceCreateComputePipeline(s.device, &cp_desc);
    assert(pipeline);

    WGPUCreateComputePipelineAsyncCallbackInfo async_cp_cb = {
        .mode = WGPUCallbackMode_WaitAnyOnly,
        .callback = on_pipeline_async,
        .userdata1 = &s,
    };
    wait_one(instance, wgpuDeviceCreateComputePipelineAsync(s.device, &cp_desc, async_cp_cb));
    assert(s.async_pipeline_calls == 1 && s.async_pipeline);
    WGPUBindGroupLayout reflected = wgpuComputePipelineGetBindGroupLayout(s.async_pipeline, 0);
    assert(reflected);
    wgpuBindGroupLayoutRelease(reflected);
    wgpuComputePipelineRelease(s.async_pipeline);

    /* Buffers, metadata getters, writeBuffer, compute pass, debug groups, clearBuffer, copy. */
    const uint32_t input[4] = {10, 20, 30, 40};
    WGPUBufferDescriptor src_desc = {.size = 16, .usage = WGPUBufferUsage_Storage | WGPUBufferUsage_CopyDst};
    WGPUBufferDescriptor out_desc = {
        .size = 32,
        .usage = WGPUBufferUsage_Storage | WGPUBufferUsage_CopySrc | WGPUBufferUsage_CopyDst,
    };
    WGPUBufferDescriptor read_desc = {.size = 32, .usage = WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst};
    WGPUBuffer src_buf = wgpuDeviceCreateBuffer(s.device, &src_desc);
    WGPUBuffer out_buf = wgpuDeviceCreateBuffer(s.device, &out_desc);
    WGPUBuffer read_buf = wgpuDeviceCreateBuffer(s.device, &read_desc);
    assert(src_buf && out_buf && read_buf);
    assert(wgpuBufferGetSize(src_buf) == 16);
    assert(wgpuBufferGetUsage(src_buf) == (WGPUBufferUsage_Storage | WGPUBufferUsage_CopyDst));
    assert(wgpuBufferGetMapState(read_buf) == WGPUBufferMapState_Unmapped);

    wgpuQueueWriteBuffer(queue, src_buf, 0, input, sizeof(input));

    WGPUBindGroupEntry bg_entries[2] = {
        {.binding = 0, .buffer = src_buf, .size = WGPU_WHOLE_SIZE},
        {.binding = 1, .buffer = out_buf, .size = WGPU_WHOLE_SIZE},
    };
    WGPUBindGroupDescriptor bg_desc = {.layout = bgl, .entryCount = 2, .entries = bg_entries};
    WGPUBindGroup bg = wgpuDeviceCreateBindGroup(s.device, &bg_desc);
    assert(bg);

    WGPUCommandEncoderDescriptor encoder_desc = WGPU_COMMAND_ENCODER_DESCRIPTOR_INIT;
    encoder_desc.label = (WGPUStringView){"encode initial", WGPU_STRLEN};
    WGPUCommandEncoder enc = wgpuDeviceCreateCommandEncoder(s.device, &encoder_desc);
    wgpuDeviceSetLabel(s.device, (WGPUStringView){"device renamed", WGPU_STRLEN});
    wgpuQueueSetLabel(queue, (WGPUStringView){"queue renamed", WGPU_STRLEN});
    wgpuBufferSetLabel(src_buf, (WGPUStringView){"source renamed", WGPU_STRLEN});
    wgpuCommandEncoderSetLabel(enc, (WGPUStringView){"encode renamed", WGPU_STRLEN});
    assert(enc);
    wgpuCommandEncoderPushDebugGroup(enc, (WGPUStringView){"compute-stage", WGPU_STRLEN});
    wgpuCommandEncoderInsertDebugMarker(enc, (WGPUStringView){"before-pass", WGPU_STRLEN});

    WGPUComputePassEncoder pass = wgpuCommandEncoderBeginComputePass(enc, NULL);
    assert(pass);
    wgpuComputePassEncoderPushDebugGroup(pass, (WGPUStringView){"inner", WGPU_STRLEN});
    wgpuComputePassEncoderSetPipeline(pass, pipeline);
    wgpuComputePassEncoderSetBindGroup(pass, 0, bg, 0, NULL);
    wgpuComputePassEncoderDispatchWorkgroups(pass, 4, 1, 1);
    wgpuComputePassEncoderInsertDebugMarker(pass, (WGPUStringView){"dispatched", WGPU_STRLEN});
    wgpuComputePassEncoderPopDebugGroup(pass);
    wgpuComputePassEncoderEnd(pass);
    wgpuComputePassEncoderRelease(pass);

    wgpuCommandEncoderClearBuffer(enc, out_buf, 16, 16);
    wgpuCommandEncoderCopyBufferToBuffer(enc, out_buf, 0, read_buf, 0, 32);
    wgpuCommandEncoderPopDebugGroup(enc);

    WGPUCommandBufferDescriptor command_desc = WGPU_COMMAND_BUFFER_DESCRIPTOR_INIT;
    command_desc.label = (WGPUStringView){"commands initial", WGPU_STRLEN};
    WGPUCommandBuffer cmd = wgpuCommandEncoderFinish(enc, &command_desc);
    wgpuCommandBufferSetLabel(cmd, (WGPUStringView){"commands renamed", WGPU_STRLEN});
    assert(cmd);
    wgpuCommandEncoderRelease(enc);

    wgpuQueueSubmit(queue, 1, &cmd);

    /* Work done via AllowProcessEvents + WaitAny. */
    WGPUQueueWorkDoneCallbackInfo done_cb = {
        .mode = WGPUCallbackMode_AllowProcessEvents,
        .callback = on_work_done,
        .userdata1 = &s,
    };
    wait_one(instance, wgpuQueueOnSubmittedWorkDone(queue, done_cb));
    assert(s.work_done_calls == 1);

    /* Map and verify compute + clear results. */
    WGPUBufferMapCallbackInfo map_cb = {
        .mode = WGPUCallbackMode_WaitAnyOnly,
        .callback = on_map,
        .userdata1 = &s,
    };
    WGPUFuture map_future = wgpuBufferMapAsync(read_buf, WGPUMapMode_Read, 0, WGPU_WHOLE_MAP_SIZE, map_cb);
    assert(wgpuBufferGetMapState(read_buf) == WGPUBufferMapState_Pending);
    wait_one(instance, map_future);
    assert(s.map_calls == 1 && s.last_map_status == WGPUMapAsyncStatus_Success);
    assert(wgpuBufferGetMapState(read_buf) == WGPUBufferMapState_Mapped);

    const uint32_t *got = (const uint32_t *)wgpuBufferGetConstMappedRange(read_buf, 0, WGPU_WHOLE_MAP_SIZE);
    assert(got);
    for (uint32_t i = 0; i < 4; ++i)
        assert(got[i] == input[i] * 3u + 7u);
    for (uint32_t i = 4; i < 8; ++i)
        assert(got[i] == 0);
    wgpuBufferUnmap(read_buf);
    assert(wgpuBufferGetMapState(read_buf) == WGPUBufferMapState_Unmapped);

    /* A rejected second request must preserve the first mapping and its read-only mode. */
    WGPUFuture valid_map = wgpuBufferMapAsync(read_buf, WGPUMapMode_Read, 0, 32, map_cb);
    WGPUFuture duplicate_map = wgpuBufferMapAsync(read_buf, WGPUMapMode_Write, 0, 32, map_cb);
    wait_one(instance, duplicate_map);
    assert(s.last_map_status == WGPUMapAsyncStatus_Error);
    wait_one(instance, valid_map);
    assert(s.last_map_status == WGPUMapAsyncStatus_Success);
    assert(!wgpuBufferGetMappedRange(read_buf, 0, 32));
    wgpuBufferUnmap(read_buf);

    /* Completion of an old mapping cannot settle the new mapping. */
    WGPUFuture cancelled = wgpuBufferMapAsync(read_buf, WGPUMapMode_Read, 0, 32, map_cb);
    wgpuBufferUnmap(read_buf);
    WGPUFuture replacement = wgpuBufferMapAsync(read_buf, WGPUMapMode_Read, 0, 32, map_cb);
    wait_one(instance, cancelled);
    assert(s.last_map_status == WGPUMapAsyncStatus_Aborted);
    assert(wgpuBufferGetMapState(read_buf) == WGPUBufferMapState_Pending);
    wait_one(instance, replacement);
    assert(s.last_map_status == WGPUMapAsyncStatus_Success);
    wgpuBufferUnmap(read_buf);

    /* Cross an RPC frame boundary, including bytes outside both written ranges. */
    size_t mapped_size = 256 * 1024 + 32;
    WGPUBufferDescriptor mapped_desc = {
        .usage = WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst, .size = mapped_size, .mappedAtCreation = WGPU_TRUE,
    };
    WGPUBuffer large = wgpuDeviceCreateBuffer(s.device, &mapped_desc);
    uint32_t *first_range = wgpuBufferGetMappedRange(large, 0, 16);
    assert(first_range && (uintptr_t)first_range % 16 == 0);
    first_range[3] = 0x12345678;
    assert(!wgpuBufferGetConstMappedRange(large, 8, 8));
    uint32_t last_word = 0x92834013;
    assert(wgpuBufferWriteMappedRange(large, mapped_size - 8, &last_word, 4) == WGPUStatus_Success);
    assert(wgpuBufferWriteMappedRange(large, 0, &last_word, 4) == WGPUStatus_Error);
    wgpuBufferUnmap(large);
    wait_one(instance, wgpuBufferMapAsync(large, WGPUMapMode_Read, 0, WGPU_WHOLE_MAP_SIZE, map_cb));
    const uint32_t *all = wgpuBufferGetConstMappedRange(large, 0, WGPU_WHOLE_MAP_SIZE);
    const uint32_t *overlap = wgpuBufferGetConstMappedRange(large, 8, 8);
    assert(all && overlap && overlap[1] == 0x12345678);
    uint32_t end_words[2];
    assert(wgpuBufferReadMappedRange(large, mapped_size - 8, end_words, sizeof(end_words)) == WGPUStatus_Success);
    assert(end_words[0] == last_word && end_words[1] == 0);
    assert(wgpuBufferWriteMappedRange(large, 16, &last_word, 4) == WGPUStatus_Error);
    assert(wgpuBufferReadMappedRange(large, 0, end_words, WGPU_WHOLE_MAP_SIZE) == WGPUStatus_Error);
    for (size_t i = 0; i < mapped_size / 4; ++i)
        assert(all[i] == (i == 3 ? 0x12345678 : i == mapped_size / 4 - 2 ? last_word : 0));
    wgpuBufferUnmap(large);
    wgpuBufferRelease(large);

    /* Error scope captures resubmitting an already-consumed command buffer. */
    wgpuDevicePushErrorScope(s.device, WGPUErrorFilter_Validation);
    wgpuQueueSubmit(queue, 1, &cmd);
    WGPUPopErrorScopeCallbackInfo pop_cb = {
        .mode = WGPUCallbackMode_WaitAnyOnly,
        .callback = on_pop_scope,
        .userdata1 = &s,
    };
    wait_one(instance, wgpuDevicePopErrorScope(s.device, pop_cb));
    assert(s.scope_calls == 1 && s.last_scope_error == WGPUErrorType_Validation);

    assert(wgpuGetProcAddress((WGPUStringView){"wgpuDeviceCreateSampler", WGPU_STRLEN}) ==
           (WGPUProc)wgpuDeviceCreateSampler);
    WGPUSampler sampler = wgpuDeviceCreateSampler(s.device, NULL);
    assert(sampler);
    wgpuSamplerAddRef(sampler);
    wgpuSamplerRelease(sampler);
    wgpuSamplerSetLabel(sampler, (WGPUStringView){"default sampler", WGPU_STRLEN});
    wgpuSamplerRelease(sampler);

    WGPUSamplerDescriptor sampler_desc = WGPU_SAMPLER_DESCRIPTOR_INIT;
    sampler_desc.addressModeU = WGPUAddressMode_Repeat;
    sampler_desc.addressModeV = WGPUAddressMode_MirrorRepeat;
    sampler_desc.magFilter = WGPUFilterMode_Linear;
    sampler_desc.compare = WGPUCompareFunction_LessEqual;
    sampler_desc.lodMinClamp = 1.5f;
    sampler_desc.lodMaxClamp = 4.25f;
    sampler_desc.label = (WGPUStringView){"native sampler", WGPU_STRLEN};
    wgpuDevicePushErrorScope(s.device, WGPUErrorFilter_Validation);
    sampler = wgpuDeviceCreateSampler(s.device, &sampler_desc);
    assert(sampler);
    wgpuSamplerRelease(sampler);
    wait_one(instance, wgpuDevicePopErrorScope(s.device, pop_cb));
    assert(s.scope_calls == 2 && s.last_scope_error == WGPUErrorType_NoError);
    sampler_desc.lodMaxClamp = 1.0f;
    wgpuDevicePushErrorScope(s.device, WGPUErrorFilter_Validation);
    sampler = wgpuDeviceCreateSampler(s.device, &sampler_desc);
    assert(sampler);
    wgpuSamplerRelease(sampler);
    wait_one(instance, wgpuDevicePopErrorScope(s.device, pop_cb));
    assert(s.scope_calls == 3 && s.last_scope_error == WGPUErrorType_Validation);

    /* Only buffers cross the bridge: another kind of binding is refused, and an unset buffer type means uniform. */
    WGPUBindGroupLayoutEntry sampler_entry = {.binding = 0, .visibility = WGPUShaderStage_Compute, .sampler.type = WGPUSamplerBindingType_Filtering};
    assert(!wgpuDeviceCreateBindGroupLayout(s.device, &(WGPUBindGroupLayoutDescriptor){.entryCount = 1, .entries = &sampler_entry}));
    WGPUBindGroupLayoutEntry unset_entry = {.binding = 0, .visibility = WGPUShaderStage_Compute, .buffer.type = WGPUBufferBindingType_Undefined};
    WGPUBuffer uniform = wgpuDeviceCreateBuffer(s.device, &(WGPUBufferDescriptor){.size = 16, .usage = WGPUBufferUsage_Uniform});
    wgpuDevicePushErrorScope(s.device, WGPUErrorFilter_Validation);
    WGPUBindGroupLayout unset = wgpuDeviceCreateBindGroupLayout(s.device, &(WGPUBindGroupLayoutDescriptor){.entryCount = 1, .entries = &unset_entry});
    WGPUBindGroup uniform_group = wgpuDeviceCreateBindGroup(s.device, &(WGPUBindGroupDescriptor){
        .layout = unset, .entryCount = 1, .entries = &(WGPUBindGroupEntry){.binding = 0, .buffer = uniform, .size = WGPU_WHOLE_SIZE}});
    assert(unset && uniform_group);
    wait_one(instance, wgpuDevicePopErrorScope(s.device, pop_cb));
    assert(s.scope_calls == 4 && s.last_scope_error == WGPUErrorType_NoError);
    wgpuBindGroupRelease(uniform_group);
    wgpuBindGroupLayoutRelease(unset);
    wgpuBufferRelease(uniform);

    wgpuCommandBufferRelease(cmd);
    wgpuBindGroupRelease(bg);
    wgpuBufferDestroy(src_buf);
    wgpuBufferRelease(src_buf);
    wgpuBufferRelease(out_buf);
    wgpuBufferRelease(read_buf);
    wgpuComputePipelineRelease(pipeline);
    wgpuPipelineLayoutRelease(pl);
    wgpuBindGroupLayoutRelease(bgl);
    wgpuShaderModuleRelease(shader);

    wgpuDeviceDestroy(s.device);
    assert(s.lost_calls == 1 && s.last_lost_reason == WGPUDeviceLostReason_Destroyed);
    wgpuQueueRelease(queue);
    wgpuDeviceRelease(s.device);
    wgpuAdapterRelease(s.adapter);
    wgpuInstanceRelease(instance);

    printf("PASS native-abi-consumer: compute, clear, debug groups, error scopes, workDone, limits and lifecycle\n");
    return 0;
}
