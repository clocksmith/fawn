/* SPDX-License-Identifier: MIT */
#include "shader_cache_identity.h"
#include "doe_compiler.h"
#include "../../shader/include/doe_shader_artifact.h"
#include "../../common/include/doe_sha256.h"

#include <limits.h>
#include <stdlib.h>

#if defined(__SANITIZE_ADDRESS__)
#define NATIVE_IMAGE_ASAN 1
#elif defined(__has_feature)
#if __has_feature(address_sanitizer)
#define NATIVE_IMAGE_ASAN 1
#endif
#endif

#include "shader_image.h"

typedef DoeCompilerStatus (*compiler_entry)(uint32_t, const char *, size_t,
    uint32_t *, size_t, DoeCompilerResult *, size_t);
#if defined(_WIN64)
/* The canonical x64 Windows native builder links the separate audited compiler
 * import library. A plain &function can name a local thunk without dllimport;
 * the IAT slot instead contains the exact loaded implementation address. */
extern compiler_entry __imp_doe_compiler_compile;
#endif

/* Reuse only a completed hash of the same loader-owned image in this call.
 * Native and shader owners are commonly linked into one image; their separate
 * slots in the final identity still bind the exact same immutable bytes. */
bool native_image_reuse(uintptr_t owner, const image_hash *prior, size_t count,
    image_hash *out)
{
    for (size_t i = 0; i < count; ++i) {
        if (prior[i].spans && prior[i].owner == owner) {
            *out = prior[i];
            return true;
        }
    }
    return false;
}

static void little64(uint8_t out[8], uint64_t value)
{
    for (size_t i = 0; i < 8; ++i) out[i] = (uint8_t)(value >> (i * 8));
}

static bool span_extent(const image_hash *hash, uintptr_t base, uintptr_t address, size_t size)
{
    return address && address >= base && size <= UINTPTR_MAX - address &&
        hash->bytes <= IMAGE_LIMIT && size <= IMAGE_LIMIT - hash->bytes && hash->spans != SIZE_MAX;
}

/* A domain-separated sequence of position/length/content hashes. The common
 * SHA-256 engine and its metadata remain normally instrumented. */
bool native_image_span_bytes(image_hash *hash, uintptr_t base, uintptr_t address,
    const void *bytes, size_t size)
{
    uint8_t record[88] = {0};
    if (!size) return true;
    if (!span_extent(hash, base, address, size)) return false;
    memcpy(record, "DOE-IMAGE-SPAN-v1", 17);
    memcpy(record + 24, hash->digest, 32);
    little64(record + 56, (uint64_t)(address - base));
    little64(record + 64, (uint64_t)size);
    /* The content digest joins a separately delimited metadata digest. */
    uint8_t combined[64];
    doe_common_sha256(record, sizeof(record), combined);
    doe_common_sha256(bytes, size, combined + 32);
    doe_common_sha256(combined, sizeof(combined), hash->digest);
    hash->bytes += size;
    hash->spans++;
    return true;
}

#if defined(NATIVE_IMAGE_ASAN)
/* The loader's validated readonly extent is a mapped byte sequence, including
 * padding that ASan poisons between individual C globals. Copy only that
 * foreign extent into ordinary owned bytes; never unpoison it or exempt SHA.
 * Volatile byte loads prevent an intercepted memcpy or widened source reads.
 * This private boundary is used only after platform loader/region validation. */
__attribute__((no_sanitize_address, noinline))
static void loaded_memory_copy(uint8_t *owned, uintptr_t address, size_t size)
{
    const volatile uint8_t *source = (const volatile uint8_t *)address;
    for (size_t i = 0; i < size; ++i) owned[i] = source[i];
}
#endif

bool native_image_span(image_hash *hash, uintptr_t base, uintptr_t address, size_t size)
{
    if (!size) return true;
    if (!span_extent(hash, base, address, size)) return false;
#if defined(NATIVE_IMAGE_ASAN)
    /* Preserve the exact loaded-memory digest scheme. Only sanitizer builds
     * need an owned span; ordinary builds keep constant-space zero-copy SHA.
     * Enforce the existing total image budget before allocation or raw reads. */
    uint8_t *owned = malloc(size);
    if (!owned) return false;
    loaded_memory_copy(owned, address, size);
    bool valid = native_image_span_bytes(hash, base, address, owned, size);
    free(owned);
    return valid;
#else
    return native_image_span_bytes(hash, base, address, (const void *)address, size);
#endif
}

#if !defined(__linux__) && !defined(_WIN32) && !defined(__APPLE__)
bool native_image_load(uintptr_t anchor, const image_hash *prior, size_t count, image_hash *hash)
{
    (void)anchor;
    (void)prior;
    (void)count;
    (void)hash;
    return false;
}

bool native_image_build_id(uintptr_t anchor, const image_hash *prior, size_t count, image_hash *hash)
{
    return native_image_load(anchor, prior, count, hash);
}
#endif

static compiler_entry compiler_address_of_entry(void)
{
#if defined(_WIN64)
    return __imp_doe_compiler_compile;
#elif defined(_WIN32)
    return NULL; /* No unverified x86 thunk guess. */
#else
    return doe_compiler_compile;
#endif
}

bool native_build_identity(uint8_t digest[32])
{
    if (!digest) return false;
    bool (*native_function)(uint8_t *) = native_build_identity;
    compiler_entry compiler_function = compiler_address_of_entry();
    if (!compiler_function) return false;
    uintptr_t native_address = 0, compiler_address = 0;
    _Static_assert(sizeof(native_function) == sizeof(native_address), "native function address size");
    _Static_assert(sizeof(compiler_function) == sizeof(compiler_address), "compiler function address size");
    memcpy(&native_address, &native_function, sizeof(native_address));
    memcpy(&compiler_address, &compiler_function, sizeof(compiler_address));
    image_hash owners[2] = {0};
    if (!native_image_build_id(native_address, NULL, 0, &owners[0]) ||
        !native_image_build_id(compiler_address, owners, 1, &owners[1])) return false;
    uint8_t combined[88] = {0};
    memcpy(combined, "DOE-LOADED-BUILD-IDS-v1", 23);
    memcpy(combined + 24, owners[0].digest, 32);
    memcpy(combined + 56, owners[1].digest, 32);
    doe_common_sha256(combined, sizeof(combined), digest);
    return true;
}

bool native_shader_cache_identity(uint8_t digest[32])
{
    if (!digest) return false;
    uintptr_t native_address = 0;
    uintptr_t compiler_address = 0;
    uintptr_t shader_address = 0;
    bool (*native_function)(uint8_t *) = native_shader_cache_identity;
    compiler_entry compiler_function = compiler_address_of_entry();
    doe_shader_status (*shader_function)(const doe_shader *,
        const DoeCompilerEntrySelectionV5 *, const DoeCompilerOverrideValueV13 *, size_t,
        const doe_shader_metal_pipeline *, const void *, size_t, doe_shader **) =
        doe_shader_artifact_read;
    _Static_assert(sizeof(shader_function) == sizeof(shader_address), "shader function address size");
    _Static_assert(sizeof(native_function) == sizeof(native_address), "native function address size");
    _Static_assert(sizeof(compiler_function) == sizeof(compiler_address), "compiler function address size");
    memcpy(&native_address, &native_function, sizeof(native_address));
    if (!compiler_function) return false;
    memcpy(&compiler_address, &compiler_function, sizeof(compiler_address));
    memcpy(&shader_address, &shader_function, sizeof(shader_address));
    image_hash owners[3] = {0};
    if (!native_image_load(native_address, NULL, 0, &owners[0]) ||
        !native_image_load(compiler_address, owners, 1, &owners[1]) ||
        !native_image_load(shader_address, owners, 2, &owners[2])) return false;
    uint8_t combined[120] = {0};
    memcpy(combined, "DOE-LOADED-OWNERS-v2", 20);
    memcpy(combined + 24, owners[0].digest, 32);
    memcpy(combined + 56, owners[1].digest, 32);
    memcpy(combined + 88, owners[2].digest, 32);
    doe_common_sha256(combined, sizeof(combined), digest);
    return true;
}
