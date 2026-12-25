/* SPDX-License-Identifier: MIT */
#ifndef DOE_VK_CACHE_FILE_H
#define DOE_VK_CACHE_FILE_H
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
enum { DOE_VK_CACHE_MAX_BYTES = 32 * 1024 * 1024 };
/* Where a cache of this name belongs for the user: `$HOME/.cache/doe/name`, on
 * Windows `%LOCALAPPDATA%\doe\name`. NULL if the environment names no such
 * place; the current directory never is one. The caller frees it. */
char *doe_vk_cache_user_directory(const char *name);
bool doe_vk_cache_directory(const char *directory);
bool doe_vk_cache_read(const char *path, uint8_t **bytes, size_t *size);
/* Readers see the old file or the new one, also while it is being replaced.
 * After a power failure only a `durable` file is sure to be whole; it waits for
 * the disk. Others need a reader that checks a digest. */
bool doe_vk_cache_replace(const char *path, const uint8_t *bytes, size_t size, bool durable);
/* Gives a file that was read today's date, at most once a day: the oldest files
 * are the first that cache_trim.h removes. */
void doe_vk_cache_used(const char *path);
#endif
