/* SPDX-License-Identifier: MIT */
#ifndef DOE_NATIVE_INTERNAL_H
#define DOE_NATIVE_INTERNAL_H
#include "doe_platform.h"
#include "webgpu.h"
#include "backend.h"
#include "../../backends/d3d12/include/doe_d3d12_texture.h"
#include "doe_metal_render.h"
#include "doe_metal_query.h"
#include "doe_metal_indirect.h"
#include "doe_instance.h"
#include "doe_callbacks.h"
#include "doe_resources.h"
#include "doe_resources_extended.h"
#include "doe_shader.h"
#include "native_shader_import.h"
#include "shader_cache.h"
#include "persistent_cache.h"
#include "shader_identity_worker.h"
#include "pipeline_blob_publisher.h"
#include "doe_native_pipeline_cache.h"
#include "doe_vk.h"
#include "doe_vk_bindings.h"
#include "doe_vk_timestamp.h"
#include "doe_vk_render.h"
#include "doe_vk_indirect.h"
#include "doe_error_scopes.h"
#include "doe_native_legacy.h"
#include <stdatomic.h>
#include <stdbool.h>

typedef struct native_adapter {
    atomic_uint references;
    doe_mutex mutex; /* Serializes surface queries on the adapter's own context. */
    doe_instance *instance;
    native_backend backend;
    uint32_t features; /* Immutable adapter support, discovered before publication. */
    native_shared_identity *identity; /* Metal; see shader_identity_worker.h. */
} native_adapter;

typedef struct native_pending native_pending;
typedef struct native_loss native_loss;
typedef struct native_device {
    atomic_uint references;
    atomic_uint external_references;
    native_loss *loss;
    native_adapter *adapter; /* Original adapter identity, retained by the device. */
    doe_mutex mutex;
    doe_condition pending_changed;
    doe_thread pending_thread;
    bool pending_progress_ready;
    bool pending_progress_join;
    doe_instance *instance;
    native_backend backend;
    doe_resource_config resources;
    native_shader_cache shaders;
    native_identity_worker identity_worker; /* See shader_identity_worker.h. */
    native_persistent_cache_policy persistent_cache;
    /* Embedder blob store, set once under the mutex; snapshot before calling it. */
    DoeNativePipelineBlobStore pipeline_blobs;
    native_blob_publisher blob_publisher; /* See pipeline_blob_publisher.h. */
    uint8_t build_identity[32];
    doe_label_store *labels;
    unsigned char queue_label_key;
    doe_error_scope_stack *errors;
    void *error_storage;
    WGPUUncapturedErrorCallbackInfo uncaptured;
    DoeLegacyUncapturedErrorCallback legacy_uncaptured;
    bool destroyed;
    bool lost; /* By a submission that could not run; a loss that the backend reports is its own state. */
    bool queue_failed;
    native_failure refusal; /* Why a submission could not run: nothing is submitted after it. */
    bool work_failed; /* The refusal is that of accepted work, which failed on the GPU. */
    uint32_t features; /* Enabled core bits plus feature-owner private-name slots. */
    doe_vk_timestamp_normalizer *timestamp_normalizer;
    doe_mtl_pipeline *metal_timestamp_pipeline;
    doe_dx_pipeline *d3d12_timestamp_pipeline;
    uint32_t metal_timestamp_slot;
    doe_vk_dispatch_validator *dispatch_validator;
    doe_mtl_dispatch_guard *metal_dispatch_guard;
    doe_dx_pipeline *d3d12_dispatch_guard;
    doe_dx_pipeline *d3d12_draw_guard; /* Made with the first render pipeline. */
    doe_mtl_draw_guard *metal_draw_guard;
    doe_vk_draw_validator *draw_validator;
    native_pending *pending;
    uint64_t submitted_serial; /* Accepted/attempted command order; never recycled. */
    uint64_t release_serial; /* Metal: work up to here holds a large buffer that was destroyed. */
    struct native_metal_completion *metal_completion; /* Metal devices; see metal_progress.c. */
    native_failure retired_failure;
    uint64_t retired_failure_serial;
    /* Vulkan: unsubmitted zero initialization of newly created textures,
     * flushed ahead of the next recording that may touch them. */
    doe_vk_commands *init_batch;
    uint32_t init_batch_textures; /* Textures recorded into init_batch. */
    /* One unsubmitted shared-memory acquire on the existing command owner.
     * Vulkan appends work; Metal replays retained waits into its retryable
     * recording and keeps this source until proven acceptance. */
    native_command_handle access_batch;
    const void *access_batch_memory;
    doe_vk_writes *vulkan_writes; /* Vulkan: queue writes for the next submission (vulkan_writes.c). */
    struct { /* Submissions that share one recording (queue_bundle.c). */
        struct native_pending *open;
        uint32_t limit; /* The most work one recording may hold. */
        uint64_t write_bytes;
        uint64_t item_ns; /* What finished work took per item; 0 before any has. */
        struct timespec due, finished; /* Of the open recording; of the last one that ended. */
        bool forbidden;
    } bundle;
    /* Metal: one open command that owns the staged queue writes listed here,
     * and the buffer small writes are staged in (metal_writes.c). */
    native_command_handle metal_writes;
    doe_mtl_buffer_copy *metal_write_copies;
    uint32_t metal_write_count;
    uint64_t metal_write_bytes;
    doe_mtl_buffer *metal_staging;
    size_t metal_staging_used;
    /* GPU-state snapshots (snapshot.c), all under the mutex. write_marks is set
     * once, before the first shader module; mark_sink is the hidden mark
     * binding of dispatches outside a branch; snapshot is the one live owner. */
    bool shader_created;
    bool write_marks;
    doe_resource_buffer *mark_sink;
    struct native_snapshot *snapshot;
    struct native_device *next_open, *previous_open; /* Guarded by exit_wait.c. */
} native_device;

/* Native payloads have no independent reference count. Their resource owner
 * alone releases them after all public/recorded/submission references settle. */
typedef struct native_buffer {
    native_device *device; /* Borrowed through the resource's device lease. */
    native_buffer_handle handle;
    unsigned char *mapping;
    void *shared_upload; /* Shared-upload entry this buffer holds a share of, or NULL. */
} native_buffer;
/* Shared uploads (shared_uploads_metal.c). Caller holds the device mutex. */
bool native_shared_upload_candidate(const doe_resource_buffer *buffer, const native_buffer *payload,
    uint64_t offset, size_t size);
/* True when payload now reads an allocation another buffer uploaded: skip the write. */
bool native_shared_upload_adopt(doe_resource_buffer *buffer, native_buffer *payload, const void *bytes,
    size_t size, uint8_t hash[32], bool *listed);
/* After the write: make this buffer's allocation the one later uploads join. */
void native_shared_upload_offer(doe_resource_buffer *buffer, native_buffer *payload, const uint8_t hash[32]);
/* D3D12 first uploader: upload once into a settled shared_readonly resource,
 * publish its NT handle, swap allocation and seal. False falls back to normal write. */
bool native_shared_upload_offer_d3d12(doe_resource_buffer *buffer, native_buffer *payload,
    const void *bytes, size_t size, const uint8_t hash[32],
    doe_resource_status *out_status, native_failure *out_failure, bool *out_submitted);
/* Gives up payload's share. True when it was the only one. */
bool native_shared_upload_leave(native_buffer *payload);
void native_shared_weights_install_private_copy(void);

typedef struct native_shader {
    doe_shader *module;
    native_shader_import imported;
    doe_shader_error error;
    doe_shader_diagnostics failure_notices;
    WGPUCompilationMessage *messages;
    size_t message_count;
    uint8_t journal_source[32]; /* WGSL SHA-256; set only while program_journal.h is on. */
} native_shader;

typedef struct native_texture {
    native_device *device;
    union { doe_vk_texture *texture; doe_mtl_texture *metal; struct doe_dx_texture *d3d12; };
    struct native_surface *surface; /* Borrowed frame payload owns one surface lease. */
    struct native_shared_texture_memory *shared_memory; /* Import finalizer owns its lease. */
} native_texture;
typedef struct native_view {
    native_device *device;
    union { doe_vk_texture_view *view; doe_mtl_texture_view *metal; };
    /* What shaders read when metal must stay an identity attachment, or NULL. */
    doe_mtl_texture_view *metal_sampled;
    doe_dx_swizzle d3d12_swizzle[4];
} native_view;
typedef struct native_sampler {
    native_device *device;
    union { doe_vk_sampler *sampler; doe_mtl_sampler *metal; };
} native_sampler;

typedef struct native_queries {
    native_device *device;
    union { doe_vk_query_pool *pool; doe_mtl_buffer *metal_results; };
    doe_mtl_timestamps *metal_timestamps;
    struct doe_dx_timestamps *d3d12_queries;
} native_queries;

typedef struct native_pipeline_error {
    WGPUErrorType type;
    char message[NATIVE_FAILURE_MESSAGE_CAPACITY];
} native_pipeline_error;

typedef struct native_stage {
    /* Native imports retain their source owner through actual PSO creation.
     * imported_entry is selected native geometry, never WGSL reflection. */
    const native_shader_import *imported;
    doe_resource_shader *imported_module;
    DoeCompilerEntryV5 imported_entry;
    doe_shader *compiled; /* Temporary selected artifact; release outside owner locks. */
    doe_shader_view view;
    const DoeCompilerEntryV5 *entry;
    WGPUShaderStage visibility;
    const char *name;
    char *owned_name;
    uint8_t source_key[32]; /* WGSL source, entry and constants; zero for imports. */
    bool persistent; /* What a native compiler makes of it may be stored on disk, for this library: */
    uint8_t image_identity[32];
} native_stage;
/* Copies one embedder blob store value (first call only, bounded); see pipelines.c. */
typedef struct native_blob { uint8_t *bytes; size_t size; } native_blob;
void native_receive_blob(void *receiver, const void *value, size_t size);

/* Distinct resources one pipeline references: at most two stages, each within
 * the per-stage binding limits native_supported_limits reports (limits.c). */
enum { NATIVE_MAX_PIPELINE_BINDINGS = 136 };
/* WebGPU keeps as many low bits of a stencil value as the aspect has, and every
 * stencil format has eight. Backends differ on wider values, so none sees one. */
enum { NATIVE_STENCIL_MASK = 0xff };

typedef struct native_binding {
    uint32_t group, binding;
    doe_resource_binding_kind kind;
    WGPUBufferBindingType buffer_type;
} native_binding;

typedef struct native_pipeline {
    native_device *device;
    union {
        doe_vk_pipeline *vulkan;
        doe_mtl_pipeline *metal;
        doe_mtl_render_pipeline *metal_render;
        doe_dx_pipeline *d3d12;
    } handle;
    struct native_metal_graphics *metal_graphics;
    size_t binding_count;
    uint32_t immediate_bytes, immediate_stages;
    uint64_t immediate_required_bytes;
    size_t vertex_count;
    struct native_metal_stage_map *metal_compute;
    struct native_d3d12_compute *d3d12_compute;
    struct native_d3d12_graphics *d3d12_graphics;
    native_binding bindings[NATIVE_MAX_PIPELINE_BINDINGS];
    WGPUShaderStage imported_binding_visibility[NATIVE_MAX_PIPELINE_BINDINGS];
    uint64_t minimum_sizes[NATIVE_MAX_PIPELINE_BINDINGS];
    /* Write marks (snapshot_marks.c): the module's writable storage resources
     * in compiler slot order. marked: the SPIR-V carries the hidden mark
     * binding and immediates; unmarked_writes: it writes storage without them. */
    uint32_t mark_slot_count;
    bool marked, unmarked_writes;
    native_binding mark_slots[DOE_COMPILER_WRITE_MARK_MAX_SLOTS];
    struct native_journal_stages *journal; /* See program_journal.h; NULL when it is off. */
    /* A shader that reads a linear index bounds the workgroups of one dispatch: no
     * index may pass u32. 0: no such bound. Its indirect dispatches need a guard of their own. */
    uint32_t maximum_groups;
    uint64_t proven_groups; /* The most workgroups of one dispatch that has finished (queue_bundle.c). */
    union {
        doe_vk_dispatch_validator *vulkan;
        doe_mtl_dispatch_guard *metal;
        doe_dx_pipeline *d3d12;
    } dispatch_guard;
} native_pipeline;

void *native_allocate(void *state, const void *vtable, size_t size, size_t alignment);
void native_deallocate(void *state, const void *vtable, void *memory, size_t size, size_t alignment);
void native_retain_count(atomic_uint *count);
bool native_release_count(atomic_uint *count);
native_loss *native_loss_create(doe_instance *instance, WGPUDeviceLostCallbackInfo callback);
void native_loss_release(native_loss *loss);
void native_loss_bind(native_loss *loss, native_device *device);
void native_loss_complete(native_loss *loss, WGPUDeviceLostReason reason, const char *message);
/* Report the loss of the device if its backend is lost. Returns whether it is. Not while holding the device mutex. */
bool native_loss_report(native_device *device);
void native_device_retain(void *device);
void native_device_release(void *device);
bool native_device_alive(void *device);
doe_vk_status native_device_status(native_device *device);
void native_lock(native_device *device);
void native_unlock(native_device *device);
/* Leaves the device mutex for a driver's long call. It stays held if a caller
 * further up holds it too (it is recursive). */
doe_outside native_outside(native_device *device);
void native_error(native_device *device, WGPUErrorType type, const char *message);
/* The WebGPU encoding rule: a rejected encoder or pass command only invalidates
 * the encoder, and Finish reports that once; a command on an encoder or pass
 * that was already ended (sampled under the device lock before the call) is
 * reported at the call. */
void native_encoding_error(native_device *device, bool ended, doe_resource_status status, const char *message);
WGPUErrorType native_resource_error(doe_resource_status status);
WGPUErrorType native_backend_error(doe_vk_status status);
WGPUErrorType native_label_error(doe_label_status status);
void native_label(native_device *device, const void *identity, WGPUStringView label);
WGPUStringView native_string(const char *text);
bool native_string_size(WGPUStringView view, size_t *size);
WGPUFuture native_callback_admit(doe_instance *instance, WGPUCallbackMode mode,
    void *context, size_t size, size_t alignment,
    doe_callback_copy_context copy, doe_callback_deliver_context deliver, doe_callback_status *status);
/* A device-scoped operation whose callback was refused for lack of memory and
 * that reports no other error reports OutOfMemory, so its callback is never
 * lost silently. Other refusals (invalid mode, released instance) remain a zero
 * future only. Call after rollback, without the device mutex. */
void native_callback_refused(native_device *device, doe_callback_status status);
WGPUFuture native_callback_publish_admit(doe_instance *, WGPUCallbackMode,
    void *, size_t, size_t, doe_callback_copy_context, doe_callback_deliver_context,
    doe_callback_publisher, void *, doe_callback_status *);

/* lost_objects.c: WebGPU invalid objects of a Vulkan device that is no longer
 * alive (destroy() or loss); creation reports nothing and returns these. */
bool native_device_dead(native_device *device);
WGPUBuffer native_lost_buffer(native_device *device, const WGPUBufferDescriptor *descriptor);
WGPUTexture native_lost_texture(native_device *device, const WGPUTextureDescriptor *descriptor);
WGPUTextureView native_lost_view(native_device *device, doe_resource_texture *texture, const WGPUTextureViewDescriptor *descriptor);
WGPUSampler native_lost_sampler(native_device *device, const WGPUSamplerDescriptor *descriptor);
WGPUBindGroupLayout native_lost_bind_group_layout(native_device *device, WGPUStringView label);
WGPUPipelineLayout native_lost_pipeline_layout(native_device *device, WGPUStringView label);
WGPUBindGroup native_lost_bind_group(native_device *device, WGPUStringView label);
WGPUShaderModule native_lost_shader(native_device *device, WGPUStringView label);
WGPUComputePipeline native_lost_compute_pipeline(native_device *device, WGPUStringView label);
WGPURenderPipeline native_lost_render_pipeline(native_device *device, WGPUStringView label);
WGPUQuerySet native_lost_query_set(native_device *device, const WGPUQuerySetDescriptor *descriptor);
WGPUCommandEncoder native_lost_encoder(native_device *device, const WGPUCommandEncoderDescriptor *descriptor);

WGPUStatus native_limits(const native_backend *backend, WGPULimits *out);
/* wgpuDeviceCreateBuffer with an explicit size bound: the public entry passes
 * the device's maxBufferSize; internal staging (not bound by WebGPU limits)
 * passes native_allocation_bound, the backend's real single-allocation size. */
WGPUBuffer native_device_create_buffer(native_device *device, const WGPUBufferDescriptor *descriptor,
    uint64_t max_size);
/* Private factory: no error callback or label publication. The caller holds an
 * ordinary device/resource lease; a non-NULL buffer transfers one owned ref. */
typedef struct native_buffer_creation {
    WGPUBuffer buffer;
    native_failure failure;
    doe_resource_status status;
    const char *message;
} native_buffer_creation;
native_buffer_creation native_device_create_buffer_result(native_device *device,
    const WGPUBufferDescriptor *descriptor, uint64_t max_size);
uint64_t native_allocation_bound(const native_device *device);
/* requestDevice limit resolution (limits.c); false rejects the request. */
bool native_resolve_limits(const WGPULimits *supported, const WGPULimits *required, WGPULimits *out);
void native_buffer_release(void *userdata, void *handle);
native_failure native_buffer_read(native_buffer *buffer, uint64_t offset, void *bytes, size_t size);
/* Backend-owned persistent host bytes for a read mapping; NATIVE_UNSUPPORTED
 * where the backend has no such range and the mapping must copy instead. */
/* True when read mappings lend backend bytes (Vulkan; D3D12 READBACK memory). */
bool native_buffer_host_lendable(const native_buffer *buffer);
/* True when write mappings lend them too (Metal; cached Vulkan memory; D3D12 UPLOAD memory). */
bool native_buffer_host_writable(const native_buffer *buffer);
native_failure native_buffer_host_write_range(native_buffer *, uint64_t, size_t, unsigned char **);
/* Ends a lent read mapping; idempotent and a no-op where nothing is lent. */
void native_buffer_host_return(native_buffer *buffer);
native_failure native_buffer_host_range(native_buffer *buffer, uint64_t offset, size_t size,
    const unsigned char **out);
native_failure native_buffer_write(native_buffer *buffer, uint64_t offset, const void *bytes, size_t size);
native_failure native_buffer_create(native_buffer *buffer, uint64_t size, WGPUBufferUsage usage,
    native_buffer_memory_intent intent, bool host_mapped);
void native_buffer_close(native_buffer *buffer);
native_result native_device_result(native_device *device);
bool native_device_lost(const native_device *device);
/* A submission could not run, for no fault of the application: its commands
 * are gone, so later results would be wrong and the device is lost. The loss
 * is reported with the next native_error or native_loss_report. Caller holds
 * the device mutex. */
void native_device_refused(native_device *device, native_failure failure);
/* Accepted work failed on the GPU, so what it should have written is unknown
 * and the device is lost in the same way. Caller holds the device mutex. */
void native_device_work_failed(native_device *device, native_failure failure);
void native_pipeline_release(void *userdata, void *handle);
native_failure native_metal_pipeline_create(native_pipeline *pipeline, const native_stage *stage);
native_failure native_metal_dispatch(doe_mtl_commands *commands, const doe_resource_command *record);
native_failure native_metal_dispatch_batch(doe_mtl_commands *commands,
    const doe_resource_command *records, size_t count);
bool native_vulkan_binding_layout(const native_pipeline *pipeline, doe_vk_binding_layout *out);
doe_resource_status native_resolve_resources(const native_pipeline *pipeline,
    doe_resource_pipeline_layout *layout, doe_resource_bind_group *const *groups,
    const doe_resource_dispatch_offsets *offsets, doe_resource_binding *out);
bool native_vertex_load(native_device *, const WGPUVertexState *, bool points,
    native_stage *, native_pipeline_error *);
bool native_fragment_load(native_device *, const WGPUFragmentState *, uint32_t sample_mask,
    native_stage *, native_pipeline_error *);
bool native_stage_load(native_device *device, WGPUShaderModule module, WGPUStringView name,
    uint32_t stage, const WGPUConstantEntry *constants, size_t count,
    native_stage *out, native_pipeline_error *error);
void native_stage_release(native_stage *stage);
/* Non-NULL commands also zero-initialize each bound texture's undefined
 * subresources (after an attachment Discard) before the binding is recorded. */
doe_vk_status native_resolve_bindings(doe_vk_commands *commands, const native_pipeline *pipeline,
    doe_resource_pipeline_layout *layout, doe_resource_bind_group *const *groups,
    const doe_resource_dispatch_offsets *offsets, doe_vk_binding_resource *bindings);
doe_vk_status native_record_render(doe_vk_commands *commands,
    const doe_resource_command *records, size_t count, size_t *consumed);
WGPURenderPipeline native_create_render_pipeline(native_device *device,
    const WGPURenderPipelineDescriptor *descriptor, native_pipeline_error *error);
/* The native shader owner selects the shared semantic opt-ins for all targets. */
uint32_t native_shader_semantic_flags(void);
doe_shader_status native_compile_shader(const char *source, size_t size, doe_shader **out, doe_shader_error *error);
doe_shader_status native_check_shader_module(doe_shader_target target, const char *source, size_t size,
    doe_shader_error *error);
/* Sets the calling thread's diagnostic that doeNativeCopyLastError* report
 * (device-less check and binding reflection); a NULL message clears it. */
void native_check_report(const char *stage, const char *kind, const char *message, uint32_t line, uint32_t column);
doe_shader_status native_compile_shader_target(doe_shader_target target, const char *source,
    size_t size, doe_shader **out, doe_shader_error *error);
bool native_shader_capabilities(const doe_shader_view *view, const doe_vk_caps *caps);
bool native_timestamp_supported(const doe_vk_caps *caps);
uint32_t native_timestamp_workgroup(const doe_vk_caps *caps);
doe_vk_status native_timestamp_initialize(native_device *device);
native_failure native_metal_timestamp_initialize(native_device *device);
bool native_metal_timestamp_supported(const doe_mtl_caps *caps);
/* The guards below serve every pipeline without maximum_groups; one with it gets
 * its own, kept and released with the pipeline. pipeline may be NULL. */
doe_vk_status native_dispatch_guard_initialize(native_device *device, native_pipeline *pipeline);
doe_vk_status native_draw_guard_initialize(native_device *device);
void native_indirect_guards_release(native_device *device);
/* Core feature bits use pinned names; private names map only in features.c. */
#define NATIVE_FEATURE(name) (UINT32_C(1) << (uint32_t)(name))
bool native_vulkan_subgroups_supported(const doe_vk_caps *caps);
uint32_t native_adapter_features(const native_backend *backend);
bool native_requested_features(uint32_t offered, const WGPUDeviceDescriptor *descriptor, uint32_t *enabled);
bool native_feature_enabled(const native_device *device, WGPUFeatureName feature);
doe_vk_status native_record_query(doe_vk_commands *commands, const doe_resource_command *record);
WGPUComputePipeline native_create_compute_pipeline(native_device *device,
    const WGPUComputePipelineDescriptor *descriptor, native_pipeline_error *error);
/* Caller holds device mutex. Attempts terminal recovery; unknown work stays
 * linked and retains its backend and resource submissions, never freed. */
typedef struct native_queue_settlement {
    bool complete;
    native_failure failure;
    uint64_t failure_serial; /* Submission of failure; zero for non-submission errors. */
} native_queue_settlement;
/* Submits the recording that is still open for more submissions, if there is
 * one (queue_bundle.c). A refusal is recorded like that of a submission. */
native_failure native_hand_over(native_device *device);
/* A destroyed resource of this size that the GPU still uses is worth a thread
 * wake (Metal) or a submission of its own (Vulkan). */
#define NATIVE_RELEASE_SOON_BYTES (UINT64_C(1) << 20)
/* For a caller that reports no failure: the next public call that asks gets it. */
void native_hand_over_quietly(native_device *device);
native_queue_settlement native_settle_pending(native_device *device);
native_queue_settlement native_d3d12_drain_pending(native_device *device);
/* Observes completion without blocking: running work stays linked and is not
 * a failure. routine polls on Vulkan, whose submissions run asynchronously,
 * and recovers on the backends that still wait at submit. */
native_queue_settlement native_poll_pending(native_device *device);
native_queue_settlement native_settle_routine(native_device *device);
/* Retires finished work and reports its failure, but hands nothing over that is open. */
native_failure native_observe_finished(native_device *device);
/* Caller holds the device mutex. Settles before host access to buffer. */
native_failure native_settle_for_buffer(native_device *device, const native_buffer *buffer);
/* Metal: polls completions, then reports whether submitted work still uses the buffer (no wait). */
native_failure native_poll_metal_buffer_in_flight(native_device *device, const native_buffer *buffer, bool *in_flight);
/* Vulkan: polls completions, then reports whether accepted work still records the buffer (no wait). */
native_failure native_poll_vulkan_buffer_in_flight(native_device *device, const native_buffer *buffer, bool *in_flight);
/* Caller owns the device mutex at depth one and its ordinary call lease. */
native_failure native_metal_wait_owner(native_device *, doe_mtl_commands *, const struct timespec *);
/* Metal completion notification: attach before any submission, detach before
 * the device's progress condition is destroyed. */
bool native_metal_completion_attach(native_device *);
void native_metal_completion_detach(native_device *);
void native_metal_completion_arm(native_device *);
bool native_metal_completion_armed(const native_device *);
uint64_t native_metal_completion_count(const native_device *);
/* Worker owns device mutex at depth one and its device lease. Wait switches
 * to the completion mutex, then releases it before reacquiring device mutex. */
doe_host_result native_metal_completion_wait(native_device *, uint64_t, const struct timespec *);
/* Caller owns device mutex; serialize ordinary wakes with Metal handler wakes. */
void native_metal_completion_wake(native_device *);
native_failure native_metal_record_batch(native_device *, native_command_handle *, doe_resource_commands **, size_t);
/* The same at the end of a recording that holds other submissions. It cannot be
 * taken back to wait for another command, so native_metal_order_known comes first. */
native_failure native_metal_continue_batch(native_device *, native_command_handle *, doe_resource_commands **, size_t);
/* False if the queue may not have accepted something yet: its buffers then have to be waited for. */
bool native_metal_order_known(native_device *);
/* Lowers a resource command list into native commands (the one recorder for
 * queue submission and compute-program recording/replay). */
native_failure native_record_resource_commands(native_command_handle *native, doe_resource_commands *commands);
/* Caller holds the device mutex and has begun a replay of commands. Adopts the
 * native holder and the replay, including on failure. */
native_failure native_submit_program(native_device *device, native_command_handle native,
    doe_resource_commands *commands);
void native_progress_pending(native_device *device);
/* Async queue/map obligations are a closed variant on the same pending list.
 * Selection/preparation holds the device mutex; publication/delivery never does. */
bool native_async_pending(const native_device *device);
void native_async_submission_settled(native_device *, uint64_t, native_failure);
native_pending *native_async_take_ready(native_device *);
void native_async_publish_ready(native_pending *);
/* A map of `buffer` that unmap or destroy ended. The caller publishes it after unlocking. */
native_pending *native_async_take_cancelled(native_device *, const doe_resource_buffer *buffer);
void native_metal_completion_observe(native_device *);
/* Device mutex held. The worker retires the work submitted so far as it finishes,
 * so that a large buffer destroyed during that work gives its memory back even if
 * the application makes no further call. */
void native_metal_release_soon(native_device *);
bool native_metal_release_wanted(const native_device *);
/* Caller holds the device mutex. Blocking settlement that, like progress,
 * leaves the first terminal failure for the next public observer. */
void native_drain_pending(native_device *device);
/* Prepared before device publication: progress shares the existing pending list
 * and owns one ordinary device lease until all callers and work retire. */
bool native_pending_progress_start(native_device *device);
void native_pending_progress_wake(native_device *device);
void native_pending_progress_destroy(native_device *device);
/* Caller holds device mutex. Always adopts commands, including failed/unknown
 * completion. A private initialization submission has its own device lease. */
native_failure native_submit_commands(native_device *device, doe_vk_commands *commands);
/* Caller holds device mutex. Batched public texture initialization (Vulkan):
 * queue records into device->init_batch; flush submits it, without waiting,
 * before any recording that may touch those textures; release discards an
 * unsubmitted batch at final device release. */
native_failure native_queue_texture_initialization(native_device *device, doe_vk_texture *texture,
    const doe_vk_texture_desc *desc, const doe_vk_format_caps *caps);
native_failure native_flush_initialization(native_device *device);
/* Textures one initialization batch holds before queueing submits it. */
#define NATIVE_INIT_BATCH_TEXTURES 64u
void native_release_initialization(native_device *device);
/* Caller holds device mutex. Submits (without waiting) or, at final device
 * release, discards the unsubmitted shared-memory acquire. Taking it hands the
 * recording to the caller, who records after the acquire and submits it. */
native_failure native_flush_access_batch(native_device *device);
/* Runs an admitted batch of small copies between idle Metal buffers on the CPU
 * (metal_host_copies.c). False means nothing ran and the batch must be recorded. */
bool native_metal_host_copies(native_device *, doe_resource_commands *const *, size_t);
/* Metal staged queue writes (metal_writes.c); caller holds the device mutex. */
native_failure native_metal_write_record(native_device *, native_buffer *, uint64_t, const void *, size_t);
native_failure native_flush_metal_writes(native_device *device);
/* Records the staged writes, whose buffers `owner` holds, at its present end. */
native_failure native_metal_encode_writes(native_device *device, const native_command_handle *owner);
/* Starts a recording: with the open writes at its head, whose number `writes`
 * gets, or empty. A recording that fails goes to _abandon instead of being
 * released: its writes are then submitted alone. */
native_failure native_metal_begin_recording(native_device *device, native_command_handle *commands, uint32_t *writes);
native_failure native_metal_abandon_recording(native_device *device, native_command_handle *commands, uint32_t writes);
void native_release_metal_writes(native_device *device);
native_command_handle native_take_access_batch(native_device *device);
void native_release_access_batch(native_device *device);
native_failure native_metal_access_batch_accepted(native_device *device);
/* Caller holds the device mutex and one ordinary device lease. Always adopts
 * the tagged command object, including allocation failure/unknown completion. */
native_failure native_submit_backend_commands(native_device *device, native_command_handle commands);
native_failure native_submit_backend_commands_async(native_device *device, native_command_handle commands);
native_failure native_initialize_texture(native_device *device, doe_vk_texture *texture,
    const doe_vk_texture_desc *desc, const doe_vk_format_caps *caps);
/* Resource finalizer for a native_texture payload: releases its backend texture
 * under the device mutex, then frees the payload. */
void native_texture_release(void *userdata, void *handle);
void native_view_release(void *userdata, void *handle);
void native_sampler_release(void *userdata, void *handle);
bool native_compare_operation(WGPUCompareFunction value, uint32_t fallback, uint32_t *out);
/* features: the device's enabled NATIVE_FEATURE bits; feature formats map only when enabled. */
bool native_depth_format(uint32_t features, WGPUTextureFormat format, doe_vk_texture_format *out);
bool native_format_feature_enabled(uint32_t features, WGPUTextureFormat format);
uint32_t native_resource_format_features(uint32_t features);
bool native_texture_format(uint32_t features, WGPUTextureFormat format, doe_vk_texture_format *out);
bool native_color_renderable(uint32_t features, WGPUTextureFormat format);
/* Resource-normalized copy aspect to native aspect bits; Undefined is rejected
 * because the resource owner always resolves a concrete aspect first. */
bool native_texture_aspect(WGPUTextureAspect aspect, doe_vk_texture_aspect *out);
bool native_view_swizzle(const native_device *device, const WGPUChainedStruct *chain,
    WGPUComponentSwizzle out[4], bool *swizzled);
bool native_storage_format(uint32_t format, WGPUTextureFormat *out);
doe_resource_status native_automatic_layout(native_device *device,
    const native_stage *stages, size_t stage_count, doe_resource_pipeline_layout **out);
bool native_pipeline_bindings(native_pipeline *payload, const native_stage *stages,
    size_t stage_count, doe_resource_pipeline_layout *layout);
/* The buffer minimums native_pipeline_bindings reflected from every stage, for
 * the resource owner to enforce per dispatch or draw. Returns the count. */
size_t native_pipeline_minimums(const native_pipeline *payload,
    doe_resource_binding_minimum out[NATIVE_MAX_PIPELINE_BINDINGS]);
#endif
