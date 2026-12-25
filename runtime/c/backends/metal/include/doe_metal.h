/* SPDX-License-Identifier: MIT */
#ifndef DOE_METAL_H
#define DOE_METAL_H
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "../../../common/include/doe_outside.h"
#ifdef __cplusplus
extern "C" {
#endif

/* Backend-private native boundary, not the WebGPU object/reference authority.
 * Calls for a context and its objects require caller serialization. A live owned
 * reference covers every call. Inputs are borrowed for the call; constructors
 * leave *out unchanged on failure. No foreign callbacks or implicit GPU waits. */
typedef struct doe_mtl_context doe_mtl_context;
typedef struct doe_mtl_buffer doe_mtl_buffer;
typedef struct doe_mtl_pipeline doe_mtl_pipeline;
typedef struct doe_mtl_commands doe_mtl_commands;

typedef enum doe_mtl_status {
    DOE_MTL_OK,
    DOE_MTL_PENDING,
    DOE_MTL_COMPLETION_UNKNOWN,
    DOE_MTL_INVALID_ARGUMENT,
    DOE_MTL_OUT_OF_MEMORY,
    DOE_MTL_LOADER_UNAVAILABLE,
    DOE_MTL_UNSUPPORTED,
    DOE_MTL_NATIVE_FAILURE,
    DOE_MTL_INVALID_STATE,
    DOE_MTL_BUSY,
    DOE_MTL_RANGE,
    DOE_MTL_ALIGNMENT,
    DOE_MTL_DEVICE_MISMATCH,
    DOE_MTL_UNINITIALIZED,
    DOE_MTL_EXECUTION_FAILED
} doe_mtl_status;

typedef struct doe_mtl_error {
    doe_mtl_status status;
    int64_t native_code;
    const char *operation; /* Static name; no invented shader attribution. */
    char message[256];
} doe_mtl_error;

typedef struct doe_mtl_dimensions { uint32_t x, y, z; } doe_mtl_dimensions;
typedef struct doe_mtl_caps {
    uint64_t max_buffer_length;
    uint64_t max_threadgroup_memory_length;
    uint64_t max_threads_per_dimension[3];
    uint32_t max_threads_per_workgroup; /* Queried family envelope; PSO total checked separately. */
    char device_name[256];
    /* Adapter identity: PCI vendor from the device-name trademark (Metal reports
     * no vendor ID), unified memory as reported, and the highest supported
     * Metal3/Common family name; empty when no family is admitted. */
    uint32_t vendor_id;
    bool unified_memory;
    char architecture[16];
    uint32_t max_texture_1d, max_texture_2d, max_texture_3d, max_texture_layers;
    bool bc_texture_compression;
    bool texture_swizzle;
    bool primitive_index, dual_source_blending; /* Actual family admission, not target syntax support. */
    bool subgroups; /* Conservative Apple7+ complete native SIMD/quad operation envelope. */
    uint32_t subgroup_min_size, subgroup_max_size;
    bool etc2_texture_compression, astc_texture_compression, astc_sliced_3d;
    bool float32_filterable, float32_blendable, rg11b10_renderable;
    bool bgra8unorm_storage, texture_formats_tier1, texture_formats_tier2;
    uint32_t sample_count_mask; /* Bit log2(count), native queried counts 1..16. */
    /* Published family envelope (Metal feature set tables): fragment input
     * scalar components, total render-target bytes per pixel sample (Mac
     * families list no limit; 8 targets x 16 bytes is the largest WebGPU cost)
     * and texture argument-table entries per function. Zero when unknown. */
    uint32_t max_fragment_input_components, max_color_bytes_per_sample, max_texture_arguments;
    bool depth24_stencil8, separate_depth_stencil;
    bool depth_resolve, stencil_resolve, store_and_resolve, multisample_array;
    uint32_t max_visibility_offset;
    bool counting_visibility;
    bool timeline_enabled; /* Real per-context shared event, explicitly requested. */
    bool shared_surface_import; /* Loaded IOSurface APIs and selected device texture selector. */
    bool timestamp_stage, timestamp_blit;
    float timestamp_period_ns; /* Paired CPU(ns)/GPU clock calibration; zero means unavailable. */
} doe_mtl_caps;

/* Compile an MSL library without inventing an entry or pipeline; no retained PSO.
 * Used by the native-source module contract to report syntax errors at creation. */
doe_mtl_status doe_mtl_shader_validate(doe_mtl_context *, const char *, size_t, doe_mtl_error *);
doe_mtl_status doe_mtl_context_create(doe_mtl_context **out, doe_mtl_error *error);
/* Before publishing resources: prefer a real shared-event timeline when supported.
 * No API/selector support keeps ordinary command completion; native errors fail. */
doe_mtl_status doe_mtl_context_prefer_timeline(doe_mtl_context *context, doe_mtl_error *error);
doe_mtl_status doe_mtl_context_retain(doe_mtl_context *context);
void doe_mtl_context_release(doe_mtl_context *context);
doe_mtl_status doe_mtl_context_caps(const doe_mtl_context *context, doe_mtl_caps *out);
/* Native handles below are borrowed only. Do not release them, change their
 * state, or submit work using them behind this owner's lifetime bookkeeping. */
void *doe_mtl_context_device(const doe_mtl_context *context);

typedef enum doe_mtl_memory { DOE_MTL_SHARED, DOE_MTL_PRIVATE } doe_mtl_memory;
/* Shared allocations are zero-initialized. Private allocations need a full
 * recorded fill/copy before use. The WebGPU owner still owns usage/map policy. */
doe_mtl_status doe_mtl_buffer_create(doe_mtl_context *context, uint64_t size,
    doe_mtl_memory memory, doe_mtl_buffer **out, doe_mtl_error *error);
doe_mtl_status doe_mtl_buffer_retain(doe_mtl_buffer *buffer);
/* A second owner of source's native allocation on another context of the same
 * Metal device. Source must be initialized, live and without unretired uses.
 * The alias holds its own native reference and its own use chain; neither
 * owner may write the allocation afterwards (callers enforce that). */
doe_mtl_status doe_mtl_buffer_alias(doe_mtl_context *context, doe_mtl_buffer *source,
    doe_mtl_buffer **out, doe_mtl_error *error);
/* A new Shared allocation on source's context holding source's bytes. For a
 * source nobody writes (an alias or an aliased buffer): the bytes are read
 * directly, so commands still reading source do not block the copy. */
doe_mtl_status doe_mtl_buffer_private_copy(doe_mtl_buffer *source, doe_mtl_buffer **out,
    doe_mtl_error *error);
/* A buffer's Shared allocation held outside any buffer object, so it outlives
 * the buffer and its context. NULL unless source is live and initialized. Any
 * context on the same Metal device may read it, wrap it and release it; nobody
 * may write it. */
void *doe_mtl_buffer_allocation_retain(doe_mtl_buffer *source);
void doe_mtl_allocation_release(doe_mtl_context *context, void *allocation);
const void *doe_mtl_allocation_contents(doe_mtl_context *context, void *allocation);
doe_mtl_status doe_mtl_buffer_from_allocation(doe_mtl_context *context, void *allocation, size_t size,
    doe_mtl_buffer **out, doe_mtl_error *error);
/* Where Metal has MTLResidencySet (macOS 15+), puts the live allocations of
 * buffers into the queue's residency set and commits it once, wiring their
 * memory now rather than in the host writes that fill them or the first
 * command buffer that uses them. NULL entries, other contexts' buffers,
 * evicted and already resident ones are skipped. The commit is synchronous,
 * so callers use it while preparing work, never on submission. Releasing or
 * evicting a resident allocation removes it; the next submission (or a large
 * enough total of removals) commits that. */
void doe_mtl_context_make_resident(doe_mtl_context *context,
    doe_mtl_buffer *const *buffers, size_t count);
void doe_mtl_buffer_release(doe_mtl_buffer *buffer);
uint64_t doe_mtl_buffer_size(const doe_mtl_buffer *buffer);
/* WebGPU destroy(): releases the native allocation at once, or when the
 * recording that still owns the buffer retires (unknown completion keeps it).
 * Later recording and host access fail; the object itself stays valid. */
doe_mtl_status doe_mtl_buffer_evict(doe_mtl_buffer *buffer);
void *doe_mtl_buffer_native(const doe_mtl_buffer *buffer);
/* Host accesses reject every recorded or unresolved GPU use. Failed GPU work
 * poisons contents; only a full host rewrite (shared) or replacement (private)
 * recovers them. Read outputs are untouched on any failure. */
doe_mtl_status doe_mtl_buffer_write(doe_mtl_buffer *buffer, uint64_t offset,
    const void *bytes, size_t size);
/* As doe_mtl_buffer_write, for a range that no recorded or submitted work
 * uses, in a buffer whose other ranges may be in use. The caller knows that. */
doe_mtl_status doe_mtl_buffer_write_unused(doe_mtl_buffer *buffer, uint64_t offset,
    const void *bytes, size_t size);
/* CPU copy between two idle shared buffers of one context. ready changes
 * nothing and accepts exactly what doe_mtl_commands_copy accepts, minus any
 * buffer an uncommitted or unretired command still uses. */
bool doe_mtl_buffer_host_copy_ready(const doe_mtl_buffer *source, uint64_t source_offset,
    const doe_mtl_buffer *destination, uint64_t destination_offset, uint64_t size);
doe_mtl_status doe_mtl_buffer_host_copy(doe_mtl_buffer *source, uint64_t source_offset,
    doe_mtl_buffer *destination, uint64_t destination_offset, uint64_t size);
doe_mtl_status doe_mtl_buffer_read(doe_mtl_buffer *buffer, uint64_t offset,
    void *bytes, size_t size);
/* The shared allocation's host range under exactly the admission of a read.
 * The pointer stays valid until the buffer's last release; callers keep it only
 * while their own state forbids GPU use of the buffer (for example a mapping). */
doe_mtl_status doe_mtl_buffer_host_range(doe_mtl_buffer *buffer, uint64_t offset,
    size_t size, const void **out);
/* Writable Shared storage with the same CPU/GPU exclusion, initialized/healthy
 * contents and untouched-output failure rules. This is not a const read cast. */
doe_mtl_status doe_mtl_buffer_host_write_range(doe_mtl_buffer *buffer, uint64_t offset,
    size_t size, void **out);

/* The size table holds one uint32 bound length per buffer slot. Immediate data
 * follows it at DOE_MTL_IMMEDIATE_OFFSET and a draw's depth range at
 * DOE_MTL_DEPTH_RANGE_OFFSET, in the same setBytes payload, so neither ever
 * occupies a buffer slot of its own. */
enum { DOE_MTL_BUFFER_SLOTS = 31, DOE_MTL_IMMEDIATE_OFFSET = 128, DOE_MTL_IMMEDIATE_BYTES = 64,
    DOE_MTL_DEPTH_RANGE_OFFSET = DOE_MTL_IMMEDIATE_OFFSET + DOE_MTL_IMMEDIATE_BYTES };
/* Compiler/native validation owns shader meaning, layout, usage and robust
 * access. This primitive consumes validated MSL, never WGSL or source patterns.
 * workgroup is the compiler-resolved size, with no guessed fallback.
 * sizes_slot is UINT32_MAX if unused; otherwise the compiler-selected slot
 * receives uint32_t bound lengths as in the retained checked Metal bridge,
 * followed by any immediate data at DOE_MTL_IMMEDIATE_OFFSET. */
typedef struct doe_mtl_pipeline_desc {
    const char *msl;
    size_t msl_length;
    const char *entrypoint;
    doe_mtl_dimensions workgroup;
    uint32_t sizes_slot;
    const doe_outside *outside; /* For Metal's compiler. */
} doe_mtl_pipeline_desc;
doe_mtl_status doe_mtl_pipeline_create(doe_mtl_context *context,
    const doe_mtl_pipeline_desc *desc, doe_mtl_pipeline **out, doe_mtl_error *error);
doe_mtl_status doe_mtl_pipeline_retain(doe_mtl_pipeline *pipeline);
void doe_mtl_pipeline_release(doe_mtl_pipeline *pipeline);
void *doe_mtl_pipeline_native(const doe_mtl_pipeline *pipeline);

/* Borrowed only during recording; backend snapshots bytes before native encoding.
 * Nonempty immediates require the pipeline stage's size table, which carries
 * them at DOE_MTL_IMMEDIATE_OFFSET. */
typedef struct doe_mtl_immediate_binding {
    const void *bytes;
    uint32_t size;
} doe_mtl_immediate_binding;

typedef struct doe_mtl_buffer_binding {
    uint32_t slot;
    doe_mtl_buffer *buffer;
    uint64_t offset;
    uint64_t size;
} doe_mtl_buffer_binding;

/* Commands are one-shot. Native command buffers use unretained references;
 * this backend retains the actual buffers/pipelines through terminal status.
 * Buffers have one unresolved recording owner, including unsubmitted commands.
 * A recording failure poisons the entire command: release, never partial submit.
 * Terminal errors authorize retirement, NOT successful readback. Pending/unknown
 * release returns BUSY and does not consume the command pointer. No cancellation
 * API pretends to establish GPU completion. Settle and release every command. */
doe_mtl_status doe_mtl_commands_create(doe_mtl_context *context,
    doe_mtl_commands **out, doe_mtl_error *error);
doe_mtl_status doe_mtl_commands_copy(doe_mtl_commands *commands,
    doe_mtl_buffer *source, uint64_t source_offset, doe_mtl_buffer *destination,
    uint64_t destination_offset, uint64_t size, doe_mtl_error *error);
/* The two halves of doe_mtl_commands_copy, for copies that share one pass.
 * admit takes the leases and changes nothing else: from then on the recording
 * owns both buffers. Every admitted copy must be encoded, in order, before
 * anything else is recorded. */
typedef struct {
    doe_mtl_buffer *source;
    uint64_t source_offset;
    doe_mtl_buffer *destination;
    uint64_t destination_offset, size;
} doe_mtl_buffer_copy;
doe_mtl_status doe_mtl_commands_admit_copy(doe_mtl_commands *commands,
    const doe_mtl_buffer_copy *copy, doe_mtl_error *error);
doe_mtl_status doe_mtl_commands_encode_copies(doe_mtl_commands *commands,
    const doe_mtl_buffer_copy *copies, size_t count, doe_mtl_error *error);
doe_mtl_status doe_mtl_commands_fill(doe_mtl_commands *commands,
    doe_mtl_buffer *destination, uint64_t offset, uint64_t size, uint8_t value,
    doe_mtl_error *error);
doe_mtl_status doe_mtl_commands_dispatch(doe_mtl_commands *commands,
    doe_mtl_pipeline *pipeline, const doe_mtl_buffer_binding *bindings,
    size_t count, doe_mtl_dimensions groups, uint32_t repeat, doe_mtl_error *error);
doe_mtl_status doe_mtl_commands_submit(doe_mtl_commands *commands, doe_mtl_error *error);
doe_mtl_status doe_mtl_commands_poll(doe_mtl_commands *commands, doe_mtl_error *error);
/* Blocking native wait, not a bounded operational timeout. Unknown retains all
 * obligations. Poll is the nonblocking primitive for the shared future owner. */
doe_mtl_status doe_mtl_commands_wait(doe_mtl_commands *commands, doe_mtl_error *error);
doe_mtl_status doe_mtl_commands_release(doe_mtl_commands *commands);
const char *doe_mtl_status_name(doe_mtl_status status);
#ifdef __cplusplus
}
#endif
#endif
