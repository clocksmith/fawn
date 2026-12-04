/* SPDX-License-Identifier: MIT */
#ifndef DOE_NATIVE_WEBGPU_ABI_H
#define DOE_NATIVE_WEBGPU_ABI_H
/* The WebGPU ABI a host and Doe must share before the host calls any wgpu*
 * procedure Doe exports. Self-contained: a host includes it beside its own
 * webgpu.h (for Dawn, the generated dawn/webgpu.h) together with a manifest the
 * generator restricted to names that header declares.
 *
 * Each side measures the same named declarations against the header it was
 * compiled with: structs (size, alignment), fields (offset, size), enums (size),
 * enum and flag values and integer constants (value). The host compares its
 * entries with Doe's by name and refuses Doe on any difference or on a name Doe
 * lacks. Names only Doe declares are newer upstream definitions the host cannot
 * pass. Measurement is C only: doe_native_webgpu_abi_measure.h. Generator:
 * runtime/c/native/tools/gen_webgpu_abi_manifest.py. */
#include "doe_native_extension.h"
#include <stddef.h>
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif

#define DOE_NATIVE_WEBGPU_ABI_VERSION 1u

typedef struct DoeNativeWebGPUAbiEntry {
    const char *name;  /* "WGPUType", "WGPUType.field", "WGPUEnum_Value" or "WGPU_CONSTANT" */
    uint64_t first;    /* size, offset or value */
    uint64_t second;   /* alignment for a struct, size for a field, otherwise 0 */
} DoeNativeWebGPUAbiEntry;

/* Measures every entry of Doe's manifest against Doe's own webgpu.h. Writes the
 * first min(capacity, *count) entries and sets *count to the total. Returns 0, or
 * 1 for a different abi_version, a NULL count, entry_size != sizeof(entry), or
 * NULL entries with a nonzero capacity. Names are static strings. */
DOE_NATIVE_EXTENSION uint32_t doeNativeWebGPUAbiManifest(uint32_t abi_version,
    DoeNativeWebGPUAbiEntry *entries, size_t entry_size, size_t capacity, size_t *count);
typedef uint32_t (*DoeNativeWebGPUAbiManifestProc)(uint32_t abi_version,
    DoeNativeWebGPUAbiEntry *entries, size_t entry_size, size_t capacity, size_t *count);

#ifdef __cplusplus
}
#endif

#endif
