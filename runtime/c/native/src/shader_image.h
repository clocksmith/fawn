/* SPDX-License-Identifier: MIT */
#ifndef DOE_NATIVE_SHADER_IMAGE_H
#define DOE_NATIVE_SHADER_IMAGE_H
#include <stddef.h>
#include <stdint.h>
#include <stdbool.h>

enum { IMAGE_LIMIT = 512 * 1024 * 1024 };
typedef struct image_hash {
    uintptr_t owner; /* Loader identity, never serialized into the digest. */
    uint8_t digest[32];
    size_t bytes;
    size_t spans;
} image_hash;

/* Shared span hashing. The platform reader must first validate each mapped extent. */
bool native_image_reuse(uintptr_t owner, const image_hash *prior, size_t count, image_hash *out);
bool native_image_span(image_hash *hash, uintptr_t base, uintptr_t address, size_t size);
bool native_image_span_bytes(image_hash *hash, uintptr_t base, uintptr_t address,
    const void *bytes, size_t size);

/* One reader for the platform's loaded image format. */
bool native_image_load(uintptr_t anchor, const image_hash *prior, size_t count, image_hash *hash);
bool native_image_build_id(uintptr_t anchor, const image_hash *prior, size_t count, image_hash *hash);
#endif
