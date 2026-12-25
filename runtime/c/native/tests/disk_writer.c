/* SPDX-License-Identifier: MIT
 * Cache entries are written on a job thread: all of them, after other jobs, before
 * the program ends. Works in the new, empty folder that DOE_SHADER_CACHE_DIR names. */
#include "doe_platform.h"
#include "../src/disk_writer.h"
#include "../src/jobs.h"
#include "../src/shader_disk_cache.h"
#include "../../backends/vulkan/src/cache_file.h"
#include <assert.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum { WRITERS = 4, EACH = 150, COUNT = WRITERS * EACH, BYTES = 3000, LARGE = 12, LARGE_BYTES = 5 * 1024 * 1024 };
static const char *directory;

static atomic_uint limits;
void native_shader_disk_limit(void) { atomic_fetch_add(&limits, 1); }

static char *path_of(unsigned number)
{
    char *path = malloc(4096);
    assert(path && snprintf(path, 4096, "%s/entry-%u.bin", directory, number) < 4096);
    return path;
}

static void write_entry(unsigned number, size_t size, bool limit_due)
{
    uint8_t *bytes = malloc(size);
    assert(bytes);
    memset(bytes, (int)(number % 251), size);
    native_disk_write(path_of(number), bytes, size, limit_due);
}

/* How many of them there are; each is whole. */
static unsigned written(unsigned first, unsigned count, size_t size)
{
    unsigned found = 0;
    for (unsigned i = first; i < first + count; ++i) {
        char *path = path_of(i);
        uint8_t *bytes = NULL;
        size_t length = 0;
        if (doe_vk_cache_read(path, &bytes, &length)) {
            assert(length == size && bytes[0] == i % 251 && bytes[length - 1] == i % 251);
            ++found;
        }
        free(bytes);
        free(path);
    }
    return found;
}

static void write_many(void *argument)
{
    const unsigned writer = (unsigned)(uintptr_t)argument;
    for (unsigned i = 0; i < EACH; ++i) write_entry(writer * EACH + i, BYTES, i % 50 == 0);
}

static atomic_uint seen; /* Entries on the disk while the other job ran, and one more. */
static void look(native_job *job)
{
    atomic_store(&seen, written(0, COUNT, BYTES) + 1);
    free(job);
}

static void wait_ms(unsigned ms) { assert(doe_sleep_for((uint64_t)ms * 1000000u).status == DOE_HOST_OK); }

int main(void)
{
    directory = getenv("DOE_SHADER_CACHE_DIR");
    assert(directory && *directory);
    doe_thread threads[WRITERS];
    for (uintptr_t i = 0; i < WRITERS; ++i)
        assert(doe_thread_create(&threads[i], write_many, (void *)i).status == DOE_HOST_OK);
    for (unsigned i = 0; i < WRITERS; ++i) assert(doe_thread_join(&threads[i]).status == DOE_HOST_OK);
    native_job *job = malloc(sizeof(*job));
    assert(job);
    job->run = look;
    assert(native_job_start(job));
    while (!atomic_load(&seen) || written(0, COUNT, BYTES) != COUNT) wait_ms(1);
    while (native_jobs_pause()) wait_ms(1);
    assert(atomic_load(&limits) == COUNT / 50);

    /* The end comes at once: what the job has begun, it finishes. */
    for (unsigned i = COUNT; i < 2 * COUNT; ++i) write_entry(i, BYTES, false);
    while (!written(COUNT, 1, BYTES)) wait_ms(1);
    while (native_jobs_pause()) wait_ms(1);
    assert(written(COUNT, COUNT, BYTES) == COUNT);

    /* More than may wait: calls write themselves. */
    atomic_store(&limits, 0);
    for (unsigned i = 0; i < LARGE; ++i) write_entry(2 * COUNT, LARGE_BYTES, true);
    while (atomic_load(&limits) != LARGE) wait_ms(1);
    assert(written(2 * COUNT, 1, LARGE_BYTES) == 1);

    /* A folder that is not there is no error, and later entries are written again. */
    char *nowhere = malloc(4096);
    uint8_t *bytes = calloc(1, 16);
    assert(nowhere && bytes && snprintf(nowhere, 4096, "%s/no/such/entry.bin", directory) < 4096);
    native_disk_write(nowhere, bytes, 16, true);
    write_entry(2 * COUNT + 1, BYTES, false);
    while (!written(2 * COUNT + 1, 1, BYTES)) wait_ms(1);
    assert(atomic_load(&limits) == LARGE);
    printf("PASS cache entries on a job thread: %u whole entries from %u threads, another job ran when %u were written, all before the end, beyond the limit by the caller\n",
        (unsigned)COUNT, (unsigned)WRITERS, atomic_load(&seen) - 1);
    return 0;
}
