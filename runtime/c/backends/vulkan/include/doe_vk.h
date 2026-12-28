/* SPDX-License-Identifier: MIT */
#ifndef DOE_VK_H
#define DOE_VK_H
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "../../../common/include/doe_outside.h"
#ifdef __cplusplus
extern "C" {
#endif

/* Backend-private C ABI, not a replacement for the public WebGPU ABI.
 * All calls for a context and its objects require caller serialization.
 * Output objects are published only on success. No callbacks are invoked.
 * Pointer arguments are borrowed for the duration of a call unless noted. */
typedef struct doe_vk_context doe_vk_context;
typedef struct doe_vk_buffer doe_vk_buffer;
typedef struct doe_vk_pipeline doe_vk_pipeline;
typedef struct doe_vk_commands doe_vk_commands;

typedef enum doe_vk_status {
    DOE_VK_OK,
    DOE_VK_PENDING,
    DOE_VK_TIMEOUT,
    DOE_VK_INVALID_ARGUMENT,
    DOE_VK_OUT_OF_MEMORY,
    DOE_VK_LOADER_UNAVAILABLE,
    DOE_VK_UNSUPPORTED,
    DOE_VK_NATIVE_FAILURE,
    DOE_VK_DEVICE_LOST,
    DOE_VK_BUSY,
    DOE_VK_INVALID_STATE,
    DOE_VK_SURFACE_OUTDATED,
    DOE_VK_SURFACE_LOST
} doe_vk_status;

typedef struct doe_vk_error {
    doe_vk_status status;
    int32_t native_result;
    const char *operation; /* Static string, never shader-location attribution. */
} doe_vk_error;

enum { DOE_VK_SURFACE_WAYLAND = 1, DOE_VK_SURFACE_XCB = 2, DOE_VK_SURFACE_XLIB = 4 };

enum { DOE_VK_UUID_SIZE = 16 };

/* Physical device plus driver build, copied from core1.1 ID properties. Names,
 * vendor/device numbers and pipeline-cache compatibility UUIDs are not identity. */
typedef struct doe_vk_adapter_identity {
    uint8_t device_uuid[DOE_VK_UUID_SIZE];
    uint8_t driver_uuid[DOE_VK_UUID_SIZE];
} doe_vk_adapter_identity;

typedef enum doe_vk_adapter_selection {
    DOE_VK_SELECT_ORDINAL = 0,
    DOE_VK_SELECT_SOFTWARE,
    DOE_VK_SELECT_IDENTITY,
    DOE_VK_SELECT_HARDWARE,
    DOE_VK_SELECT_HARDWARE_ELSE_SOFTWARE
} doe_vk_adapter_selection;

typedef enum doe_vk_queue_selection {
    DOE_VK_QUEUE_LEGACY = 0, /* Existing compute-only preference; graphics flag remains authoritative. */
    DOE_VK_QUEUE_PREFER_GRAPHICS_COMPUTE,
    DOE_VK_QUEUE_REQUIRE_COMPUTE_ONLY
} doe_vk_queue_selection;

typedef enum doe_vk_sync_selection {
    DOE_VK_SYNC_FENCE_POOL = 0,
    DOE_VK_SYNC_PREFER_TIMELINE
} doe_vk_sync_selection;

/* LEGACY leaves the size of every subgroup to the driver. */
typedef enum doe_vk_subgroup_selection {
    DOE_VK_SUBGROUP_LEGACY = 0, DOE_VK_SUBGROUP_FIXED32_IF_SUPPORTED = 1,
    DOE_VK_SUBGROUP_SUPPRESS_MEMORY256 = 2, DOE_VK_SUBGROUP_SUPPRESS_MEMORY256_OR_SINGLE = 3
} doe_vk_subgroup_selection;
typedef struct doe_vk_options {
    uint32_t adapter_ordinal; /* Used only by exact ORDINAL selection. */
    bool allow_cpu_adapter; /* False by default; software is never GPU evidence. */
    bool require_graphics_queue; /* Select a compute+graphics family or reject. */
    bool enable_shader_demote_if_supported; /* Explicit opt-in; unavailable remains disabled. */
    uint32_t surface_platforms; /* Zero disables WSI; exact required platform bits. */
    /* Zero keeps exact ordinal admission. SOFTWARE explicitly selects the first
     * CPU device and requires allow_cpu_adapter; HARDWARE selects the first
     * non-CPU device; HARDWARE_ELSE_SOFTWARE selects the first non-CPU device,
     * else the first CPU device, and requires allow_cpu_adapter; IDENTITY
     * requires one unique UUID-pair match. Failure never substitutes an ordinal
     * or another selection mode. */
    doe_vk_adapter_selection adapter_selection;
    doe_vk_adapter_identity required_identity; /* Owned value, no borrowed pointer. */
    /* Instance and selected physical device only, for adapter capability and
     * surface queries: no VkDevice or queue is created, the reported caps are
     * those a device context would enable, and doe_vk_context_alive is false. */
    bool adapter_only;
    /* Explicit runtime-lane policy; zero preserves every existing caller.
     * REQUIRE_COMPUTE_ONLY never substitutes a graphics family and cannot
     * coexist with require_graphics_queue or a surface platform. */
    doe_vk_queue_selection queue_selection;
    doe_vk_sync_selection sync_selection;
    doe_vk_subgroup_selection subgroup_selection;
    /* Borrowed for the create call only. When set, the new context shares this
     * live context's loader and VkInstance (reference-counted) instead of
     * loading and creating its own; device selection still runs on that
     * instance. The surface platforms must match the source's. */
    doe_vk_context *share_instance;
    /* Explicit selection: enable VK_KHR_external_memory_fd and
     * VK_KHR_external_semaphore_fd when caps.external_fd_available; see
     * doe_vk_external.h. Unavailable leaves caps.external_fd false. */
    bool enable_external_fd;
    /* Explicit DOE_VK_RESOURCE_* overrides applied after
     * doe_vk_resource_profile_select; zero keeps the adapter default. */
    uint32_t resource_profile_add;
    uint32_t resource_profile_clear;
} doe_vk_options;

/* Per-adapter resource policy bits, chosen once by doe_vk_resource_profile_select
 * (device_selection.c) from the selected adapter's vendorID and memory
 * properties. Zero is the DEFAULT path: one exact-size descriptor pool per
 * dispatch use and host-written buffers in host-cached memory.
 * DESCRIPTOR_BLOCKS (vendorID 0x1002, any driver): dispatch sets come from
 * reusable FREE_DESCRIPTOR_SET context blocks.
 * SHORT_BUNDLES (vendorID 0x1002): when the caller opts into sharing,
 * the native queue caps the requested work items per recording at 16.
 * DEVICE_LOCAL_HOST_WRITES (vendorID 0x1002 and a large CPU-writable
 * device-local heap: the first DEVICE_LOCAL|HOST_VISIBLE|HOST_COHERENT type's
 * heap is at least DOE_VK_DEVICE_LOCAL_HOST_WRITE_HEAP_BYTES): buffers the host
 * only writes prefer that device-local type. Owner decision 2026-10-31 and its
 * evidence: the Vulkan backend AGENTS.md.
 * DESCRIPTOR_REUSE, SUBALLOCATE_4MB and CHUNKED_WC_WRITE remain opt-in
 * candidate policy bits until physical qualification promotes them. */
enum {
    DOE_VK_RESOURCE_DESCRIPTOR_BLOCKS = 1u << 0,
    DOE_VK_RESOURCE_DEVICE_LOCAL_HOST_WRITES = 1u << 1,
    DOE_VK_RESOURCE_DESCRIPTOR_REUSE = 1u << 2,
    DOE_VK_RESOURCE_SUBALLOCATE_4MB = 1u << 3,
    DOE_VK_RESOURCE_CHUNKED_WC_WRITE = 1u << 4,
    DOE_VK_RESOURCE_SHORT_BUNDLES = 1u << 5,
    DOE_VK_RESOURCE_AMD_CANDIDATE = DOE_VK_RESOURCE_DESCRIPTOR_REUSE |
        DOE_VK_RESOURCE_SUBALLOCATE_4MB | DOE_VK_RESOURCE_CHUNKED_WC_WRITE,
    DOE_VK_RESOURCE_ALL_BITS = 0x3fu
};
#define DOE_VK_DEVICE_LOCAL_HOST_WRITE_HEAP_BYTES (UINT64_C(4) << 30)

typedef struct doe_vk_caps {
    uint32_t api_version;
    uint32_t driver_version;
    uint32_t driver_id; /* VkDriverId; vendors have more than one driver. */
    uint32_t vendor_id;
    uint32_t device_id;
    uint32_t resource_profile; /* DOE_VK_RESOURCE_* bits; see above. */
    uint32_t device_type;
    uint32_t adapter_ordinal; /* Actual enumeration index of the selected device. */
    uint32_t queue_family;
    uint32_t queue_flags;
    bool timeline_enabled; /* Actual enabled queue synchronization, not only feature availability. */
    uint32_t subgroup_size, subgroup_stages, subgroup_operations;
    uint32_t subgroup_min_size, subgroup_max_size, subgroup_required_stages;
    uint32_t max_compute_workgroup_subgroups;
    bool subgroup_size_control, subgroup_extended_types;
    uint32_t timestamp_valid_bits;
    char device_name[256];
    uint32_t max_workgroup_count[3];
    uint32_t max_workgroup_size[3];
    uint32_t max_workgroup_invocations;
    uint32_t max_storage_buffer_range;
    uint32_t max_uniform_buffer_range;
    uint64_t storage_offset_alignment;
    uint64_t uniform_offset_alignment;
    bool robust_buffer_access;
    /* VK_EXT_robustness2 robustBufferAccess2 enabled, not merely advertised, with a
     * storage range alignment of at most 4: buffer accesses are bounded by the
     * bound descriptor range (zero loads, discarded stores out of range). */
    bool robust_buffer_access2;
    bool variable_pointers_storage, variable_pointers; /* Optional queried/enabled core1.1 features. */
    bool shader_f16; /* Enabled arithmetic and 16-bit storage/uniform buffers. */
    bool software_adapter;
    uint32_t max_workgroup_storage_size;
    uint32_t max_bind_groups;
    uint32_t max_bindings_per_group;
    uint32_t max_storage_buffers_per_stage, max_storage_buffers_per_layout;
    uint32_t max_uniform_buffers_per_stage;
    uint32_t max_sampled_textures_per_stage;
    uint32_t max_storage_textures_per_stage;
    uint32_t max_samplers_per_stage;
    uint32_t max_texture_dimension_1d;
    uint32_t max_texture_dimension_2d;
    uint32_t max_texture_dimension_3d;
    uint32_t max_texture_array_layers;
    float timestamp_period_ns;
    uint32_t max_vertex_input_bindings;
    uint32_t max_vertex_input_attributes;
    uint32_t max_vertex_input_binding_stride;
    uint32_t max_vertex_input_attribute_offset;
    uint32_t max_vertex_output_components;
    uint32_t max_fragment_input_components;
    bool shader_demote_to_helper_invocation; /* Enabled, not merely advertised. */
    uint32_t surface_platforms; /* Enabled with swapchain-maintenance1, not discovery only. */
    /* Enabled fullDrawIndexUint32, not merely advertised. Without it, uint32
     * index draws reject because larger index values exceed the native limit. */
    bool full_draw_index_uint32;
    /* Enabled imageCubeArray, not merely advertised. Without it cube-array views
     * and SampledCubeArray shaders are rejected. */
    bool image_cube_array;
    /* VK_KHR_maintenance5 (with VK_KHR_dynamic_rendering) successfully enabled,
     * including the default PointSize of 1.0 for native vertex shader imports. */
    bool maintenance5;
    doe_vk_adapter_identity identity;
    /* Actual native color-attachment count limit (pipelines and passes are also
     * bounded by DOE_VK_MAX_COLOR_ATTACHMENTS). */
    uint32_t max_color_attachments;
    /* Core1.1 maxMemoryAllocationSize: the largest single allocation, so the
     * largest buffer this owner can back with one dedicated memory object. */
    uint64_t max_memory_allocation_size;
    uint64_t max_buffer_size; /* At most one allocation, and VK_KHR_maintenance4's maxBufferSize. */
    /* Enabled independentBlend, not merely advertised. Without it every color
     * slot of one pipeline must use identical blend and write-mask state. */
    bool independent_blend;
    /* Queried and enabled optional stage/output features, not API-version assumptions. */
    bool shader_clip_distance, geometry_shader, dual_source_blend;
    /* Enabled samplerAnisotropy and the native maxSamplerAnisotropy; zero/false
     * when the feature is absent, so anisotropic samplers then reject. */
    bool sampler_anisotropy;
    float max_sampler_anisotropy;
    /* Enabled shaderStorageImageExtendedFormats (SPIR-V StorageImageExtendedFormats,
     * e.g. rg32 storage formats), not merely advertised. */
    bool storage_image_extended_formats;
    /* Enabled shaderStorageImage{Read,Write}WithoutFormat: SPIR-V has no BGRA
     * image format, so a bgra8unorm storage image is declared without one. */
    bool storage_image_read_without_format, storage_image_write_without_format;
    /* Enabled fragmentStoresAndAtomics: fragment-stage storage writes. Vertex-stage
     * stores stay disabled. */
    bool fragment_stores_and_atomics;
    /* Enabled drawIndirectFirstInstance: guarded indirect draws may then admit a
     * nonzero firstInstance when the render indirect request asks for it. */
    bool draw_indirect_first_instance;
    /* Enabled depthClamp: pipelines may disable depth clipping (unclipped_depth),
     * clamping depth to the viewport range instead. */
    bool depth_clamp;
    /* Enabled VK_EXT_depth_clip_enable next to depthClamp: every pipeline clamps
     * depth, also a fragment's own, to the viewport range, and clips or not. */
    bool depth_clip_enable;
    /* Enabled textureCompressionBC: BC formats report format caps only then. */
    bool texture_compression_bc;
    bool texture_compression_etc2, texture_compression_astc;
    /* Enabled sampleRateShading: fragment shaders may read sample_index and use
     * per-sample interpolation (SPIR-V SampleRateShading). */
    bool sample_rate_shading;
    /* Enabled depthBiasClamp: pipelines may clamp a nonzero depth bias. */
    bool depth_bias_clamp;
    /* Both fd extensions exist, SYNC_FD semaphores are importable and exportable,
     * and an optimal BGRA8 attachment image is importable from OPAQUE_FD memory.
     * Discovery only; no extension is enabled by it. */
    bool external_fd_available;
    /* Selected (enable_external_fd) and successfully enabled with resolved entry points. */
    bool external_fd;
} doe_vk_caps;

/* One owned reference on success. Objects retain their creating context. */
doe_vk_status doe_vk_context_create(const doe_vk_options *options,
                                    doe_vk_context **out, doe_vk_error *error);
doe_vk_status doe_vk_context_retain(doe_vk_context *context);
void doe_vk_context_release(doe_vk_context *context);
bool doe_vk_context_alive(const doe_vk_context *context);
doe_vk_status doe_vk_context_caps(const doe_vk_context *context, doe_vk_caps *out);

/* Usage bits intentionally match the retained Vulkan buffer contract. */
enum {
    DOE_VK_BUFFER_COPY_SRC = 1,
    DOE_VK_BUFFER_COPY_DST = 2,
    DOE_VK_BUFFER_UNIFORM = 16,
    DOE_VK_BUFFER_INDEX = 64,
    DOE_VK_BUFFER_STORAGE = 32,
    DOE_VK_BUFFER_VERTEX = 128,
    DOE_VK_BUFFER_INDIRECT = 256
};
/* HOST prefers host-cached memory for host reads. HOST_DEVICE_LOCAL keeps the
 * same persistent coherent mapping for buffers the host only writes; it prefers
 * device-local memory with the DEVICE_LOCAL_HOST_WRITES profile bit and
 * host-cached memory otherwise. DEVICE has no host mapping. */
typedef enum doe_vk_memory_kind {
    DOE_VK_MEMORY_HOST,
    DOE_VK_MEMORY_DEVICE,
    DOE_VK_MEMORY_HOST_DEVICE_LOCAL
} doe_vk_memory_kind;
doe_vk_status doe_vk_buffer_create(doe_vk_context *context, uint64_t size,
    uint32_t usage, doe_vk_memory_kind memory, doe_vk_buffer **out, doe_vk_error *error);
doe_vk_status doe_vk_buffer_retain(doe_vk_buffer *buffer);
void doe_vk_buffer_release(doe_vk_buffer *buffer);
/* destroy(): frees buffer and memory now, or when the last recorded use ends,
 * while references stay valid. Later uses and host access are INVALID_STATE. */
doe_vk_status doe_vk_buffer_evict(doe_vk_buffer *buffer);
uint64_t doe_vk_buffer_size(const doe_vk_buffer *buffer);
/* A submitted recording still uses the buffer, so host access is BUSY. */
bool doe_vk_buffer_busy(const doe_vk_buffer *buffer);
/* Host memory is required coherent and initialized to zero on creation.
 * Device memory requires explicit fill/copy before reading, as enforced upstream.
 * Host accesses refuse buffers retained by recorded or unresolved GPU commands.
 * Terminal failed submissions poison participating buffer contents. Read/record
 * rejects them until a full host write initializes the allocation; device-local
 * buffers must be replaced. Partial writes cannot make failed output successful. */
doe_vk_status doe_vk_buffer_write(doe_vk_buffer *buffer, uint64_t offset,
    const void *bytes, size_t size);
doe_vk_status doe_vk_buffer_read(doe_vk_buffer *buffer, uint64_t offset,
    void *bytes, size_t size);
/* The persistent coherent host range under the same admission as a read. The
 * pointer stays valid until the buffer's last release; callers keep it only
 * while their own state forbids GPU use of the buffer (for example a mapping). */
doe_vk_status doe_vk_buffer_host_range(doe_vk_buffer *buffer, uint64_t offset,
    size_t size, const void **out);
/* The same range for an application to write and read back. Only cached memory
 * serves both: reading write-combined memory is very slow. */
bool doe_vk_buffer_host_write_lendable(const doe_vk_buffer *buffer);
doe_vk_status doe_vk_buffer_host_write_range(doe_vk_buffer *buffer, uint64_t offset,
    size_t size, void **out);

typedef enum doe_vk_binding_kind {
    DOE_VK_BINDING_UNIFORM,
    DOE_VK_BINDING_STORAGE,
    DOE_VK_BINDING_SAMPLED_TEXTURE,
    DOE_VK_BINDING_STORAGE_TEXTURE,
    DOE_VK_BINDING_SAMPLER,
    /* Same Vulkan descriptor as STORAGE. Only use when shader admission
     * proves this binding is read-only. Otherwise keep STORAGE. */
    DOE_VK_BINDING_READ_ONLY_STORAGE
} doe_vk_binding_kind;
typedef struct doe_vk_binding_layout {
    uint32_t group;
    uint32_t binding;
    doe_vk_binding_kind kind;
} doe_vk_binding_layout;
typedef struct doe_vk_buffer_binding {
    doe_vk_buffer *buffer;
    uint64_t offset;
    uint64_t size;
} doe_vk_buffer_binding;
/* Compiler-validated SPIR-V only; runtime does not infer shader meaning.
 * Layout order defines binding order at dispatch. Groups and slots may be sparse.
 * SPIR-V and entrypoint are consumed synchronously, not borrowed by pipeline. */
doe_vk_status doe_vk_pipeline_create(doe_vk_context *context,
    const uint32_t *spirv, size_t word_count, const char *entrypoint,
    const doe_vk_binding_layout *layout, size_t binding_count,
    doe_vk_pipeline **out, doe_vk_error *error);
/* Explicit size is compiler/frontend policy, never inferred by the backend.
 * Zero preserves native default. Nonzero requires enabled subgroup size control. */
doe_vk_status doe_vk_pipeline_create_with_subgroup(doe_vk_context *context,
    const uint32_t *spirv, size_t word_count, const char *entrypoint,
    const doe_vk_binding_layout *layout, size_t binding_count, uint32_t required_subgroup_size,
    doe_vk_pipeline **out, doe_vk_error *error);
/* Exact 4-byte-aligned push extent, participates in pipeline identity: at most
 * DOE_VK_COMPUTE_IMMEDIATE_BYTES (128, Vulkan's guaranteed push-constant range;
 * WebGPU immediates stay within 64, the rest is the native snapshot's write
 * marks) and the device's maxPushConstantsSize. Graphics pipelines take 64. */
#define DOE_VK_COMPUTE_IMMEDIATE_BYTES 128u
doe_vk_status doe_vk_pipeline_create_with_immediates(doe_vk_context *context,
    const uint32_t *spirv, size_t word_count, const char *entrypoint,
    const doe_vk_binding_layout *layout, size_t binding_count, uint32_t required_subgroup_size,
    uint32_t immediate_bytes, doe_vk_pipeline **out, doe_vk_error *error);
/* As above; when caller blobs are enabled and blob is non-NULL, a new native
 * pipeline uses a temporary driver cache seeded from blob->loaded and returns a
 * fresh envelope in blob->produced only if nothing compatible was loaded.
 * Memory reuse of an identical pipeline neither loads nor produces bytes.
 * `outside` is for vkCreateComputePipelines. */
struct doe_vk_pipeline_blob;
doe_vk_status doe_vk_pipeline_create_blob(doe_vk_context *context,
    const uint32_t *spirv, size_t word_count, const char *entrypoint,
    const doe_vk_binding_layout *layout, size_t binding_count, uint32_t required_subgroup_size,
    uint32_t immediate_bytes, struct doe_vk_pipeline_blob *blob, const doe_outside *outside,
    doe_vk_pipeline **out, doe_vk_error *error);
doe_vk_status doe_vk_commands_set_immediates(doe_vk_commands *commands,
    doe_vk_pipeline *pipeline, const void *bytes, uint32_t size);
doe_vk_status doe_vk_pipeline_retain(doe_vk_pipeline *pipeline);
void doe_vk_pipeline_release(doe_vk_pipeline *pipeline);

/* Commands are one-shot. Recording retains buffers/pipelines immediately.
 * A command failure poisons the recording: discard it, never partially submit.
 * Submit preserves ownership even when completion becomes uncertain.
 * Release returns BUSY for pending/unknown execution and leaves pointer live.
 * Timeout stops waiting only. Wait/poll again, then release terminal commands.
 * Every caller must settle and release commands before releasing its final handle. */
doe_vk_status doe_vk_commands_create(doe_vk_context *context,
    doe_vk_commands **out, doe_vk_error *error);
doe_vk_status doe_vk_commands_copy(doe_vk_commands *commands,
    doe_vk_buffer *source, uint64_t source_offset, doe_vk_buffer *destination,
    uint64_t destination_offset, uint64_t size);
doe_vk_status doe_vk_commands_fill(doe_vk_commands *commands,
    doe_vk_buffer *destination, uint64_t offset, uint64_t size, uint32_t value);
doe_vk_status doe_vk_commands_dispatch(doe_vk_commands *commands,
    doe_vk_pipeline *pipeline, const doe_vk_buffer_binding *bindings,
    size_t binding_count, uint32_t x, uint32_t y, uint32_t z);
doe_vk_status doe_vk_commands_submit(doe_vk_commands *commands, doe_vk_error *error);
doe_vk_status doe_vk_commands_wait(doe_vk_commands *commands,
    uint64_t timeout_ns, doe_vk_error *error);
doe_vk_status doe_vk_commands_poll(doe_vk_commands *commands, doe_vk_error *error);
/* Establish queue idleness after an uncertain submission failure. This has no
 * timeout and may block. The original submission failure remains a failure. */
doe_vk_status doe_vk_commands_recover(doe_vk_commands *commands, doe_vk_error *error);
doe_vk_status doe_vk_commands_release(doe_vk_commands *commands);
/* Reusable recording for the Doe compute-program extension. Created without
 * one-time-submit; the first submit ends recording. After proven successful
 * completion the recording is READY and may be submitted again: each submission
 * re-acquires its buffer uses (so buffers can be mapped between runs), rejects
 * poisoned buffer contents and re-arms its own fence. Failure stays terminal.
 * Copy, fill, direct buffer dispatch and self-contained timestamp queries are
 * admitted: every query index a recording writes or resolves must be reset
 * earlier in the same recording, otherwise seal/submit rejects it. Pool
 * ownership is released at seal and when vkQueueSubmit accepts each run, and
 * every resubmission re-acquires it (BUSY while another recording owns the
 * pool) after checking pool content health; the accepted run publishes the
 * indices the recording reset or wrote, and failure poisons the pool. Recordings holding
 * texture, render or surface state reject at submit.
 * retain adds a holder (one per pending submission); release keeps the existing
 * BUSY rule for in-flight work. drop releases a holder that does not own
 * completion: while another holder remains it never waits or reports BUSY. */
doe_vk_status doe_vk_commands_create_reusable(doe_vk_context *context,
    doe_vk_commands **out, doe_vk_error *error);
/* Ends a reusable recording without submitting it and drops its buffer uses and
 * query-pool ownership, so hosts may write or map buffers and other submissions
 * may use the pools before the first run. READY afterwards. */
doe_vk_status doe_vk_commands_seal(doe_vk_commands *commands, doe_vk_error *error);
doe_vk_status doe_vk_commands_retain(doe_vk_commands *commands);
doe_vk_status doe_vk_commands_drop(doe_vk_commands *commands);
/* Completion waiting outside the context's serialization (owner authorized 2026-10-24: async submit A+B, D2, fence-wait completion; futures later; reconfirmed after the section 7 risk review).
 * hold adds a fence-only holder to one-shot or reusable commands, released by
 * unhold, so the fence outlives a concurrent settle. The holder never keeps
 * the recorded resource uses: the last reference releases them at once, and
 * the last unhold then frees the remaining shell. in_flight (serialized) reports a
 * submission the queue accepted and has not yet been observed terminal.
 * block may run unserialized while held: it waits up to timeout_ns for the
 * fence and changes no state; poll or wait (serialized) observes completion. */
/* Discards an unsubmitted recording's work: every texture it touched is
 * poisoned with status (its recorded initialization will never run), then
 * the recording is poisoned; release frees it. */
void doe_vk_commands_abandon(doe_vk_commands *commands, doe_vk_status status);
doe_vk_status doe_vk_commands_hold(doe_vk_commands *commands);
void doe_vk_commands_unhold(doe_vk_commands *commands);
bool doe_vk_commands_in_flight(const doe_vk_commands *commands);
/* The recording was handed to the queue, whatever came of it since. */
bool doe_vk_commands_attempted(const doe_vk_commands *commands);

/* Host writes to buffers that submitted work may still use. They wait in call
 * order and are recorded together at the head of a later recording. While a
 * write waits, its destination is busy for host access. Adding fails without
 * changing earlier writes. Recording keeps the list, so a recording that is
 * dropped loses nothing; clear it once the queue took the recording. */
typedef struct doe_vk_writes doe_vk_writes;
doe_vk_status doe_vk_writes_create(doe_vk_context *context, doe_vk_writes **out, doe_vk_error *error);
void doe_vk_writes_release(doe_vk_writes *writes);
doe_vk_status doe_vk_writes_add(doe_vk_writes *writes, doe_vk_buffer *destination,
    uint64_t offset, const void *bytes, size_t size, doe_vk_error *error);
size_t doe_vk_writes_count(const doe_vk_writes *writes);
uint64_t doe_vk_writes_bytes(const doe_vk_writes *writes);
doe_vk_status doe_vk_writes_record(const doe_vk_writes *writes, doe_vk_commands *commands, doe_vk_error *error);
void doe_vk_writes_clear(doe_vk_writes *writes);
doe_vk_status doe_vk_commands_block(const doe_vk_commands *commands, uint64_t timeout_ns);
const char *doe_vk_status_name(doe_vk_status status);
#ifdef __cplusplus
}
#endif
#endif
