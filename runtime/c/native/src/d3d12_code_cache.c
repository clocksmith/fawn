/* SPDX-License-Identifier: MIT */
#include "d3d12_code_cache.h"
#include "../../platform/include/doe_platform.h"
#include <stdlib.h>
#include <string.h>

/* Chosen bounds. A pipeline whose stages are here takes 0.2 ms instead of 40
 * (commit 196445ec06). */
enum { ENTRIES = 512 };
static const size_t byte_limit = 32u * 1024u * 1024u;

typedef struct code_entry {
    uint8_t key[NATIVE_CODE_KEY_BYTES];
    void *code; /* NULL marks a free entry. */
    size_t bytes;
    uint64_t used;
} code_entry;
struct native_code_cache {
    doe_mutex mutex;
    native_code_owner owner;
    uint64_t clock;
    size_t bytes;
    code_entry entries[ENTRIES];
};

native_code_cache *native_code_cache_create(native_code_owner owner)
{
    native_code_cache *cache = calloc(1, sizeof(*cache));
    if (!cache) return NULL;
    if (doe_mutex_init(&cache->mutex, false).status != DOE_HOST_OK) {
        free(cache);
        return NULL;
    }
    cache->owner = owner;
    return cache;
}

void native_code_cache_destroy(native_code_cache *cache)
{
    if (!cache) return;
    for (size_t i = 0; i < ENTRIES; ++i)
        if (cache->entries[i].code) cache->owner.release(cache->entries[i].code);
    (void)doe_mutex_destroy(&cache->mutex);
    free(cache);
}

static code_entry *entry_of(native_code_cache *cache, const uint8_t key[NATIVE_CODE_KEY_BYTES])
{
    for (size_t i = 0; i < ENTRIES; ++i) {
        code_entry *entry = &cache->entries[i];
        if (entry->code && !memcmp(entry->key, key, NATIVE_CODE_KEY_BYTES)) return entry;
    }
    return NULL;
}

void *native_code_cache_find(native_code_cache *cache, const uint8_t key[NATIVE_CODE_KEY_BYTES])
{
    if (!cache || doe_mutex_lock(&cache->mutex).status != DOE_HOST_OK) return NULL;
    code_entry *entry = entry_of(cache, key);
    void *code = entry ? entry->code : NULL;
    if (entry) {
        entry->used = ++cache->clock;
        cache->owner.retain(code);
    }
    (void)doe_mutex_unlock(&cache->mutex);
    return code;
}

/* A free entry with `bytes` left under the limit, made by dropping the oldest ones. */
static code_entry *make_room(native_code_cache *cache, size_t bytes)
{
    for (;;) {
        code_entry *vacant = NULL, *oldest = NULL;
        for (size_t i = 0; i < ENTRIES; ++i) {
            code_entry *entry = &cache->entries[i];
            if (!entry->code) vacant = entry;
            else if (!oldest || entry->used < oldest->used) oldest = entry;
        }
        if (vacant && cache->bytes <= byte_limit - bytes) return vacant;
        cache->owner.release(oldest->code);
        cache->bytes -= oldest->bytes;
        oldest->code = NULL;
    }
}

void native_code_cache_add(native_code_cache *cache, const uint8_t key[NATIVE_CODE_KEY_BYTES], void *code, size_t bytes)
{
    if (!cache || !code || bytes > byte_limit || doe_mutex_lock(&cache->mutex).status != DOE_HOST_OK) return;
    if (!entry_of(cache, key)) {
        code_entry *entry = make_room(cache, bytes);
        *entry = (code_entry){.code = code, .bytes = bytes, .used = ++cache->clock};
        memcpy(entry->key, key, NATIVE_CODE_KEY_BYTES);
        cache->bytes += bytes;
        cache->owner.retain(code);
    }
    (void)doe_mutex_unlock(&cache->mutex);
}
