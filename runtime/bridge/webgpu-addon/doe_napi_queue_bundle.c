/* SPDX-License-Identifier: MIT */
/*
 * doe_napi_queue_bundle.c — Submissions that share one recording (doe_native_queue.h).
 */
#include "doe_napi_internal.h"

/* Small submissions reach the driver together while the queue is busy. Returns
 * whether the library does that; then the caller ends its turn with queueHandOver. */
napi_value doe_queue_bundle(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 2);
    CHECK_LIB_LOADED(env);
    WGPUQueue queue = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_QUEUE);
    uint32_t limit = 0;
    if (!queue || napi_get_value_uint32(env, _args[1], &limit) != napi_ok)
        NAPI_THROW(env, "queueBundle requires a queue and a limit");
    napi_value result;
    napi_get_boolean(env, pfn_doeNativeQueueBundle && pfn_doeNativeQueueHandOver &&
        pfn_doeNativeQueueBundle(queue, limit), &result);
    return result;
}

napi_value doe_queue_hand_over(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 1);
    CHECK_LIB_LOADED(env);
    WGPUQueue queue = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_QUEUE);
    if (!queue) NAPI_THROW(env, "queueHandOver requires a queue");
    if (pfn_doeNativeQueueHandOver) pfn_doeNativeQueueHandOver(queue);
    return NULL;
}
