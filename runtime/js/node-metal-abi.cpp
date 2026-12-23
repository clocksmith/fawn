// Node-API binding of the Metal transport in metal-abi.h. It converts arguments, checks every typed-array
// length against what the C function reads or writes, and holds no policy. Node and Bun load the same file.
//
// Build, with $node_headers holding node_api.h:
//   clang -c -O2 -fno-objc-arc -fblocks metal-core-abi.m -o metal-core-abi.o
//   clang++ -std=c++17 -O2 -fvisibility=hidden -bundle -undefined dynamic_lookup -I"$node_headers" \
//     node-metal-abi.cpp metal-core-abi.o -framework Metal -framework Foundation -framework QuartzCore \
//     -o doe_js_metal.node
#include <node_api.h>
#include <cmath>
#include <cstdint>
#include <new>
#include <tuple>
#include <type_traits>
#include <utility>
#include "metal-abi.h"

namespace {
constexpr size_t MaxArguments = 6;
// How many elements an array argument must hold: a fixed count, or the value of another argument.
constexpr int32_t count_in(int32_t argument) { return -1 - argument; }

struct Method;
struct Transport {
    DoeMetal *metal = nullptr;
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
template <class Result, class... Args, Result (*Function)(DoeMetal *, Args...)> struct Bind<Function> {
    static_assert(sizeof...(Args) <= MaxArguments);
    template <size_t... I> static napi_value call(Call &c, std::index_sequence<I...>) {
        // Braced initialization reads the arguments in order.
        const std::tuple<Args...> values{read<Args>(c, I)...};
        if (c.failed) return nullptr;
        if constexpr (std::is_void_v<Result>) { Function(c.transport->metal, std::get<I>(values)...); return nullptr; }
        else return write<Result>(c.env, Function(c.transport->metal, std::get<I>(values)...));
    }
    static napi_value invoke(Call &c) { return call(c, std::index_sequence_for<Args...>{}); }
};

void wake(void *data) {
    napi_call_threadsafe_function(static_cast<Transport *>(data)->wake, nullptr, napi_tsfn_nonblocking);
}
napi_value on_wake(Call &c) {
    napi_value name;
    napi_create_string_utf8(c.env, "doe-metal-completion", NAPI_AUTO_LENGTH, &name);
    if (c.transport->wake || napi_create_threadsafe_function(c.env, c.args[0], nullptr, name, 0, 1, nullptr, nullptr, nullptr,
                                                             nullptr, &c.transport->wake) != napi_ok) {
        c.fail("expected one completion callback");
        return nullptr;
    }
    // Only a pending wait keeps the process alive.
    napi_unref_threadsafe_function(c.env, c.transport->wake);
    doe_js_mtl_set_wake(c.transport->metal, wake, c.transport);
    return nullptr;
}
napi_value hold(Call &c) {
    if (c.word(0)) napi_ref_threadsafe_function(c.env, c.transport->wake);
    else napi_unref_threadsafe_function(c.env, c.transport->wake);
    return nullptr;
}

void shut(void *data) {
    auto *transport = static_cast<Transport *>(data);
    if (!transport->metal) return;
    doe_js_mtl_drain(transport->metal);
    doe_js_mtl_set_wake(transport->metal, nullptr, nullptr);
    if (transport->wake) napi_release_threadsafe_function(transport->wake, napi_tsfn_abort);
    doe_js_mtl_close(transport->metal);
    transport->metal = nullptr;
    transport->wake = nullptr;
}
napi_value close(Call &c) {
    shut(c.transport);
    return nullptr;
}

#define METHOD(NAME, ...) {#NAME, Bind<doe_js_mtl_##NAME>::invoke, {__VA_ARGS__}}
const Method methods[] = {
    METHOD(error), METHOD(release), METHOD(device),
    METHOD(device_info, 0, 24, count_in(3)), METHOD(device_clocks, 0, 2), METHOD(format_samples),
    METHOD(queue), METHOD(event), METHOD(buffer), METHOD(buffer_size),
    METHOD(write, 0, 0, count_in(3)), METHOD(read, 0, 0, count_in(3)),
    METHOD(texture, 0, 10), METHOD(texture_view, 0, 10), METHOD(replace_region, 0, 10, count_in(3)),
    METHOD(sampler, 0, 8, 2), METHOD(library, 0, count_in(2)), METHOD(function, 0, count_in(2)),
    METHOD(compute_pipeline, 0, 0, 3), METHOD(render_pipeline, 0, count_in(2)), METHOD(depth_state, 0, 13),
    METHOD(counters), METHOD(layer), METHOD(object), METHOD(layer_configure, 0, 7), METHOD(next_drawable, 0, 1),
    METHOD(submit, 0, count_in(2)), METHOD(completed), METHOD(failed, count_in(1)), METHOD(arm), METHOD(drain),
    {"on_wake", on_wake, {}}, {"hold", hold, {}}, {"close", close, {}},
};
constexpr size_t MethodCount = sizeof(methods) / sizeof(methods[0]);

struct Binding { Transport *transport; const Method *method; };
struct Session { Transport transport; Binding bindings[MethodCount]; };

napi_value dispatch(napi_env env, napi_callback_info info) {
    Call call{};
    size_t count = MaxArguments;
    void *data;
    napi_get_cb_info(env, info, &count, call.args, nullptr, &data);
    const auto *binding = static_cast<Binding *>(data);
    call.env = env;
    call.transport = binding->transport;
    call.method = binding->method;
    if (!call.transport->metal) { call.fail("the Metal transport is closed"); return nullptr; }
    return binding->method->invoke(call);
}

napi_value open_transport(napi_env env, napi_callback_info) {
    auto *session = new (std::nothrow) Session{};
    if (session) session->transport.metal = doe_js_mtl_open();
    if (!session || !session->transport.metal) {
        delete session;
        napi_throw_error(env, "DOE_JS_OUT_OF_MEMORY", "Metal transport allocation failed");
        return nullptr;
    }
    session->transport.env = env;
    napi_value result;
    napi_create_object(env, &result);
    for (size_t i = 0; i < MethodCount; i++) {
        session->bindings[i] = {&session->transport, &methods[i]};
        napi_value function;
        napi_create_function(env, methods[i].name, NAPI_AUTO_LENGTH, dispatch, &session->bindings[i], &function);
        napi_set_named_property(env, result, methods[i].name, function);
    }
    // The methods may outlive close(), so the session lives as long as the environment.
    napi_add_env_cleanup_hook(env, [](void *data) {
        auto *owned = static_cast<Session *>(data);
        shut(&owned->transport);
        delete owned;
    }, session);
    return result;
}

napi_value initialize(napi_env env, napi_value exports) {
    napi_value function;
    napi_create_function(env, "openTransport", NAPI_AUTO_LENGTH, open_transport, nullptr, &function);
    napi_set_named_property(env, exports, "openTransport", function);
    return exports;
}
} // namespace

NAPI_MODULE(doe_js_metal, initialize)
