/* SPDX-License-Identifier: MIT
 * A function of one environment that any thread can have called. Callbacks that
 * are still to come hold a reference, so a waker outlives its environment. */
#ifndef DOE_NAPI_WAKER_H
#define DOE_NAPI_WAKER_H
#include <node_api.h>
#include <stdbool.h>

typedef struct DoeWaker DoeWaker;

/* The environment's own waker, or NULL. `call_js` runs on the environment's thread,
 * with a NULL env for data that was still queued when the environment ended.
 * It does not keep the program running; waker_keep_running() changes that. */
DoeWaker* waker_create(napi_env env, napi_value func, const char* name, napi_threadsafe_function_call_js call_js);
/* On the environment's thread only. */
void waker_keep_running(napi_env env, DoeWaker* waker, bool keeps_running);
/* The environment's cleanup calls this once: from now on waker_call() is refused. */
void waker_end(DoeWaker* waker);

/* These three may run on any thread. False: the environment has ended, and `data` stays with the caller. */
bool waker_call(DoeWaker* waker, void* data);
DoeWaker* waker_retain(DoeWaker* waker);
void waker_release(DoeWaker* waker);
#endif
