/* SPDX-License-Identifier: MIT
 * Internal owner of GPU-state snapshots (include/doe_native_snapshot.h).
 * snapshot.c owns creation, slot preparation and marks readback through the
 * public API; snapshot_marks.c owns the device-mutex hooks that queue lowering
 * calls. Every hook below requires the caller to hold the device mutex. */
#ifndef DOE_NATIVE_SNAPSHOT_INTERNAL_H
#define DOE_NATIVE_SNAPSHOT_INTERNAL_H
#include "internal.h"
#include "doe_native_snapshot.h"

enum { NATIVE_SNAPSHOT_PAGE_BYTES = 1u << DOE_COMPILER_WRITE_MARK_PAGE_SHIFT,
    NATIVE_SNAPSHOT_TILE_TEXELS = 1u << DOE_COMPILER_WRITE_MARK_TILE_SHIFT,
    NATIVE_SNAPSHOT_MAX_MIPS = 32u };

typedef struct native_snapshot_resource {
    doe_resource_buffer *buffer;       /* Base buffer, retained; NULL for a texture. */
    doe_resource_texture *texture;     /* Base texture, retained; NULL for a buffer. */
    WGPUBuffer slot_buffer;            /* Private slot copy. */
    WGPUTexture slot_texture;
    uint64_t size;                     /* Bytes of the resource (sum over all mips and layers). */
    uint32_t width, height, layers, mip_levels, texel_bytes;
    uint32_t mip_first[NATIVE_SNAPSHOT_MAX_MIPS];
    uint32_t mip_tiles_x[NATIVE_SNAPSHOT_MAX_MIPS];
    uint32_t mip_tiles_y[NATIVE_SNAPSHOT_MAX_MIPS];
    uint32_t first, units;             /* Mark range: first index and page or tile count. */
    native_buffer_handle saved_buffer; /* Base handles while a branch is lowered. */
    doe_vk_texture *saved_texture;
#if defined(_WIN32)
    doe_dx_texture *saved_d3d12_texture;
#endif
} native_snapshot_resource;

static inline uint32_t native_snapshot_mip_extent(uint32_t base, uint32_t mip)
{
    uint32_t extent = mip < 32u ? (base >> mip) : 0u;
    return extent ? extent : 1u;
}

static inline uint32_t native_snapshot_subresource_first(const native_snapshot_resource *resource,
    uint32_t mip, uint32_t layer)
{
    uint32_t layer_tiles = resource->mip_tiles_x[mip] * resource->mip_tiles_y[mip];
    return resource->first + resource->mip_first[mip] + layer * layer_tiles;
}

/* One per base view a lowering meets, released by native_snapshot_lower_end. */
typedef struct native_snapshot_view {
    doe_resource_view *view;           /* Base view, kept alive by the submission's commands. */
    doe_vk_texture_view *slot;         /* Same view description over the slot image. */
    doe_vk_texture_view *saved;
    size_t resource;
} native_snapshot_view;

typedef struct native_snapshot {
    native_device *device;             /* The snapshot holds one device reference. */
    size_t count, buffer_count;
    native_snapshot_resource *resources;
    native_snapshot_view *views;
    size_t view_count, view_capacity;
    WGPUBuffer marks;                  /* One u32 per page or tile, then the sink word. */
    uint32_t mark_words;
    uint8_t *host_marks;               /* Submission-time marks of the open branch. */
    uint8_t *last_marks;               /* GPU and host marks of the last ended branch. */
    bool active, filled, swapped;
    DoeNativeSnapshotLedger ledger;
} native_snapshot;

/* Pipeline creation: the module's writable resources and whether the selected
 * SPIR-V carries marks. False when a marked pipeline cannot be represented. */
bool native_marks_pipeline(native_pipeline *pipeline, const doe_shader_view *view);
/* Dispatch lowering: the hidden mark binding and immediate words. */
doe_vk_status native_marks_dispatch(native_device *device, const native_pipeline *pipeline,
    const doe_vk_binding_resource *bindings, doe_vk_binding_resource *mark, uint32_t *words);
#if defined(_WIN32)
native_failure native_marks_dispatch_d3d12(native_device *device, const native_pipeline *pipeline,
    const doe_resource_binding *resolved, doe_dx_buffer_binding *mark, uint32_t *words);
#endif
/* Submission lowering of an open branch: refuses unmarked writes, records the
 * host marks of fixed-function writes and lowers tracked resources against
 * the slot until native_snapshot_lower_end. Outside a branch it is
 * native_snapshot_admit_base. */
native_failure native_snapshot_lower_begin(native_device *device, doe_resource_commands *const *commands,
    size_t count);
void native_snapshot_lower_end(native_device *device);
void native_snapshot_lower_retry(native_device *device);
/* While a snapshot is live and no branch is open the base is frozen: refuses
 * (UNSUPPORTED) commands that would write a tracked resource, because the next
 * restore copies back only the previous branch's units. */
native_failure native_snapshot_admit_base(const native_device *device, doe_resource_commands *const *commands,
    size_t count);
/* True when a live snapshot tracks the queue-write destination: inside a
 * branch the write would bypass the slot, outside one it changes the base. */
bool native_snapshot_tracks_buffer(const native_device *device, const doe_resource_buffer *buffer);
bool native_snapshot_tracks_texture(const native_device *device, const doe_resource_texture *texture);
/* The texel size of a format the snapshot can copy by tiles, else 0. */
uint32_t native_snapshot_texel_bytes(WGPUTextureFormat format);
#endif
