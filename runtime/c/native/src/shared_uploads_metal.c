/* SPDX-License-Identifier: MIT
 * Shared uploads. Once the embedder lists content hashes, a queue write that
 * fills a whole Metal or D3D12 buffer with listed bytes makes that buffer share
 * one allocation with every other buffer, on any device of the same GPU, that
 * uploaded the same bytes. The second uploader's own allocation is released
 * before it is written, so its pages are never touched. Every sharer is
 * sealed; a later write gives the writer a private copy (shared_weights_metal.c).
 * A sole holder's write copies too, so a write costs the same shared or not.
 * The registry holds the allocation itself (or kernel NT HANDLE on D3D12), not
 * a buffer, so it outlives the device that uploaded first. Device mutex first,
 * then the registry mutex. */
#include "doe_native_snapshot.h"
#include "metal_frontend.h"
#include "d3d12_frontend.h"
#include "../../common/include/doe_sha256.h"
#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#else
#include <pthread.h>
#endif
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum { SHARED_UPLOAD_MIN_BYTES = 65536 }; /* A chosen bound. */

typedef struct shared_upload {
    uint8_t hash[32];
    size_t size;
#ifdef _WIN32
    uint32_t luid_low;
    int32_t luid_high;
    void *nt_handle;
#else
    const void *gpu; /* Metal device identity. */
    void *allocation;
#endif
    unsigned sharers;
    struct shared_upload *next;
} shared_upload;

static struct {
#ifdef _WIN32
    SRWLOCK mutex;
    INIT_ONCE once;
#else
    pthread_mutex_t mutex;
    pthread_once_t once;
#endif
    shared_upload *registry;
    uint8_t *listed_hashes; /* Sorted, 32 bytes each. */
    atomic_size_t listed_count;
    uint64_t counts[3]; /* Offered, adopted, adopted bytes. */
    bool trace; /* DOE_SHARED_UPLOAD_TRACE: log each large queue write and its hash; shares nothing by itself. */
} shared_uploads = {
#ifdef _WIN32
    .mutex = SRWLOCK_INIT,
    .once = INIT_ONCE_STATIC_INIT,
#else
    .mutex = PTHREAD_MUTEX_INITIALIZER,
    .once = PTHREAD_ONCE_INIT,
#endif
};

static void registry_lock(void)
{
#ifdef _WIN32
    AcquireSRWLockExclusive(&shared_uploads.mutex);
#else
    pthread_mutex_lock(&shared_uploads.mutex);
#endif
}

static void registry_unlock(void)
{
#ifdef _WIN32
    ReleaseSRWLockExclusive(&shared_uploads.mutex);
#else
    pthread_mutex_unlock(&shared_uploads.mutex);
#endif
}

static int compare_hash(const void *a, const void *b) { return memcmp(a, b, 32); }

void doeNativeShareListedUploads(const uint8_t *sha256, size_t count)
{
    uint8_t *copy = NULL;
    if (sha256 && count && count <= SIZE_MAX / 32 && (copy = malloc(count * 32))) {
        memcpy(copy, sha256, count * 32);
        qsort(copy, count, 32, compare_hash);
    }
    registry_lock();
    free(shared_uploads.listed_hashes);
    shared_uploads.listed_hashes = copy;
    atomic_store_explicit(&shared_uploads.listed_count, copy ? count : 0, memory_order_release);
    registry_unlock();
    native_shared_weights_install_private_copy();
}

void doeNativeSharedUploadCounts(uint64_t *offered, uint64_t *adopted, uint64_t *adopted_bytes)
{
    registry_lock();
    if (offered) *offered = shared_uploads.counts[0];
    if (adopted) *adopted = shared_uploads.counts[1];
    if (adopted_bytes) *adopted_bytes = shared_uploads.counts[2];
    registry_unlock();
}

/* DOE_SHARED_UPLOAD_LIST names a file of SHA-256 hashes, one 64-digit hex line each. */
static void load_environment(void)
{
    const char *path = getenv("DOE_SHARED_UPLOAD_LIST");
    shared_uploads.trace = getenv("DOE_SHARED_UPLOAD_TRACE") != NULL;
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

#ifdef _WIN32
static BOOL CALLBACK load_environment_once(PINIT_ONCE once, PVOID parameter, PVOID *context)
{
    (void)once; (void)parameter; (void)context;
    load_environment();
    return TRUE;
}

static void ensure_environment(void)
{
    (void)InitOnceExecuteOnce(&shared_uploads.once, load_environment_once, NULL, NULL);
}

static shared_upload *find_d3d12(const uint8_t hash[32], size_t size, uint32_t luid_low, int32_t luid_high)
{
    for (shared_upload *entry = shared_uploads.registry; entry; entry = entry->next)
        if (entry->size == size && entry->luid_low == luid_low && entry->luid_high == luid_high &&
            !memcmp(entry->hash, hash, 32)) return entry;
    return NULL;
}

static void *drop_sharer_locked(shared_upload *entry)
{
    if (!entry || --entry->sharers != 0) return NULL;
    shared_upload **link = &shared_uploads.registry;
    while (*link != entry) link = &(*link)->next;
    *link = entry->next;
    void *nt_handle = entry->nt_handle;
    free(entry);
    return nt_handle;
}

bool native_shared_upload_candidate(const doe_resource_buffer *buffer, const native_buffer *payload,
    uint64_t offset, size_t size)
{
    ensure_environment();
    const size_t listed_count = atomic_load_explicit(&shared_uploads.listed_count, memory_order_acquire);
    if ((!listed_count && !shared_uploads.trace) || size < SHARED_UPLOAD_MIN_BYTES || !payload ||
        payload->device->backend.kind != WGPUBackendType_D3D12 || !payload->handle.d3d12 ||
        !payload->handle.d3d12->allocation) return false;
    const native_d3d12_buffer *d3d = payload->handle.d3d12;
    const bool whole = !offset && !payload->shared_upload &&
        d3d->memory == DOE_DX_DEFAULT &&
        doe_resource_buffer_description(buffer)->size == size &&
        d3d->allocation_size == size &&
        doe_dx_buffer_owner(d3d->allocation) == NULL &&
        doe_resource_buffer_sealable(buffer) && !doe_resource_buffer_sealed(buffer);
    if (shared_uploads.trace && !whole)
        fprintf(stderr, "doe_shared_upload_trace: partial offset=%llu size=%zu buffer=%llu usage=0x%x\n",
            (unsigned long long)offset, size, (unsigned long long)doe_resource_buffer_description(buffer)->size,
            (unsigned)doe_resource_buffer_description(buffer)->usage);
    return whole;
}

bool native_shared_upload_adopt(doe_resource_buffer *buffer, native_buffer *payload, const void *bytes,
    size_t size, uint8_t hash[32], bool *listed)
{
    doe_dx_context *context = payload->device->backend.value.d3d12.context;
    const doe_dx_caps *caps = &payload->device->backend.value.d3d12.caps;
    doe_common_sha256(bytes, size, hash);
    if (shared_uploads.trace) {
        char hex[65];
        doe_common_sha256_hex(hash, hex);
        fprintf(stderr, "doe_shared_upload_trace: whole sha256=%s size=%zu\n", hex, size);
    }
    registry_lock();
    const size_t listed_count = atomic_load_explicit(&shared_uploads.listed_count, memory_order_relaxed);
    *listed = listed_count && bsearch(hash, shared_uploads.listed_hashes, listed_count, 32, compare_hash);
    shared_upload *entry = *listed ? find_d3d12(hash, size, caps->luid_low, caps->luid_high) : NULL;
    void *nt_handle = NULL;
    if (entry) {
        /* Pin entry->sharers while opening the NT handle outside the registry lock. */
        entry->sharers++;
        nt_handle = entry->nt_handle;
    }
    registry_unlock();
    if (!entry) return false;

    doe_dx_buffer *alias = NULL;
    if (doe_dx_buffer_open_shared_readonly(context, nt_handle, size, &alias, NULL) != DOE_DX_OK) {
        registry_lock();
        void *to_close = drop_sharer_locked(entry);
        registry_unlock();
        doe_dx_shared_handle_close(to_close);
        return false;
    }
    native_d3d12_buffer_swap_shared(payload, alias);
    payload->shared_upload = entry;
    registry_lock();
    shared_uploads.counts[1]++;
    shared_uploads.counts[2] += size;
    registry_unlock();
    fprintf(stderr, "doe_shared_upload: joined size=%zu\n", size);
    if (doe_resource_buffer_seal(buffer) != DOE_RESOURCE_OK) abort(); /* A candidate is sealable. */
    return true;
}

bool native_shared_upload_offer_d3d12(doe_resource_buffer *buffer, native_buffer *payload,
    const void *bytes, size_t size, const uint8_t hash[32],
    doe_resource_status *out_status, native_failure *out_failure, bool *out_submitted)
{
    native_device *device = payload->device;
    doe_dx_context *context = device->backend.value.d3d12.context;
    const doe_dx_caps *caps = &device->backend.value.d3d12.caps;
    *out_status = DOE_RESOURCE_OK;
    *out_failure = native_failure_status(NATIVE_OK);
    *out_submitted = false;

    doe_dx_buffer *shared_buf = NULL;
    bool submitted = false;
    native_failure failure = native_d3d12_buffer_create_shared_upload(device, bytes, size, &shared_buf, &submitted);
    if (failure.status != NATIVE_OK) {
        *out_failure = failure;
        *out_submitted = submitted;
        return false;
    }

    /* native_submit_backend_commands temporarily drops device->mutex while
     * waiting for retirement: re-validate the target buffer before publishing
     * or sealing so concurrent destroy/map/write cannot violate ownership. */
    doe_resource_status status = doe_resource_buffer_write_validate(buffer, device, 0, size);
    if (status != DOE_RESOURCE_OK) {
        doe_dx_buffer_release(shared_buf);
        *out_status = status;
        return true;
    }
    if (!native_shared_upload_candidate(buffer, payload, 0, size)) {
        doe_dx_buffer_release(shared_buf);
        return false;
    }

    void *nt_handle = NULL;
    doe_dx_error error = {0};
    doe_dx_status pub = doe_dx_buffer_publish_shared_handle(context, shared_buf, &nt_handle, &error);
    if (pub != DOE_DX_OK) {
        doe_dx_buffer_release(shared_buf);
        if (pub == DOE_DX_DEVICE_LOST) {
            *out_failure = native_failure_d3d12(pub, &error);
            *out_submitted = true;
        }
        return false;
    }

    registry_lock();
    shared_upload *existing = find_d3d12(hash, size, caps->luid_low, caps->luid_high);
    if (!existing) {
        shared_upload *entry = calloc(1, sizeof(*entry));
        if (!entry) {
            registry_unlock();
            doe_dx_buffer_release(shared_buf);
            doe_dx_shared_handle_close(nt_handle);
            return false;
        }
        memcpy(entry->hash, hash, 32);
        entry->size = size;
        entry->luid_low = caps->luid_low;
        entry->luid_high = caps->luid_high;
        entry->nt_handle = nt_handle;
        entry->sharers = 1;
        entry->next = shared_uploads.registry;
        shared_uploads.registry = entry;
        shared_uploads.counts[0]++;
        registry_unlock();
        native_d3d12_buffer_swap_shared(payload, shared_buf);
        payload->shared_upload = entry;
        fprintf(stderr, "doe_shared_upload: first size=%zu\n", size);
        if (doe_resource_buffer_seal(buffer) != DOE_RESOURCE_OK) abort();
        return true;
    }
    /* Another device published the same weight concurrently: join its handle. */
    existing->sharers++;
    void *existing_handle = existing->nt_handle;
    registry_unlock();

    doe_dx_buffer_release(shared_buf);
    doe_dx_shared_handle_close(nt_handle);
    doe_dx_buffer *alias = NULL;
    if (doe_dx_buffer_open_shared_readonly(context, existing_handle, size, &alias, NULL) != DOE_DX_OK) {
        registry_lock();
        void *to_close = drop_sharer_locked(existing);
        registry_unlock();
        doe_dx_shared_handle_close(to_close);
        return false;
    }
    native_d3d12_buffer_swap_shared(payload, alias);
    payload->shared_upload = existing;
    registry_lock();
    shared_uploads.counts[1]++;
    shared_uploads.counts[2] += size;
    registry_unlock();
    fprintf(stderr, "doe_shared_upload: joined size=%zu\n", size);
    if (doe_resource_buffer_seal(buffer) != DOE_RESOURCE_OK) abort();
    return true;
}

void native_shared_upload_offer(doe_resource_buffer *buffer, native_buffer *payload, const uint8_t hash[32])
{
    (void)buffer; (void)payload; (void)hash;
}

bool native_shared_upload_leave(native_buffer *payload)
{
    registry_lock();
    shared_upload *entry = payload->shared_upload;
    payload->shared_upload = NULL;
    void *to_close = drop_sharer_locked(entry);
    registry_unlock();
    doe_dx_shared_handle_close(to_close);
    return to_close != NULL;
}
#else
bool native_shared_upload_candidate(const doe_resource_buffer *buffer, const native_buffer *payload,
    uint64_t offset, size_t size)
{
    pthread_once(&shared_uploads.once, load_environment);
    const size_t listed_count = atomic_load_explicit(&shared_uploads.listed_count, memory_order_acquire);
    if ((!listed_count && !shared_uploads.trace) || size < SHARED_UPLOAD_MIN_BYTES || !payload ||
        payload->device->backend.kind != WGPUBackendType_Metal || !payload->handle.metal) return false;
    const bool whole = !offset && !payload->shared_upload &&
        doe_resource_buffer_description(buffer)->size == size &&
        doe_mtl_buffer_size(payload->handle.metal) == size &&
        doe_resource_buffer_sealable(buffer) && !doe_resource_buffer_sealed(buffer);
    if (shared_uploads.trace && !whole)
        fprintf(stderr, "doe_shared_upload_trace: partial offset=%llu size=%zu buffer=%llu usage=0x%x\n",
            (unsigned long long)offset, size, (unsigned long long)doe_resource_buffer_description(buffer)->size,
            (unsigned)doe_resource_buffer_description(buffer)->usage);
    return whole;
}

static shared_upload *find(const uint8_t hash[32], size_t size, const void *gpu)
{
    for (shared_upload *entry = shared_uploads.registry; entry; entry = entry->next)
        if (entry->size == size && entry->gpu == gpu && !memcmp(entry->hash, hash, 32)) return entry;
    return NULL;
}

bool native_shared_upload_adopt(doe_resource_buffer *buffer, native_buffer *payload, const void *bytes,
    size_t size, uint8_t hash[32], bool *listed)
{
    doe_mtl_context *context = payload->device->backend.value.metal.context;
    bool adopted = false;
    doe_common_sha256(bytes, size, hash);
    if (shared_uploads.trace) {
        char hex[65];
        doe_common_sha256_hex(hash, hex);
        fprintf(stderr, "doe_shared_upload_trace: whole sha256=%s size=%zu\n", hex, size);
    }
    registry_lock();
    const size_t listed_count = atomic_load_explicit(&shared_uploads.listed_count, memory_order_relaxed);
    *listed = listed_count && bsearch(hash, shared_uploads.listed_hashes, listed_count, 32, compare_hash);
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
        shared_uploads.counts[1]++;
        shared_uploads.counts[2] += size;
        adopted = true;
    }
    registry_unlock();
    if (adopted) fprintf(stderr, "doe_shared_upload: joined size=%zu\n", size);
    if (adopted && doe_resource_buffer_seal(buffer) != DOE_RESOURCE_OK) abort(); /* A candidate is sealable. */
    return adopted;
}

bool native_shared_upload_offer_d3d12(doe_resource_buffer *buffer, native_buffer *payload,
    const void *bytes, size_t size, const uint8_t hash[32],
    doe_resource_status *out_status, native_failure *out_failure, bool *out_submitted)
{
    (void)buffer; (void)payload; (void)bytes; (void)size; (void)hash;
    *out_status = DOE_RESOURCE_OK;
    *out_failure = native_failure_status(NATIVE_OK);
    *out_submitted = false;
    return false;
}

void native_shared_upload_offer(doe_resource_buffer *buffer, native_buffer *payload, const uint8_t hash[32])
{
    doe_mtl_context *context = payload->device->backend.value.metal.context;
    const size_t size = (size_t)doe_mtl_buffer_size(payload->handle.metal);
    bool offered = false;
    registry_lock();
    shared_upload *entry = find(hash, size, doe_mtl_context_device(context)) ? NULL : calloc(1, sizeof(*entry));
    if (entry && (entry->allocation = doe_mtl_buffer_allocation_retain(payload->handle.metal))) {
        memcpy(entry->hash, hash, 32);
        entry->size = size;
        entry->gpu = doe_mtl_context_device(context);
        entry->sharers = 1;
        entry->next = shared_uploads.registry;
        shared_uploads.registry = entry;
        payload->shared_upload = entry;
        shared_uploads.counts[0]++;
        offered = true;
    } else free(entry);
    registry_unlock();
    if (offered) fprintf(stderr, "doe_shared_upload: first size=%zu\n", size);
    if (offered && doe_resource_buffer_seal(buffer) != DOE_RESOURCE_OK) abort();
}

bool native_shared_upload_leave(native_buffer *payload)
{
    bool last = false;
    registry_lock();
    shared_upload *entry = payload->shared_upload;
    payload->shared_upload = NULL;
    if (entry && --entry->sharers == 0) {
        shared_upload **link = &shared_uploads.registry;
        while (*link != entry) link = &(*link)->next;
        *link = entry->next;
        doe_mtl_allocation_release(payload->device->backend.value.metal.context, entry->allocation);
        free(entry);
        last = true;
    }
    registry_unlock();
    return last;
}
#endif
