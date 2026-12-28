/* SPDX-License-Identifier: MIT */
/* Calls from Node-API into a native transport: arguments, results and the list of methods. Every driver uses it.
 *
 * It converts arguments, checks every typed-array length against what the native function reads or writes, and holds
 * no policy. Before including this, define DOE_TRANSPORT, the transport's type, and DOE_FUNCTION(name), the full name
 * of one of its functions. */
#ifndef DOE_NODE_CALLS_ABI_H
#define DOE_NODE_CALLS_ABI_H
#include <math.h>
#include <node_api.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include "node-ranges-abi.h"

enum { DOE_MAX_ARGUMENTS = 6u };

/* How many elements an array argument must hold: a fixed count, or the value of another argument. */
#define DOE_COUNT_IN(ARGUMENT) (-1 - (int32_t)(ARGUMENT))

typedef struct DoeMethod DoeMethod;
typedef struct DoeTransport {
    DOE_TRANSPORT *native;
    napi_env env;
    napi_threadsafe_function wake;
} DoeTransport;

typedef struct DoeCall {
    napi_env env;
    DoeTransport *transport;
    const DoeMethod *method;
    napi_value args[DOE_MAX_ARGUMENTS];
    size_t argc;
    bool failed;
} DoeCall;

typedef napi_value (*DoeInvoke)(DoeCall *c);

struct DoeMethod {
    const char *name;
    DoeInvoke invoke;
    int32_t lengths[DOE_MAX_ARGUMENTS];
};

static inline void doe_call_fail(DoeCall *c, const char *message)
{
    if (!c->failed) napi_throw_type_error(c->env, "DOE_JS_ABI", message);
    c->failed = true;
}

static inline double doe_call_number(DoeCall *c, size_t i)
{
    double value = 0.0;
    if (i >= c->argc || napi_get_value_double(c->env, c->args[i], &value) != napi_ok || !isfinite(value)) {
        doe_call_fail(c, "expected a finite number");
        return 0.0;
    }
    return value;
}

static inline uint32_t doe_call_word(DoeCall *c, size_t i)
{
    uint32_t value = 0;
    if (i >= c->argc || napi_get_value_uint32(c->env, c->args[i], &value) != napi_ok) {
        doe_call_fail(c, "expected an unsigned 32-bit number");
        return 0;
    }
    return value;
}

static inline void *doe_call_array(DoeCall *c, size_t i, napi_typedarray_type wanted)
{
    napi_typedarray_type type = napi_uint8_array;
    size_t count = 0;
    void *data = NULL;
    const int32_t rule = c->method->lengths[i];
    const double needed = rule < 0 ? doe_call_number(c, (size_t)(-1 - rule)) : (double)rule;
    /* Never ask for the ArrayBuffer here. In Bun that moves a small array's storage and leaves `data` stale. */
    if (i >= c->argc ||
        napi_get_typedarray_info(c->env, c->args[i], &type, &count, &data, NULL, NULL) != napi_ok ||
        type != wanted || !(needed >= 0.0) || (double)count < needed) {
        doe_call_fail(c, "typed array has the wrong type or length");
        return NULL;
    }
    return data;
}

static inline napi_value doe_write_i32(napi_env env, int32_t value)
{
    napi_value result = NULL;
    napi_create_int32(env, value, &result);
    return result;
}

static inline napi_value doe_write_u32(napi_env env, uint32_t value)
{
    napi_value result = NULL;
    napi_create_uint32(env, value, &result);
    return result;
}

static inline napi_value doe_write_f64(napi_env env, double value)
{
    napi_value result = NULL;
    napi_create_double(env, value, &result);
    return result;
}

static inline napi_value doe_write_str(napi_env env, const char *value)
{
    napi_value result = NULL;
    napi_create_string_utf8(env, value, NAPI_AUTO_LENGTH, &result);
    return result;
}

static inline napi_value doe_write_ptr(napi_env env, void *value)
{
    napi_value result = NULL;
    napi_create_bigint_uint64(env, (uint64_t)(uintptr_t)value, &result);
    return result;
}

/* Typed argument readers (strictly left-to-right statements) and return writers for C11 method binding. */
#define DOE_ARG_U(V, C, I)  uint32_t V = doe_call_word((C), (I))
#define DOE_ARG_D(V, C, I)  double V = doe_call_number((C), (I))
#define DOE_ARG_CB(V, C, I) const uint8_t *V = (const uint8_t *)doe_call_array((C), (I), napi_uint8_array)
#define DOE_ARG_MB(V, C, I) uint8_t *V = (uint8_t *)doe_call_array((C), (I), napi_uint8_array)
#define DOE_ARG_CW(V, C, I) const uint32_t *V = (const uint32_t *)doe_call_array((C), (I), napi_uint32_array)
#define DOE_ARG_MW(V, C, I) uint32_t *V = (uint32_t *)doe_call_array((C), (I), napi_uint32_array)
#define DOE_ARG_CF(V, C, I) const float *V = (const float *)doe_call_array((C), (I), napi_float32_array)
#define DOE_ARG_MD(V, C, I) double *V = (double *)doe_call_array((C), (I), napi_float64_array)

#define DOE_RET_V(ENV, EXPR) do { (EXPR); return NULL; } while (0)
#define DOE_RET_I(ENV, EXPR) return doe_write_i32((ENV), (EXPR))
#define DOE_RET_U(ENV, EXPR) return doe_write_u32((ENV), (EXPR))
#define DOE_RET_D(ENV, EXPR) return doe_write_f64((ENV), (EXPR))
#define DOE_RET_S(ENV, EXPR) return doe_write_str((ENV), (EXPR))
#define DOE_RET_P(ENV, EXPR) return doe_write_ptr((ENV), (EXPR))

#define DOE_BIND0(NAME, RET) \
    static napi_value doe_wrap_##NAME(DoeCall *c) { \
        DOE_RET_##RET(c->env, DOE_FUNCTION(NAME)(c->transport->native)); \
    }

#define DOE_BIND1(NAME, RET, T0) \
    static napi_value doe_wrap_##NAME(DoeCall *c) { \
        DOE_ARG_##T0(a0, c, 0); \
        if (c->failed) return NULL; \
        DOE_RET_##RET(c->env, DOE_FUNCTION(NAME)(c->transport->native, a0)); \
    }

#define DOE_BIND2(NAME, RET, T0, T1) \
    static napi_value doe_wrap_##NAME(DoeCall *c) { \
        DOE_ARG_##T0(a0, c, 0); \
        DOE_ARG_##T1(a1, c, 1); \
        if (c->failed) return NULL; \
        DOE_RET_##RET(c->env, DOE_FUNCTION(NAME)(c->transport->native, a0, a1)); \
    }

#define DOE_BIND3(NAME, RET, T0, T1, T2) \
    static napi_value doe_wrap_##NAME(DoeCall *c) { \
        DOE_ARG_##T0(a0, c, 0); \
        DOE_ARG_##T1(a1, c, 1); \
        DOE_ARG_##T2(a2, c, 2); \
        if (c->failed) return NULL; \
        DOE_RET_##RET(c->env, DOE_FUNCTION(NAME)(c->transport->native, a0, a1, a2)); \
    }

#define DOE_BIND4(NAME, RET, T0, T1, T2, T3) \
    static napi_value doe_wrap_##NAME(DoeCall *c) { \
        DOE_ARG_##T0(a0, c, 0); \
        DOE_ARG_##T1(a1, c, 1); \
        DOE_ARG_##T2(a2, c, 2); \
        DOE_ARG_##T3(a3, c, 3); \
        if (c->failed) return NULL; \
        DOE_RET_##RET(c->env, DOE_FUNCTION(NAME)(c->transport->native, a0, a1, a2, a3)); \
    }

#define DOE_BIND5(NAME, RET, T0, T1, T2, T3, T4) \
    static napi_value doe_wrap_##NAME(DoeCall *c) { \
        DOE_ARG_##T0(a0, c, 0); \
        DOE_ARG_##T1(a1, c, 1); \
        DOE_ARG_##T2(a2, c, 2); \
        DOE_ARG_##T3(a3, c, 3); \
        DOE_ARG_##T4(a4, c, 4); \
        if (c->failed) return NULL; \
        DOE_RET_##RET(c->env, DOE_FUNCTION(NAME)(c->transport->native, a0, a1, a2, a3, a4)); \
    }

#define DOE_BIND6(NAME, RET, T0, T1, T2, T3, T4, T5) \
    static napi_value doe_wrap_##NAME(DoeCall *c) { \
        DOE_ARG_##T0(a0, c, 0); \
        DOE_ARG_##T1(a1, c, 1); \
        DOE_ARG_##T2(a2, c, 2); \
        DOE_ARG_##T3(a3, c, 3); \
        DOE_ARG_##T4(a4, c, 4); \
        DOE_ARG_##T5(a5, c, 5); \
        if (c->failed) return NULL; \
        DOE_RET_##RET(c->env, DOE_FUNCTION(NAME)(c->transport->native, a0, a1, a2, a3, a4, a5)); \
    }

#define DOE_METHOD(NAME, ...) {#NAME, doe_wrap_##NAME, {__VA_ARGS__}}

/* Keeps the callback that JavaScript gives once. The caller then lets the driver use it. */
static bool doe_take_wake(DoeCall *c)
{
    napi_value name = NULL;
    napi_create_string_utf8(c->env, "doe-completion", NAPI_AUTO_LENGTH, &name);
    if (c->argc < 1 || c->transport->wake ||
        napi_create_threadsafe_function(c->env, c->args[0], NULL, name, 0, 1, NULL, NULL, NULL,
            NULL, &c->transport->wake) != napi_ok) {
        doe_call_fail(c, "expected one completion callback");
        return false;
    }
    /* Only a pending wait keeps the process alive. */
    napi_unref_threadsafe_function(c->env, c->transport->wake);
    return true;
}

static napi_value doe_call_hold(DoeCall *c)
{
    const uint32_t keep = doe_call_word(c, 0);
    if (c->failed || !c->transport->wake) return NULL;
    if (keep) napi_ref_threadsafe_function(c->env, c->transport->wake);
    else napi_unref_threadsafe_function(c->env, c->transport->wake);
    return NULL;
}

typedef struct DoeBinding {
    DoeTransport *transport;
    const DoeMethod *method;
} DoeBinding;

static napi_value doe_dispatch(napi_env env, napi_callback_info info)
{
    DoeCall call = {0};
    size_t count = DOE_MAX_ARGUMENTS;
    void *data = NULL;
    napi_get_cb_info(env, info, &count, call.args, NULL, &data);
    const DoeBinding *binding = (const DoeBinding *)data;
    call.env = env;
    call.transport = binding->transport;
    call.method = binding->method;
    call.argc = count;
    if (!call.transport->native) {
        doe_call_fail(&call, "the transport is closed");
        return NULL;
    }
    return binding->method->invoke(&call);
}

/* The object that JavaScript calls. `bindings` holds `count` entries and lives as long as the object. */
static napi_value doe_transport_object(DoeTransport *transport, DoeBinding *bindings,
    const DoeMethod *methods, size_t count)
{
    napi_env env = transport->env;
    napi_value result = NULL;
    napi_create_object(env, &result);
    for (size_t i = 0; i < count; i++) {
        bindings[i].transport = transport;
        bindings[i].method = &methods[i];
        napi_value function = NULL;
        napi_create_function(env, methods[i].name, NAPI_AUTO_LENGTH, doe_dispatch, &bindings[i], &function);
        napi_set_named_property(env, result, methods[i].name, function);
    }
    doe_add_range_functions(env, result);
    return result;
}

#endif
