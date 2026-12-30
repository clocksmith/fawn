/* SPDX-License-Identifier: MIT */
#include "doe_napi_internal.h"
#include "doe_napi_timeout.h"

#define BATCH_STACK_DISPATCHES 64u

static int submit_breakdown_enabled(void);

static uint32_t read_bind_group_value(napi_env env, napi_value value, void** bind_groups, uint32_t max_count) {
    if (!value || max_count == 0) return 0;
    napi_valuetype value_type;
    if (napi_typeof(env, value, &value_type) != napi_ok ||
        value_type == napi_null || value_type == napi_undefined) {
        return 0;
    }
    bool is_array = false;
    napi_is_array(env, value, &is_array);
    if (!is_array) {
        void* bg = unwrap_typed_ptr(env, value, DOE_HANDLE_BIND_GROUP);
        if (!bg) return 0;
        bind_groups[0] = bg;
        return 1;
    }
    uint32_t bg_count = 0;
    napi_get_array_length(env, value, &bg_count);
    if (bg_count > max_count) bg_count = max_count;
    for (uint32_t j = 0; j < bg_count; j++) {
        napi_value bg_val;
        napi_get_element(env, value, j, &bg_val);
        bind_groups[j] = unwrap_typed_ptr(env, bg_val, DOE_HANDLE_BIND_GROUP);
    }
    return bg_count;
}

static uint32_t read_command_bind_groups(napi_env env, napi_value cmd, void** bind_groups, uint32_t max_count) {
    napi_value compact_bind_groups = get_prop(env, cmd, "b");
    napi_valuetype compact_type;
    if (napi_typeof(env, compact_bind_groups, &compact_type) == napi_ok &&
        compact_type != napi_undefined && compact_type != napi_null) {
        return read_bind_group_value(env, compact_bind_groups, bind_groups, max_count);
    }
    return read_bind_group_value(env, get_prop(env, cmd, "bg"), bind_groups, max_count);
}

static inline void* get_command_ptr_prop(napi_env env, napi_value cmd, const char* key, uint32_t kind) {
    return unwrap_typed_ptr(env, get_prop(env, cmd, key), kind);
}

static inline uint32_t get_command_type(napi_env env, napi_value cmd) {
    return get_uint32_prop(env, cmd, "t");
}

/* ================================================================
 * Queue
 * ================================================================ */

static void set_bool_property(napi_env env, napi_value obj, const char* name, bool value) {
    napi_value js_value;
    napi_get_boolean(env, value, &js_value);
    napi_set_named_property(env, obj, name, js_value);
}

static void set_string_property(napi_env env, napi_value obj, const char* name, const char* value) {
    napi_value js_value;
    napi_create_string_utf8(env, value, NAPI_AUTO_LENGTH, &js_value);
    napi_set_named_property(env, obj, name, js_value);
}

static void set_u64_property(napi_env env, napi_value obj, const char* name, uint64_t value) {
    napi_value js_value;
    napi_create_double(env, (double)value, &js_value);
    napi_set_named_property(env, obj, name, js_value);
}

static void maybe_set_submit_breakdown_u64(napi_env env, napi_value result, const char* name, uint64_t value) {
    if (value != 0) set_u64_property(env, result, name, value);
}

static napi_value make_submit_completion_hint(
    napi_env env,
    uint64_t flush_ns,
    uint64_t wait_completed_ns,
    uint64_t deferred_copy_ns,
    uint64_t deferred_resolve_ns
) {
    if (flush_ns == 0 && wait_completed_ns == 0 && deferred_copy_ns == 0 && deferred_resolve_ns == 0) {
        return NULL;
    }
    napi_value result;
    napi_create_object(env, &result);
    maybe_set_submit_breakdown_u64(env, result, "flushNs", flush_ns);
    maybe_set_submit_breakdown_u64(env, result, "waitCompletedNs", wait_completed_ns);
    maybe_set_submit_breakdown_u64(env, result, "deferredCopyNs", deferred_copy_ns);
    maybe_set_submit_breakdown_u64(env, result, "deferredResolveNs", deferred_resolve_ns);
    return result;
}

static const char* const kSubmitBreakdownFieldNames[DOE_DISPATCH_FLUSH_BREAKDOWN_FIELD_COUNT] = {
    "commandReplayNs",
    "queueSubmitNs",
    "flushNs",
    "waitCompletedNs",
    "deferredCopyNs",
    "deferredResolveNs",
    "commandBufferEndNs",
    "syncPrepareNs",
    "driverSubmitNs",
    "commandReplayPrepareNs",
    "commandReplayRecordNs",
    "commandReplayCopyNs",
};

static napi_value make_submit_breakdown_object(
    napi_env env, const uint64_t fields[DOE_DISPATCH_FLUSH_BREAKDOWN_FIELD_COUNT]
) {
    napi_value result;
    napi_create_object(env, &result);
    for (size_t i = 0; i < DOE_DISPATCH_FLUSH_BREAKDOWN_FIELD_COUNT; i++) {
        set_u64_property(env, result, kSubmitBreakdownFieldNames[i], fields[i]);
    }
    return result;
}

static napi_value make_submit_breakdown_from_native(
    napi_env env,
    uint64_t extra_replay_ns,
    const uint64_t raw[DOE_DISPATCH_FLUSH_BREAKDOWN_FIELD_COUNT],
    bool include_deferred_wait_fields
) {
    uint64_t fields[DOE_DISPATCH_FLUSH_BREAKDOWN_FIELD_COUNT] = {0};
    fields[DOE_DISPATCH_FLUSH_BREAKDOWN_COMMAND_REPLAY] =
        extra_replay_ns + raw[DOE_DISPATCH_FLUSH_BREAKDOWN_COMMAND_REPLAY];
    fields[DOE_DISPATCH_FLUSH_BREAKDOWN_QUEUE_SUBMIT] = raw[DOE_DISPATCH_FLUSH_BREAKDOWN_QUEUE_SUBMIT];
    if (include_deferred_wait_fields) {
        fields[DOE_DISPATCH_FLUSH_BREAKDOWN_WAIT_COMPLETED] = raw[DOE_DISPATCH_FLUSH_BREAKDOWN_WAIT_COMPLETED];
        fields[DOE_DISPATCH_FLUSH_BREAKDOWN_DEFERRED_COPY] = raw[DOE_DISPATCH_FLUSH_BREAKDOWN_DEFERRED_COPY];
        fields[DOE_DISPATCH_FLUSH_BREAKDOWN_DEFERRED_RESOLVE] = raw[DOE_DISPATCH_FLUSH_BREAKDOWN_DEFERRED_RESOLVE];
    }
    for (size_t i = DOE_DISPATCH_FLUSH_BREAKDOWN_COMMAND_BUFFER_END; i < DOE_DISPATCH_FLUSH_BREAKDOWN_FIELD_COUNT; i++) {
        fields[i] = raw[i];
    }
    return make_submit_breakdown_object(env, fields);
}

static napi_value make_submit_breakdown(
    napi_env env, uint64_t command_replay_ns, uint64_t queue_submit_ns, uint64_t flush_ns
) {
    if (!submit_breakdown_enabled()) return make_submit_completion_hint(env, flush_ns, 0, 0, 0);
    uint64_t fields[DOE_DISPATCH_FLUSH_BREAKDOWN_FIELD_COUNT] = {0};
    fields[DOE_DISPATCH_FLUSH_BREAKDOWN_COMMAND_REPLAY] = command_replay_ns;
    fields[DOE_DISPATCH_FLUSH_BREAKDOWN_QUEUE_SUBMIT] = queue_submit_ns;
    fields[DOE_DISPATCH_FLUSH_BREAKDOWN_FLUSH] = flush_ns;
    return make_submit_breakdown_object(env, fields);
}

static uint64_t flush_queue_after_submit(
    WGPUQueue queue,
    uint64_t* wait_completed_ns,
    uint64_t* deferred_copy_ns,
    uint64_t* deferred_resolve_ns
) {
    if (!queue) return 0;
    const uint64_t flush_started_ns = monotonic_now_ns();
    if (pfn_doeNativeQueueFlushBreakdown) {
        uint64_t wait_ns = 0, copy_ns = 0, resolve_ns = 0;
        pfn_doeNativeQueueFlushBreakdown(queue, &wait_ns, &copy_ns, &resolve_ns);
        if (wait_completed_ns) *wait_completed_ns += wait_ns;
        if (deferred_copy_ns) *deferred_copy_ns += copy_ns;
        if (deferred_resolve_ns) *deferred_resolve_ns += resolve_ns;
        return monotonic_now_ns() - flush_started_ns;
    }
    if (pfn_doeNativeQueueFlush) {
        pfn_doeNativeQueueFlush(queue);
        const uint64_t flush_ns = monotonic_now_ns() - flush_started_ns;
        if (wait_completed_ns) *wait_completed_ns += flush_ns;
        return flush_ns;
    }
    return 0;
}

static int submit_breakdown_enabled(void) {
    static int cached = -1;
    if (cached >= 0) return cached;
    const char* value = getenv("DOE_WEBGPU_SUBMIT_BREAKDOWN");
    if (!value || value[0] == '\0' || strcmp(value, "0") == 0 ||
        strcmp(value, "false") == 0 || strcmp(value, "False") == 0 || strcmp(value, "FALSE") == 0) {
        return cached = 0;
    }
    return cached = 1;
}

#define DOE_QUEUE_SYNC_INFO_BACKEND_VULKAN 1u
#define DOE_QUEUE_SYNC_INFO_TIMELINE_SEMAPHORE 2u
#define DOE_QUEUE_SYNC_INFO_FENCE_POOL 4u
#define DOE_QUEUE_SYNC_INFO_DEFERRED_SUBMISSIONS 8u
#define DOE_QUEUE_PIPELINE_CACHE_INFO_BACKEND_VULKAN 1u
#define DOE_QUEUE_PIPELINE_CACHE_INFO_ACTIVE 2u
#define DOE_QUEUE_PIPELINE_CACHE_INFO_DISABLED 4u
#define DOE_QUEUE_PIPELINE_CACHE_INFO_SUPPORTED 8u
#define DOE_QUEUE_FAMILY_UNAVAILABLE 0xffffffffu
#define DOE_QUEUE_FAMILY_POLICY_PREFER_GRAPHICS_COMPUTE 0u
#define DOE_QUEUE_FAMILY_POLICY_PREFER_COMPUTE_ONLY 1u
#define DOE_QUEUE_FAMILY_POLICY_REQUIRE_COMPUTE_ONLY 2u
#define DOE_QUEUE_FAMILY_KIND_GRAPHICS_COMPUTE 0u
#define DOE_QUEUE_FAMILY_KIND_COMPUTE_ONLY 1u
#define DOE_DEFERRED_SYNC_POLICY_PREFER_TIMELINE_SEMAPHORE 0u
#define DOE_DEFERRED_SYNC_POLICY_REQUIRE_FENCE_POOL 1u

static void set_optional_u32_property(napi_env env, napi_value obj, const char* name, uint32_t value) {
    if (value == DOE_QUEUE_FAMILY_UNAVAILABLE) return;
    napi_value js_value;
    napi_create_uint32(env, value, &js_value);
    napi_set_named_property(env, obj, name, js_value);
}

static void set_optional_bool_code_property(napi_env env, napi_value obj, const char* name, uint32_t value) {
    if (value != DOE_QUEUE_FAMILY_UNAVAILABLE) set_bool_property(env, obj, name, value != 0);
}

static void set_optional_string_property(napi_env env, napi_value obj, const char* name, const char* value) {
    if (value) set_string_property(env, obj, name, value);
}

static const char* queue_family_policy_name(uint32_t value) {
    switch (value) {
        case DOE_QUEUE_FAMILY_POLICY_PREFER_GRAPHICS_COMPUTE: return "prefer_graphics_compute";
        case DOE_QUEUE_FAMILY_POLICY_PREFER_COMPUTE_ONLY: return "prefer_compute_only";
        case DOE_QUEUE_FAMILY_POLICY_REQUIRE_COMPUTE_ONLY: return "require_compute_only";
        default: return NULL;
    }
}

static const char* queue_family_kind_name(uint32_t value) {
    switch (value) {
        case DOE_QUEUE_FAMILY_KIND_GRAPHICS_COMPUTE: return "graphics_compute";
        case DOE_QUEUE_FAMILY_KIND_COMPUTE_ONLY: return "compute_only";
        default: return NULL;
    }
}

static const char* deferred_sync_policy_name(uint32_t value) {
    switch (value) {
        case DOE_DEFERRED_SYNC_POLICY_PREFER_TIMELINE_SEMAPHORE: return "prefer_timeline_semaphore";
        case DOE_DEFERRED_SYNC_POLICY_REQUIRE_FENCE_POOL: return "require_fence_pool";
        default: return NULL;
    }
}

napi_value doe_native_fast_path_info(napi_env env, napi_callback_info info) {
    (void)info;
    CHECK_LIB_LOADED(env);
    napi_value result;
    napi_create_object(env, &result);
#if defined(__APPLE__)
    set_bool_property(env, result, "appleFastPathCompiled", true);
#else
    set_bool_property(env, result, "appleFastPathCompiled", false);
#endif
    set_bool_property(env, result, "queueFlush", pfn_doeNativeQueueFlush != NULL);
    set_bool_property(env, result, "queueFlushBreakdown", pfn_doeNativeQueueFlushBreakdown != NULL);
    set_bool_property(env, result, "queueWriteBufferBatch", pfn_doeNativeQueueWriteBufferBatch != NULL);
    set_bool_property(env, result, "queueWriteBufferBatchDataPtrs", pfn_doeNativeQueueWriteBufferBatchDataPtrs != NULL);
    set_bool_property(env, result, "computeDispatchFlush", pfn_doeNativeComputeDispatchFlush != NULL);
    set_bool_property(env, result, "computeDispatchFlushBreakdown", pfn_doeNativeComputeDispatchFlushBreakdown != NULL);
    set_bool_property(env, result, "computeDispatchBatchFlush", pfn_doeNativeComputeDispatchBatchFlush != NULL);
    set_bool_property(env, result, "computeDispatchBatchCopyFlush", pfn_doeNativeComputeDispatchBatchCopyFlush != NULL);
    set_bool_property(env, result, "computeDispatchBatchCopyFlushBreakdown", pfn_doeNativeComputeDispatchBatchCopyFlushBreakdown != NULL);
    set_bool_property(env, result, "computePrewarmDispatchBindings", pfn_doeNativeComputePrewarmDispatchBindings != NULL);
    set_bool_property(env, result, "bufferMapReadCopyUnmap", pfn_doeBufferMapReadCopyUnmapFlat != NULL);
    return result;
}

napi_value doe_queue_sync_info(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 1);
    CHECK_LIB_LOADED(env);
    WGPUQueue queue = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_QUEUE);
    if (!queue) NAPI_THROW(env, "queueSyncInfo requires queue");
    if (!pfn_doeNativeQueueSyncInfo) {
        napi_value null_value;
        napi_get_null(env, &null_value);
        return null_value;
    }
    const uint32_t bits = pfn_doeNativeQueueSyncInfo(queue);
    napi_value result;
    napi_create_object(env, &result);
    set_bool_property(env, result, "backendVulkan", (bits & DOE_QUEUE_SYNC_INFO_BACKEND_VULKAN) != 0);
    set_bool_property(env, result, "timelineSemaphore", (bits & DOE_QUEUE_SYNC_INFO_TIMELINE_SEMAPHORE) != 0);
    set_bool_property(env, result, "fencePool", (bits & DOE_QUEUE_SYNC_INFO_FENCE_POOL) != 0);
    set_bool_property(env, result, "deferredSubmissions", (bits & DOE_QUEUE_SYNC_INFO_DEFERRED_SUBMISSIONS) != 0);
    if (pfn_doeNativeQueueFamilyPolicyCode)
        set_optional_string_property(env, result, "queueFamilyPolicy", queue_family_policy_name(pfn_doeNativeQueueFamilyPolicyCode(queue)));
    if (pfn_doeNativeQueueDeferredSubmissionSyncPolicyCode)
        set_optional_string_property(env, result, "deferredSubmissionSyncPolicy", deferred_sync_policy_name(pfn_doeNativeQueueDeferredSubmissionSyncPolicyCode(queue)));
    if (pfn_doeNativeQueueFamilyKindCode)
        set_optional_string_property(env, result, "queueFamilyKind", queue_family_kind_name(pfn_doeNativeQueueFamilyKindCode(queue)));
    if (pfn_doeNativeQueueFamilyIndex)
        set_optional_u32_property(env, result, "queueFamilyIndex", pfn_doeNativeQueueFamilyIndex(queue));
    if (pfn_doeNativeQueueFamilyQueueCount)
        set_optional_u32_property(env, result, "queueFamilyQueueCount", pfn_doeNativeQueueFamilyQueueCount(queue));
    if (pfn_doeNativeQueueFamilyTimestampValidBits)
        set_optional_u32_property(env, result, "queueFamilyTimestampValidBits", pfn_doeNativeQueueFamilyTimestampValidBits(queue));
    if (pfn_doeNativeQueueFamilySupportsGraphics)
        set_optional_bool_code_property(env, result, "queueFamilySupportsGraphics", pfn_doeNativeQueueFamilySupportsGraphics(queue));
    return result;
}

napi_value doe_queue_pipeline_cache_info(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 1);
    CHECK_LIB_LOADED(env);
    WGPUQueue queue = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_QUEUE);
    if (!queue) NAPI_THROW(env, "queuePipelineCacheInfo requires queue");
    if (!pfn_doeNativeQueuePipelineCacheInfo) {
        napi_value null_value;
        napi_get_null(env, &null_value);
        return null_value;
    }
    const uint32_t bits = pfn_doeNativeQueuePipelineCacheInfo(queue);
    if ((bits & DOE_QUEUE_PIPELINE_CACHE_INFO_BACKEND_VULKAN) == 0) {
        napi_value null_value;
        napi_get_null(env, &null_value);
        return null_value;
    }
    const bool active = (bits & DOE_QUEUE_PIPELINE_CACHE_INFO_ACTIVE) != 0;
    const bool disabled = (bits & DOE_QUEUE_PIPELINE_CACHE_INFO_DISABLED) != 0;
    const bool supported = (bits & DOE_QUEUE_PIPELINE_CACHE_INFO_SUPPORTED) != 0;
    const char* reason = !supported ? "platform-unsupported" : disabled ? "cli-flag" : active ? "default" : "non-doe-backend";
    napi_value result;
    napi_create_object(env, &result);
    set_string_property(env, result, "backend", "vulkan");
    set_string_property(env, result, "state", active ? "enabled" : "disabled");
    set_string_property(env, result, "reason", reason);
    set_u64_property(env, result, "warmupCount", pfn_doeNativeQueuePipelineCacheWarmupCount ? pfn_doeNativeQueuePipelineCacheWarmupCount(queue) : 0);
    set_u64_property(env, result, "warmupNs", pfn_doeNativeQueuePipelineCacheWarmupNs ? pfn_doeNativeQueuePipelineCacheWarmupNs(queue) : 0);
    return result;
}

napi_value doe_queue_pipeline_cache_flush(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 1);
    CHECK_LIB_LOADED(env);
    WGPUQueue queue = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_QUEUE);
    if (!queue) NAPI_THROW(env, "queuePipelineCacheFlush requires queue");
    if (pfn_doeNativeQueuePipelineCacheFlush) pfn_doeNativeQueuePipelineCacheFlush(queue);
    return NULL;
}

napi_value doe_queue_submit(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 2);
    CHECK_LIB_LOADED(env);
    WGPUQueue queue = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_QUEUE);
    if (!queue) NAPI_THROW(env, "Invalid queue");
    uint32_t cmd_count = 0;
    napi_get_array_length(env, _args[1], &cmd_count);
    const int wants_submit_breakdown = submit_breakdown_enabled();
    if (cmd_count == 0) {
        return wants_submit_breakdown ? make_submit_breakdown(env, 0, 0, 0) : NULL;
    }
    const uint64_t command_replay_started_ns = wants_submit_breakdown ? monotonic_now_ns() : 0;
    if (cmd_count == 1) {
        napi_value elem;
        napi_get_element(env, _args[1], 0, &elem);
        WGPUCommandBuffer cmd = unwrap_typed_ptr(env, elem, DOE_HANDLE_COMMAND_BUFFER);
        if (!cmd) NAPI_THROW(env, "queueSubmit requires valid command buffers");
        const uint64_t command_replay_ns = wants_submit_breakdown ? monotonic_now_ns() - command_replay_started_ns : 0;
        const uint64_t queue_submit_started_ns = wants_submit_breakdown ? monotonic_now_ns() : 0;
        pfn_wgpuQueueSubmit(queue, 1, &cmd);
        const uint64_t queue_submit_ns = wants_submit_breakdown ? monotonic_now_ns() - queue_submit_started_ns : 0;
        return wants_submit_breakdown ? make_submit_breakdown(env, command_replay_ns, queue_submit_ns, 0) : NULL;
    }
    WGPUCommandBuffer* cmds = (WGPUCommandBuffer*)calloc(cmd_count, sizeof(WGPUCommandBuffer));
    for (uint32_t i = 0; i < cmd_count; i++) {
        napi_value elem;
        napi_get_element(env, _args[1], i, &elem);
        cmds[i] = unwrap_typed_ptr(env, elem, DOE_HANDLE_COMMAND_BUFFER);
        if (!cmds[i]) { free(cmds); NAPI_THROW(env, "queueSubmit requires valid command buffers"); }
    }
    const uint64_t command_replay_ns = wants_submit_breakdown ? monotonic_now_ns() - command_replay_started_ns : 0;
    const uint64_t queue_submit_started_ns = wants_submit_breakdown ? monotonic_now_ns() : 0;
    pfn_wgpuQueueSubmit(queue, cmd_count, cmds);
    const uint64_t queue_submit_ns = wants_submit_breakdown ? monotonic_now_ns() - queue_submit_started_ns : 0;
    free(cmds);
    return wants_submit_breakdown ? make_submit_breakdown(env, command_replay_ns, queue_submit_ns, 0) : NULL;
}

napi_value doe_queue_submit_one(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 2);
    CHECK_LIB_LOADED(env);
    WGPUQueue queue = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_QUEUE);
    WGPUCommandBuffer cmd = unwrap_typed_ptr(env, _args[1], DOE_HANDLE_COMMAND_BUFFER);
    if (!queue || !cmd) NAPI_THROW(env, "queueSubmitOne requires queue and command buffer");
    const int wants_submit_breakdown = submit_breakdown_enabled();
    const uint64_t queue_submit_started_ns = wants_submit_breakdown ? monotonic_now_ns() : 0;
    pfn_wgpuQueueSubmit(queue, 1, &cmd);
    const uint64_t queue_submit_ns = wants_submit_breakdown ? monotonic_now_ns() - queue_submit_started_ns : 0;
    return wants_submit_breakdown ? make_submit_breakdown(env, 0, queue_submit_ns, 0) : NULL;
}

napi_value doe_queue_flush(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 2);
    CHECK_LIB_LOADED(env);
    WGPUInstance inst = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_INSTANCE);
    WGPUQueue queue = unwrap_typed_ptr(env, _args[1], DOE_HANDLE_QUEUE);
    if (!queue) NAPI_THROW(env, "queueFlush requires queue");
    if (pfn_doeNativeQueueFlushBreakdown) {
        uint64_t wait_completed_ns = 0, deferred_copy_ns = 0, deferred_resolve_ns = 0;
        pfn_doeNativeQueueFlushBreakdown(queue, &wait_completed_ns, &deferred_copy_ns, &deferred_resolve_ns);
        napi_value result;
        napi_create_object(env, &result);
        set_u64_property(env, result, "waitCompletedNs", wait_completed_ns);
        set_u64_property(env, result, "deferredCopyNs", deferred_copy_ns);
        set_u64_property(env, result, "deferredResolveNs", deferred_resolve_ns);
        return result;
    }
    if (pfn_doeNativeQueueFlush) { pfn_doeNativeQueueFlush(queue); return NULL; }
    if (!inst) {
        napi_throw_error(env, "DOE_QUEUE_UNAVAILABLE", "queueFlush requires instance when doeNativeQueueFlush is unavailable");
        return NULL;
    }
    QueueWorkDoneResult result = {0};
    if (!wait_queue_work_done_wait_any(
            env, inst, queue, WGPU_CALLBACK_MODE_WAIT_ANY_ONLY, &result, NULL,
            "queueFlush: queue work-done future unavailable",
            "queueFlush: queue wait timed out",
            "queueFlush: wgpuInstanceWaitAny failed",
            "queueFlush: unsupported wait status")) {
        return NULL;
    }
    if (result.status != WGPU_QUEUE_WORK_DONE_STATUS_SUCCESS)
        return throw_status_error(env, "DOE_QUEUE_FLUSH_ERROR", "queueFlush: queue work did not complete", result.status, result.message);
    return NULL;
}

typedef struct {
    bool heap_allocated;
    void* stack_pipelines[BATCH_STACK_DISPATCHES];
    void* stack_bind_groups[BATCH_STACK_DISPATCHES * BATCH_MAX_BIND_GROUPS];
    uint32_t stack_bg_counts[BATCH_STACK_DISPATCHES];
    uint32_t stack_dispatch_dims[BATCH_STACK_DISPATCHES * 3];
    void** pipelines;
    void** bind_groups;
    uint32_t* bg_counts;
    uint32_t* dispatch_dims;
} DispatchBatchScratch;

static void free_dispatch_batch_scratch(DispatchBatchScratch* s) {
    if (!s->heap_allocated) return;
    free(s->pipelines);
    free(s->bind_groups);
    free(s->bg_counts);
    free(s->dispatch_dims);
}

static bool init_dispatch_batch_scratch(DispatchBatchScratch* s, size_t count, bool need_dims) {
    const size_t bg_slots = count * BATCH_MAX_BIND_GROUPS;
    s->heap_allocated = count > BATCH_STACK_DISPATCHES;
    if (!s->heap_allocated) {
        s->pipelines = s->stack_pipelines;
        s->bind_groups = s->stack_bind_groups;
        s->bg_counts = s->stack_bg_counts;
        s->dispatch_dims = need_dims ? s->stack_dispatch_dims : NULL;
        memset(s->pipelines, 0, count * sizeof(void*));
        memset(s->bind_groups, 0, bg_slots * sizeof(void*));
        memset(s->bg_counts, 0, count * sizeof(uint32_t));
        if (need_dims) memset(s->dispatch_dims, 0, count * 3 * sizeof(uint32_t));
        return true;
    }
    s->pipelines = (void**)calloc(count, sizeof(void*));
    s->bind_groups = (void**)calloc(bg_slots, sizeof(void*));
    s->bg_counts = (uint32_t*)calloc(count, sizeof(uint32_t));
    s->dispatch_dims = need_dims ? (uint32_t*)calloc(count * 3, sizeof(uint32_t)) : NULL;
    if (!s->pipelines || !s->bind_groups || !s->bg_counts || (need_dims && !s->dispatch_dims)) {
        free_dispatch_batch_scratch(s);
        return false;
    }
    return true;
}

static bool unpack_dispatch_command_into_scratch(
    napi_env env, napi_value cmd, size_t index, DispatchBatchScratch* s
) {
    s->pipelines[index] = get_command_ptr_prop(env, cmd, "p", DOE_HANDLE_COMPUTE_PIPELINE);
    if (!s->pipelines[index]) return false;
    void* bg_ptrs[BATCH_MAX_BIND_GROUPS] = {NULL};
    const uint32_t bg_count = read_command_bind_groups(env, cmd, bg_ptrs, BATCH_MAX_BIND_GROUPS);
    s->bg_counts[index] = bg_count;
    for (uint32_t j = 0; j < bg_count; j++) {
        s->bind_groups[(index * BATCH_MAX_BIND_GROUPS) + j] = bg_ptrs[j];
    }
    if (s->dispatch_dims) {
        s->dispatch_dims[(index * 3)] = get_uint32_prop(env, cmd, "x");
        s->dispatch_dims[(index * 3) + 1] = get_uint32_prop(env, cmd, "y");
        s->dispatch_dims[(index * 3) + 2] = get_uint32_prop(env, cmd, "z");
    }
    return true;
}

napi_value doe_prewarm_prepared_dispatches(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 2);
    CHECK_LIB_LOADED(env);
    WGPUQueue queue = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_QUEUE);
    napi_value commands = _args[1];
    if (!queue) NAPI_THROW(env, "prewarmPreparedDispatches requires queue");
    if (!pfn_doeNativeComputePrewarmDispatchBindings) {
        napi_value zero;
        napi_create_uint32(env, 0, &zero);
        return zero;
    }
    bool is_array = false;
    napi_is_array(env, commands, &is_array);
    if (!is_array) NAPI_THROW(env, "prewarmPreparedDispatches requires a dispatch command array");
    uint32_t cmd_count = 0;
    napi_get_array_length(env, commands, &cmd_count);
    if (cmd_count == 0) {
        napi_value zero;
        napi_create_uint32(env, 0, &zero);
        return zero;
    }

    DispatchBatchScratch batch;
    if (!init_dispatch_batch_scratch(&batch, cmd_count, false))
        NAPI_THROW(env, "prewarmPreparedDispatches: out of memory while packing dispatch bindings");

    for (uint32_t i = 0; i < cmd_count; i++) {
        napi_value cmd;
        napi_get_element(env, commands, i, &cmd);
        if (get_command_type(env, cmd) != 0) continue;
        if (!unpack_dispatch_command_into_scratch(env, cmd, i, &batch)) { free_dispatch_batch_scratch(&batch); NAPI_THROW(env, "prewarmPreparedDispatches requires a valid compute pipeline"); }
    }

    const uint32_t prepared = pfn_doeNativeComputePrewarmDispatchBindings(
        queue, cmd_count, batch.pipelines, batch.bind_groups, batch.bg_counts);
    free_dispatch_batch_scratch(&batch);
    napi_value result;
    napi_create_uint32(env, prepared, &result);
    return result;
}

/* submitBatched(device, queue, commandsArray)
 * Fast path: a single dispatch or a dispatch batch ending in a copy.
 * Dispatch-only batches remain on the recorded command-buffer path until the
 * direct Vulkan batch replay has exact multi-dispatch parity. */
napi_value doe_queue_submit_batched(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 3);
    CHECK_LIB_LOADED(env);
    WGPUDevice device = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_DEVICE);
    WGPUQueue queue = unwrap_typed_ptr(env, _args[1], DOE_HANDLE_QUEUE);
    napi_value commands = _args[2];
    if (!device || !queue) NAPI_THROW(env, "submitBatched requires device and queue");
    uint32_t cmd_count = 0;
    napi_get_array_length(env, commands, &cmd_count);
    if (cmd_count == 0) return NULL;
    const int wants_submit_breakdown = submit_breakdown_enabled();

#if defined(__APPLE__)
    if (pfn_doeNativeComputeDispatchFlush && (cmd_count == 1 || cmd_count == 2)) {
        napi_value cmd0, cmd1 = NULL;
        napi_get_element(env, commands, 0, &cmd0);
        uint32_t t0 = get_command_type(env, cmd0);
        uint32_t t1 = UINT32_MAX;
        if (cmd_count == 2) { napi_get_element(env, commands, 1, &cmd1); t1 = get_command_type(env, cmd1); }
        if (t0 == 0 && (cmd_count == 1 || t1 == 1)) {
            void* pipeline = get_command_ptr_prop(env, cmd0, "p", DOE_HANDLE_COMPUTE_PIPELINE);
            if (!pipeline) NAPI_THROW(env, "submitBatched requires a valid compute pipeline");
            void* bg_ptrs[BATCH_MAX_BIND_GROUPS] = {NULL};
            uint32_t bg_count = read_command_bind_groups(env, cmd0, bg_ptrs, BATCH_MAX_BIND_GROUPS);
            uint32_t dx = get_uint32_prop(env, cmd0, "x");
            uint32_t dy = get_uint32_prop(env, cmd0, "y");
            uint32_t dz = get_uint32_prop(env, cmd0, "z");
            void *copy_src = NULL, *copy_dst = NULL;
            uint64_t copy_src_off = 0, copy_dst_off = 0, copy_size = 0;
            if (cmd_count == 2) {
                copy_src = get_command_ptr_prop(env, cmd1, "s", DOE_HANDLE_BUFFER);
                copy_dst = get_command_ptr_prop(env, cmd1, "d", DOE_HANDLE_BUFFER);
                if (!copy_src || !copy_dst) NAPI_THROW(env, "submitBatched copy requires valid source and destination buffers");
                copy_src_off = (uint64_t)get_int64_prop(env, cmd1, "so");
                copy_dst_off = (uint64_t)get_int64_prop(env, cmd1, "do");
                copy_size = (uint64_t)get_int64_prop(env, cmd1, "sz");
            }
            if (wants_submit_breakdown && pfn_doeNativeComputeDispatchFlushBreakdown) {
                uint64_t breakdown[DOE_DISPATCH_FLUSH_BREAKDOWN_FIELD_COUNT] = {0};
                pfn_doeNativeComputeDispatchFlushBreakdown(queue, pipeline, (void**)bg_ptrs, bg_count,
                    dx, dy, dz, copy_src, copy_src_off, copy_dst, copy_dst_off, copy_size, breakdown);
                return make_submit_breakdown_from_native(env, 0, breakdown, false);
            }
            const uint64_t queue_submit_started_ns = wants_submit_breakdown ? monotonic_now_ns() : 0;
            pfn_doeNativeComputeDispatchFlush(queue, pipeline, (void**)bg_ptrs, bg_count,
                dx, dy, dz, copy_src, copy_src_off, copy_dst, copy_dst_off, copy_size);
            if (wants_submit_breakdown) {
                return make_submit_breakdown(env, 0, monotonic_now_ns() - queue_submit_started_ns, 0);
            }
            return NULL;
        }
    }
#endif

    if (pfn_doeNativeComputeDispatchBatchCopyFlush && cmd_count >= 2) {
        napi_value copy_cmd;
        napi_get_element(env, commands, cmd_count - 1, &copy_cmd);
        if (get_command_type(env, copy_cmd) == 1) {
            const size_t dispatch_count = (size_t)(cmd_count - 1);
            DispatchBatchScratch batch;
            if (!init_dispatch_batch_scratch(&batch, dispatch_count, true))
                NAPI_THROW(env, "submitBatched: out of memory while packing dispatch-copy batch");
            bool dispatch_then_copy = true;
            const uint64_t command_replay_started_ns = wants_submit_breakdown ? monotonic_now_ns() : 0;
            for (uint32_t i = 0; i < dispatch_count; i++) {
                napi_value cmd;
                napi_get_element(env, commands, i, &cmd);
                if (get_command_type(env, cmd) != 0) { dispatch_then_copy = false; break; }
                if (!unpack_dispatch_command_into_scratch(env, cmd, i, &batch)) { free_dispatch_batch_scratch(&batch); NAPI_THROW(env, "submitBatched requires a valid compute pipeline"); }
            }
            if (!dispatch_then_copy) {
                free_dispatch_batch_scratch(&batch);
            } else {
                void* copy_src = get_command_ptr_prop(env, copy_cmd, "s", DOE_HANDLE_BUFFER);
                void* copy_dst = get_command_ptr_prop(env, copy_cmd, "d", DOE_HANDLE_BUFFER);
                if (!copy_src || !copy_dst) { free_dispatch_batch_scratch(&batch); NAPI_THROW(env, "submitBatched copy requires valid source and destination buffers"); }
                const uint64_t copy_src_off = (uint64_t)get_int64_prop(env, copy_cmd, "so");
                const uint64_t copy_dst_off = (uint64_t)get_int64_prop(env, copy_cmd, "do");
                const uint64_t copy_size = (uint64_t)get_int64_prop(env, copy_cmd, "sz");
                const uint64_t command_replay_ns = wants_submit_breakdown ? monotonic_now_ns() - command_replay_started_ns : 0;
                const uint64_t queue_submit_started_ns = wants_submit_breakdown ? monotonic_now_ns() : 0;
                uint64_t breakdown[DOE_DISPATCH_FLUSH_BREAKDOWN_FIELD_COUNT] = {0};
                if (wants_submit_breakdown && pfn_doeNativeComputeDispatchBatchCopyFlushBreakdown) {
                    pfn_doeNativeComputeDispatchBatchCopyFlushBreakdown(queue, dispatch_count,
                        batch.pipelines, batch.bind_groups, batch.bg_counts, batch.dispatch_dims,
                        copy_src, copy_src_off, copy_dst, copy_dst_off, copy_size, breakdown);
                } else {
                    pfn_doeNativeComputeDispatchBatchCopyFlush(queue, dispatch_count,
                        batch.pipelines, batch.bind_groups, batch.bg_counts, batch.dispatch_dims,
                        copy_src, copy_src_off, copy_dst, copy_dst_off, copy_size);
                }
                const uint64_t queue_submit_ns = wants_submit_breakdown ? monotonic_now_ns() - queue_submit_started_ns : 0;
                free_dispatch_batch_scratch(&batch);
                if (wants_submit_breakdown && pfn_doeNativeComputeDispatchBatchCopyFlushBreakdown) {
                    return make_submit_breakdown_from_native(env, command_replay_ns, breakdown, false);
                }
                return wants_submit_breakdown ? make_submit_breakdown(env, command_replay_ns, queue_submit_ns, 0) : NULL;
            }
        }
    }

    if (pfn_doeNativeComputeDispatchBatchFlush && cmd_count == 1) {
        napi_value cmd0;
        napi_get_element(env, commands, 0, &cmd0);
        if (get_command_type(env, cmd0) == 0) {
            DispatchBatchScratch batch;
            if (!init_dispatch_batch_scratch(&batch, 1, true))
                NAPI_THROW(env, "submitBatched: out of memory while packing dispatch batch");
            const uint64_t command_replay_started_ns = wants_submit_breakdown ? monotonic_now_ns() : 0;
            if (!unpack_dispatch_command_into_scratch(env, cmd0, 0, &batch)) { free_dispatch_batch_scratch(&batch); NAPI_THROW(env, "submitBatched requires a valid compute pipeline"); }
            const uint64_t command_replay_ns = wants_submit_breakdown ? monotonic_now_ns() - command_replay_started_ns : 0;
            const uint64_t queue_submit_started_ns = wants_submit_breakdown ? monotonic_now_ns() : 0;
            uint64_t breakdown[DOE_DISPATCH_FLUSH_BREAKDOWN_FIELD_COUNT] = {0};
            if (wants_submit_breakdown && pfn_doeNativeComputeDispatchBatchCopyFlushBreakdown) {
                pfn_doeNativeComputeDispatchBatchCopyFlushBreakdown(queue, 1,
                    batch.pipelines, batch.bind_groups, batch.bg_counts, batch.dispatch_dims,
                    NULL, 0, NULL, 0, 0, breakdown);
            } else {
                pfn_doeNativeComputeDispatchBatchFlush(queue, 1,
                    batch.pipelines, batch.bind_groups, batch.bg_counts, batch.dispatch_dims);
            }
            const uint64_t queue_submit_ns = wants_submit_breakdown ? monotonic_now_ns() - queue_submit_started_ns : 0;
            free_dispatch_batch_scratch(&batch);
            if (wants_submit_breakdown && pfn_doeNativeComputeDispatchBatchCopyFlushBreakdown) {
                return make_submit_breakdown_from_native(env, command_replay_ns, breakdown, true);
            }
            return wants_submit_breakdown ? make_submit_breakdown(env, command_replay_ns, queue_submit_ns, 0) : NULL;
        }
    }

    int flush_after_submit = 0;
    if (cmd_count == 2) {
        napi_value cmd0, cmd1;
        napi_get_element(env, commands, 0, &cmd0);
        napi_get_element(env, commands, 1, &cmd1);
        if (get_command_type(env, cmd0) == 0 && get_command_type(env, cmd1) == 1) flush_after_submit = 1;
    }
    const uint64_t command_replay_started_ns = wants_submit_breakdown ? monotonic_now_ns() : 0;
    WGPUCommandEncoder encoder = pfn_wgpuDeviceCreateCommandEncoder(device, NULL);
    if (!encoder) NAPI_THROW(env, "submitBatched: createCommandEncoder failed");
    WGPUComputePassEncoder pass = NULL;
    void* current_pipeline = NULL;
    void* current_bind_groups[BATCH_MAX_BIND_GROUPS] = {NULL};
    for (uint32_t i = 0; i < cmd_count; i++) {
        napi_value cmd;
        napi_get_element(env, commands, i, &cmd);
        uint32_t type = get_command_type(env, cmd);
        if (type == 0) {
            if (!pass) {
                pass = pfn_wgpuCommandEncoderBeginComputePass(encoder, NULL);
                if (!pass) {
                    pfn_wgpuCommandEncoderRelease(encoder);
                    NAPI_THROW(env, "submitBatched: beginComputePass failed");
                }
                current_pipeline = NULL;
                memset(current_bind_groups, 0, sizeof(current_bind_groups));
            }
            void* pipeline = get_command_ptr_prop(env, cmd, "p", DOE_HANDLE_COMPUTE_PIPELINE);
            if (!pipeline) {
                if (pass) { pfn_wgpuComputePassEncoderEnd(pass); pfn_wgpuComputePassEncoderRelease(pass); }
                pfn_wgpuCommandEncoderRelease(encoder);
                NAPI_THROW(env, "submitBatched requires a valid compute pipeline");
            }
            if (pipeline != current_pipeline) {
                pfn_wgpuComputePassEncoderSetPipeline(pass, pipeline);
                current_pipeline = pipeline;
                memset(current_bind_groups, 0, sizeof(current_bind_groups));
            }
            void* bind_groups[BATCH_MAX_BIND_GROUPS] = {NULL};
            uint32_t bg_count = read_command_bind_groups(env, cmd, bind_groups, BATCH_MAX_BIND_GROUPS);
            for (uint32_t j = 0; j < bg_count; j++) {
                void* bg = bind_groups[j];
                if (bg && bg != current_bind_groups[j]) {
                    pfn_wgpuComputePassEncoderSetBindGroup(pass, j, bg, 0, NULL);
                    current_bind_groups[j] = bg;
                }
            }
            pfn_wgpuComputePassEncoderDispatchWorkgroups(
                pass, get_uint32_prop(env, cmd, "x"), get_uint32_prop(env, cmd, "y"), get_uint32_prop(env, cmd, "z"));
        } else if (type == 1) {
            if (pass) {
                pfn_wgpuComputePassEncoderEnd(pass);
                pfn_wgpuComputePassEncoderRelease(pass);
                pass = NULL;
                current_pipeline = NULL;
                memset(current_bind_groups, 0, sizeof(current_bind_groups));
            }
            void* copy_src = get_command_ptr_prop(env, cmd, "s", DOE_HANDLE_BUFFER);
            void* copy_dst = get_command_ptr_prop(env, cmd, "d", DOE_HANDLE_BUFFER);
            if (!copy_src || !copy_dst) { pfn_wgpuCommandEncoderRelease(encoder); NAPI_THROW(env, "submitBatched copy requires valid source and destination buffers"); }
            pfn_wgpuCommandEncoderCopyBufferToBuffer(
                encoder, copy_src, (uint64_t)get_int64_prop(env, cmd, "so"),
                copy_dst, (uint64_t)get_int64_prop(env, cmd, "do"), (uint64_t)get_int64_prop(env, cmd, "sz"));
        }
    }
    if (pass) {
        pfn_wgpuComputePassEncoderEnd(pass);
        pfn_wgpuComputePassEncoderRelease(pass);
    }
    WGPUCommandBuffer cmd_buf = pfn_wgpuCommandEncoderFinish(encoder, NULL);
    const uint64_t command_replay_ns = wants_submit_breakdown ? monotonic_now_ns() - command_replay_started_ns : 0;
    const uint64_t queue_submit_started_ns = wants_submit_breakdown ? monotonic_now_ns() : 0;
    pfn_wgpuQueueSubmit(queue, 1, &cmd_buf);
    const uint64_t queue_submit_ns = wants_submit_breakdown ? monotonic_now_ns() - queue_submit_started_ns : 0;
    uint64_t flush_ns = 0, wait_completed_ns = 0, deferred_copy_ns = 0, deferred_resolve_ns = 0;
    if (flush_after_submit) {
        flush_ns = flush_queue_after_submit(queue, &wait_completed_ns, &deferred_copy_ns, &deferred_resolve_ns);
    }
    pfn_wgpuCommandBufferRelease(cmd_buf);
    pfn_wgpuCommandEncoderRelease(encoder);
    if (!wants_submit_breakdown) {
        return make_submit_completion_hint(env, flush_ns, wait_completed_ns, deferred_copy_ns, deferred_resolve_ns);
    }
    uint64_t fields[DOE_DISPATCH_FLUSH_BREAKDOWN_FIELD_COUNT] = {0};
    fields[DOE_DISPATCH_FLUSH_BREAKDOWN_COMMAND_REPLAY] = command_replay_ns;
    fields[DOE_DISPATCH_FLUSH_BREAKDOWN_QUEUE_SUBMIT] = queue_submit_ns;
    fields[DOE_DISPATCH_FLUSH_BREAKDOWN_FLUSH] = flush_ns;
    fields[DOE_DISPATCH_FLUSH_BREAKDOWN_WAIT_COMPLETED] = wait_completed_ns;
    fields[DOE_DISPATCH_FLUSH_BREAKDOWN_DEFERRED_COPY] = deferred_copy_ns;
    fields[DOE_DISPATCH_FLUSH_BREAKDOWN_DEFERRED_RESOLVE] = deferred_resolve_ns;
    return make_submit_breakdown_object(env, fields);
}

napi_value doe_compute_dispatch_flush_and_map_sync(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 6);
    CHECK_LIB_LOADED(env);
    WGPUInstance inst = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_INSTANCE);
    WGPUQueue queue = unwrap_typed_ptr(env, _args[1], DOE_HANDLE_QUEUE);
    WGPUBuffer buf = unwrap_typed_ptr(env, _args[2], DOE_HANDLE_BUFFER);
    uint32_t mode;
    napi_get_value_uint32(env, _args[3], &mode);
    int64_t offset_i, size_i;
    napi_get_value_int64(env, _args[4], &offset_i);
    napi_get_value_int64(env, _args[5], &size_i);
    if (!queue || !buf) NAPI_THROW(env, "flushAndMapSync requires queue and buffer");
    const bool flushed = pfn_doeNativeQueueFlush != NULL;
    if (flushed) pfn_doeNativeQueueFlush(queue);
    if (!map_buffer_sync(env, inst, buf, (uint64_t)mode, (size_t)offset_i, (size_t)size_i)) return NULL;
    napi_value ok;
    napi_get_boolean(env, flushed, &ok);
    return ok;
}

napi_value doe_queue_release(napi_env env, napi_callback_info info) {
    return release_handle_argument(env, info, DOE_HANDLE_QUEUE);
}
