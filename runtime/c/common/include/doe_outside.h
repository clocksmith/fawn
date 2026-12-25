/* SPDX-License-Identifier: MIT */
#ifndef DOE_OUTSIDE_H
#define DOE_OUTSIDE_H
/* A driver takes long to compile a pipeline. A caller that holds a lock around
 * the whole creation can pass this, and the lock is then free during the
 * driver's call. Only for a call that uses nothing the lock protects: whatever
 * was read before it may have changed after it. NULL keeps the lock. */
typedef struct doe_outside {
    void (*leave)(void *userdata);
    void (*enter)(void *userdata);
    void *userdata;
} doe_outside;

static inline void doe_outside_begin(const doe_outside *outside)
{
    if (outside) outside->leave(outside->userdata);
}

static inline void doe_outside_end(const doe_outside *outside)
{
    if (outside) outside->enter(outside->userdata);
}
#endif
