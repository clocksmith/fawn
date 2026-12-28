/* SPDX-License-Identifier: MIT */
#ifndef DOE_VK_INTERNAL_H
#define DOE_VK_INTERNAL_H
#include "../include/doe_vk.h"
#include "../include/doe_vk_cache.h"
#include "../include/doe_vk_render.h"
#include "vk_abi_functions.h"
#include "vk_abi_constants.h"
#include <stdlib.h>
#include <string.h>
#include <limits.h>
#include <stdatomic.h>

doe_vk_status doe_vk_timeline_prepare(doe_vk_context *context, const doe_vk_options *options,
    VkPhysicalDeviceTimelineSemaphoreFeatures *feature, doe_vk_error *error);
doe_vk_status doe_vk_timeline_create(doe_vk_context *context, doe_vk_error *error);
VkResult doe_vk_command_wait_raw(const doe_vk_commands *commands, uint64_t timeout_ns, bool poll);
doe_vk_status doe_vk_validate_queue_policy(const doe_vk_options *options, doe_vk_error *error);
doe_vk_status doe_vk_select_queue(const VkQueueFamilyProperties *queues, uint32_t count,
    const doe_vk_options *options, uint32_t *out, doe_vk_error *error);
doe_vk_status doe_vk_choose_device(doe_vk_context *context, const doe_vk_options *options, doe_vk_error *error);
doe_vk_status doe_vk_load_symbol(void *library, const char *name,
    void *destination, size_t destination_size, doe_vk_error *error);
/* External fd interop (external.c): adapter discovery and device entry points. */
doe_vk_status doe_vk_external_probe(doe_vk_context *context, bool *available, doe_vk_error *error);
doe_vk_status doe_vk_external_load_device(doe_vk_context *context, doe_vk_error *error);
void doe_vk_external_commands_release(doe_vk_commands *commands);
/* After vkQueueSubmit accepted a recording that released images: one sync file
 * exported for the recording, a duplicate published to each released image. */
void doe_vk_external_publish(doe_vk_commands *commands);

enum { DOE_VK_MAX_GROUPS = 4, DOE_VK_MAX_BINDINGS = 136 };
enum { DOE_VK_COMMAND_SPARES = 8, DOE_VK_RETAINED_DISPATCHES = 16 };
/* One loader handle and VkInstance shared by an adapter context and the device
 * contexts opened from it; the last reference destroys the instance and
 * unloads the loader. Atomic: contexts of different devices release freely. */
typedef struct doe_vk_instance_owner {
    atomic_uint references;
    void *library;
    VkInstance instance;
    void (*destroy)(VkInstance instance, const VkAllocationCallbacks *allocator);
} doe_vk_instance_owner;
struct doe_vk_context {
    uint32_t references;
    doe_vk_instance_owner *owner;
    bool lost;
    bool lost_drained; /* The queue was waited on once after loss; see commands.c. */
    void *library;
    doe_vk_functions vk;
    doe_vk_external_functions external; /* Resolved only with caps.external_fd_available/external_fd. */
    VkInstance instance;
    VkPhysicalDevice physical;
    VkDevice device;
    VkQueue queue;
    VkSemaphore timeline;
    uint64_t timeline_value, timeline_max_difference;
    VkExtent3D transfer_granularity;
    doe_vk_caps caps;
    VkPhysicalDeviceProperties properties;
    VkPhysicalDeviceMemoryProperties memory;
    /* Compute pipelines by exact creation input, most recent first: live
     * ones and up to DOE_VK_RETAINED_PIPELINES released ones; see pipeline.c. */
    struct doe_vk_pipeline *compute_pipelines;
    /* Free-able descriptor pools that dispatch uses allocate their sets from;
     * see descriptors.c. Accessed only under the owning device's serialization. */
    struct doe_vk_descriptor_block *descriptor_blocks;
    struct doe_vk_dispatch_use *retained_dispatches[DOE_VK_RETAINED_DISPATCHES];
    uint32_t retained_dispatch_count;
    struct doe_vk_memory_block *memory_blocks;
    uint32_t memory_block_count;
    uint32_t retained_pipelines;
    VkPipelineCache driver_cache;
    char *driver_cache_path;
    doe_vk_pipeline_cache_stats driver_cache_stats;
    bool pipeline_blobs; /* Caller-persisted per-pipeline caches; see driver_cache.c. */
    /* Reset command pools (one primary buffer each) and unsignaled fences of
     * recordings that were proven terminal or never submitted; see commands.c. */
    struct doe_vk_command_spare {
        VkCommandPool pool;
        VkCommandBuffer command;
        VkFence fence;
    } command_spares[DOE_VK_COMMAND_SPARES];
    uint32_t command_spare_count;
    uint64_t write_mark; /* Last mark a pass in writes.c took. */
    uint64_t buffer_epoch; /* Last buffer access interval across all recorders. */
};
enum { DOE_VK_RETAINED_PIPELINES = 32 };
/* Destroys released compute pipelines; the context is releasing its device. */
void doe_vk_pipeline_cache_clear(doe_vk_context *context);
/* Destroys every descriptor pool block; the context is releasing its device. */
void doe_vk_descriptor_blocks_clear(doe_vk_context *context);
void doe_vk_descriptor_evict(doe_vk_context *context, const void *resource);
/* DOE_VK_RESOURCE_* bits for an adapter (doe_vk.h); pure, so tests can pin the rule. */
uint32_t doe_vk_resource_profile_select(uint32_t vendor_id, const VkPhysicalDeviceMemoryProperties *memory);
void doe_vk_driver_cache_clear(doe_vk_context *context);
void doe_vk_driver_cache_record(doe_vk_context *context, bool success);
doe_vk_status doe_vk_pipeline_blob_open(doe_vk_context *context, const doe_vk_pipeline_blob *blob,
    VkPipelineCache *cache, bool *loaded, doe_vk_error *error);
void doe_vk_pipeline_blob_close(doe_vk_context *context, VkPipelineCache cache, bool loaded, bool created,
    doe_vk_pipeline_blob *blob);
void doe_vk_push_immediates(doe_vk_commands *commands, doe_vk_pipeline *pipeline, const void *bytes);
/* Destroys spare command pools and fences; the context is releasing its device. */
void doe_vk_command_spares_clear(doe_vk_context *context);
typedef struct doe_vk_memory_slice {
    struct doe_vk_memory_block *block;
    struct doe_vk_memory_slice *next, *previous;
    uint64_t offset, size;
} doe_vk_memory_slice;
void doe_vk_memory_blocks_clear(doe_vk_context *);
doe_vk_status doe_vk_buffer_allocate(doe_vk_buffer *, const VkMemoryRequirements *, uint32_t,
    bool, bool, bool, doe_vk_error *);
void doe_vk_buffer_memory_release(doe_vk_buffer *);
/* Every recorded use ends here: the last one frees a buffer that destroy() gave up. */
void doe_vk_buffer_use_ended(doe_vk_buffer *);
struct doe_vk_buffer {
    doe_vk_context *context;
    uint32_t references;
    uint32_t recorded_uses;
    /* The recording that took a use last; weak, compared only. Finding it here
     * saves a search through every buffer of the recording. */
    const doe_vk_commands *last_recording;
    doe_vk_status content_status;
    uint32_t usage;
    uint64_t size;
    VkBuffer buffer;
    VkDeviceMemory memory;
    void *mapped;
    doe_vk_memory_slice slice;
    uint64_t native_size;
    bool needs_zero, memory_bound, host_cached;
    bool staging; /* Written by the host only: a failed submission cannot have damaged it. */
    bool evict_requested; /* destroy(): no new use, and the memory goes with the last recorded one. */
    doe_vk_commands *zero_owner;
    uint64_t write_mark, write_low, write_high; /* Scratch of one pass in writes.c. */
    uint64_t read_epoch, write_epoch;
};
struct doe_vk_pipeline {
    doe_vk_context *context;
    uint32_t references;
    bool graphics;
    uint32_t immediate_bytes, immediate_stages;
    VkRenderPass render_pass;
    uint32_t color_count; /* Slots, including unused zero formats. */
    doe_vk_texture_format color_formats[DOE_VK_MAX_COLOR_ATTACHMENTS];
    doe_vk_texture_format depth_stencil_format;
    bool depth_write, stencil_write, stencil_test;
    uint32_t sample_count;
    float blend_constant[4];
    uint32_t vertex_count;
    doe_vk_vertex_layout vertices[DOE_VK_MAX_VERTEX_BUFFERS];
    uint32_t vertex_attribute_end[DOE_VK_MAX_VERTEX_BUFFERS];
    uint32_t binding_count;
    uint32_t group_count;
    doe_vk_binding_layout bindings[DOE_VK_MAX_BINDINGS];
    VkDescriptorSetLayout sets[DOE_VK_MAX_GROUPS];
    VkPipelineLayout layout;
    VkPipeline pipeline;
    /* Compute only: the exact creation input this pipeline shares under, and
     * its link in the context's live compute pipelines. */
    uint32_t *spirv;
    size_t word_count;
    char *entrypoint;
    uint32_t required_subgroup_size;
    struct doe_vk_pipeline *next_compute;
};
typedef struct doe_vk_buffer_use {
    doe_vk_buffer *buffer;
    struct doe_vk_buffer_use *next;
} doe_vk_buffer_use;
typedef struct doe_vk_dispatch_use {
    doe_vk_pipeline *pipeline;
    VkDescriptorPool pool;
    uint32_t group_count;
    bool written;
    VkDescriptorSet sets[DOE_VK_MAX_GROUPS];
    struct doe_vk_texture_view *views[DOE_VK_MAX_BINDINGS];
    struct doe_vk_sampler *samplers[DOE_VK_MAX_BINDINGS];
    struct doe_vk_dispatch_use *next;
    /* Immutable tagged descriptor values; mutable initialization/layout checks
     * remain per-use even when these exact sets are reused. */
    uint32_t binding_count;
    doe_vk_binding_resource bindings[];
} doe_vk_dispatch_use;
typedef enum doe_vk_command_state {
    DOE_VK_RECORDING,
    DOE_VK_POISONED,
    DOE_VK_SUBMITTED,
    DOE_VK_UNCERTAIN,
    DOE_VK_COMPLETE,
    DOE_VK_FAILED,
    DOE_VK_READY /* Reusable recording after proven success; may be submitted again. */
} doe_vk_command_state;
struct doe_vk_commands {
    doe_vk_context *context;
    doe_vk_command_state state;
    bool reusable;
    uint32_t references; /* Holders: creator plus each pending reusable submission. */
    /* Fence-only waiters (hold/unhold). They keep the fence, pool and struct,
     * never the recorded uses, which the last reference releases at once. */
    uint32_t fence_holders;
    doe_vk_error failure;
    bool uses_active;
    /* The queue accepted (or refused) the latest submission: its texture and
     * query state is already published, so completion only poisons on failure. */
    bool committed;
    VkCommandPool pool;
    VkCommandBuffer command;
    VkFence fence;
    uint64_t timeline_value;
    uint64_t buffer_epoch; /* Zero requires a full dependency before tracked work. */
    doe_vk_buffer_use *buffers;
    doe_vk_dispatch_use *dispatches;
    /* Last compute immediates pushed (doe_vk_commands_set_immediates). An
     * indirect dispatch's guard pipeline disturbs push-constant state, so the
     * target dispatch pushes these again. The pipeline is leased in dispatches. */
    doe_vk_pipeline *immediate_pipeline;
    uint32_t immediate_words[DOE_VK_COMPUTE_IMMEDIATE_BYTES / 4];
    struct doe_vk_render_use *renders;
    struct doe_vk_query_use *queries;
    struct doe_vk_texture_use *textures;
    struct doe_vk_surface *surface;
    /* External image synchronization (external.c): imported SYNC_FD waits and
     * one exportable signal, owned until the recording is proven terminal. */
    VkSemaphore external_waits[8];
    uint32_t external_wait_count;
    VkSemaphore external_signal;
    int external_fd; /* The signal's exported sync file once published; 0 or -1: none. */
    bool external_published;
};
doe_vk_status doe_vk_result(doe_vk_context *context, VkResult result,
    const char *operation, doe_vk_error *error);
doe_vk_status doe_vk_fail(doe_vk_status status, const char *operation,
    doe_vk_error *error);
bool doe_vk_range(uint64_t allocation, uint64_t offset, uint64_t size);
doe_vk_status doe_vk_memory_type(const VkPhysicalDeviceMemoryProperties *properties,
    uint32_t bits, uint32_t required, uint32_t preferred, uint32_t *out);
doe_vk_status doe_vk_poison(doe_vk_commands *commands, doe_vk_status status);
doe_vk_status doe_vk_use_buffer(doe_vk_commands *commands, doe_vk_buffer *buffer);
/* full_write: the next command writes every byte, so no zero fill is needed. */
doe_vk_status doe_vk_use_written_buffer(doe_vk_commands *commands, doe_vk_buffer *buffer, bool full_write);
void doe_vk_barrier(doe_vk_commands *commands);
typedef struct doe_vk_buffer_access {
    doe_vk_buffer *buffer;
    bool write;
} doe_vk_buffer_access;
/* All buffers are validated and leased. Pass every access of one command together. */
void doe_vk_sync_buffers(doe_vk_commands *commands, const doe_vk_buffer_access *accesses, size_t count);
doe_vk_status doe_vk_recording(doe_vk_commands *commands);
void doe_vk_textures_complete(doe_vk_commands *commands, doe_vk_status status);
void doe_vk_textures_release(doe_vk_commands *commands);
doe_vk_status doe_vk_point_shader(const doe_vk_shader *, uint32_t **out, size_t *word_count);
bool doe_vk_shader_valid(const doe_vk_shader *shader);
/* Without this flag SubgroupSize is the device's default size, whatever size the
 * driver gives the stage. A stage with a required size must not have it. */
static inline VkFlags doe_vk_subgroup_flags(const doe_vk_context *context) {
    return context->caps.subgroup_size_control ? VK_PIPELINE_SHADER_STAGE_CREATE_ALLOW_VARYING_SUBGROUP_SIZE_BIT : 0;
}
doe_vk_status doe_vk_shader_module(doe_vk_context *context, const doe_vk_shader *shader,
    VkShaderModule *out, doe_vk_error *error);
doe_vk_status doe_vk_pipeline_layout_create(doe_vk_pipeline *pipeline,
    const doe_vk_binding_layout *layout, size_t count, uint32_t stages, doe_vk_error *error);
doe_vk_status doe_vk_prepare_resources_unsynchronized(doe_vk_commands *, doe_vk_pipeline *,
    const doe_vk_binding_resource *, size_t, doe_vk_dispatch_use **);
doe_vk_status doe_vk_prepare_graphics_resources(doe_vk_commands *, doe_vk_pipeline *,
    const doe_vk_binding_resource *, size_t, doe_vk_dispatch_use **);
doe_vk_status doe_vk_prepare_resources(doe_vk_commands *commands, doe_vk_pipeline *pipeline,
    const doe_vk_binding_resource *bindings, size_t count, doe_vk_dispatch_use **out);
void doe_vk_bind_prepared_resources_since(doe_vk_commands *, const doe_vk_dispatch_use *, const doe_vk_dispatch_use *);
void doe_vk_bind_prepared_resources(doe_vk_commands *commands, const doe_vk_dispatch_use *use);
doe_vk_status doe_vk_bind_resources(doe_vk_commands *commands, doe_vk_pipeline *pipeline,
    const doe_vk_binding_resource *bindings, size_t count);
void doe_vk_render_release(doe_vk_commands *commands);
void doe_vk_queries_complete(doe_vk_commands *commands, doe_vk_status status);
/* Reusable recordings: every written or resolved query index was reset first by
 * the same recording, so each run's meaning is independent of prior pool state. */
bool doe_vk_queries_self_contained(const doe_vk_commands *commands);
/* Drops pool ownership (seal), or re-acquires it with health checks before a
 * resubmission; acquisition is all-or-nothing and leaves no owner on failure. */
void doe_vk_queries_detach(doe_vk_commands *commands);
doe_vk_status doe_vk_queries_acquire(doe_vk_commands *commands);
void doe_vk_queries_release(doe_vk_commands *commands);
uint32_t doe_vk_descriptor_type(doe_vk_binding_kind kind);
/* Read-only and writable storage consume the same descriptor limits and pool. */
static inline doe_vk_binding_kind doe_vk_descriptor_kind(doe_vk_binding_kind kind) {
    return kind == DOE_VK_BINDING_READ_ONLY_STORAGE ? DOE_VK_BINDING_STORAGE : kind;
}
static inline bool doe_vk_buffer_kind(doe_vk_binding_kind kind) {
    return kind == DOE_VK_BINDING_UNIFORM || doe_vk_descriptor_kind(kind) == DOE_VK_BINDING_STORAGE;
}
void doe_vk_dispatch_release(doe_vk_context *context, doe_vk_dispatch_use *use);
doe_vk_status doe_vk_bind_dispatch(doe_vk_commands *commands,
    doe_vk_pipeline *pipeline, const doe_vk_buffer_binding *bindings,
    size_t binding_count);
#endif
