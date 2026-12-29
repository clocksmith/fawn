/* SPDX-License-Identifier: MIT */
#ifndef DOE_NATIVE_D3D12_FRONTEND_H
#define DOE_NATIVE_D3D12_FRONTEND_H
#include "internal.h"
#include "../../backends/d3d12/include/doe_d3d12_shader.h"

/* Backend allocations retain their existing private leases; this frontend
 * record owns no reference count, queue, fence or submission state. */
typedef struct native_d3d12_buffer {
    doe_dx_buffer *allocation;
    uint64_t allocation_size;
    doe_dx_memory memory;
    bool zero_deferred; /* Linked on the backend's deferred_zero list. */
    struct native_d3d12_buffer *next_deferred;
} native_d3d12_buffer;
/* Caller holds the device mutex. Records the complete zero fill of every
 * deferred DEFAULT buffer into one command and submits it, without waiting,
 * before any recording, transfer or CPU read can observe those bytes. */
native_failure native_d3d12_materialize_zero(native_device *device);
/* Queue-write batching (d3d12_writes.c), under the device mutex. A write records
 * into the open per-device command; the next queue submission adopts it, records
 * its work after the writes and executes both under one fence. Every other D3D12
 * recording, CPU read, map or work-done wait first flushes it on its own. */
typedef struct native_d3d12_writes native_d3d12_writes;
native_failure native_d3d12_write_record(native_device *device, doe_dx_buffer *staging, uint64_t source_offset,
    doe_dx_buffer *destination, doe_dx_memory destination_memory, uint64_t offset, uint64_t size, bool *recorded);
/* The command is consumed on every return. submitted means execution was accepted
 * or became uncertain; a later settlement failure must never cause copy replay. */
native_failure native_submit_d3d12_copies(native_device *, native_command_handle, bool *submitted);
native_failure native_d3d12_flush_writes(native_device *device);
/* The open recording, zero fills, then open writes: precedes every D3D12 recording except submission. */
native_failure native_d3d12_prepare_recording(native_device *device);
/* adopted: out is the open command with its writes ordered before later records.
 * A rejected recording discards the command. A rejected submission leaves the
 * log available for replay. Only execution acceptance drops the log. */
native_failure native_d3d12_adopt_writes(native_device *device, native_command_handle *out,
    bool *adopted);
/* The command owns the logged writes from now on. Returns their bytes. */
uint64_t native_d3d12_writes_submitted(native_device *device);
void native_d3d12_writes_rejected(native_device *device, native_command_handle *adopted);
/* Final device release discards a never-observed open command. */
void native_d3d12_writes_close(native_backend *backend);
/* Releases the retained render translation rows; final device release only. */
void native_d3d12_render_rows_close(native_backend *backend);
/* Read mappings of READBACK buffers borrow the backend's mapped bytes; return
 * unmaps. Both run under the device mutex after the buffer owner settled. */
native_failure native_d3d12_buffer_lend(native_buffer *buffer, uint64_t offset, size_t size,
    const unsigned char **out);
bool native_d3d12_buffer_write_lendable(const native_buffer *);
native_failure native_d3d12_buffer_lend_write(native_buffer *,uint64_t,size_t,unsigned char **);
void native_d3d12_buffer_return(native_buffer *buffer);

native_result native_d3d12_open(bool fallback, native_backend *out);
native_result native_d3d12_open_luid(uint32_t low, int32_t high, native_backend *out);
native_result native_d3d12_reopen(const native_backend *adapter, native_backend *out);
void native_d3d12_close(native_backend *backend);
native_result native_d3d12_status(const native_backend *backend);
WGPUStatus native_d3d12_limits(const doe_dx_caps *caps, WGPULimits *out);
native_failure native_d3d12_command_create(const native_backend *backend, native_command_handle *out);
native_failure native_d3d12_command_progress(native_command_handle *commands, uint32_t wait_ms);
native_failure native_d3d12_command_submit(native_command_handle *commands);
bool native_d3d12_command_in_flight(const native_command_handle *commands);
native_failure native_d3d12_wait_owner(native_device *, doe_dx_commands *, const struct timespec *);
native_failure native_d3d12_record_batch(native_device *, native_command_handle *, doe_resource_commands **,
    size_t, bool *adopted_writes);
/* Submissions that share a recording (queue_bundle.c). While one is open no
 * write is logged: queue writes and zero fills are recorded in it. */
bool native_d3d12_continues(const struct native_pending *open, const struct native_pending *next);
native_failure native_d3d12_continue_batch(native_device *, native_command_handle *, doe_resource_commands **, size_t);
/* Destroyed memory of this size does not wait in an open recording, if that is its user. */
void native_d3d12_release_soon(native_device *device, const doe_dx_commands *user, uint64_t bytes);
native_result native_d3d12_command_release(native_command_handle *commands);
native_failure native_d3d12_buffer_create(native_buffer *buffer, uint64_t size, WGPUBufferUsage usage,
    native_buffer_memory_intent intent);
void native_d3d12_buffer_close(native_buffer *buffer);
native_failure native_d3d12_buffer_evict(native_buffer *buffer);
void native_d3d12_buffer_swap_shared(native_buffer *buffer, doe_dx_buffer *shared_alloc);
native_failure native_d3d12_buffer_create_shared_upload(native_device *device,
    const void *bytes, size_t size, doe_dx_buffer **out_buffer, bool *submitted);
doe_resource_status native_d3d12_buffer_private_copy(native_buffer *payload);
native_failure native_d3d12_buffer_read(native_buffer *buffer, uint64_t offset, void *bytes, size_t size);
native_failure native_d3d12_buffer_write(native_buffer *buffer, uint64_t offset, const void *bytes, size_t size);
native_failure native_d3d12_record_commands(native_command_handle *commands, doe_resource_commands *resources);
native_failure native_d3d12_dispatch(native_command_handle *commands, const doe_resource_command *record);
/* backend is the device's own backend; it retains each selected compiler module. */
native_failure native_d3d12_compile_stage(native_backend *backend,const native_stage *stage,doe_dx_shader **out);
native_failure native_d3d12_compile_vertex(native_backend *backend,const native_stage *,const doe_dx_shader_projection *,doe_dx_shader **);
native_failure native_d3d12_compile_compute(native_backend *backend,const native_stage *stage, doe_dx_shader **out);
void native_d3d12_compiler_release(doe_dx_shader *shader);
/* Device open retains the FXC module compute HLSL profile 501 selects, as Dawn loads
 * its compiler with the device; each compile still selects its own module. */
native_failure native_d3d12_retain_compute_compiler(native_backend *backend);
struct doe_dx_pipeline_blob;
native_failure native_d3d12_pipeline_create(native_pipeline *pipeline, const native_stage *stage,
    const doe_dx_shader *shader, struct doe_dx_pipeline_blob *blob);
void native_d3d12_pipeline_close(native_pipeline *pipeline);
#endif
