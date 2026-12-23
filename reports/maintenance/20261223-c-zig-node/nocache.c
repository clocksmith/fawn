/* Test only: turns off a device's disk caches through the runtime's own switch. */
#include <node_api.h>
#ifdef _WIN32
#include <windows.h>
#else
#include <dlfcn.h>
#endif
static napi_value off(napi_env env, napi_callback_info info)
{
    size_t n = 2; napi_value a[2], r; void *device = 0; char path[4096]; size_t len = 0; int status = -1;
    napi_get_cb_info(env, info, &n, a, 0, 0);
    if (napi_get_value_external(env, a[0], &device) == napi_ok && napi_get_value_string_utf8(env, a[1], path, sizeof(path), &len) == napi_ok) {
#ifdef _WIN32
        HMODULE lib = GetModuleHandleA(path); int (*f)(void *) = lib ? (int (*)(void *))GetProcAddress(lib, "doeNativeDeviceDisablePersistentCache") : 0;
#else
        void *lib = dlopen(path, RTLD_NOW | RTLD_NOLOAD); int (*f)(void *) = lib ? (int (*)(void *))dlsym(lib, "doeNativeDeviceDisablePersistentCache") : 0;
#endif
        status = f && device ? f(device) : -2;
    }
    napi_create_int32(env, status, &r); return r;
}
NAPI_MODULE_INIT() { napi_value f; napi_create_function(env, "off", NAPI_AUTO_LENGTH, off, 0, &f); return f; }
