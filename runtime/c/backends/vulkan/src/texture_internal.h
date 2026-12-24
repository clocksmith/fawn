/* SPDX-License-Identifier: MIT */
#ifndef DOE_VK_TEXTURE_INTERNAL_H
#define DOE_VK_TEXTURE_INTERNAL_H
#include "internal.h"
#include "../include/doe_vk_texture.h"
struct doe_vk_texture {
    doe_vk_context *context;
    uint32_t references;
    doe_vk_texture_desc desc;
    uint32_t texel_bytes;
    uint32_t layout;
    size_t subresource_count;
    uint8_t *initialized;
    doe_vk_status content_status;
    doe_vk_commands *recording_owner;
    struct doe_vk_texture_use *recording_use; /* The owner's use of this image. */
    bool borrowed_image, external_alive;
    /* OPAQUE_FD import (external.c): usable only between acquire and release. */
    bool imported, external_acquired;
    /* A release recorded by this queue during one access (external.c). Until
     * the access ends, the next recording that uses the image acquires it back
     * from EXTERNAL with the same layout and contents and no producer wait.
     * The release's published sync file, layout and contents state wait here
     * for the access end; external_release_owner is weak, compared only. */
    bool external_reacquire, external_release_initialized;
    uint32_t external_release_layout;
    int external_release_fd;
    const doe_vk_commands *external_release_owner;
    bool evicted; /* destroy() freed image and memory (doe_vk_texture_evict). */
    bool evict_requested; /* destroy() while command uses remained: evict at the last. */
    uint32_t command_uses; /* Commands holding a use (recording, queued or running). */
    doe_vk_commands *external_owner; /* Prepared presentation seals this frame. */
    doe_vk_texture *retired_frame_next; /* Surface generation owns retained, stale frames. */
    VkImage image;
    VkDeviceMemory memory;
    uint64_t memory_bytes;
    /* Mutable-format list (image format first); zero count when immutable. */
    doe_vk_texture_format view_formats[2];
    uint32_t view_format_count;
};
struct doe_vk_texture_view {
    doe_vk_texture *texture;
    uint32_t references;
    doe_vk_texture_view_desc desc;
    uint32_t aspects; /* Resolved native aspect bits of this view. */
    doe_vk_texture_format format; /* Resolved view format (image or its pair). */
    VkImageView view;
};
struct doe_vk_sampler {
    doe_vk_context *context;
    uint32_t references;
    VkSampler sampler;
};
typedef struct doe_vk_texture_use {
    doe_vk_texture *texture;
    uint32_t layout;
    uint8_t *initialized;
    /* External ownership changes recorded here (DOE_VK_EXTERNAL_* bits); a
     * recording that never reached the queue undoes them on release. */
    uint8_t external_changes;
    struct doe_vk_texture_use *next;
} doe_vk_texture_use;
static inline uint32_t doe_vk_samples(uint32_t requested) {
    return requested != 0 ? requested : 1;
}
/* The srgb/unorm reinterpretation pair of a format, or zero. */
doe_vk_texture_format doe_vk_srgb_pair(doe_vk_texture_format format);
doe_vk_status doe_vk_image_format_properties(doe_vk_context *context,
    const doe_vk_texture_desc *desc, VkImageFormatProperties *out);
doe_vk_status doe_vk_attachment_samples(doe_vk_context *context,
    doe_vk_texture_format format, uint32_t *out);
/* Initialization bytes are per-aspect masks (color1, depth2, stencil4). */
uint32_t doe_vk_format_aspects(doe_vk_texture_format format);
/* Texel block extent by axis (x=0, y=1); ASTC need not be square. */
uint32_t doe_vk_format_block_extent(doe_vk_texture_format format, uint32_t axis);
/* Any non-identity channel: such a view is sampled-only. */
bool doe_vk_texture_view_swizzled(const doe_vk_texture_view *view);
bool doe_vk_texture_view_swizzled_desc(const doe_vk_texture_view_desc *desc);
/* 3D color-attachment images are 2D_ARRAY_COMPATIBLE; a 2D view of one of
 * their mips' depth slices is a render attachment. */
bool doe_vk_texture_slice_renderable(const doe_vk_texture_desc *desc);
uint32_t doe_vk_texture_view_usage(const doe_vk_texture_view *view);
bool doe_vk_texture_view_is_slice(const doe_vk_texture_view *view);
/* One aspect-selection owner for views and transfers: ALL resolves to every
 * format aspect; DEPTH/STENCIL must be present in the format. */
doe_vk_status doe_vk_texture_aspects(const doe_vk_texture *texture, doe_vk_texture_aspect aspect, uint32_t *out);
/* A command use ended (doe_vk_textures_release): the last one completes a
 * requested eviction. Before the texture reference it held is dropped. */
void doe_vk_texture_use_released(doe_vk_texture *texture);
/* external.c: ownership changes a use records, the first-use reacquire within
 * one access, and the undo for a recording that never reached the queue. */
enum { DOE_VK_EXTERNAL_ACQUIRED = 1, DOE_VK_EXTERNAL_REACQUIRED = 2, DOE_VK_EXTERNAL_RELEASED = 4 };
doe_vk_status doe_vk_external_reacquire(doe_vk_commands *commands, doe_vk_texture_use *use);
void doe_vk_external_undo(doe_vk_texture_use *use);
doe_vk_status doe_vk_use_texture(doe_vk_commands *commands, doe_vk_texture *texture,
    doe_vk_texture_use **out);
void doe_vk_texture_transition(doe_vk_commands *commands, doe_vk_texture_use *use,
    uint32_t layout);
/* Moves only the view's subresources. The caller moves them back, so the use's
 * one layout stays true for the whole image outside that span. */
void doe_vk_texture_view_transition(doe_vk_commands *commands, const doe_vk_texture_view *view,
    uint32_t from, uint32_t to);
/* Views of one texture naming a common mip and layer. The depth slices of a 3D
 * mip are one subresource, so they always overlap. Aspects are the caller's. */
bool doe_vk_texture_views_overlap(const doe_vk_texture_view *a, const doe_vk_texture_view *b);
void doe_vk_textures_complete(doe_vk_commands *commands, doe_vk_status status);
void doe_vk_textures_release(doe_vk_commands *commands);
doe_vk_status doe_vk_texture_transfer_region(const doe_vk_context *context,
    const doe_vk_texture *texture, doe_vk_texture_region region);
doe_vk_status doe_vk_texture_copy_region(const doe_vk_texture *texture,
    doe_vk_texture_region region, uint64_t buffer_size,
    doe_vk_texture_buffer_layout layout, VkBufferImageCopy *out);
#endif
