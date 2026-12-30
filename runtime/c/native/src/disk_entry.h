/* SPDX-License-Identifier: MIT */
#ifndef DOE_NATIVE_DISK_ENTRY_H
#define DOE_NATIVE_DISK_ENTRY_H
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/* An entry in the folder of shader_disk_cache.h whose content only its writer
 * understands: the SHA-256 of all that follows, `doe-cache-entry1`, the key, the
 * content. The key says everything that the content depends on. The JavaScript
 * runtime writes its entries in this form too. */
enum { NATIVE_DISK_KEY_BYTES = 32, NATIVE_DISK_ENTRY_HEADER_BYTES = 80 };
/* Whether a file that starts so is such an entry. */
bool native_disk_entry_starts(const uint8_t *start, size_t size);
/* The same form in memory, for a store other than the folder. An entry to free, or
 * NULL: no memory, or the content is over the limit of the folder's entries. */
uint8_t *native_disk_entry_make(const uint8_t key[NATIVE_DISK_KEY_BYTES], const uint8_t *content, size_t size, size_t *length);
/* The content inside the entry. NULL: it is damaged or has another key. */
const uint8_t *native_disk_entry_content(const uint8_t *entry, size_t length,
    const uint8_t key[NATIVE_DISK_KEY_BYTES], size_t *size);
/* The entry, for the caller to free, with *content inside it. NULL: there is none,
 * it is damaged, or nothing persists. */
uint8_t *native_disk_entry_read(const uint8_t key[NATIVE_DISK_KEY_BYTES], const uint8_t **content, size_t *size);
/* Hands the entry to native_disk_write. */
void native_disk_entry_write(const uint8_t key[NATIVE_DISK_KEY_BYTES], const uint8_t *content, size_t size);
#endif
