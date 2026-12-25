/* SPDX-License-Identifier: MIT */
#include "jobs.h"
#include "disk_entry.h"
#include "shader_disk_cache.h"
#include "../../backends/vulkan/src/cache_trim.h"
#include <stdlib.h>

/* Every build of this library gives its entries new names, and nobody reads the
 * old ones again. The seven applications in
 * bench/external-projects/metal-applications write 1.8 MiB together, the largest
 * of them 0.8 MiB. */
#define LIMIT_BYTES (UINT64_C(64) << 20)
#define TARGET_BYTES (UINT64_C(48) << 20)

typedef struct limit_job {
    native_job job;
    char *directory; /* As it was when the job came: a program may change its environment. */
} limit_job;

static void finish(limit_job *job)
{
    free(job->directory);
    free(job);
}

static bool owns(const uint8_t *start, size_t size)
{
    return doe_shader_artifact_starts(start, size) || native_disk_entry_starts(start, size);
}

static void run(native_job *identity)
{
    limit_job *job = (limit_job *)identity;
    const doe_vk_cache_trim_options options = {.prefix = NATIVE_SHADER_DISK_PREFIX, .limit = LIMIT_BYTES,
        .target = TARGET_BYTES, .owns = owns, .may_go_on = native_job_may_go_on};
    doe_vk_cache_trim_result result;
    const bool done = doe_vk_cache_trim(job->directory, &options, &result);
    /* Other work came between: it starts again after that. */
    if (done || !native_job_start_later(&job->job)) finish(job);
}

void native_shader_disk_limit(void)
{
    limit_job *job = calloc(1, sizeof(*job));
    if (!job) return;
    job->job.run = run;
    job->directory = native_shader_disk_directory();
    if (!job->directory || !native_job_start_later(&job->job)) finish(job);
}
