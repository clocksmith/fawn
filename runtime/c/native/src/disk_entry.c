/* SPDX-License-Identifier: MIT */
#include "disk_entry.h"
#include "disk_writer.h"
#include "shader_disk_cache.h"
#include "../../backends/vulkan/src/cache_file.h"
#include "../../common/include/doe_sha256.h"
#include <stdlib.h>
#include <string.h>

enum { DIGEST_BYTES = 32, MARK_BYTES = 16 };
static const char mark[] = "doe-cache-entry1";
_Static_assert(sizeof(mark) - 1 == MARK_BYTES, "mark length");
_Static_assert(DIGEST_BYTES + MARK_BYTES + NATIVE_DISK_KEY_BYTES == NATIVE_DISK_ENTRY_HEADER_BYTES, "header length");

bool native_disk_entry_starts(const uint8_t *start, size_t size)
{
    return size >= NATIVE_DISK_ENTRY_HEADER_BYTES && !memcmp(start + DIGEST_BYTES, mark, MARK_BYTES);
}

uint8_t *native_disk_entry_make(const uint8_t key[NATIVE_DISK_KEY_BYTES], const uint8_t *content, size_t size, size_t *length)
{
    if (size > DOE_VK_CACHE_MAX_BYTES - NATIVE_DISK_ENTRY_HEADER_BYTES) return NULL;
    uint8_t *bytes = malloc(NATIVE_DISK_ENTRY_HEADER_BYTES + size);
    if (!bytes) return NULL;
    *length = NATIVE_DISK_ENTRY_HEADER_BYTES + size;
    memcpy(bytes + DIGEST_BYTES, mark, MARK_BYTES);
    memcpy(bytes + DIGEST_BYTES + MARK_BYTES, key, NATIVE_DISK_KEY_BYTES);
    if (size) memcpy(bytes + NATIVE_DISK_ENTRY_HEADER_BYTES, content, size);
    doe_common_sha256(bytes + DIGEST_BYTES, *length - DIGEST_BYTES, bytes);
    return bytes;
}

const uint8_t *native_disk_entry_content(const uint8_t *entry, size_t length,
    const uint8_t key[NATIVE_DISK_KEY_BYTES], size_t *size)
{
    uint8_t digest[DIGEST_BYTES];
    if (!native_disk_entry_starts(entry, length) ||
        memcmp(entry + DIGEST_BYTES + MARK_BYTES, key, NATIVE_DISK_KEY_BYTES)) return NULL;
    doe_common_sha256(entry + DIGEST_BYTES, length - DIGEST_BYTES, digest);
    if (memcmp(entry, digest, DIGEST_BYTES)) return NULL;
    *size = length - NATIVE_DISK_ENTRY_HEADER_BYTES;
    return entry + NATIVE_DISK_ENTRY_HEADER_BYTES;
}

uint8_t *native_disk_entry_read(const uint8_t key[NATIVE_DISK_KEY_BYTES], const uint8_t **content, size_t *size)
{
    char *path = native_shader_disk_path(key, false);
    uint8_t *bytes = NULL;
    size_t length = 0;
    if (!path || !doe_vk_cache_read(path, &bytes, &length)) {
        free(path);
        return NULL;
    }
    *content = native_disk_entry_content(bytes, length, key, size);
    if (*content) doe_vk_cache_used(path);
    free(path);
    if (*content) return bytes;
    free(bytes);
    return NULL;
}

void native_disk_entry_write(const uint8_t key[NATIVE_DISK_KEY_BYTES], const uint8_t *content, size_t size)
{
    size_t length = 0;
    uint8_t *bytes = native_disk_entry_make(key, content, size, &length);
    char *path = bytes ? native_shader_disk_path(key, true) : NULL;
    if (!path) {
        free(bytes);
        return;
    }
    native_disk_write(path, bytes, length, native_shader_disk_limit_due(key));
}
