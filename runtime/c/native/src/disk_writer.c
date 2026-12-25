/* SPDX-License-Identifier: MIT */
#include "disk_writer.h"
#include "jobs.h"
#include "shader_disk_cache.h"
#include "../../backends/vulkan/src/cache_file.h"
#include "../../platform/include/doe_platform.h"
#include <stdlib.h>

/* What may wait. Beyond it a call writes its entry itself. */
static const size_t waiting_limit = 32u * 1024u * 1024u;

typedef struct disk_write {
    struct disk_write *next;
    char *path;
    uint8_t *bytes;
    size_t size;
    bool limit_due;
} disk_write;

static struct {
    doe_mutex mutex;
    disk_write *first, *last;
    size_t bytes;
    native_job job; /* Writes them all; there is never more than one. */
    bool working;
} writes = {.mutex = DOE_MUTEX_STATIC_INITIALIZER};

static void must(doe_host_result result)
{
    if (result.status != DOE_HOST_OK) abort();
}

static void put(char *path, uint8_t *bytes, size_t size, bool limit_due)
{
    if (doe_vk_cache_replace(path, bytes, size, false) && limit_due) native_shader_disk_limit();
    free(path);
    free(bytes);
}

/* NULL: none waits, and the job is over. */
static disk_write *take(void)
{
    must(doe_mutex_lock(&writes.mutex));
    disk_write *write = writes.first;
    if (write) {
        writes.first = write->next;
        writes.bytes -= write->size;
    } else writes.working = false;
    must(doe_mutex_unlock(&writes.mutex));
    return write;
}

static void run(native_job *job)
{
    while (!native_job_let_others(job)) {
        disk_write *write = take();
        if (!write) return;
        put(write->path, write->bytes, write->size, write->limit_due);
        free(write);
    }
}

void native_disk_write(char *path, uint8_t *bytes, size_t size, bool limit_due)
{
    disk_write *write = malloc(sizeof(*write));
    must(doe_mutex_lock(&writes.mutex));
    const bool waits = write && size <= waiting_limit - writes.bytes;
    bool start = false;
    if (waits) {
        *write = (disk_write){.path = path, .bytes = bytes, .size = size, .limit_due = limit_due};
        if (writes.first) writes.last->next = write;
        else writes.first = write;
        writes.last = write;
        writes.bytes += size;
        start = !writes.working;
        writes.working = true;
    }
    must(doe_mutex_unlock(&writes.mutex));
    if (!waits) {
        free(write);
        put(path, bytes, size, limit_due);
    } else if (start) {
        writes.job.run = run;
        if (!native_job_start(&writes.job)) run(&writes.job);
    }
}
