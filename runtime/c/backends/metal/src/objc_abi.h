/* SPDX-License-Identifier: MIT */
#ifndef DOE_MTL_OBJC_ABI_H
#define DOE_MTL_OBJC_ABI_H
#include "native.h"
#include <stdlib.h>
#include <string.h>

enum { DOE_MTL_HAZARD_TRACKED = 2u, DOE_MTL_RESOURCE_HAZARD_TRACKED = DOE_MTL_HAZARD_TRACKED << 8 };
bool doe_mtl_objc_texture_hazards_tracked(void *, void *);

/* Narrow 64-bit macOS C ABI. MTLSize and NSRange use NSUInteger fields.
 * objc_msgSend is always cast to the exact selected method signature.
 * x86_64 uses objc_msgSend_stret for a returned three-word MTLSize; arm64
 * uses the ordinary dispatcher. No opaque guessed-size SDK structures. */
doe_mtl_status doe_mtl_objc_timeline_create(void *, void *, void **, doe_mtl_error *);
doe_mtl_status doe_mtl_objc_timeline_signal(void *, void *, void *, uint64_t, doe_mtl_error *);
doe_mtl_status doe_mtl_objc_commands_wait_event(void *, void *, void *, uint64_t, doe_mtl_error *);
uint64_t doe_mtl_objc_timeline_value(void *, void *);
doe_mtl_status doe_mtl_objc_command_block(void *, void *, void *, uint64_t, uint64_t);
struct doe_mtl_objc;
void doe_mtl_objc_load_external(struct doe_mtl_objc *runtime, void (*message)(void));
void doe_mtl_objc_close_external(struct doe_mtl_objc *runtime);
doe_mtl_status doe_mtl_objc_external_import(void *, void *, doe_mtl_external_source, void *,
    doe_mtl_native_external *, doe_mtl_error *);
doe_mtl_status doe_mtl_objc_import_plane(struct doe_mtl_objc *, void *, void *, size_t,
    const doe_mtl_texture_desc *, void **, doe_mtl_error *);
bool doe_mtl_objc_packed_format(uint32_t, doe_mtl_format *);
doe_mtl_status doe_mtl_objc_shared_surface(void *, void *, void **, uint32_t *, uint32_t *,
    doe_mtl_format *, doe_mtl_error *);
void doe_mtl_objc_shared_surface_release(void *, void *);
doe_mtl_status doe_mtl_objc_shared_texture(void *, void *, void *, const doe_mtl_texture_desc *, void **, doe_mtl_error *);
doe_mtl_status doe_mtl_objc_shared_event_retain(void *, void *, void **, doe_mtl_error *);
typedef struct doe_mtl_size { size_t width, height, depth; } doe_mtl_size;
typedef struct doe_mtl_origin { size_t x, y, z; } doe_mtl_origin;
typedef struct doe_mtl_swizzle_abi { uint8_t red, green, blue, alpha; } doe_mtl_swizzle_abi;
typedef struct doe_mtl_range_abi { size_t location, length; } doe_mtl_range_abi;
typedef struct doe_mtl_drawable_size { double width, height; } doe_mtl_drawable_size;
typedef void (*doe_objc_message)(void);
#if defined(__aarch64__) || defined(__arm64__)
typedef bool doe_objc_bool;
#else
typedef signed char doe_objc_bool;
#endif
#include "objc_render_types.h"
#include "objc_query_types.h"
#include "objc_archive_types.h"
#include "objc_external_types.h"
typedef doe_objc_bool (*doe_objc_responds_call)(void *, void *, void *);
typedef void *(*doe_objc_object_call)(void *, void *);
typedef void *(*doe_objc_object_size_call)(void *, void *, size_t);
typedef void (*doe_objc_void_call)(void *, void *);
typedef size_t (*doe_objc_size_call)(void *, void *);
typedef intptr_t (*doe_objc_integer_call)(void *, void *);
typedef const char *(*doe_objc_string_call)(void *, void *);
typedef void *(*doe_objc_buffer_call)(void *, void *, size_t, size_t);
typedef void *(*doe_objc_string_init_call)(void *, void *, const void *, size_t, size_t);
typedef void *(*doe_objc_library_call)(void *, void *, void *, void *, void **);
typedef void *(*doe_objc_named_call)(void *, void *, void *);
typedef void *(*doe_objc_pipeline_call)(void *, void *, void *, void **);
typedef void (*doe_objc_set_object_call)(void *, void *, void *);
typedef void (*doe_objc_bind_buffer_call)(void *, void *, void *, size_t, size_t);
typedef void (*doe_objc_bind_bytes_call)(void *, void *, const void *, size_t, size_t);
typedef void (*doe_objc_dispatch_call)(void *, void *, doe_mtl_size, doe_mtl_size);
typedef void (*doe_objc_indirect_dispatch_call)(void *, void *, void *, size_t, doe_mtl_size);
typedef void (*doe_objc_copy_call)(void *, void *, void *, size_t, void *, size_t, size_t);
typedef void (*doe_objc_fill_call)(void *, void *, void *, doe_mtl_range_abi, uint8_t);
typedef doe_mtl_size (*doe_objc_dimensions_call)(void *, void *);
typedef void (*doe_objc_dimensions_stret_call)(doe_mtl_size *, void *, void *);

typedef void (*doe_objc_set_size_call)(void *, void *, size_t);
typedef void (*doe_objc_set_float_call)(void *, void *, float);
typedef void (*doe_objc_set_bool_call)(void *, void *, doe_objc_bool);
typedef void (*doe_objc_set_drawable_size_call)(void *, void *, doe_mtl_drawable_size);
typedef doe_objc_bool (*doe_objc_bool_call)(void *, void *);
typedef doe_objc_bool (*doe_objc_samples_call)(void *, void *, size_t);
typedef doe_objc_bool (*doe_objc_family_call)(void *, void *, intptr_t);
typedef void *(*doe_objc_view_call)(void *, void *, size_t, size_t,
    doe_mtl_range_abi, doe_mtl_range_abi, doe_mtl_swizzle_abi);
typedef void (*doe_objc_bind_image_call)(void *, void *, void *, size_t);
typedef void (*doe_objc_upload_image_call)(void *, void *, void *, size_t, size_t,
    size_t, doe_mtl_size, void *, size_t, size_t, doe_mtl_origin, size_t);
typedef void (*doe_objc_read_image_call)(void *, void *, void *, size_t, size_t,
    doe_mtl_origin, doe_mtl_size, void *, size_t, size_t, size_t, size_t);
typedef void (*doe_objc_copy_image_call)(void *, void *, void *, size_t, size_t,
    doe_mtl_origin, doe_mtl_size, void *, size_t, size_t, doe_mtl_origin);

typedef struct doe_mtl_objc {
    struct doe_mtl_library_cache *libraries;
    doe_mtl_objc_graphics graphics;
    doe_mtl_objc_queries queries;
    doe_mtl_objc_archives archives;
    doe_mtl_objc_external external;
    void *objc_library;
    void *foundation_library;
    void *metal_library;
    void *(*get_class)(const char *);
    void *(*selector)(const char *);
    /* The runtime's autorelease-pool entry points (what @autoreleasepool
     * compiles to): push returns the token that pop drains back to. */
    void *(*pool_push)(void);
    void (*pool_pop)(void *);
    void *(*create_device)(void);
    void *(*copy_devices)(void); /* Optional MTLCopyAllDevices (macOS). */
    /* Typed views of the same native dispatcher, separately callable at the
     * private test boundary without an incompatible variadic C mock. */
    doe_objc_responds_call responds_call;
    doe_objc_object_call object_call;
    doe_objc_object_size_call object_size_call;
    doe_objc_void_call void_call;
    doe_objc_size_call size_call;
    doe_objc_integer_call integer_call;
    doe_objc_string_call string_call;
    doe_objc_buffer_call buffer_call;
    doe_objc_string_init_call string_init_call;
    doe_objc_library_call library_call;
    doe_objc_named_call named_call;
    doe_objc_pipeline_call pipeline_call;
    doe_objc_set_object_call set_object_call;
    doe_objc_bind_buffer_call bind_buffer_call;
    doe_objc_bind_bytes_call bind_bytes_call;
    doe_objc_dispatch_call dispatch_call;
    doe_objc_indirect_dispatch_call dispatch_indirect_call;
    doe_objc_copy_call copy_call;
    doe_objc_fill_call fill_call;
    doe_objc_dimensions_call dimensions_call;
    doe_objc_dimensions_stret_call dimensions_stret_call;
    doe_objc_set_size_call set_size_call;
    doe_objc_set_float_call set_float_call;
    doe_objc_set_bool_call set_bool_call;
    doe_objc_set_drawable_size_call set_drawable_size_call;
    doe_objc_bool_call bool_call;
    doe_objc_family_call family_call;
    doe_objc_samples_call samples_call;
    doe_objc_view_call view_call;
    doe_objc_bind_image_call bind_image_call;
    doe_objc_upload_image_call upload_image_call;
    doe_objc_read_image_call read_image_call;
    doe_objc_copy_image_call copy_image_call;
    void *texture_class, *sampler_class;
    void *new_texture, *new_view, *new_sampler;
    void *set_type, *set_format, *set_width, *set_height, *set_depth;
    void *set_mips, *set_layers, *set_samples, *set_storage, *set_usage;
    void *set_min_filter, *set_mag_filter, *set_mip_filter;
    void *set_address_u, *set_address_v, *set_address_w;
    void *set_min_lod, *set_max_lod, *set_compare, *set_anisotropy;
    void *upload_image, *read_image, *copy_image, *set_texture, *set_sampler;
    void *supports_family, *supports_bc, *supports_samples, *supports_depth24, *supports_float_filter;
    void *read_write_texture_support;
    void *string_class;
    void *responds;
    void *new_object;
    void *alloc;
    void *retain;
    void *release;
    void *count;
    void *first_object;
    void *new_queue;
    void *new_buffer;
    void *contents;
    void *max_buffer_length;
    void *max_threadgroup_memory;
    void *max_threads;
    void *name;
    void *utf8;
    void *string_init;
    void *new_library;
    void *new_function;
    void *new_pipeline;
    void *pipeline_max_threads;
    void *localized_description;
    void *code;
    void *new_command;
    void *blit_encoder;
    void *compute_encoder;
    void *compute_encoder_with_type; /* computeCommandEncoderWithDispatchType:, NSUInteger type. */
    void *copy_buffer;
    void *fill_buffer;
    void *end_encoding;
    void *set_pipeline;
    void *set_buffer;
    void *set_bytes;
    void *dispatch;
    void *dispatch_indirect;
    void *buffer_barrier;
    void *commit;
    void *add_completed_handler;
    /* Optional MTLResidencySet (macOS 15); NULL class keeps first-use residency. */
    void *residency_descriptor_class;
    void *new_residency_set, *add_residency_set, *add_allocation, *remove_allocation;
    void *request_residency;
    /* objc_msgSend, cast at the call to take the block argument. */
    doe_objc_message handler_message;
    void *wait;
    void *status;
    void *gpu_start, *gpu_end; /* GPUStartTime and GPUEndTime, CFTimeInterval. */
    void *error;
} doe_mtl_objc;

/* Context-serialized optional library cache; exact source bytes and device
 * identity. Entries retain both library and device, preventing pointer reuse
 * while a cache entry is live. Functions/PSOs keep ordinary leases. */
void doe_mtl_objc_library_cache_open(doe_mtl_objc *);
void doe_mtl_objc_library_cache_close(doe_mtl_objc *);
void *doe_mtl_objc_library_lookup(doe_mtl_objc *, void *, const char *, size_t);
char *doe_mtl_objc_library_source(doe_mtl_objc *, const char *, size_t);
void doe_mtl_objc_library_store(doe_mtl_objc *, void *, const char *, size_t, void *);

void doe_mtl_objc_load_archives(doe_mtl_objc *, doe_objc_message);
doe_mtl_status doe_mtl_objc_archive_configure(void *, void *, const char *, size_t, doe_mtl_error *);
doe_mtl_status doe_mtl_objc_archive_flush(void *, doe_mtl_error *);
void doe_mtl_objc_archive_stats(void *, doe_mtl_pipeline_cache_stats *);
void doe_mtl_objc_archive_clear(doe_mtl_objc *);
bool doe_mtl_objc_archive_attach(doe_mtl_objc *, void *);
void doe_mtl_objc_archive_add(doe_mtl_objc *, void *, bool);
void *doe_mtl_objc_object(doe_mtl_objc *runtime, void *object, void *selector);
bool doe_mtl_objc_surface_supported(void *userdata, void *layer);
doe_mtl_status doe_mtl_objc_surface_configure(void *userdata, void *device, void *layer,
    const doe_mtl_surface_desc *desc, void **out, doe_mtl_error *error);
doe_mtl_status doe_mtl_objc_surface_acquire(void *userdata, void *layer, const doe_mtl_surface_desc *desc,
    void **drawable, void **texture, doe_mtl_error *error);
doe_mtl_status doe_mtl_objc_surface_present(void *userdata, void *command, void *drawable, doe_mtl_error *error);
size_t doe_mtl_objc_surface_observe(void *userdata, void *command, void *drawable, bool wait, doe_mtl_error *error);
void doe_mtl_objc_void(doe_mtl_objc *runtime, void *object, void *selector);
size_t doe_mtl_objc_size(doe_mtl_objc *runtime, void *object, void *selector);
bool doe_mtl_objc_limits(doe_mtl_objc *runtime, void *device, doe_mtl_caps *caps);
void *doe_mtl_objc_pool(doe_mtl_objc *runtime);
void doe_mtl_objc_drain(doe_mtl_objc *runtime, void *pool);
void doe_mtl_objc_release(void *userdata, void *object);
void *doe_mtl_objc_string(doe_mtl_objc *runtime, const char *bytes, size_t length);
doe_mtl_status doe_mtl_objc_error(doe_mtl_objc *runtime, void *native_error,
    const char *operation, doe_mtl_error *error);
void doe_mtl_objc_text(doe_mtl_objc *runtime, void *string, char *out, size_t capacity);
doe_mtl_status doe_mtl_objc_shader_validate(void *, void *, const char *, size_t, doe_mtl_error *);
doe_mtl_status doe_mtl_objc_function(doe_mtl_objc *runtime, void *device, const doe_outside *outside,
    const char *msl, size_t length, const char *entrypoint, void **out, doe_mtl_error *error);
doe_mtl_status doe_mtl_objc_pipeline(void *userdata, void *device,
    const doe_mtl_pipeline_desc *desc, void **out, size_t *max_threads, doe_mtl_error *error);
doe_mtl_status doe_mtl_objc_command(void *userdata, void *queue, void **out,
    doe_mtl_error *error);
doe_mtl_status doe_mtl_objc_copy(void *userdata, void *command,
    const doe_mtl_native_copy *copies, size_t count, doe_mtl_error *error);
doe_mtl_status doe_mtl_objc_fill(void *userdata, void *command, void *buffer,
    size_t offset, size_t length, uint8_t value, doe_mtl_error *error);
doe_mtl_status doe_mtl_objc_dispatch(void *userdata, void *command, void *pipeline,
    const doe_mtl_native_resources *resources, uint32_t sizes_slot,
    doe_mtl_dimensions groups, doe_mtl_dimensions workgroup, uint32_t repeat,
    const doe_mtl_native_timestamps *timestamps, doe_mtl_error *error);
doe_mtl_status doe_mtl_objc_dispatch_batch(void *userdata, void *command,
    const doe_mtl_native_compute_dispatch *dispatches, size_t count, doe_mtl_error *error);
bool doe_mtl_objc_load_image_selectors(doe_mtl_objc *runtime);
void doe_mtl_objc_image_caps(doe_mtl_objc *runtime, void *device, doe_mtl_caps *caps);
void doe_mtl_objc_identity_caps(doe_mtl_objc *runtime, void *device, doe_mtl_caps *caps);
doe_mtl_status doe_mtl_objc_texture(void *userdata, void *device,
    const doe_mtl_texture_desc *desc, void **out, doe_mtl_error *error);
doe_mtl_status doe_mtl_objc_view(void *userdata, void *texture,
    const doe_mtl_texture_view_desc *desc, void **out, doe_mtl_error *error);
doe_mtl_status doe_mtl_objc_sampler(void *userdata, void *device,
    const doe_mtl_sampler_desc *desc, void **out, doe_mtl_error *error);
doe_mtl_status doe_mtl_objc_upload_image(void *userdata, void *command, void *buffer,
    void *texture, const doe_mtl_native_texture_copy *copy, doe_mtl_error *error);
doe_mtl_status doe_mtl_objc_read_image(void *userdata, void *command, void *texture,
    void *buffer, const doe_mtl_native_texture_copy *copy, doe_mtl_error *error);
doe_mtl_status doe_mtl_objc_copy_image(void *userdata, void *command, void *source,
    const doe_mtl_native_texture_copy *from, void *destination,
    const doe_mtl_native_texture_copy *to, doe_mtl_error *error);
bool doe_mtl_objc_load_render(doe_mtl_objc *runtime, doe_objc_message message);
doe_mtl_status doe_mtl_objc_render_pipeline(void *userdata, void *device,
    const doe_mtl_render_pipeline_desc *desc, void **pipeline, void **depth_stencil, doe_mtl_error *error);
doe_mtl_status doe_mtl_objc_render(void *userdata, void *command,
    const doe_mtl_native_render_pass *pass, const doe_mtl_native_render_draw *draws,
    size_t draw_count, doe_mtl_error *error);
typedef struct doe_mtl_objc_stage_selectors {
    void *set_buffer, *set_bytes, *set_texture, *set_sampler;
} doe_mtl_objc_stage_selectors;
typedef struct doe_mtl_objc_stage_state {
    doe_mtl_native_resources bindings; /* One encoder-local cache, never per draw. */
    uint64_t texture_mask[2];
    uint32_t buffer_mask, sampler_mask, sizes_slot;
    bool valid;
} doe_mtl_objc_stage_state;
void doe_mtl_objc_bind_stage(doe_mtl_objc *, void *, const doe_mtl_render_bindings *,
    uint32_t, doe_mtl_objc_stage_selectors, doe_mtl_objc_stage_state *);
/* One stage's size-table setBytes payload: sizes[0..sizes_slot] as uint32 words,
 * then any immediate words (and a draw's depth range after all of them) at
 * DOE_MTL_IMMEDIATE_OFFSET. Returns its byte length. */
enum { DOE_MTL_SIZE_TABLE_WORDS = DOE_MTL_IMMEDIATE_OFFSET / 4 + DOE_MTL_STAGE_WORDS };
size_t doe_mtl_objc_size_table(const uint32_t sizes[DOE_MTL_BUFFER_SLOTS], uint32_t sizes_slot,
    const void *immediates, uint32_t immediate_size, uint32_t out[DOE_MTL_SIZE_TABLE_WORDS]);
typedef struct doe_mtl_objc_render_state {
    doe_mtl_objc_stage_state vertex, fragment;
    const doe_mtl_native_render_draw *previous;
} doe_mtl_objc_render_state;
bool doe_mtl_objc_render_encode_draw(doe_mtl_objc *, void *, const doe_mtl_native_render_pass *,
    const doe_mtl_native_render_draw *, doe_mtl_objc_render_state *);
void *doe_mtl_objc_depth_state(doe_mtl_objc *runtime, void *device,
    const doe_mtl_depth_stencil *desc);
void doe_mtl_objc_load_queries(doe_mtl_objc *runtime, doe_objc_message message);
void doe_mtl_objc_query_caps(doe_mtl_objc *runtime, void *device, doe_mtl_caps *caps);
doe_mtl_status doe_mtl_objc_timestamps(void *userdata, void *device,
    uint32_t count, void **out, doe_mtl_error *error);
doe_mtl_status doe_mtl_objc_timestamp(void *userdata, void *command,
    void *timestamps, uint32_t index, doe_mtl_error *error);
doe_mtl_status doe_mtl_objc_timestamp_boundary(void *userdata, void *command, void *timestamps,
    uint32_t index, uint32_t end, bool stage, void *scratch, void **event, uint64_t value, doe_mtl_error *error);
doe_mtl_status doe_mtl_objc_resolve_timestamps(void *userdata, void *command,
    void *timestamps, uint32_t first, uint32_t count, void *destination,
    size_t offset, void **event, uint64_t value, doe_mtl_error *error);
void *doe_mtl_objc_timed_compute(doe_mtl_objc *runtime, void *command,
    const doe_mtl_native_timestamps *timestamps);
doe_mtl_status doe_mtl_objc_guard_batch(void *, void *, const doe_mtl_native_copy *, size_t,
    const doe_mtl_native_guard_dispatch *, size_t, doe_mtl_error *);
doe_mtl_status doe_mtl_objc_dispatch_indirect(void *userdata, void *command, void *pipeline,
    const doe_mtl_native_resources *resources, uint32_t sizes_slot,
    void *arguments, size_t offset, doe_mtl_dimensions workgroup, doe_mtl_error *error);
void doe_mtl_objc_commit(void *userdata, void *command);
doe_mtl_status doe_mtl_objc_completed_handler(void *userdata, void *command,
    void (*notify)(void *), void *data, doe_mtl_error *error);
size_t doe_mtl_objc_observe(void *userdata, void *command, bool wait, doe_mtl_error *error);
uint64_t doe_mtl_objc_duration_ns(void *userdata, void *command);
#endif
