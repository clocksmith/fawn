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
/* Runs the job when no other came for a second. It asks native_job_may_go_on
 * often, and gives up if told to. One waits at a time: false, and the caller
 * still owns the job, if there is one or no thread can take it. */
bool native_job_start_later(native_job *job);
/* False once another job waits or the process is about to end. */
bool native_job_may_go_on(void);
/* For a job of many small steps, between two of them: puts it behind the jobs that
 * wait. False: it goes on, because none waits or the process is about to end. */
bool native_job_let_others(native_job *job);
/* For a process that is about to end: no other job runs for a moment, or until
 * the next native_job_start.
 * Returns whether one is still running. */
bool native_jobs_pause(void);
#endif
