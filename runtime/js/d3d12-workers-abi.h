/* SPDX-License-Identifier: MIT */
/* C11 Win32 worker pool for background shader compilation. Only the owning JS thread calls the public API. */
#ifndef DOE_JS_D3D12_WORKERS_ABI_H
#define DOE_JS_D3D12_WORKERS_ABI_H
#include <stddef.h>
#include <stdint.h>
#include <windows.h>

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
    SRWLOCK lock;
    CONDITION_VARIABLE added;
    CONDITION_VARIABLE ended;
    DoeWorkerEntry *wait_head;
    DoeWorkerEntry *wait_tail;
    size_t waiting_count;
    DoeWorkerEntry **jobs;
    size_t job_count;
    size_t job_cap;
    HANDLE threads[DOE_WORKER_MAX_THREADS];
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

#endif
