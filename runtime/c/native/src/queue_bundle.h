/* SPDX-License-Identifier: MIT */
#ifndef DOE_NATIVE_QUEUE_BUNDLE_H
#define DOE_NATIVE_QUEUE_BUNDLE_H
#include "internal.h"
/* Submissions that share one recording (queue_bundle.c). The caller of
 * every function holds the device mutex. */

/* The open recording that this submission may continue, or NULL. */
native_pending *native_bundle_open(native_device *device);
/* Room for the resources of a submission, before anything of it is recorded. */
bool native_bundle_reserve(native_pending *open, size_t count);
/* The open recording now holds the submission too, and takes its record over. */
native_failure native_bundle_join(native_device *device, native_pending *pending);
/* Sets the work and weight of a submission. */
void native_bundle_weigh(const native_device *device, native_pending *pending);
/* It has finished: its pipelines have now done that much. */
void native_bundle_proven(const native_pending *pending);
/* Whether a submission may continue what is open. If not, that has to be
 * handed over before the submission is recorded. */
bool native_bundle_admits(native_device *device, const native_pending *pending);
/* Whether a new recording waits for more: an idle queue gets its first work at once. */
bool native_bundle_waits(const native_device *device, const native_pending *pending);
void native_bundle_begin(native_device *device, native_pending *pending);
/* The open recording holds a queue write of this size too. */
native_failure native_bundle_wrote(native_device *device, uint64_t bytes);
/* The open recording holds a part of a submission that failed, so none of it can run. */
void native_bundle_abandon(native_device *device, native_failure failure);
/* How long work takes: when the queue got a recording, and how many items one
 * look found finished, the first of them handed over at `started`. */
void native_bundle_started(native_device *device, native_pending *pending);
void native_bundle_finished(native_device *device, const struct timespec *started, uint64_t work);
/* The same where the GPU says itself how long it took. */
void native_bundle_took(native_device *device, uint64_t taken_ns, uint64_t work);
/* When the progress worker has to hand over what is open, if anything is. */
bool native_bundle_due(const native_device *device, struct timespec *due);
/* Imported images carry semaphores of their own, and frames of a surface wait
 * for their work: they may refuse a recording. */
void native_bundle_forbid(native_device *device);
#endif
