/* SPDX-License-Identifier: MIT */
#ifndef DOE_NATIVE_JOBS_H
#define DOE_NATIVE_JOBS_H
#include <stdbool.h>
/* Work that a call hands to another thread: creating a pipeline takes the
 * translator and the driver many milliseconds, and a program often asks for
 * a hundred at its start. All devices share a few threads (jobs.c). */
typedef struct native_job {
    struct native_job *next;
    void (*run)(struct native_job *job); /* Owns the job from here on. Holds no lock. */
} native_job;

/* Runs the job on another thread, in the order of the calls but several at
 * once. False: no thread can take it, and the caller still owns it. */
bool native_job_start(native_job *job);
/* For a process that is about to end: no other job runs for a moment, or until
 * the next native_job_start.
 * Returns whether one is still running. */
bool native_jobs_pause(void);
#endif
