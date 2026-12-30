/* SPDX-License-Identifier: MIT */
/* C11 cross-platform worker pool (Win32 SRWLOCK/CONDITION_VARIABLE and POSIX pthread).
 * Only the owning JavaScript thread calls the public API.
 * Define DOE_WORKERS_IMPLEMENTATION in one translation unit per library to emit definitions. */
#ifndef DOE_JS_NODE_WORKERS_ABI_H
#define DOE_JS_NODE_WORKERS_ABI_H
#include <stddef.h>
#include <stdint.h>

#if defined(_WIN32)
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
typedef SRWLOCK DoeMutex;
typedef CONDITION_VARIABLE DoeCond;
typedef HANDLE DoeThread;
#else
#include <pthread.h>
typedef pthread_mutex_t DoeMutex;
typedef pthread_cond_t DoeCond;
typedef pthread_t DoeThread;
#endif

#define DOE_WORKER_MAX_THREADS 8u

typedef void (*DoeWorkerRun)(void *job);
typedef void (*DoeWorkerFree)(void *job);

typedef struct DoeWorkerEntry {
    uint32_t id;
    int state;
    void *job;
    DoeWorkerRun run;
    DoeWorkerFree destroy;
    struct DoeWorkerEntry *wait_prev;
    struct DoeWorkerEntry *wait_next;
} DoeWorkerEntry;

typedef struct DoeWorkerPool {
    DoeMutex lock;
    DoeCond added;
    DoeCond ended;
    DoeWorkerEntry *wait_head;
    DoeWorkerEntry *wait_tail;
    size_t waiting_count;
    DoeWorkerEntry **jobs;
    size_t job_count;
    size_t job_cap;
    DoeThread threads[DOE_WORKER_MAX_THREADS];
    size_t thread_count;
    size_t idle;
    uint32_t next_id;
    int is_open;
    int is_stopping;
    void (*wake)(void *);
    void *wake_data;
} DoeWorkerPool;

void doe_workers_init(DoeWorkerPool *pool);
void doe_workers_start(DoeWorkerPool *pool, void (*wake)(void *), void *data);
uint32_t doe_workers_add(DoeWorkerPool *pool, void *job, DoeWorkerRun run, DoeWorkerFree destroy);
int doe_workers_has_ended(DoeWorkerPool *pool, uint32_t id);
void *doe_workers_take(DoeWorkerPool *pool, uint32_t id);
void doe_workers_stop(DoeWorkerPool *pool);

/* Thin mutex/cond/thread helpers also usable by Waiter in node-vulkan-abi.c. */
#if defined(_WIN32)
static inline void doe_mutex_init(DoeMutex *m)
{
    InitializeSRWLock(m);
}

static inline void doe_mutex_destroy(DoeMutex *m)
{
    (void)m;
}

static inline void doe_mutex_lock(DoeMutex *m)
{
    AcquireSRWLockExclusive(m);
}

static inline void doe_mutex_unlock(DoeMutex *m)
{
    ReleaseSRWLockExclusive(m);
}

static inline void doe_cond_init(DoeCond *c)
{
    InitializeConditionVariable(c);
}

static inline void doe_cond_destroy(DoeCond *c)
{
    (void)c;
}

static inline void doe_cond_wait(DoeCond *c, DoeMutex *m)
{
    SleepConditionVariableSRW(c, m, INFINITE, 0);
}

static inline void doe_cond_signal(DoeCond *c)
{
    WakeConditionVariable(c);
}

static inline void doe_cond_broadcast(DoeCond *c)
{
    WakeAllConditionVariable(c);
}
#else
static inline void doe_mutex_init(DoeMutex *m)
{
    pthread_mutex_init(m, NULL);
}

static inline void doe_mutex_destroy(DoeMutex *m)
{
    pthread_mutex_destroy(m);
}

static inline void doe_mutex_lock(DoeMutex *m)
{
    pthread_mutex_lock(m);
}

static inline void doe_mutex_unlock(DoeMutex *m)
{
    pthread_mutex_unlock(m);
}

static inline void doe_cond_init(DoeCond *c)
{
    pthread_cond_init(c, NULL);
}

static inline void doe_cond_destroy(DoeCond *c)
{
    pthread_cond_destroy(c);
}

static inline void doe_cond_wait(DoeCond *c, DoeMutex *m)
{
    pthread_cond_wait(c, m);
}

static inline void doe_cond_signal(DoeCond *c)
{
    pthread_cond_signal(c);
}

static inline void doe_cond_broadcast(DoeCond *c)
{
    pthread_cond_broadcast(c);
}
#endif

#ifdef DOE_WORKERS_IMPLEMENTATION
#include <stdlib.h>
#if defined(_WIN32)
#include <process.h>
#else
#include <unistd.h>
#endif

enum {
    DOE_JOB_WAITING = 0,
    DOE_JOB_RUNNING = 1,
    DOE_JOB_ENDED = 2
};

static size_t doe_worker_cpu_limit(void)
{
#if defined(_WIN32)
    DWORD cores = GetActiveProcessorCount(ALL_PROCESSOR_GROUPS);
    size_t n = (size_t)cores;
#else
    long cores = sysconf(_SC_NPROCESSORS_ONLN);
    size_t n = cores > 0 ? (size_t)cores : 2u;
#endif
    if (n < 2u) n = 2u;
    if (n > DOE_WORKER_MAX_THREADS + 1u) n = DOE_WORKER_MAX_THREADS + 1u;
    return n - 1u;
}

static void doe_workers_unlink_wait(DoeWorkerPool *pool, DoeWorkerEntry *entry)
{
    if (entry->wait_prev) entry->wait_prev->wait_next = entry->wait_next;
    else pool->wait_head = entry->wait_next;
    if (entry->wait_next) entry->wait_next->wait_prev = entry->wait_prev;
    else pool->wait_tail = entry->wait_prev;
    entry->wait_prev = NULL;
    entry->wait_next = NULL;
    pool->waiting_count--;
}

#if defined(_WIN32)
static unsigned __stdcall doe_workers_thread(void *arg)
#else
static void *doe_workers_thread(void *arg)
#endif
{
    DoeWorkerPool *pool = (DoeWorkerPool *)arg;
    doe_mutex_lock(&pool->lock);
    for (;;) {
        while (!pool->is_stopping && !pool->wait_head) {
            doe_cond_wait(&pool->added, &pool->lock);
        }
        if (pool->is_stopping) {
            doe_mutex_unlock(&pool->lock);
            return 0;
        }
        DoeWorkerEntry *entry = pool->wait_head;
        doe_workers_unlink_wait(pool, entry);
        entry->state = DOE_JOB_RUNNING;
        pool->idle--;
        doe_mutex_unlock(&pool->lock);

        entry->run(entry->job);

        doe_mutex_lock(&pool->lock);
        entry->state = DOE_JOB_ENDED;
        pool->idle++;
        doe_cond_broadcast(&pool->ended);
        pool->wake(pool->wake_data);
    }
}

void doe_workers_init(DoeWorkerPool *pool)
{
    doe_mutex_init(&pool->lock);
    doe_cond_init(&pool->added);
    doe_cond_init(&pool->ended);
}

void doe_workers_start(DoeWorkerPool *pool, void (*wake)(void *), void *data)
{
    pool->wake = wake;
    pool->wake_data = data;
    pool->is_open = wake != NULL;
}

static size_t doe_workers_find_index(const DoeWorkerPool *pool, uint32_t id)
{
    for (size_t i = 0; i < pool->job_count; i++) {
        if (pool->jobs[i]->id == id) return i;
    }
    return (size_t)-1;
}

static int doe_workers_spawn_one(DoeWorkerPool *pool)
{
#if defined(_WIN32)
    uintptr_t handle = _beginthreadex(NULL, 0, doe_workers_thread, pool, 0, NULL);
    if (!handle) return 0;
    pool->threads[pool->thread_count++] = (HANDLE)handle;
    return 1;
#else
    pthread_t tid;
    if (pthread_create(&tid, NULL, doe_workers_thread, pool) != 0) return 0;
    pool->threads[pool->thread_count++] = tid;
    return 1;
#endif
}

static void doe_workers_join_one(DoeThread thread)
{
#if defined(_WIN32)
    WaitForSingleObject(thread, INFINITE);
    CloseHandle(thread);
#else
    pthread_join(thread, NULL);
#endif
}

uint32_t doe_workers_add(DoeWorkerPool *pool, void *job, DoeWorkerRun run, DoeWorkerFree destroy)
{
    if (!pool->is_open || !job || !run) {
        if (job && destroy) destroy(job);
        return 0;
    }
    const size_t limit = doe_worker_cpu_limit();
    DoeWorkerEntry *entry = (DoeWorkerEntry *)calloc(1, sizeof(*entry));
    if (!entry) {
        if (destroy) destroy(job);
        return 0;
    }
    entry->state = DOE_JOB_WAITING;
    entry->job = job;
    entry->run = run;
    entry->destroy = destroy;

    doe_mutex_lock(&pool->lock);
    if (pool->job_count == pool->job_cap) {
        const size_t next_cap = pool->job_cap ? pool->job_cap * 2u : 16u;
        DoeWorkerEntry **grown = (DoeWorkerEntry **)realloc(pool->jobs, next_cap * sizeof(*grown));
        if (!grown) {
            doe_mutex_unlock(&pool->lock);
            free(entry);
            if (destroy) destroy(job);
            return 0;
        }
        pool->jobs = grown;
        pool->job_cap = next_cap;
    }
    if (pool->idle <= pool->waiting_count && pool->thread_count < limit) {
        if (doe_workers_spawn_one(pool)) {
            pool->idle++;
        } else if (pool->thread_count == 0) {
            doe_mutex_unlock(&pool->lock);
            free(entry);
            if (destroy) destroy(job);
            return 0;
        }
    }
    do {
        pool->next_id++;
    } while (!pool->next_id || doe_workers_find_index(pool, pool->next_id) != (size_t)-1);
    entry->id = pool->next_id;
    pool->jobs[pool->job_count++] = entry;
    entry->wait_prev = pool->wait_tail;
    if (pool->wait_tail) pool->wait_tail->wait_next = entry;
    else pool->wait_head = entry;
    pool->wait_tail = entry;
    pool->waiting_count++;
    doe_cond_signal(&pool->added);
    doe_mutex_unlock(&pool->lock);
    return entry->id;
}

int doe_workers_has_ended(DoeWorkerPool *pool, uint32_t id)
{
    doe_mutex_lock(&pool->lock);
    const size_t idx = doe_workers_find_index(pool, id);
    const int ended = (idx == (size_t)-1) || (pool->jobs[idx]->state == DOE_JOB_ENDED);
    doe_mutex_unlock(&pool->lock);
    return ended;
}

void *doe_workers_take(DoeWorkerPool *pool, uint32_t id)
{
    doe_mutex_lock(&pool->lock);
    const size_t idx = doe_workers_find_index(pool, id);
    if (idx == (size_t)-1) {
        doe_mutex_unlock(&pool->lock);
        return NULL;
    }
    DoeWorkerEntry *entry = pool->jobs[idx];
    pool->jobs[idx] = pool->jobs[--pool->job_count];
    if (entry->state == DOE_JOB_WAITING) {
        doe_workers_unlink_wait(pool, entry);
        doe_mutex_unlock(&pool->lock);
        entry->run(entry->job);
        void *job = entry->job;
        free(entry);
        return job;
    }
    while (entry->state != DOE_JOB_ENDED) {
        doe_cond_wait(&pool->ended, &pool->lock);
    }
    doe_mutex_unlock(&pool->lock);
    void *job = entry->job;
    free(entry);
    return job;
}

void doe_workers_stop(DoeWorkerPool *pool)
{
    pool->is_open = 0;
    doe_mutex_lock(&pool->lock);
    while (pool->wait_head) doe_workers_unlink_wait(pool, pool->wait_head);
    pool->is_stopping = 1;
    doe_mutex_unlock(&pool->lock);

    doe_cond_broadcast(&pool->added);
    for (size_t i = 0; i < pool->thread_count; i++) {
        doe_workers_join_one(pool->threads[i]);
    }
    pool->thread_count = 0;
    for (size_t i = 0; i < pool->job_count; i++) {
        DoeWorkerEntry *entry = pool->jobs[i];
        if (entry->job && entry->destroy) entry->destroy(entry->job);
        free(entry);
    }
    free(pool->jobs);
    pool->jobs = NULL;
    pool->job_count = 0;
    pool->job_cap = 0;
    pool->idle = 0;
    pool->is_stopping = 0;
}
#endif

#endif
