/* SPDX-License-Identifier: MIT */
#ifndef DOE_MTL_INTERNAL_H
#define DOE_MTL_INTERNAL_H
#include "native.h"
#include "progress.h"
#include "doe_metal_shared.h"
#include <stdlib.h>
#include <string.h>
#include <limits.h>

struct doe_mtl_context {
    uint32_t references;
    doe_mtl_native native;
    void *device;
    void *queue;
    void *timeline;
    void *residency; /* Optional queue residency set; NULL keeps first-use residency. */
    uint64_t residency_removed_bytes; /* Removed but uncommitted: the set still holds them. */
    bool residency_dirty; /* Staged removals await the next commit. */
    bool timeline_signals; /* Submissions signal the timeline: something shared needs their order. */
    uint64_t timeline_next;
    uint64_t timeline_committed; /* Reserved values are not accepted queue dependencies. */
    doe_mtl_completion_sink completion; /* notify == NULL: none configured. */
    bool unordered_textures; /* Some texture has no order on the queue: its users wait for each other. */
    struct doe_mtl_timestamp_page *timestamp_pages; /* Each page has a query set, which retains the context. */
    doe_mtl_caps caps;
};
typedef struct doe_mtl_buffer_use doe_mtl_buffer_use;
struct doe_mtl_buffer {
    doe_mtl_context *context;
    uint32_t references;
    void *native;
    size_t size;
    doe_mtl_memory memory;
    bool initialized;
    bool poisoned;
    bool evict_requested; /* Public destroy(): free native storage once unused. */
    bool resident; /* Native allocation is in context->residency. */
    doe_mtl_commands *owner; /* Newest use; every use owns its existing reference. */
    doe_mtl_buffer_use *uses;
};
struct doe_mtl_pipeline {
    doe_mtl_context *context;
    uint32_t references;
    void *native;
    doe_mtl_dimensions workgroup;
    uint32_t sizes_slot;
    doe_mtl_commands *last_commands;
};
struct doe_mtl_buffer_use {
    doe_mtl_buffer *buffer;
    doe_mtl_commands *commands;
    bool initialized; /* Speculative until successful native completion. */
    struct doe_mtl_buffer_use *next;
    struct doe_mtl_buffer_use *older, *newer; /* Same-buffer queue/recording order. */
};
typedef struct doe_mtl_pipeline_use {
    doe_mtl_pipeline *pipeline;
    struct doe_mtl_pipeline_use *next;
} doe_mtl_pipeline_use;
typedef enum doe_mtl_command_state {
    DOE_MTL_RECORDING, DOE_MTL_POISONED, DOE_MTL_SUBMITTED,
    DOE_MTL_COMPLETE, DOE_MTL_FAILED
} doe_mtl_command_state;
/* An Apple M3 runs out of memory for a command buffer between 24,576 and 65,536
 * render encoders, and then refuses compute and render work from the process
 * for good. So a long recording goes on in another command buffer. Metal has
 * 64 of them for a queue, which leaves half for other work. */
enum { DOE_MTL_COMMAND_OPERATIONS = 8192, DOE_MTL_COMMAND_PARTS = 32 };
struct doe_mtl_commands {
    doe_mtl_context *context;
    void *native;
    void *parts[DOE_MTL_COMMAND_PARTS]; /* Full command buffers before native, committed with it. */
    uint32_t part_count, operations;
    doe_mtl_command_state state;
    doe_mtl_commands *conflict; /* Borrowed under caller serialization; never retained. */
    bool submission_known; /* Native status confirmed commit, not just a void commit call. */
    bool completion_unknown;
    uint64_t timeline_value;
    void *shared_signal_event; /* +1 until this recording is discarded or terminal. */
    doe_mtl_shared_wait *shared_wait_events;
    size_t shared_wait_count;
    doe_mtl_error failure; /* First own/predecessor error; only state proves terminality. */
    doe_mtl_texture *present_texture; /* Borrowed through the ordinary texture use. */
    doe_mtl_buffer_use *buffers;
    doe_mtl_pipeline_use *pipelines;
    struct doe_mtl_texture_use *textures;
    struct doe_mtl_view_use *views;
    struct doe_mtl_sampler_use *samplers;
    struct doe_mtl_render_pipeline_use *render_pipelines;
    struct doe_mtl_timestamp_use *timestamps;
    void *timestamp_event; /* +1 native lease: orders samples and their copies. */
    uint64_t timestamp_value;
    doe_mtl_buffer *timestamp_scratch; /* Written by boundary encoders; leased by the recording. */
};
doe_mtl_status doe_mtl_native_record_result(doe_mtl_commands *commands,
    doe_mtl_status status, const doe_mtl_error *detail, doe_mtl_error *error);
doe_mtl_status doe_mtl_buffer_preflight(doe_mtl_commands *commands,
    const doe_mtl_buffer *buffer, bool readable);
/* Unlinks only this existing lease; eviction requires the last use to retire. */
void doe_mtl_buffer_use_retired(doe_mtl_buffer_use *use);
/* Read-only native proof; never retires a command or its resource leases. */
doe_mtl_status doe_mtl_command_order_after(doe_mtl_commands *commands, doe_mtl_commands *earlier);
/* `may_be_empty` has one bit per slot whose binding may have size 0: vertex
 * streams, whose readers prove every fetch, but not what a shader indexes. */
doe_mtl_status doe_mtl_buffer_bindings_preflight(doe_mtl_commands *commands,
    const doe_mtl_buffer_binding *bindings, size_t count, uint32_t sizes_slot,
    uint32_t may_be_empty, doe_mtl_native_binding *flat);
bool doe_mtl_range(size_t allocation, uint64_t offset, uint64_t size);
doe_mtl_status doe_mtl_recording(doe_mtl_commands *commands, doe_mtl_error *error);
doe_mtl_status doe_mtl_poison(doe_mtl_commands *commands, doe_mtl_status status,
    const char *operation, doe_mtl_error *error);
doe_mtl_status doe_mtl_use_buffer(doe_mtl_commands *commands,
    doe_mtl_buffer *buffer, doe_mtl_buffer_use **out);
doe_mtl_status doe_mtl_use_compute_pipeline(doe_mtl_commands *commands, doe_mtl_pipeline *pipeline);
/* Commits staged residency removals, if any; additions are never staged. */
void doe_mtl_context_commit_removals(doe_mtl_context *context);
bool doe_mtl_buffer_initialized(const doe_mtl_commands *commands,
    const doe_mtl_buffer *buffer);
#endif
