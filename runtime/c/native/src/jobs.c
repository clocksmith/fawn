/* SPDX-License-Identifier: MIT
 * The threads start when there is work for them and end when there was none for
 * JOB_IDLE_NS. Nobody joins them, and they belong to no device: the last reference
 * to a device may well end on one of them, and a device waits for its own threads. */
#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif
#ifndef _DARWIN_C_SOURCE
#define _DARWIN_C_SOURCE
#endif
#include "doe_platform.h"
#include "jobs.h"
#include "provider_pin.h"
#include <stdlib.h>

/* 129 shaders on Direct3D 12 took 2010, 1780, 1580 and 1580 ms with 1, 2, 4 and
 * 8 threads. One processor stays with the program. */
enum { JOB_THREADS = 8 };
/* Chosen times. */
#define JOB_IDLE_NS UINT64_C(2000000000)
#define JOB_LATER_NS UINT64_C(1000000000)
/* As a program's first thread has it: drivers compile on this stack. */
#define JOB_STACK_BYTES ((size_t)8 << 20)
#define JOB_PAUSE_NS UINT64_C(1000000000)

typedef struct job_thread {
    doe_thread native;
    bool used;
} job_thread;

static struct {
    doe_mutex mutex;
    doe_condition added;
    native_job *first, *last;
    native_job *later; /* For when there is nothing else. */
    struct timespec later_from;
    job_thread threads[JOB_THREADS];
    unsigned thread_count, waiting, running;
    struct timespec paused_until;
    bool ready;
} jobs = {.mutex = DOE_MUTEX_STATIC_INITIALIZER};

static void must(doe_host_result result)
{
    if (result.status != DOE_HOST_OK) abort();
}

static struct timespec now_plus(uint64_t ns)
{
    struct timespec now, later;
    must(doe_monotonic_now(&now));
    must(doe_time_add(&now, ns, &later));
    return later;
}

static bool reached(const struct timespec *time)
{
    const struct timespec now = now_plus(0);
    return doe_time_reached(&now, time);
}

/* The next job, or NULL when none came for so long that the thread should end. */
static native_job *take(void)
{
    const struct timespec end = now_plus(JOB_IDLE_NS);
    if (jobs.later) jobs.later_from = now_plus(JOB_LATER_NS);
    for (;;) {
        const bool paused = !reached(&jobs.paused_until);
        if (jobs.first && !paused) break;
        const bool later = jobs.later && !jobs.first && !jobs.running;
        if (later && !paused && reached(&jobs.later_from)) {
            native_job *job = jobs.later;
            jobs.later = NULL;
            return job;
        }
        /* The last thread stays for a job that runs later. */
        if (!jobs.first && reached(&end) && (!jobs.later || jobs.thread_count > 1)) return NULL;
        const struct timespec *until = paused && (jobs.first || later) ? &jobs.paused_until : later ? &jobs.later_from : &end;
        const doe_host_result waited = doe_condition_wait_until(&jobs.added, &jobs.mutex, until);
        if (waited.status != DOE_HOST_OK && waited.status != DOE_HOST_TIMED_OUT) abort();
    }
    native_job *job = jobs.first;
    jobs.first = job->next;
    --jobs.waiting;
    return job;
}

static void work(void *argument)
{
    job_thread *self = argument;
    must(doe_mutex_lock(&jobs.mutex)); /* The thread that started this one has stored the handle. */
    for (native_job *job = take(); job; job = take()) {
        ++jobs.running;
        must(doe_mutex_unlock(&jobs.mutex));
        job->run(job);
        must(doe_mutex_lock(&jobs.mutex));
        --jobs.running;
    }
    must(doe_thread_detach(&self->native));
    self->used = false;
    --jobs.thread_count;
    must(doe_mutex_unlock(&jobs.mutex));
}

static void start_thread(void)
{
    const unsigned processors = doe_processor_count();
    if (jobs.thread_count >= JOB_THREADS || (jobs.thread_count && jobs.thread_count + 1 >= processors)) return;
    job_thread *thread = jobs.threads;
    while (thread->used) ++thread;
    if (doe_thread_create_sized(&thread->native, work, thread, JOB_STACK_BYTES).status != DOE_HOST_OK) return;
    thread->used = true;
    ++jobs.thread_count;
}

static void make_ready(void)
{
    if (jobs.ready) return;
    jobs.ready = doe_condition_init(&jobs.added).status == DOE_HOST_OK;
    if (!jobs.ready) (void)doe_condition_destroy(&jobs.added);
}

static void append(native_job *job)
{
    job->next = NULL;
    if (jobs.first) jobs.last->next = job;
    else jobs.first = job;
    jobs.last = job;
    ++jobs.waiting;
}

bool native_job_start(native_job *job)
{
    if (!native_provider_pin()) return false;
    must(doe_mutex_lock(&jobs.mutex));
    make_ready();
    if (jobs.ready && jobs.running + jobs.waiting >= jobs.thread_count) start_thread();
    const bool taken = jobs.thread_count != 0;
    if (taken) {
        append(job);
        if (jobs.paused_until.tv_sec) { /* The process goes on, and every thread may wait. */
            jobs.paused_until = (struct timespec){0};
            must(doe_condition_broadcast(&jobs.added));
        } else must(doe_condition_signal(&jobs.added));
    }
    must(doe_mutex_unlock(&jobs.mutex));
    return taken;
}

bool native_job_start_later(native_job *job)
{
    if (!native_provider_pin()) return false;
    must(doe_mutex_lock(&jobs.mutex));
    make_ready();
    if (jobs.ready && !jobs.thread_count) start_thread();
    const bool taken = jobs.thread_count && !jobs.later;
    if (taken) {
        jobs.later = job;
        jobs.later_from = now_plus(JOB_LATER_NS);
        must(doe_condition_signal(&jobs.added));
    }
    must(doe_mutex_unlock(&jobs.mutex));
    return taken;
}

bool native_job_may_go_on(void)
{
    must(doe_mutex_lock(&jobs.mutex));
    const bool go_on = !jobs.first && reached(&jobs.paused_until);
    must(doe_mutex_unlock(&jobs.mutex));
    return go_on;
}

bool native_job_let_others(native_job *job)
{
    must(doe_mutex_lock(&jobs.mutex));
    const bool others = jobs.first && reached(&jobs.paused_until);
    if (others) append(job); /* This thread comes back for one of them. */
    must(doe_mutex_unlock(&jobs.mutex));
    return others;
}

bool native_jobs_pause(void)
{
    must(doe_mutex_lock(&jobs.mutex));
    if (jobs.thread_count) jobs.paused_until = now_plus(JOB_PAUSE_NS);
    const bool running = jobs.running != 0;
    must(doe_mutex_unlock(&jobs.mutex));
    return running;
}
