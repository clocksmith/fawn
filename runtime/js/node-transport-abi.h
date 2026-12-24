// Node-API glue for a native transport. Node and Bun load the same addon.
//
// It converts arguments, checks every typed-array length against what the native function reads or writes, and holds
// no policy. Before including this, define DOE_TRANSPORT, the transport's type, and DOE_FUNCTION(name), the full name
// of one of its functions. Every transport has open, close, set_wake and drain. After it, list the methods and end
// with DOE_TRANSPORT_MODULE.
#ifndef DOE_NODE_TRANSPORT_ABI_H
#define DOE_NODE_TRANSPORT_ABI_H
#include <node_api.h>
#include <cmath>
#include <cstdint>
#include <new>
#include <tuple>
#include <type_traits>
#include <utility>
#include "node-ranges-abi.h"

namespace {
constexpr size_t MaxArguments = 6;
// How many elements an array argument must hold: a fixed count, or the value of another argument.
constexpr int32_t count_in(int32_t argument) { return -1 - argument; }

struct Method;
struct Transport {
    DOE_TRANSPORT *native = nullptr;
    napi_env env = nullptr;
    napi_threadsafe_function wake = nullptr;
};
struct Call {
    napi_env env;
    Transport *transport;
    const Method *method;
    napi_value args[MaxArguments];
    bool failed = false;
    void fail(const char *message) {
        if (!failed) napi_throw_type_error(env, "DOE_JS_ABI", message);
        failed = true;
    }
    double number(size_t i) {
        double value = 0;
        if (napi_get_value_double(env, args[i], &value) != napi_ok || !std::isfinite(value)) fail("expected a finite number");
        return value;
    }
    uint32_t word(size_t i) {
        uint32_t value = 0;
        if (napi_get_value_uint32(env, args[i], &value) != napi_ok) fail("expected an unsigned 32-bit number");
        return value;
    }
    void *array(size_t i, napi_typedarray_type wanted, size_t *length);
};
using Invoke = napi_value (*)(Call &);
struct Method {
    const char *name;
    Invoke invoke;
    int32_t lengths[MaxArguments];
};

void *Call::array(size_t i, napi_typedarray_type wanted, size_t *length) {
    napi_typedarray_type type;
    size_t count = 0;
    void *data = nullptr;
    const int32_t rule = method->lengths[i];
    const double needed = rule < 0 ? number(static_cast<size_t>(-1 - rule)) : rule;
    // Never ask for the ArrayBuffer here. In Bun that moves a small array's storage and leaves `data` stale.
    if (napi_get_typedarray_info(env, args[i], &type, &count, &data, nullptr, nullptr) != napi_ok || type != wanted ||
        !(needed >= 0) || static_cast<double>(count) < needed) {
        fail("typed array has the wrong type or length");
        return nullptr;
    }
    if (length) *length = count;
    return data;
}

template <class T> T read(Call &c, size_t i) {
    if constexpr (std::is_same_v<T, double>) return c.number(i);
    else if constexpr (std::is_same_v<T, uint32_t>) return c.word(i);
    else {
        using Element = std::remove_const_t<std::remove_pointer_t<T>>;
        constexpr napi_typedarray_type type = std::is_same_v<Element, uint32_t> ? napi_uint32_array
            : std::is_same_v<Element, float> ? napi_float32_array
            : std::is_same_v<Element, double> ? napi_float64_array : napi_uint8_array;
        return static_cast<T>(c.array(i, type, nullptr));
    }
}
template <class T> napi_value write(napi_env env, T value) {
    napi_value result = nullptr;
    if constexpr (std::is_same_v<T, double>) napi_create_double(env, value, &result);
    else if constexpr (std::is_same_v<T, uint32_t>) napi_create_uint32(env, value, &result);
    else if constexpr (std::is_same_v<T, int32_t>) napi_create_int32(env, value, &result);
    else if constexpr (std::is_same_v<T, const char *>) napi_create_string_utf8(env, value, NAPI_AUTO_LENGTH, &result);
    else napi_create_bigint_uint64(env, reinterpret_cast<uintptr_t>(value), &result);
    return result;
}
template <auto Function> struct Bind;
template <class Result, class... Args, Result (*Function)(DOE_TRANSPORT *, Args...)> struct Bind<Function> {
    static_assert(sizeof...(Args) <= MaxArguments);
    template <size_t... I> static napi_value call(Call &c, std::index_sequence<I...>) {
        // Braced initialization reads the arguments in order.
        const std::tuple<Args...> values{read<Args>(c, I)...};
        if (c.failed) return nullptr;
        if constexpr (std::is_void_v<Result>) { Function(c.transport->native, std::get<I>(values)...); return nullptr; }
        else return write<Result>(c.env, Function(c.transport->native, std::get<I>(values)...));
    }
    static napi_value invoke(Call &c) { return call(c, std::index_sequence_for<Args...>{}); }
};

void wake(void *data) {
    napi_call_threadsafe_function(static_cast<Transport *>(data)->wake, nullptr, napi_tsfn_nonblocking);
}
napi_value on_wake(Call &c) {
    napi_value name;
    napi_create_string_utf8(c.env, "doe-completion", NAPI_AUTO_LENGTH, &name);
    if (c.transport->wake || napi_create_threadsafe_function(c.env, c.args[0], nullptr, name, 0, 1, nullptr, nullptr, nullptr,
                                                             nullptr, &c.transport->wake) != napi_ok) {
        c.fail("expected one completion callback");
        return nullptr;
    }
    // Only a pending wait keeps the process alive.
    napi_unref_threadsafe_function(c.env, c.transport->wake);
    DOE_FUNCTION(set_wake)(c.transport->native, wake, c.transport);
    return nullptr;
}
napi_value hold(Call &c) {
    if (c.word(0)) napi_ref_threadsafe_function(c.env, c.transport->wake);
    else napi_unref_threadsafe_function(c.env, c.transport->wake);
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

struct Binding { Transport *transport; const Method *method; };
struct Session { Transport transport; Binding *bindings = nullptr; ~Session() { delete[] bindings; } };

napi_value dispatch(napi_env env, napi_callback_info info) {
    Call call{};
    size_t count = MaxArguments;
    void *data;
    napi_get_cb_info(env, info, &count, call.args, nullptr, &data);
    const auto *binding = static_cast<Binding *>(data);
    call.env = env;
    call.transport = binding->transport;
    call.method = binding->method;
    if (!call.transport->native) { call.fail("the transport is closed"); return nullptr; }
    return binding->method->invoke(call);
}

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
    napi_value result;
    napi_create_object(env, &result);
    for (size_t i = 0; i < Count; i++) {
        session->bindings[i] = {&session->transport, &Methods[i]};
        napi_value function;
        napi_create_function(env, Methods[i].name, NAPI_AUTO_LENGTH, dispatch, &session->bindings[i], &function);
        napi_set_named_property(env, result, Methods[i].name, function);
    }
    add_range_functions(env, result);
    // The methods may outlive close(), so the session lives as long as the environment.
    napi_add_env_cleanup_hook(env, [](void *data) {
        auto *owned = static_cast<Session *>(data);
        shut(&owned->transport);
        delete owned;
    }, session);
    return result;
}
} // namespace

#define METHOD(NAME, ...) {#NAME, Bind<DOE_FUNCTION(NAME)>::invoke, {__VA_ARGS__}}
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
