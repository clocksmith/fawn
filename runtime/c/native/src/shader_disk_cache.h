/* SPDX-License-Identifier: MIT */
#ifndef DOE_NATIVE_SHADER_DISK_CACHE_H
#define DOE_NATIVE_SHADER_DISK_CACHE_H
#include "doe_shader_artifact.h"
/* An entry is this, its key in 64 hexadecimal digits, and `.bin`. Entries without
 * the prefix are from before the folder had a limit: nothing reads or removes them. */
#define NATIVE_SHADER_DISK_PREFIX "doe-shader-2-"
/* These are optional acceleration operations: misses/corruption/I/O/OOM never
 * replace the compiler result. Caller holds ordinary immutable module leases. */
doe_shader *native_shader_disk_lookup(const uint8_t image_identity[32], const doe_shader *,
    const DoeCompilerEntrySelectionV5 *, const DoeCompilerOverrideValueV13 *, size_t,
    const doe_shader_metal_pipeline *);
/* Hands the entry to native_disk_write. */
void native_shader_disk_store(const uint8_t image_identity[32], const doe_shader *,
    const DoeCompilerEntrySelectionV5 *, const DoeCompilerOverrideValueV13 *, size_t,
    const doe_shader_metal_pipeline *, const doe_shader *);
/* Where the entries are, for the caller to free. NULL: nothing persists. */
char *native_shader_disk_directory(void);
/* The entry of a key, a SHA-256, for the caller to free; `create` makes its folder. NULL: nothing persists. */
char *native_shader_disk_path(const uint8_t key[32], bool create);
/* True for one key in 64: storing an entry under it brings native_shader_disk_limit.
 * Any 64 new entries bring one on average, whichever processes wrote them. */
bool native_shader_disk_limit_due(const uint8_t key[32]);
/* Later, when no pipeline is being compiled, removes the entries that were not
 * used for longest if the folder has become too large (shader_disk_limit.c). */
void native_shader_disk_limit(void);
#endif
