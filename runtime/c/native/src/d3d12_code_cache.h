/* SPDX-License-Identifier: MIT */
#ifndef DOE_NATIVE_D3D12_CODE_CACHE_H
#define DOE_NATIVE_D3D12_CODE_CACHE_H
#include <stddef.h>
#include <stdint.h>

enum { NATIVE_CODE_KEY_BYTES = 32 };
/* Compiled stages of one device, by the SHA-256 of everything that went into
 * them. DXC takes about 10 ms for a small stage, and pipelines often share one.
 * Any thread may call; a full cache drops what was not used for the longest time. */
typedef struct native_code_cache native_code_cache;
typedef struct native_code_owner {
    void (*retain)(void *code);
    void (*release)(void *code);
} native_code_owner;

/* NULL without memory. Every other function takes NULL as a cache that holds nothing. */
native_code_cache *native_code_cache_create(native_code_owner owner);
void native_code_cache_destroy(native_code_cache *cache);
/* The caller owns one reference to the result. */
void *native_code_cache_find(native_code_cache *cache, const uint8_t key[NATIVE_CODE_KEY_BYTES]);
/* Keeps a reference of its own, unless the code alone is over the limit or already there. */
void native_code_cache_add(native_code_cache *cache, const uint8_t key[NATIVE_CODE_KEY_BYTES], void *code, size_t bytes);
#endif
