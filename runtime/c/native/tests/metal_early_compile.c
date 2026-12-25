/* SPDX-License-Identifier: MIT
 * The empty kernel that the first Metal device compiles: once in a process, on
 * another thread, and nothing of it stays, whether or not it compiles. */
#include "../src/metal_compiler.h"
#include "../../backends/metal/tests/mock_native.h"
#include "../../backends/metal/src/internal.h"
#include <assert.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdio.h>
#include <string.h>
#include <time.h>

static mock_native mock;
static doe_mtl_native driver;
static pthread_t caller;
static bool refuse_context;
static atomic_uint opened, finished;

static void close_driver(void *userdata)
{
    driver.close(userdata);
    atomic_fetch_add(&finished, 1);
}

doe_mtl_status __wrap_doe_mtl_context_create(doe_mtl_context **out, doe_mtl_error *error)
{
    assert(!pthread_equal(pthread_self(), caller));
    atomic_fetch_add(&opened, 1);
    if (refuse_context) {
        atomic_fetch_add(&finished, 1);
        return DOE_MTL_LOADER_UNAVAILABLE;
    }
    driver = mock_driver(&mock);
    doe_mtl_native counted = driver;
    counted.close = close_driver;
    return doe_mtl_context_open(counted, out, error);
}

int main(int argc, char **argv)
{
    assert(argc == 2);
    refuse_context = !strcmp(argv[1], "no-context");
    assert(refuse_context || !strcmp(argv[1], "compiles"));
    caller = pthread_self();
    for (int i = 0; i < 3; ++i) native_metal_meet_compiler();
    const struct timespec pause = {0, 1000000};
    for (int tries = 0; tries < 5000 && !atomic_load(&finished); ++tries) nanosleep(&pause, NULL);
    assert(atomic_load(&finished) == 1);
    for (int tries = 0; tries < 50; ++tries) nanosleep(&pause, NULL); /* Room for a wrong second one. */
    assert(atomic_load(&opened) == 1);
    if (!refuse_context) {
        assert(!strcmp(mock.entrypoint, "meet") && mock.created);
        mock_assert_closed(&mock);
    }
    printf("early Metal compile (%s): one context, on another thread, closed\n", argv[1]);
    return 0;
}
