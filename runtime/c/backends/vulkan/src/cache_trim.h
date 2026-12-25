/* SPDX-License-Identifier: MIT */
#ifndef DOE_VK_CACHE_TRIM_H
#define DOE_VK_CACHE_TRIM_H
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
/* A file's first bytes, as `owns` sees them; a shorter file has fewer. */
enum { DOE_VK_CACHE_START_BYTES = 128 };
typedef struct doe_vk_cache_trim_options {
    const char *prefix; /* Of an entry's name; no other file is counted or removed. */
    uint64_t limit, target; /* Above `limit` bytes on disk the oldest entries go, until `target` remain. */
    bool (*owns)(const uint8_t *start, size_t size); /* Whether the cache wrote a file that starts so. */
    bool (*may_go_on)(void); /* Asked before each file. */
} doe_vk_cache_trim_options;
typedef struct doe_vk_cache_trim_result {
    uint64_t files, bytes; /* Of the entries found. */
    uint64_t removed_files, removed_bytes;
} doe_vk_cache_trim_result;
/* Limits a folder of entries named by a prefix, 64 hexadecimal digits and `.bin`,
 * written by doe_vk_cache_replace. A file's date is that of its last use, to within a
 * day (doe_vk_cache_used). Also removes what a process that ended while writing
 * left behind more than an hour ago. Touches no other file, and none that `owns`
 * does not know. Several processes may do this at once, while others read and
 * write: a file that cannot be removed stays. False: told to stop, or the
 * folder cannot be read. */
bool doe_vk_cache_trim(const char *directory, const doe_vk_cache_trim_options *options,
    doe_vk_cache_trim_result *result);
#endif
