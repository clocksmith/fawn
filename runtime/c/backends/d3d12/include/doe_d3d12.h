/* SPDX-License-Identifier: MIT */
#ifndef DOE_D3D12_H
#define DOE_D3D12_H
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif

/* Private backend ABI, not WebGPU validation or a provider-selection policy.
 * Serialize every call for a context and its objects, except read-only block
 * under an acquired wait lease. No callbacks are invoked.
 * Inputs are borrowed for the call. Constructors leave *out unchanged on failure.
 * Context destruction is explicit and refuses outstanding objects/submissions. */
typedef struct doe_dx_context doe_dx_context;
typedef struct doe_dx_buffer doe_dx_buffer;
typedef struct doe_dx_pipeline doe_dx_pipeline;
typedef struct doe_dx_commands doe_dx_commands;
typedef struct doe_dx_wait_record doe_dx_wait_record;
typedef struct doe_dx_wait_lease {
    doe_dx_context *context;
    doe_dx_wait_record *record;
} doe_dx_wait_lease;

typedef enum doe_dx_status {
    DOE_DX_OK,
    DOE_DX_PENDING,
    DOE_DX_COMPLETION_UNKNOWN,
    DOE_DX_INVALID_ARGUMENT,
    DOE_DX_INVALID_STATE,
    DOE_DX_RANGE,
    DOE_DX_ALIGNMENT,
    DOE_DX_OUT_OF_MEMORY,
    DOE_DX_UNAVAILABLE,
    DOE_DX_UNSUPPORTED,
    DOE_DX_NATIVE_FAILURE,
    DOE_DX_DEVICE_LOST,
    DOE_DX_DEVICE_MISMATCH,
    DOE_DX_BUSY,
    DOE_DX_UNINITIALIZED
} doe_dx_status;

typedef struct doe_dx_error {
    doe_dx_status status;
    int32_t native_code; /* HRESULT or Win32 error, identified by operation. */
    const char *operation; /* Static string. */
} doe_dx_error;

typedef enum doe_dx_adapter_selection {
    DOE_DX_SELECT_ORDINAL = 0, DOE_DX_SELECT_WARP = 1, DOE_DX_SELECT_LUID = 2, DOE_DX_SELECT_HARDWARE = 3
} doe_dx_adapter_selection;
#define DOE_DX_NO_ADAPTER_ORDINAL UINT32_MAX
typedef struct doe_dx_adapter_identity {
    uint32_t luid_low;
    int32_t luid_high;
    bool software_adapter;
} doe_dx_adapter_identity;
typedef struct doe_dx_options {
    uint32_t adapter_ordinal; /* Exact DXGI ordinal, no adapter fallback. */
    bool allow_software_adapter;
    /* Zero preserves exact ordinal selection. WARP explicitly selects the CPU
     * renderer and requires allow_software_adapter=true and adapter_ordinal=0.
     * No unavailable selection falls back to another adapter. */
    /* HARDWARE scans past software entries, then selects the first hardware
     * identity exactly. Requires ordinal0; device/open failure never retries. */
    doe_dx_adapter_selection adapter_selection;
    /* LUID requires ordinal0 and matches both words and software identity.
     * Other selectors require this record zeroed; software still needs opt-in. */
    doe_dx_adapter_identity adapter_identity;
} doe_dx_options;

/* Raw SDK query facts plus the backend's admitted implementation bounds.
 * No field establishes WebGPU feature/core admission, current free memory,
 * allocation success, or physical qualification. */
typedef struct doe_dx_limits {
    uint32_t max_descriptors, max_static_samplers;
    uint32_t max_cbvs, max_srvs, max_uavs; /* Descriptor-table bounds; UAVs combine all stages. */
    uint32_t max_compute_threads, max_compute_size[3], max_dispatch_groups[3];
    uint32_t max_compute_shared_bytes, uniform_offset_alignment, max_uniform_bytes;
    uint64_t max_buffer_size, max_buffer_allocation_bytes, buffer_allocation_alignment;
} doe_dx_limits;
typedef struct doe_dx_caps {
    uint32_t adapter_ordinal, vendor_id, device_id; /* WARP/LUID use NO_ADAPTER_ORDINAL. */
    uint32_t luid_low;
    int32_t luid_high;
    bool software_adapter;
    char name[256]; /* UTF-8, NUL terminated. */
    doe_dx_adapter_selection adapter_selection;
    bool unified_memory; /* Actual node0 ARCHITECTURE.UMA query. */
    bool shared_texture_import, shared_fence_import; /* SDK import path and shareable queue fence. */
    uint32_t feature_level; /* Highest queried profile among FL11_0..FL12_1. */
    uint32_t resource_binding_tier, resource_heap_tier;
    uint32_t gpu_va_bits_per_resource, gpu_va_bits_per_process;
    uint32_t shader_model; /* Queried up to SM6_2; 0 means query unavailable. */
    bool wave_ops, native_16bit_shader_ops;
    bool texture_compression_bc, depth32float_stencil8; /* Complete queried format contracts. */
    bool texture_compression_bc_sliced_3d, bgra8unorm_storage;
    bool texture_formats_tier1, texture_formats_tier2;
    bool float32_filterable, float32_blendable, rg11b10ufloat_renderable;
    uint32_t wave_lane_count_min, wave_lane_count_max; /* Actual OPTIONS1 facts. */
    uint64_t timestamp_frequency; /* Actual direct-queue ticks per second, never a default. */
    doe_dx_limits limits;
} doe_dx_caps;

doe_dx_status doe_dx_context_create(const doe_dx_options *options,
    doe_dx_context **out, doe_dx_error *error);
/* Exact LUID discovery reads the actual DXGI software flag, then opens and
 * verifies that identity through the ordinary context owner. Never enumerates
 * another adapter or retries after a failed query/device construction. */
doe_dx_status doe_dx_context_create_from_luid(uint32_t low, int32_t high,
    doe_dx_context **out, doe_dx_error *error);
doe_dx_status doe_dx_context_caps(const doe_dx_context *context, doe_dx_caps *out);
/* Nonmutating; no polling, error consumption or completion settlement. */
doe_dx_status doe_dx_context_status(const doe_dx_context *context);
/* Device-opening owner only: creates the long-lived shader-visible descriptor
 * heap and the first UPLOAD buffer heap now, as part of device creation, instead
 * of in the first submission or queue write.
 * Idempotent. Failure keeps its exact status; the caller fails device creation. */
doe_dx_status doe_dx_context_prepare_descriptors(doe_dx_context *context, doe_dx_error *error);
/* Refuses destruction with BUSY until all caller objects have been released and
 * all submissions retired. On BUSY the context remains usable for polling. */
doe_dx_status doe_dx_context_destroy(doe_dx_context *context);
/* A finite native wait; zero only polls. Timeout is PENDING, not completion.
 * Re-signals a failed post-execute signal to establish an ordered retirement
 * point. Unknown completion retains all objects; device loss settles failure. */
doe_dx_status doe_dx_context_poll(doe_dx_context *context, uint32_t wait_ms,
    doe_dx_error *error);

typedef enum doe_dx_memory {
    DOE_DX_DEFAULT, DOE_DX_UPLOAD, DOE_DX_READBACK
} doe_dx_memory;
/* AMD's driver reads size / stride vertices of a buffer view, so a view covers
 * whole strides. A buffer that ends inside its last one needs this much more. */
enum { DOE_DX_VERTEX_MARGIN = 2048 };
/* Upload memory is zero initialized. Default/readback memory requires a full
 * copy before it may be read; a compute shader is not assumed to write all bytes.
 * Default buffers support structured SRV/UAVs; upload/readback are transfer-only.
 * Upload zeros are written by the CPU unless D3D12 zeroed that memory at
 * creation (a new committed resource, or never-placed slots of a heap; Doe never
 * sets CREATE_NOT_ZEROED). */
doe_dx_status doe_dx_buffer_create(doe_dx_context *context, uint64_t size,
    doe_dx_memory memory, doe_dx_buffer **out, doe_dx_error *error);
/* Additive constructor: CPU Map/zero/Unmap of the complete READBACK resource
 * width before publication, including caller-requested physical padding, unless
 * D3D12 zeroed that memory at creation (see doe_dx_buffer_create). No
 * GPU use exists yet; later uses retain ordinary pending/host exclusion.
 * General buffer_create READBACK initialization semantics remain unchanged. */
doe_dx_status doe_dx_buffer_create_readback_zeroed(doe_dx_context *context, uint64_t size,
    doe_dx_buffer **out, doe_dx_error *error);
/* Additive DEFAULT constructor: when size exceeds 1 MiB and D3D12 zeroed the
 * memory at creation (see doe_dx_buffer_create), the buffer is published
 * initialized and *known_zero is true; otherwise it is the ordinary uninitialized DEFAULT buffer and the
 * caller still owns its full initializing copy. No GPU use exists yet. Outputs
 * are written only on success. General buffer_create semantics are unchanged. */
doe_dx_status doe_dx_buffer_create_default_known_zero(doe_dx_context *context, uint64_t size,
    doe_dx_buffer **out, bool *known_zero, doe_dx_error *error);
/* Allocates a committed D3D12_HEAP_FLAG_SHARED DEFAULT buffer in COMMON,
 * initially uninitialized and writable for its one-shot frontend upload copy. */
doe_dx_status doe_dx_buffer_create_shared_uninitialized(doe_dx_context *context,
    uint64_t size, doe_dx_buffer **out_buffer, doe_dx_error *error);
/* Publishes a cross-device NT handle for a fully initialized, retired shared
 * buffer and seals it shared_readonly. Refuses uninitialized or active work. */
doe_dx_status doe_dx_buffer_publish_shared_handle(doe_dx_context *context,
    doe_dx_buffer *buffer, void **out_nt_handle, doe_dx_error *error);
/* Opens an existing shared read-only DEFAULT buffer handle on another context
 * of the same adapter LUID with zero copy and zero extra allocation. */
doe_dx_status doe_dx_buffer_open_shared_readonly(doe_dx_context *context,
    void *nt_handle, uint64_t size, doe_dx_buffer **out_buffer, doe_dx_error *error);
/* Closes an NT handle returned by doe_dx_buffer_publish_shared_handle. */
void doe_dx_shared_handle_close(void *nt_handle);
/* Retained, immutable zero-filled UPLOAD storage, at least size bytes. Context
 * serialization is required. Up to one MiB is reused/grown on the existing
 * context; larger requests remain uncached. CPU writes reject this buffer.
 * Caller releases its own lease; commands keep their ordinary resource leases.
 * Context destruction drops its cache lease before checking outstanding use. */
doe_dx_status doe_dx_zero_upload_acquire(doe_dx_context *context, uint64_t size,
    doe_dx_buffer **out, doe_dx_error *error);
/* Serialized caller-data staging, at least size bytes; contents unspecified on
 * reuse and for uncached requests beyond one page, which skip D3D12's creation
 * zero. Write and copy only caller-provided bytes. Up to eight one-MiB pages
 * keep ordinary cache leases; reuse requires no caller/recording/pending use.
 * Pool overflow/oversized requests stay uncached. A speculative page's OOM may
 * retry the exact size; all other errors propagate. Release the caller lease. */
doe_dx_status doe_dx_upload_acquire(doe_dx_context *context, uint64_t size,
    doe_dx_buffer **out, doe_dx_error *error);

typedef struct doe_dx_upload_slice { doe_dx_buffer *buffer; uint64_t offset, size; } doe_dx_upload_slice;
/* Snapshots into an append-only aligned page range. The returned buffer lease
 * keeps its prefix immutable through caller, recording and pending ownership. */
doe_dx_status doe_dx_upload_slice_write(doe_dx_context *,const void *,size_t,uint64_t,
    doe_dx_upload_slice *,doe_dx_error *);
doe_dx_status doe_dx_buffer_retain(doe_dx_buffer *buffer);
void doe_dx_buffer_release(doe_dx_buffer *buffer);
/* Reject new use immediately; retain the native allocation while recorded or
 * pending work owns it. The wrapper and its immutable description survive. */
doe_dx_status doe_dx_buffer_evict(doe_dx_buffer *buffer);
uint64_t doe_dx_buffer_size(const doe_dx_buffer *buffer);
/* Host accesses reject recorded or unresolved GPU use. Reads require completed
 * initialization. Outputs are unchanged on failure. No persistent map escapes. */
doe_dx_status doe_dx_buffer_write(doe_dx_buffer *buffer, uint64_t offset,
    const void *bytes, size_t size, doe_dx_error *error);
doe_dx_status doe_dx_buffer_read(doe_dx_buffer *buffer, uint64_t offset,
    void *bytes, size_t size, doe_dx_error *error);
/* Lends the READBACK allocation's mapped bytes for a read mapping, under the same
 * admission as read (initialized, no recording or pending use, context live).
 * While lent, GPU recording, host reads/writes and a second lend reject with
 * INVALID_STATE. Return unmaps; it is idempotent and release returns implicitly. */
doe_dx_status doe_dx_buffer_lend_read(doe_dx_buffer *buffer, uint64_t offset, size_t size,
    const void **out, doe_dx_error *error);
/* Mutable UPLOAD lend has the same ownership/range admission as write. Return
 * reports exactly this offset/size as written and excludes recording until then. */
doe_dx_status doe_dx_buffer_lend_write(doe_dx_buffer *,uint64_t,size_t,void **,doe_dx_error *);
void doe_dx_buffer_return_read(doe_dx_buffer *buffer);

enum { DOE_DX_MAX_BINDINGS = 64, DOE_DX_MAX_STATIC_SAMPLERS = 16 };
/* Largest storage (SRV/UAV) buffer view this backend creates: 2^31 bytes, the
 * byte range every D3D12 device guarantees a raw buffer view can address
 * (HLSL raw and StructuredBuffer<uint> offsets are 32-bit; Dawn's D3D12 backend
 * relies on the same 2^31 guarantee). Larger storage bindings are refused. */
#define DOE_DX_MAX_STORAGE_VIEW_BYTES (UINT64_C(1) << 31)
typedef enum doe_dx_binding_access { DOE_DX_READ_ONLY, DOE_DX_READ_WRITE } doe_dx_binding_access;
typedef enum doe_dx_buffer_view { DOE_DX_STRUCTURED, DOE_DX_UNIFORM, DOE_DX_RAW } doe_dx_buffer_view;
typedef struct doe_dx_binding_layout {
    uint32_t shader_register;
    uint32_t register_space;
    uint32_t stride; /* STRUCTURED: multiple of 4, 4..2048. UNIFORM/RAW: exactly 0. */
    doe_dx_binding_access access;
    doe_dx_buffer_view view; /* UNIFORM is read-only and uses HLSL b-registers. */
} doe_dx_binding_layout;
typedef struct doe_dx_pipeline_desc {
    const void *bytecode; /* Compiler-validated DXIL/DXBC, copied by native creation. */
    size_t bytecode_size;
    const doe_dx_binding_layout *bindings;
    size_t binding_count;
} doe_dx_pipeline_desc;
/* Uniform bindings require 256-byte aligned offsets and nonzero sizes, a size
 * multiple of 256 up to 65536, and initialized DEFAULT memory including padding.
 * The frontend owns logical uniform lengths and padding; no implicit widening.
 * Compiler/native frontend owns shader reflection, binding identity, workgroup
 * limits and bounds-proof obligations. This owner checks native ranges only. */
doe_dx_status doe_dx_pipeline_create(doe_dx_context *context,
    const doe_dx_pipeline_desc *desc, doe_dx_pipeline **out, doe_dx_error *error);
doe_dx_status doe_dx_pipeline_retain(doe_dx_pipeline *pipeline);
void doe_dx_pipeline_release(doe_dx_pipeline *pipeline);

typedef struct doe_dx_buffer_binding {
    doe_dx_buffer *buffer;
    uint64_t offset, size;
} doe_dx_buffer_binding;

doe_dx_status doe_dx_commands_create(doe_dx_context *context,
    doe_dx_commands **out, doe_dx_error *error);
/* Single caller ownership. Release discards unsubmitted commands. Submitted
 * commands remain owned by the context even after this caller release. */
void doe_dx_commands_release(doe_dx_commands *commands);
/* Zeros [offset, offset + size) of a DEFAULT or READBACK buffer; both are multiples
 * of 4. Copies zeros that the context keeps in GPU memory. */
doe_dx_status doe_dx_commands_clear(doe_dx_commands *commands, doe_dx_buffer *buffer,
    uint64_t offset, uint64_t size, doe_dx_error *error);
/* Native CopyBufferRegion byte granularity for occupied texture block rows.
 * Public WebGPU buffer-copy alignment remains in its canonical admission owner. */
doe_dx_status doe_dx_commands_copy_bytes(doe_dx_commands *,doe_dx_buffer *,uint64_t,
    doe_dx_buffer *,uint64_t,uint64_t,doe_dx_error *);
doe_dx_status doe_dx_commands_copy(doe_dx_commands *commands,
    doe_dx_buffer *source, uint64_t source_offset, doe_dx_buffer *destination,
    uint64_t destination_offset, uint64_t size, doe_dx_error *error);
/* Binding order is exactly pipeline descriptor order. Repeated read bindings
 * may overlap; writable views of one buffer must be disjoint and cannot mix
 * with read bindings. One command lease/state transition covers each buffer.
 * All buffers must be initialized. Dimensions are 1..65535 independently. */
doe_dx_status doe_dx_commands_dispatch(doe_dx_commands *commands,
    doe_dx_pipeline *pipeline, const doe_dx_buffer_binding *bindings,
    size_t binding_count, uint32_t x, uint32_t y, uint32_t z, doe_dx_error *error);
/* Orders every buffer write already recorded in this command before its later
 * records: each DEFAULT buffer it uses transitions COPY_DEST->COPY_SOURCE->COPY_DEST.
 * Copies into one COPY_DEST buffer are otherwise not ordered against each other.
 * Any READBACK use (state fixed at COPY_DEST) returns UNSUPPORTED, recording nothing. */
doe_dx_status doe_dx_commands_order_buffer_writes(doe_dx_commands *commands, doe_dx_error *error);
/* The same for one DEFAULT buffer that this command uses. */
doe_dx_status doe_dx_commands_order_buffer(doe_dx_commands *commands, doe_dx_buffer *buffer, doe_dx_error *error);
/* Submit once. A post-execute signal failure returns COMPLETION_UNKNOWN and
 * still transfers GPU ownership to the context. Never resubmit that command. */
doe_dx_status doe_dx_commands_submit(doe_dx_commands *commands, doe_dx_error *error);
/* Does not poll; context_poll advances completion. */
doe_dx_status doe_dx_commands_result(const doe_dx_commands *commands, doe_dx_error *error);

/* Borrowed identities, valid only under context serialization. They authorize
 * no retirement; the caller must match conflicts to its accepted pending owner. */
doe_dx_commands *doe_dx_buffer_owner(const doe_dx_buffer *buffer);
doe_dx_commands *doe_dx_commands_conflict(const doe_dx_commands *commands);
/* Hold requires a zeroed output lease and only a submitted command with a known ordered fence. The existing
 * context object obligation protects its actual fence/device/event after the
 * command shell retires. Block is read-only and may run outside serialization;
 * no concurrent block/unhold on the same lease. Hold/unhold stay serialized.
 * Timeout/cancellation never closes an outstanding event registration. */
doe_dx_status doe_dx_commands_hold(doe_dx_commands *, doe_dx_wait_lease *, doe_dx_error *);
doe_dx_status doe_dx_commands_block(const doe_dx_wait_lease *, uint32_t, doe_dx_error *);
/* Consumes the active lease even on cleanup failure; the context retains the
 * event obligation for retry/drain. An invalid lease is left unchanged. */
doe_dx_status doe_dx_commands_unhold(doe_dx_wait_lease *, doe_dx_error *);

#ifdef __cplusplus
}
#endif
#endif
