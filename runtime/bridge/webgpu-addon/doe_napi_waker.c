/* SPDX-License-Identifier: MIT
 * Wakes JavaScript from the provider's threads (see doe_napi_waker.h). */
#include "doe_napi_waker.h"
#include <stdatomic.h>
#include <stdint.h>
#include <stdlib.h>

struct DoeWaker {
    atomic_flag lock;
    napi_threadsafe_function wake; /* NULL from the environment's cleanup on, before Node finalizes it. */
    _Atomic uint32_t references;
};

DoeWaker* waker_create(napi_env env, napi_value func, const char* name, napi_threadsafe_function_call_js call_js) {
    napi_value name_value;
    DoeWaker* waker = (DoeWaker*)calloc(1, sizeof(*waker));
    if (!waker) return NULL;
    atomic_flag_clear(&waker->lock);
    atomic_init(&waker->references, 1);
    if (napi_create_string_utf8(env, name, NAPI_AUTO_LENGTH, &name_value) != napi_ok ||
        napi_create_threadsafe_function(env, func, NULL, name_value, 0, 1, NULL, NULL, NULL, call_js,
            &waker->wake) != napi_ok) {
        free(waker);
        return NULL;
    }
    napi_unref_threadsafe_function(env, waker->wake);
    return waker;
}

void waker_keep_running(napi_env env, DoeWaker* waker, bool keeps_running) {
    if (keeps_running) napi_ref_threadsafe_function(env, waker->wake);
    else napi_unref_threadsafe_function(env, waker->wake);
}

void waker_end(DoeWaker* waker) {
    while (atomic_flag_test_and_set(&waker->lock)) {}
    napi_threadsafe_function wake = waker->wake;
    waker->wake = NULL;
    atomic_flag_clear(&waker->lock);
    napi_release_threadsafe_function(wake, napi_tsfn_release);
    waker_release(waker);
}

bool waker_call(DoeWaker* waker, void* data) {
    while (atomic_flag_test_and_set(&waker->lock)) {}
    const bool is_queued = waker->wake &&
        napi_call_threadsafe_function(waker->wake, data, napi_tsfn_nonblocking) == napi_ok;
    atomic_flag_clear(&waker->lock);
    return is_queued;
}

DoeWaker* waker_retain(DoeWaker* waker) {
    atomic_fetch_add(&waker->references, 1);
    return waker;
}

void waker_release(DoeWaker* waker) {
    if (atomic_fetch_sub(&waker->references, 1) == 1) free(waker);
}
