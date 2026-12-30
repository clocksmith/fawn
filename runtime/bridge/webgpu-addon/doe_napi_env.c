/* SPDX-License-Identifier: MIT */
#include "doe_napi_internal.h"
#include <stdatomic.h>

#define LAST_USER_WAIT_NS UINT64_C(2000000000) /* As long as index.js waits when the process ends. */

static atomic_uint library_users;

DoeEnvState* doe_env_state(napi_env env) {
    DoeEnvState* state = NULL;
    napi_get_instance_data(env, (void**)&state);
    return state;
}

bool can_run_scripts(napi_env env) {
    napi_value global;
    bool has = false;
    return napi_get_global(env, &global) == napi_ok &&
           napi_has_named_property(env, global, "Object", &has) == napi_ok;
}

void doe_env_enter_library(napi_env env) {
    DoeEnvState* state = doe_env_state(env);
    if (!state->library_loaded) atomic_fetch_add(&library_users, 1u);
    state->library_loaded = true;
}

static bool leave_library(DoeEnvState* state) {
    if (!state->library_loaded || state->has_left) return false;
    state->has_left = true;
    return atomic_fetch_sub(&library_users, 1u) == 1u;
}

bool doe_env_leave_library(napi_env env) {
    return leave_library(doe_env_state(env));
}

static void env_cleanup(void* data) {
    DoeEnvState* state = (DoeEnvState*)data;
    // Node ends a worker without an 'exit' event when it is terminated and when the process ends,
    // so nothing may follow the last one that used the library.
    if (leave_library(state) && g_lib && pfn_doeNativeWaitSubmittedWork)
        (void)pfn_doeNativeWaitSubmittedWork(LAST_USER_WAIT_NS);
    // Cleanup hooks run before Node independently finalizes TSFNs and instance data.
    if (state->work_done_waker) waker_end(state->work_done_waker);
    if (state->pipeline_waker) waker_end(state->pipeline_waker);
    state->work_done_waker = state->pipeline_waker = NULL;
    while (state->uncaptured_bindings) {
        DeviceCallbackBinding* binding = state->uncaptured_bindings;
        state->uncaptured_bindings = binding->next;
        pfn_doeNativeDeviceSetUncapturedErrorCallback(binding->device, NULL, NULL, NULL);
        release_binding(binding);
    }
    while (state->lost_bindings) {
        DeviceCallbackBinding* binding = state->lost_bindings;
        state->lost_bindings = binding->next;
        pfn_doeNativeDeviceRegisterLostCallback(binding->device, NULL, NULL);
        release_binding(binding);
    }
}

static void env_finalize(napi_env env, void* data, void* hint) {
    (void)env;
    (void)hint;
    // N-API owns reference teardown; cached references never outlive this environment.
    free(data);
}

bool doe_env_init(napi_env env) {
    DoeEnvState* state = (DoeEnvState*)calloc(1, sizeof(DoeEnvState));
    if (!state) return false;
    state->timeout_ns = 0;
    const char* timeout = getenv("DOE_TIMEOUT_MS");
    if (timeout && timeout[0] >= '0' && timeout[0] <= '9') { /* strtoull would accept and wrap a sign. */
        char* end = NULL;
        unsigned long long parsed = strtoull(timeout, &end, 10);
        if (*end == '\0' && parsed <= UINT64_MAX / 1000000ULL) {
            state->timeout_ns = (uint64_t)parsed * 1000000ULL;
        }
    }
    if (napi_add_env_cleanup_hook(env, env_cleanup, state) != napi_ok) {
        free(state);
        return false;
    }
    if (napi_set_instance_data(env, state, env_finalize, NULL) != napi_ok) {
        napi_remove_env_cleanup_hook(env, env_cleanup, state);
        free(state);
        return false;
    }
    return true;
}
