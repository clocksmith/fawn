/* SPDX-License-Identifier: MIT
 * Portable host callback-lifetime regression test for pipeline_blob_publisher:
 * proves zero post-destroy store callbacks and zero handle leaks under both
 * (a) pre-enqueue destroy and (b) full-queue tracked inline fallback racing
 * with native_blob_publisher_finish(). No GPU or driver required. */
#include "internal.h"
#include "pipeline_blob_publisher.h"
#include "doe_vk_cache.h"
#include "../../backends/d3d12/include/doe_d3d12_cache.h"
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct lifetime_fixture {
    doe_mutex lock;
    doe_condition changed;
    uint64_t worker_gate_id;
    uint64_t inline_gate_id;
    bool worker_in_store;
    bool inline_in_store;
    bool release_worker;
    bool release_inline;
    bool finish_returned;
    bool second_destroy_returned;
    unsigned active_stores;
    unsigned completed_stores;
    unsigned post_finish_stores;
    unsigned post_second_destroy_stores;
    unsigned serializations;
    unsigned counted_ok;
    unsigned counted_fail;
    unsigned discards;
    uint64_t last_discarded;
    unsigned loads, late_loads; /* Late: running after a destruction returned. */
    bool hold_loads;
} lifetime_fixture;

static void check_ok(doe_host_result r)
{
    if (r.status != DOE_HOST_OK) abort();
}

void native_lock(native_device *device)
{
    check_ok(doe_mutex_lock(&device->mutex));
}

void native_unlock(native_device *device)
{
    check_ok(doe_mutex_unlock(&device->mutex));
}

static bool mock_serialize(lifetime_fixture *f, uint64_t deferred, uint8_t **out, size_t *out_size)
{
    assert(f && deferred && out && out_size);
    uint8_t *buf = malloc(16);
    assert(buf);
    memcpy(buf, &deferred, sizeof(deferred));
    memset(buf + 8, 0x5a, 8);
    check_ok(doe_mutex_lock(&f->lock));
    ++f->serializations;
    check_ok(doe_mutex_unlock(&f->lock));
    *out = buf;
    *out_size = 16;
    return true;
}

static void mock_discard(lifetime_fixture *f, uint64_t deferred)
{
    assert(f && deferred);
    check_ok(doe_mutex_lock(&f->lock));
    ++f->discards;
    f->last_discarded = deferred;
    check_ok(doe_condition_broadcast(&f->changed));
    check_ok(doe_mutex_unlock(&f->lock));
}

static void mock_counted(lifetime_fixture *f, bool ok)
{
    assert(f);
    check_ok(doe_mutex_lock(&f->lock));
    if (ok) ++f->counted_ok;
    else ++f->counted_fail;
    check_ok(doe_mutex_unlock(&f->lock));
}

doe_vk_status doe_vk_pipeline_blob_serialize(doe_vk_context *context, uint64_t deferred,
    uint8_t **out, size_t *out_size)
{
    return mock_serialize((lifetime_fixture *)context, deferred, out, out_size) ?
        DOE_VK_OK : DOE_VK_NATIVE_FAILURE;
}

void doe_vk_pipeline_blob_discard(doe_vk_context *context, uint64_t deferred)
{
    mock_discard((lifetime_fixture *)context, deferred);
}

void doe_vk_pipeline_blob_counted(doe_vk_context *context, bool serialized)
{
    mock_counted((lifetime_fixture *)context, serialized);
}

#if defined(_WIN32)
doe_dx_status doe_dx_pipeline_blob_serialize(doe_dx_context *context, uint64_t deferred,
    uint8_t **out, size_t *out_size)
{
    return mock_serialize((lifetime_fixture *)context, deferred, out, out_size) ?
        DOE_DX_OK : DOE_DX_NATIVE_FAILURE;
}

void doe_dx_pipeline_blob_discard(doe_dx_context *context, uint64_t deferred)
{
    mock_discard((lifetime_fixture *)context, deferred);
}

void doe_dx_pipeline_blob_counted(doe_dx_context *context, bool serialized)
{
    mock_counted((lifetime_fixture *)context, serialized);
}
#endif

static void mock_load(void *userdata, const void *key, size_t key_size,
    DoeNativePipelineBlobReceive receive, void *receiver)
{
    lifetime_fixture *f = userdata;
    assert(f && key && key_size == 32);
    check_ok(doe_mutex_lock(&f->lock));
    if (f->finish_returned || f->second_destroy_returned) ++f->late_loads;
    ++f->loads;
    check_ok(doe_condition_broadcast(&f->changed));
    while (f->hold_loads) check_ok(doe_condition_wait(&f->changed, &f->lock));
    if (f->finish_returned || f->second_destroy_returned) ++f->late_loads;
    check_ok(doe_mutex_unlock(&f->lock));
    receive(receiver, "value", 5);
}

static void mock_receive(void *receiver, const void *value, size_t size)
{
    assert(size == 5 && !memcmp(value, "value", 5));
    ++*(unsigned *)receiver;
}

static void mock_store(void *userdata, const void *key, size_t key_size,
    const void *value, size_t size)
{
    lifetime_fixture *f = userdata;
    assert(f && key && key_size == 32 && value && size == 16);
    uint64_t id = 0;
    memcpy(&id, value, sizeof(id));

    check_ok(doe_mutex_lock(&f->lock));
    if (f->finish_returned) ++f->post_finish_stores;
    if (f->second_destroy_returned) ++f->post_second_destroy_stores;
    ++f->active_stores;
    if (id == f->worker_gate_id) {
        f->worker_in_store = true;
        check_ok(doe_condition_broadcast(&f->changed));
        while (!f->release_worker) check_ok(doe_condition_wait(&f->changed, &f->lock));
    } else if (id == f->inline_gate_id) {
        f->inline_in_store = true;
        check_ok(doe_condition_broadcast(&f->changed));
        while (!f->release_inline) check_ok(doe_condition_wait(&f->changed, &f->lock));
    }
    if (f->finish_returned) ++f->post_finish_stores;
    if (f->second_destroy_returned) ++f->post_second_destroy_stores;
    --f->active_stores;
    ++f->completed_stores;
    check_ok(doe_condition_broadcast(&f->changed));
    check_ok(doe_mutex_unlock(&f->lock));
}

typedef struct submit_arg {
    native_device *device;
    uint64_t cache;
    uint8_t key[32];
} submit_arg;

static void inline_submit_thread(void *opaque)
{
    submit_arg *arg = opaque;
    native_blob_publisher_submit(arg->device, arg->cache, arg->key);
}

typedef struct finish_arg {
    native_device *device;
    lifetime_fixture *fixture;
} finish_arg;

static void destroy_finish_thread(void *opaque)
{
    finish_arg *arg = opaque;
    native_lock(arg->device);
    arg->device->destroyed = true;
    native_unlock(arg->device);
    native_blob_publisher_finish(arg->device);
    check_ok(doe_mutex_lock(&arg->fixture->lock));
    arg->fixture->finish_returned = true;
    check_ok(doe_condition_broadcast(&arg->fixture->changed));
    check_ok(doe_mutex_unlock(&arg->fixture->lock));
}

static void second_destroy_thread(void *opaque)
{
    finish_arg *arg = opaque;
    /* As lifecycle.c:wgpuDeviceDestroy does when another one began. */
    native_blob_publisher_finish(arg->device);
    check_ok(doe_mutex_lock(&arg->fixture->lock));
    arg->fixture->second_destroy_returned = true;
    check_ok(doe_condition_broadcast(&arg->fixture->changed));
    check_ok(doe_mutex_unlock(&arg->fixture->lock));
}

static void init_device(native_device *device, lifetime_fixture *fixture, WGPUBackendType kind)
{
    memset(device, 0, sizeof(*device));
    memset(fixture, 0, sizeof(*fixture));
    check_ok(doe_mutex_init(&device->mutex, false));
    check_ok(doe_mutex_init(&fixture->lock, false));
    check_ok(doe_condition_init(&fixture->changed));
    device->backend.kind = kind;
    if (kind == WGPUBackendType_Vulkan) device->backend.value.vulkan.context = (doe_vk_context *)fixture;
#if defined(_WIN32)
    else if (kind == WGPUBackendType_D3D12) device->backend.value.d3d12.context = (doe_dx_context *)fixture;
#endif
    device->pipeline_blobs = (DoeNativePipelineBlobStore){
        .userdata = fixture, .load = mock_load, .store = mock_store
    };
}

static void cleanup_device(native_device *device, lifetime_fixture *fixture)
{
    native_blob_publisher_destroy(device);
    check_ok(doe_condition_destroy(&fixture->changed));
    check_ok(doe_mutex_destroy(&fixture->lock));
    check_ok(doe_mutex_destroy(&device->mutex));
}

static void test_pre_enqueue_destroy(WGPUBackendType kind)
{
    native_device device;
    lifetime_fixture fixture;
    init_device(&device, &fixture, kind);
    uint8_t key[32] = {1};

    /* Destroyed before finish, before any submit: submit must discard, never store. */
    native_lock(&device);
    device.destroyed = true;
    native_unlock(&device);
    native_blob_publisher_submit(&device, 0x1001u, key);
    assert(fixture.completed_stores == 0 && fixture.serializations == 0);
    assert(fixture.discards == 1 && fixture.last_discarded == 0x1001u);

    /* After finish as well: idempotent finish + discard, never store. */
    native_blob_publisher_finish(&device);
    native_blob_publisher_submit(&device, 0x1002u, key);
    assert(fixture.completed_stores == 0 && fixture.serializations == 0);
    assert(fixture.discards == 2 && fixture.last_discarded == 0x1002u);

    cleanup_device(&device, &fixture);
}

static uint8_t *finished_value(uint64_t id)
{
    uint8_t *bytes = malloc(16);
    assert(bytes);
    memcpy(bytes, &id, sizeof(id));
    memset(bytes + 8, 0x5a, 8);
    return bytes;
}

/* Finished values follow the rules of deferred handles, but nothing serializes or counts them. */
static void test_finished_values(WGPUBackendType kind)
{
    native_device device;
    lifetime_fixture fixture;
    init_device(&device, &fixture, kind);
    fixture.worker_gate_id = 1u;
    uint8_t key[32] = {4};
    native_blob_publisher_submit_bytes(&device, finished_value(1u), 16, key);
    check_ok(doe_mutex_lock(&fixture.lock));
    while (!fixture.worker_in_store) check_ok(doe_condition_wait(&fixture.changed, &fixture.lock));
    check_ok(doe_mutex_unlock(&fixture.lock));
    for (uint64_t id = 2u; id <= NATIVE_BLOB_PUBLISHER_LIMIT + 1u; ++id) /* The last one runs here. */
        native_blob_publisher_submit_bytes(&device, finished_value(id), 16, key);
    check_ok(doe_mutex_lock(&fixture.lock));
    assert(fixture.completed_stores == 1u && fixture.active_stores == 1u);
    fixture.release_worker = true;
    check_ok(doe_condition_broadcast(&fixture.changed));
    check_ok(doe_mutex_unlock(&fixture.lock));
    native_blob_publisher_drain(&device);
    assert(fixture.completed_stores == NATIVE_BLOB_PUBLISHER_LIMIT + 1u);

    native_lock(&device);
    device.destroyed = true;
    native_unlock(&device);
    native_blob_publisher_submit_bytes(&device, finished_value(99u), 16, key);
    native_blob_publisher_finish(&device);
    native_blob_publisher_submit_bytes(&device, finished_value(100u), 16, key);
    assert(fixture.completed_stores == NATIVE_BLOB_PUBLISHER_LIMIT + 1u);
    assert(!fixture.serializations && !fixture.counted_ok && !fixture.counted_fail && !fixture.discards);
    cleanup_device(&device, &fixture);
}

static void test_full_queue_inline_and_finish(WGPUBackendType kind)
{
    native_device device;
    lifetime_fixture fixture;
    init_device(&device, &fixture, kind);
    const uint64_t inline_id = (uint64_t)NATIVE_BLOB_PUBLISHER_LIMIT + 1u;
    fixture.worker_gate_id = 1u;
    fixture.inline_gate_id = inline_id;

    uint8_t key[32] = {2};
    /* 1. Enqueue first job and wait until worker holds it inside mock_store. */
    native_blob_publisher_submit(&device, 1u, key);
    check_ok(doe_mutex_lock(&fixture.lock));
    while (!fixture.worker_in_store) check_ok(doe_condition_wait(&fixture.changed, &fixture.lock));
    check_ok(doe_mutex_unlock(&fixture.lock));

    /* 2. Fill queue up to NATIVE_BLOB_PUBLISHER_LIMIT outstanding jobs. */
    for (uint64_t id = 2u; id <= NATIVE_BLOB_PUBLISHER_LIMIT; ++id)
        native_blob_publisher_submit(&device, id, key);

    /* 3. Submit job (LIMIT + 1) on a thread: must take tracked inline fallback. */
    submit_arg sarg = {.device = &device, .cache = inline_id};
    memcpy(sarg.key, key, sizeof(key));
    doe_thread inline_thread;
    check_ok(doe_thread_create(&inline_thread, inline_submit_thread, &sarg));
    check_ok(doe_mutex_lock(&fixture.lock));
    while (!fixture.inline_in_store) check_ok(doe_condition_wait(&fixture.changed, &fixture.lock));
    check_ok(doe_mutex_unlock(&fixture.lock));

    /* 4. Start destroy + finish concurrently while worker AND inline stores are active. */
    finish_arg farg = {.device = &device, .fixture = &fixture};
    doe_thread finish_thread;
    check_ok(doe_thread_create(&finish_thread, destroy_finish_thread, &farg));

    /* 5. Release worker so all 64 queued jobs finish and the worker thread exits/joins,
     *    while keeping the inline store blocked. finish() MUST still wait! */
    check_ok(doe_mutex_lock(&fixture.lock));
    fixture.release_worker = true;
    check_ok(doe_condition_broadcast(&fixture.changed));
    while (fixture.completed_stores < NATIVE_BLOB_PUBLISHER_LIMIT)
        check_ok(doe_condition_wait(&fixture.changed, &fixture.lock));
    (void)doe_condition_wait_for(&fixture.changed, &fixture.lock, UINT64_C(30000000));
    assert(!fixture.finish_returned);
    assert(fixture.active_stores == 1u);

    /* 6. Release the inline store; finish() may now return cleanly. */
    fixture.release_inline = true;
    check_ok(doe_condition_broadcast(&fixture.changed));
    check_ok(doe_mutex_unlock(&fixture.lock));

    check_ok(doe_thread_join(&inline_thread));
    check_ok(doe_thread_join(&finish_thread));

    assert(fixture.finish_returned);
    assert(fixture.post_finish_stores == 0u);
    assert(fixture.active_stores == 0u);
    assert(fixture.completed_stores == NATIVE_BLOB_PUBLISHER_LIMIT + 1u);
    assert(fixture.serializations == NATIVE_BLOB_PUBLISHER_LIMIT + 1u);
    assert(fixture.counted_ok == NATIVE_BLOB_PUBLISHER_LIMIT + 1u);
    assert(fixture.discards == 0u);

    /* 7. Any post-finish submit must discard cleanly without calling store. */
    native_blob_publisher_submit(&device, inline_id + 1u, key);
    assert(fixture.completed_stores == NATIVE_BLOB_PUBLISHER_LIMIT + 1u);
    assert(fixture.post_finish_stores == 0u);
    assert(fixture.discards == 1u && fixture.last_discarded == inline_id + 1u);

    cleanup_device(&device, &fixture);
}

static void test_concurrent_second_destroy(WGPUBackendType kind)
{
    native_device device;
    lifetime_fixture fixture;
    init_device(&device, &fixture, kind);
    fixture.worker_gate_id = 10u;

    uint8_t key[32] = {3};
    native_blob_publisher_submit(&device, 10u, key);
    check_ok(doe_mutex_lock(&fixture.lock));
    while (!fixture.worker_in_store) check_ok(doe_condition_wait(&fixture.changed, &fixture.lock));
    check_ok(doe_mutex_unlock(&fixture.lock));
    native_blob_publisher_submit(&device, 11u, key);

    /* First wgpuDeviceDestroy marks destroyed=true and calls finish(); a second
     * concurrent wgpuDeviceDestroy waits for the same work. */
    native_lock(&device);
    device.destroyed = true;
    native_unlock(&device);

    finish_arg farg = {.device = &device, .fixture = &fixture};
    doe_thread first_destroy, second_destroy;
    check_ok(doe_thread_create(&first_destroy, destroy_finish_thread, &farg));
    check_ok(doe_thread_create(&second_destroy, second_destroy_thread, &farg));

    /* Neither destroy may return while job 10 is active or job 11 is queued. */
    check_ok(doe_mutex_lock(&fixture.lock));
    (void)doe_condition_wait_for(&fixture.changed, &fixture.lock, UINT64_C(30000000));
    assert(!fixture.finish_returned && !fixture.second_destroy_returned);
    assert(fixture.active_stores == 1u);

    fixture.release_worker = true;
    check_ok(doe_condition_broadcast(&fixture.changed));
    check_ok(doe_mutex_unlock(&fixture.lock));

    check_ok(doe_thread_join(&second_destroy));
    check_ok(doe_thread_join(&first_destroy));

    assert(fixture.finish_returned && fixture.second_destroy_returned);
    assert(fixture.post_finish_stores == 0u && fixture.post_second_destroy_stores == 0u);
    assert(fixture.active_stores == 0u && fixture.completed_stores == 2u && fixture.discards == 0u);

    native_blob_publisher_submit(&device, 12u, key);
    assert(fixture.completed_stores == 2u && fixture.post_second_destroy_stores == 0u);
    assert(fixture.discards == 1u && fixture.last_discarded == 12u);

    cleanup_device(&device, &fixture);
}

static void load_thread(void *opaque)
{
    static const uint8_t key[32] = {5};
    unsigned received = 0;
    native_blob_load(opaque, key, sizeof(key), mock_receive, &received);
    assert(received == 1);
}

/* Both destructions wait for two running loads, and no load starts after them. */
static void test_loads(WGPUBackendType kind)
{
    native_device device;
    lifetime_fixture fixture;
    init_device(&device, &fixture, kind);
    fixture.hold_loads = true;
    doe_thread loads[2], first_destroy, second_destroy;
    for (size_t i = 0; i < 2; ++i) check_ok(doe_thread_create(&loads[i], load_thread, &device));
    check_ok(doe_mutex_lock(&fixture.lock));
    while (fixture.loads < 2) check_ok(doe_condition_wait(&fixture.changed, &fixture.lock));
    check_ok(doe_mutex_unlock(&fixture.lock));
    native_blob_publisher_drain(&device); /* A flush is about stores alone. */

    finish_arg farg = {.device = &device, .fixture = &fixture};
    check_ok(doe_thread_create(&first_destroy, destroy_finish_thread, &farg));
    check_ok(doe_thread_create(&second_destroy, second_destroy_thread, &farg));
    check_ok(doe_mutex_lock(&fixture.lock));
    (void)doe_condition_wait_for(&fixture.changed, &fixture.lock, UINT64_C(30000000));
    assert(!fixture.finish_returned && !fixture.second_destroy_returned);
    fixture.hold_loads = false;
    check_ok(doe_condition_broadcast(&fixture.changed));
    check_ok(doe_mutex_unlock(&fixture.lock));
    for (size_t i = 0; i < 2; ++i) check_ok(doe_thread_join(&loads[i]));
    check_ok(doe_thread_join(&first_destroy));
    check_ok(doe_thread_join(&second_destroy));

    static const uint8_t key[32] = {6};
    unsigned received = 0;
    native_blob_load(&device, key, sizeof(key), mock_receive, &received);
    assert(!received && fixture.loads == 2 && !fixture.late_loads);
    cleanup_device(&device, &fixture);
}

int main(void)
{
    test_pre_enqueue_destroy(WGPUBackendType_Vulkan);
    test_finished_values(WGPUBackendType_Vulkan);
    test_loads(WGPUBackendType_Vulkan);
    test_full_queue_inline_and_finish(WGPUBackendType_Vulkan);
    test_concurrent_second_destroy(WGPUBackendType_Vulkan);
#if defined(_WIN32)
    test_pre_enqueue_destroy(WGPUBackendType_D3D12);
    test_finished_values(WGPUBackendType_D3D12);
    test_loads(WGPUBackendType_D3D12);
    test_full_queue_inline_and_finish(WGPUBackendType_D3D12);
    test_concurrent_second_destroy(WGPUBackendType_D3D12);
#endif
    puts("PASS pipeline blob publisher lifetime: pre-enqueue destroy discard, tracked full-queue inline finish, loads that destruction waits for and concurrent second destroy");
    return 0;
}
