/* SPDX-License-Identifier: MIT
 * Shared uploads. Once the embedder lists content hashes, a queue write that
 * fills a whole Metal buffer with listed bytes makes that buffer share one
 * allocation with every other buffer, on any device of the same GPU, that
 * uploaded the same bytes. The second uploader's own allocation is released
 * before it is written, so its pages are never touched. Every sharer is
 * sealed; a later write gives the writer a private copy (shared_weights_metal.c).
 * A sole holder's write copies too, so a write costs the same shared or not.
 * The registry holds the allocation itself, not a buffer, so it outlives the
 * device that uploaded first. Device mutex first, then the registry mutex. */
#include "doe_native_snapshot.h"
#include "metal_frontend.h"
#include "../../common/include/doe_sha256.h"
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum { SHARED_UPLOAD_MIN_BYTES = 65536 };

typedef struct shared_upload {
    uint8_t hash[32];
    size_t size;
    const void *gpu; /* Metal device identity. */
    void *allocation;
    unsigned sharers;
    struct shared_upload *next;
} shared_upload;

static pthread_mutex_t registry_mutex = PTHREAD_MUTEX_INITIALIZER;
static pthread_once_t environment_once = PTHREAD_ONCE_INIT;
static shared_upload *registry;
static uint8_t *listed_hashes; /* Sorted, 32 bytes each. */
static size_t listed_count;
static uint64_t counts[3]; /* Offered, adopted, adopted bytes. */
static bool trace; /* DOE_SHARED_UPLOAD_TRACE: log each large queue write and its hash; shares nothing by itself. */

static int compare_hash(const void *a, const void *b) { return memcmp(a, b, 32); }

void doeNativeShareListedUploads(const uint8_t *sha256, size_t count)
{
    uint8_t *copy = NULL;
    if (sha256 && count && count <= SIZE_MAX / 32 && (copy = malloc(count * 32))) {
        memcpy(copy, sha256, count * 32);
        qsort(copy, count, 32, compare_hash);
    }
    pthread_mutex_lock(&registry_mutex);
    free(listed_hashes);
    listed_hashes = copy;
    listed_count = copy ? count : 0;
    pthread_mutex_unlock(&registry_mutex);
    native_shared_weights_install_private_copy();
}

void doeNativeSharedUploadCounts(uint64_t *offered, uint64_t *adopted, uint64_t *adopted_bytes)
{
    pthread_mutex_lock(&registry_mutex);
    if (offered) *offered = counts[0];
    if (adopted) *adopted = counts[1];
    if (adopted_bytes) *adopted_bytes = counts[2];
    pthread_mutex_unlock(&registry_mutex);
}

/* DOE_SHARED_UPLOAD_LIST names a file of SHA-256 hashes, one 64-digit hex line each. */
static void load_environment(void)
{
    const char *path = getenv("DOE_SHARED_UPLOAD_LIST");
    trace = getenv("DOE_SHARED_UPLOAD_TRACE") != NULL;
    FILE *file = path && *path ? fopen(path, "r") : NULL;
    if (!file) {
        if (path && *path) fprintf(stderr, "doe_shared_upload: list not readable: %s\n", path);
        return;
    }
    uint8_t *hashes = NULL;
    size_t count = 0, capacity = 0;
    char line[160];
    while (fgets(line, sizeof(line), file)) {
        uint8_t hash[32];
        int digits = 0;
        for (; digits < 64; digits++) {
            const char c = line[digits];
            const int value = c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 :
                c >= 'A' && c <= 'F' ? c - 'A' + 10 : -1;
            if (value < 0) break;
            hash[digits / 2] = (uint8_t)(digits % 2 ? hash[digits / 2] | value : value << 4);
        }
        if (digits != 64) continue;
        if (count == capacity) {
            capacity = capacity ? capacity * 2 : 256;
            uint8_t *grown = realloc(hashes, capacity * 32);
            if (!grown) break;
            hashes = grown;
        }
        memcpy(hashes + count++ * 32, hash, 32);
    }
    fclose(file);
    fprintf(stderr, "doe_shared_upload: %zu hashes listed\n", count);
    doeNativeShareListedUploads(hashes, count);
    free(hashes);
}

bool native_shared_upload_candidate(const doe_resource_buffer *buffer, const native_buffer *payload,
    uint64_t offset, size_t size)
{
    pthread_once(&environment_once, load_environment);
    if ((!listed_count && !trace) || size < SHARED_UPLOAD_MIN_BYTES || !payload ||
        payload->device->backend.kind != WGPUBackendType_Metal || !payload->handle.metal) return false;
    const bool whole = !offset && !payload->shared_upload &&
        doe_resource_buffer_description(buffer)->size == size &&
        doe_mtl_buffer_size(payload->handle.metal) == size &&
        doe_resource_buffer_sealable(buffer) && !doe_resource_buffer_sealed(buffer);
    if (trace && !whole)
        fprintf(stderr, "doe_shared_upload_trace: partial offset=%llu size=%zu buffer=%llu usage=0x%x\n",
            (unsigned long long)offset, size, (unsigned long long)doe_resource_buffer_description(buffer)->size,
            (unsigned)doe_resource_buffer_description(buffer)->usage);
    return whole;
}

static shared_upload *find(const uint8_t hash[32], size_t size, const void *gpu)
{
    for (shared_upload *entry = registry; entry; entry = entry->next)
        if (entry->size == size && entry->gpu == gpu && !memcmp(entry->hash, hash, 32)) return entry;
    return NULL;
}

bool native_shared_upload_adopt(doe_resource_buffer *buffer, native_buffer *payload, const void *bytes,
    size_t size, uint8_t hash[32], bool *listed)
{
    doe_mtl_context *context = payload->device->backend.value.metal.context;
    bool adopted = false;
    doe_common_sha256(bytes, size, hash);
    if (trace) {
        char hex[65];
        doe_common_sha256_hex(hash, hex);
        fprintf(stderr, "doe_shared_upload_trace: whole sha256=%s size=%zu\n", hex, size);
    }
    pthread_mutex_lock(&registry_mutex);
    *listed = listed_count && bsearch(hash, listed_hashes, listed_count, 32, compare_hash);
    shared_upload *entry = *listed ? find(hash, size, doe_mtl_context_device(context)) : NULL;
    const void *held = entry ? doe_mtl_allocation_contents(context, entry->allocation) : NULL;
    doe_mtl_buffer *alias = NULL;
    /* The hash picks the candidate; the bytes decide. */
    if (held && !memcmp(held, bytes, size) &&
        doe_mtl_buffer_from_allocation(context, entry->allocation, size, &alias, NULL) == DOE_MTL_OK) {
        doe_mtl_buffer *own = payload->handle.metal;
        payload->handle.metal = alias;
        doe_mtl_buffer_release(own); /* Never written: its pages were never touched. */
        payload->shared_upload = entry;
        entry->sharers++;
        counts[1]++;
        counts[2] += size;
        adopted = true;
    }
    pthread_mutex_unlock(&registry_mutex);
    if (adopted) fprintf(stderr, "doe_shared_upload: joined size=%zu\n", size);
    if (adopted && doe_resource_buffer_seal(buffer) != DOE_RESOURCE_OK) abort(); /* A candidate is sealable. */
    return adopted;
}

void native_shared_upload_offer(doe_resource_buffer *buffer, native_buffer *payload, const uint8_t hash[32])
{
    doe_mtl_context *context = payload->device->backend.value.metal.context;
    const size_t size = (size_t)doe_mtl_buffer_size(payload->handle.metal);
    bool offered = false;
    pthread_mutex_lock(&registry_mutex);
    shared_upload *entry = find(hash, size, doe_mtl_context_device(context)) ? NULL : calloc(1, sizeof(*entry));
    if (entry && (entry->allocation = doe_mtl_buffer_allocation_retain(payload->handle.metal))) {
        memcpy(entry->hash, hash, 32);
        entry->size = size;
        entry->gpu = doe_mtl_context_device(context);
        entry->sharers = 1;
        entry->next = registry;
        registry = entry;
        payload->shared_upload = entry;
        counts[0]++;
        offered = true;
    } else free(entry);
    pthread_mutex_unlock(&registry_mutex);
    if (offered) fprintf(stderr, "doe_shared_upload: first size=%zu\n", size);
    if (offered && doe_resource_buffer_seal(buffer) != DOE_RESOURCE_OK) abort();
}

bool native_shared_upload_leave(native_buffer *payload)
{
    bool last = false;
    pthread_mutex_lock(&registry_mutex);
    shared_upload *entry = payload->shared_upload;
    payload->shared_upload = NULL;
    if (entry && --entry->sharers == 0) {
        shared_upload **link = &registry;
        while (*link != entry) link = &(*link)->next;
        *link = entry->next;
        doe_mtl_allocation_release(payload->device->backend.value.metal.context, entry->allocation);
        free(entry);
        last = true;
    }
    pthread_mutex_unlock(&registry_mutex);
    return last;
}
