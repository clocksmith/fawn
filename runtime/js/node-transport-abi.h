// The life of a native transport that wakes JavaScript itself, as those of Metal and Direct3D 12 do.
//
// Define DOE_TRANSPORT and DOE_FUNCTION as node-calls-abi.h says. Such a transport has open, close, set_wake and drain.
// After this, list the methods and end with DOE_TRANSPORT_MODULE.
#ifndef DOE_NODE_TRANSPORT_ABI_H
#define DOE_NODE_TRANSPORT_ABI_H
#include "node-calls-abi.h"

namespace {
void wake(void *data) {
    napi_call_threadsafe_function(static_cast<Transport *>(data)->wake, nullptr, napi_tsfn_nonblocking);
}
napi_value on_wake(Call &c) {
    if (take_wake(c)) DOE_FUNCTION(set_wake)(c.transport->native, wake, c.transport);
    return nullptr;
}

void shut(void *data) {
    auto *transport = static_cast<Transport *>(data);
    if (!transport->native) return;
    DOE_FUNCTION(drain)(transport->native);
    DOE_FUNCTION(set_wake)(transport->native, nullptr, nullptr);
    if (transport->wake) napi_release_threadsafe_function(transport->wake, napi_tsfn_abort);
    DOE_FUNCTION(close)(transport->native);
    transport->native = nullptr;
    transport->wake = nullptr;
}
napi_value close(Call &c) {
    shut(c.transport);
    return nullptr;
}

struct Session { Transport transport; Binding *bindings = nullptr; ~Session() { delete[] bindings; } };

template <const Method *Methods, size_t Count> napi_value open_transport(napi_env env, napi_callback_info) {
    auto *session = new (std::nothrow) Session{};
    if (session) session->bindings = new (std::nothrow) Binding[Count];
    if (session && session->bindings) session->transport.native = DOE_FUNCTION(open)();
    if (!session || !session->transport.native) {
        delete session;
        napi_throw_error(env, "DOE_JS_OUT_OF_MEMORY", "transport allocation failed");
        return nullptr;
    }
    session->transport.env = env;
    napi_value result = transport_object(&session->transport, session->bindings, Methods, Count);
    // The methods may outlive close(), so the session lives as long as the environment.
    napi_add_env_cleanup_hook(env, [](void *data) {
        auto *owned = static_cast<Session *>(data);
        shut(&owned->transport);
        delete owned;
    }, session);
    return result;
}
} // namespace

#define DOE_TRANSPORT_MODULE(NAME, METHODS)                                                                             \
    static napi_value initialize(napi_env env, napi_value exports) {                                                   \
        napi_value function;                                                                                           \
        napi_create_function(env, "openTransport", NAPI_AUTO_LENGTH,                                                   \
                             open_transport<METHODS, sizeof(METHODS) / sizeof((METHODS)[0])>, nullptr, &function);     \
        napi_set_named_property(env, exports, "openTransport", function);                                              \
        return exports;                                                                                                \
    }                                                                                                                  \
    NAPI_MODULE(NAME, initialize)

#endif
