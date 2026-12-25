/* SPDX-License-Identifier: MIT */
#include "metal_compiler.h"
#include "jobs.h"
#include "doe_metal.h"
#include <stdatomic.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>

static atomic_bool compiler_met;

/* With a context of its own, so that no device lives longer or waits for this.
 * A failure means nothing here: a program's own pipelines will tell. */
static void run(native_job *job)
{
    static const char source[] = "kernel void meet() {}";
    const doe_mtl_pipeline_desc empty = {.msl = source, .msl_length = sizeof(source) - 1, .entrypoint = "meet",
        .workgroup = {1, 1, 1}, .sizes_slot = UINT32_MAX};
    doe_mtl_context *context = NULL;
    doe_mtl_pipeline *pipeline = NULL;
    if (doe_mtl_context_create(&context, NULL) == DOE_MTL_OK) {
        if (doe_mtl_pipeline_create(context, &empty, &pipeline, NULL) == DOE_MTL_OK) doe_mtl_pipeline_release(pipeline);
        doe_mtl_context_release(context);
    }
    free(job);
}

void native_metal_meet_compiler(void)
{
    if (atomic_exchange(&compiler_met, true)) return;
    native_job *job = calloc(1, sizeof(*job));
    if (!job) return;
    job->run = run;
    if (!native_job_start(job)) free(job);
}
