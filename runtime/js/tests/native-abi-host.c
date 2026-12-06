/* SPDX-License-Identifier: MIT
 * In-process Node-API worker harness for runtime/js/native-abi.c tests. */
#include <node_api.h>
#include <stdlib.h>
#include <sys/socket.h>
#include <unistd.h>

int doe_consumer_main(void);
void doe_js_abi_attach_fd(int fd);
void doe_js_abi_detach(void);
void *wgpuCreateInstance(const void *desc);
const char *doe_js_abi_last_error(void);

typedef struct {
    int fd, result;
    napi_deferred done;
    napi_async_work work;
} job;

static void execute(napi_env env, void *data)
{
    (void)env;
    job *j = (job *)data;
    doe_js_abi_attach_fd(j->fd);
    j->result = doe_consumer_main();
    doe_js_abi_detach();
}

static void complete(napi_env env, napi_status status, void *data)
{
    job *j = (job *)data;
    napi_value value;
    napi_create_int32(env, status == napi_ok ? j->result : -1, &value);
    napi_resolve_deferred(env, j->done, value);
    napi_delete_async_work(env, j->work);
    free(j);
}

static napi_value start(napi_env env, napi_callback_info args)
{
    (void)args;
    int pair[2];
    if (socketpair(AF_UNIX, SOCK_STREAM, 0, pair) != 0) {
        napi_throw_error(env, NULL, "cannot create local socketpair");
        return NULL;
    }
    job *j = (job *)calloc(1, sizeof(*j));
    if (!j) {
        close(pair[0]);
        close(pair[1]);
        napi_throw_error(env, NULL, "out of memory");
        return NULL;
    }
    j->fd = pair[0];
    napi_value object, name, fd, promise;
    if (napi_create_object(env, &object) != napi_ok || napi_create_int32(env, pair[1], &fd) != napi_ok ||
        napi_create_string_utf8(env, "native-abi consumer", NAPI_AUTO_LENGTH, &name) != napi_ok ||
        napi_create_promise(env, &j->done, &promise) != napi_ok ||
        napi_set_named_property(env, object, "fd", fd) != napi_ok ||
        napi_set_named_property(env, object, "done", promise) != napi_ok ||
        napi_create_async_work(env, NULL, name, execute, complete, j, &j->work) != napi_ok ||
        napi_queue_async_work(env, j->work) != napi_ok) {
        if (j->work)
            napi_delete_async_work(env, j->work);
        close(pair[0]);
        close(pair[1]);
        free(j);
        napi_throw_error(env, NULL, "cannot start native worker");
        return NULL;
    }
    return object;
}

static napi_value probe_missing_host(napi_env env, napi_callback_info args)
{
    (void)args;
    doe_js_abi_detach();
    void *instance = wgpuCreateInstance(NULL);
    napi_value out, ok, reason;
    napi_create_object(env, &out);
    napi_get_boolean(env, instance == NULL, &ok);
    napi_create_string_utf8(env, doe_js_abi_last_error(), NAPI_AUTO_LENGTH, &reason);
    napi_set_named_property(env, out, "failedClosed", ok);
    napi_set_named_property(env, out, "reason", reason);
    return out;
}

NAPI_MODULE_INIT()
{
    napi_value fn_start, fn_probe;
    napi_create_function(env, "start", NAPI_AUTO_LENGTH, start, NULL, &fn_start);
    napi_create_function(env, "probeMissingHost", NAPI_AUTO_LENGTH, probe_missing_host, NULL, &fn_probe);
    napi_set_named_property(env, exports, "start", fn_start);
    napi_set_named_property(env, exports, "probeMissingHost", fn_probe);
    return exports;
}
