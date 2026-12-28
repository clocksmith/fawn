/* SPDX-License-Identifier: MIT */
/* The life of a native transport that wakes JavaScript itself, as those of Metal and Direct3D 12 do.
 *
 * Define DOE_TRANSPORT and DOE_FUNCTION as node-calls-abi.h says. Such a transport has open, close, set_wake and drain.
 * After this, list the methods and end with DOE_TRANSPORT_MODULE. */
#ifndef DOE_NODE_TRANSPORT_ABI_H
#define DOE_NODE_TRANSPORT_ABI_H
#include "node-calls-abi.h"

static void doe_transport_wake(void *data)
{
    DoeTransport *transport = (DoeTransport *)data;
    napi_call_threadsafe_function(transport->wake, NULL, napi_tsfn_nonblocking);
}

static napi_value doe_transport_on_wake(DoeCall *c)
{
    if (doe_take_wake(c)) DOE_FUNCTION(set_wake)(c->transport->native, doe_transport_wake, c->transport);
    return NULL;
}

static void doe_transport_shut(DoeTransport *transport)
{
    if (!transport->native) return;
    DOE_FUNCTION(drain)(transport->native);
    DOE_FUNCTION(set_wake)(transport->native, NULL, NULL);
    if (transport->wake) napi_release_threadsafe_function(transport->wake, napi_tsfn_abort);
    DOE_FUNCTION(close)(transport->native);
    transport->native = NULL;
    transport->wake = NULL;
}

static napi_value doe_transport_close(DoeCall *c)
{
    doe_transport_shut(c->transport);
    return NULL;
}

typedef struct DoeSession {
    DoeTransport transport;
    DoeBinding *bindings;
} DoeSession;

static void doe_session_cleanup(void *data)
{
    DoeSession *owned = (DoeSession *)data;
    doe_transport_shut(&owned->transport);
    free(owned->bindings);
    free(owned);
}

static napi_value doe_open_transport_with(napi_env env, const DoeMethod *methods, size_t count)
{
    DoeSession *session = (DoeSession *)calloc(1, sizeof(*session));
    if (session) session->bindings = (DoeBinding *)calloc(count, sizeof(*session->bindings));
    if (session && session->bindings) session->transport.native = DOE_FUNCTION(open)();
    if (!session || !session->transport.native) {
        if (session) {
            free(session->bindings);
            free(session);
        }
        napi_throw_error(env, "DOE_JS_OUT_OF_MEMORY", "transport allocation failed");
        return NULL;
    }
    session->transport.env = env;
    napi_value result = doe_transport_object(&session->transport, session->bindings, methods, count);
    /* The methods may outlive close(), so the session lives as long as the environment. */
    napi_add_env_cleanup_hook(env, doe_session_cleanup, session);
    return result;
}

#define DOE_TRANSPORT_MODULE(NAME, METHODS) \
    static napi_value doe_open_transport(napi_env env, napi_callback_info info) { \
        (void)info; \
        return doe_open_transport_with(env, (METHODS), sizeof(METHODS) / sizeof((METHODS)[0])); \
    } \
    static napi_value doe_initialize(napi_env env, napi_value exports) { \
        napi_value function = NULL; \
        napi_create_function(env, "openTransport", NAPI_AUTO_LENGTH, doe_open_transport, NULL, &function); \
        napi_set_named_property(env, exports, "openTransport", function); \
        return exports; \
    } \
    NAPI_MODULE(NAME, doe_initialize)

#endif
