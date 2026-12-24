/* SPDX-License-Identifier: MIT
 * What an application sees when a submission cannot run: its recording fails
 * or the queue refuses it. Both come from stand-ins for the shared recording
 * and submission boundaries, so no backend takes part in them:
 * - the submission reports its own error first, then the device is lost, once,
 *   with a message that gives the cause;
 * - maps and queue waits that were open end;
 * - later calls submit nothing, report nothing, and still return objects;
 * - destroy and release work, and destroy is not a second loss.
 * A submission that the application got wrong reports a validation error, and
 * the device goes on. */
#include "../src/internal.h"
#include "consumer.h"
#include <string.h>

static atomic_uint submissions;
static native_result refuse_with = NATIVE_OK, record_with = NATIVE_OK;
static native_failure stand_in(native_result status, WGPUBackendType backend, const char *operation)
{
    native_failure failure = native_failure_status(status);
    failure.backend = backend;
    failure.native_code = -77;
    (void)snprintf(failure.operation, sizeof(failure.operation), "%s", operation);
    return failure;
}
native_failure __real_native_command_create(const native_backend *, native_command_handle *);
native_failure __wrap_native_command_create(const native_backend *backend, native_command_handle *out)
{
    if (record_with == NATIVE_OK) return __real_native_command_create(backend, out);
    native_failure failure = stand_in(record_with, backend->kind, "stand-in recording");
    record_with = NATIVE_OK;
    return failure;
}
native_failure __real_native_command_submit(native_command_handle *);
native_failure __wrap_native_command_submit(native_command_handle *commands)
{
    atomic_fetch_add(&submissions, 1);
    if (refuse_with == NATIVE_OK) return __real_native_command_submit(commands);
    native_failure failure = stand_in(refuse_with, commands->kind, "stand-in queue");
    refuse_with = NATIVE_OK;
    return failure;
}

typedef struct events { char order[16]; char loss[512]; unsigned waits, maps; } events;
static void append(events *seen, char event)
{
    size_t length = strlen(seen->order);
    assert(length + 1 < sizeof(seen->order));
    seen->order[length] = event;
}
static void on_error(uint32_t type, WGPUStringView message, void *userdata, void *unused)
{
    (void)message; (void)unused;
    append(userdata, type == WGPUErrorType_OutOfMemory ? 'o' : type == WGPUErrorType_Internal ? 'i' :
        type == WGPUErrorType_Validation ? 'v' : '?');
}
static void on_lost(WGPUDevice const *device, WGPUDeviceLostReason reason, WGPUStringView message, void *userdata, void *unused)
{
    (void)unused;
    events *seen = userdata;
    assert(device && *device && reason == WGPUDeviceLostReason_Unknown && message.length < sizeof(seen->loss));
    memcpy(seen->loss, message.data, message.length);
    append(seen, 'L');
}
static void on_wait(WGPUQueueWorkDoneStatus status, WGPUStringView message, void *userdata, void *unused)
{
    (void)status; (void)message; (void)unused;
    ++((events *)userdata)->waits;
}
static void on_map(WGPUMapAsyncStatus status, WGPUStringView message, void *userdata, void *unused)
{
    (void)message; (void)unused;
    assert(status == WGPUMapAsyncStatus_Aborted);
    ++((events *)userdata)->maps;
}
static WGPUFuture request_wait(state *s, events *seen)
{
    return wgpuQueueOnSubmittedWorkDone(s->queue, (WGPUQueueWorkDoneCallbackInfo){
        .mode = WGPUCallbackMode_WaitAnyOnly, .callback = on_wait, .userdata1 = seen});
}
static WGPUFuture request_map(WGPUBuffer target, events *seen)
{
    return wgpuBufferMapAsync(target, WGPUMapMode_Read, 0, 16, (WGPUBufferMapCallbackInfo){
        .mode = WGPUCallbackMode_WaitAnyOnly, .callback = on_map, .userdata1 = seen});
}
static WGPUCommandBuffer copy(state *s, WGPUBuffer source, WGPUBuffer destination)
{
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, source, 0, destination, 0, 16);
    WGPUCommandBuffer commands = wgpuCommandEncoderFinish(encoder, NULL);
    wgpuCommandEncoderRelease(encoder);
    assert(commands);
    return commands;
}

static void cannot_run(native_result recording, native_result queue, const char *order, const char *cause)
{
    events seen = {0};
    state s = {0};
    consumer_init(&s);
    wgpuDeviceSetUncapturedErrorCallback(s.device, on_error, &seen, NULL);
    wgpuDeviceSetDeviceLostCallback(s.device, on_lost, &seen, NULL);
    WGPUBuffer source = buffer(&s, 16, WGPUBufferUsage_CopySrc | WGPUBufferUsage_CopyDst);
    WGPUBuffer target = buffer(&s, 16, WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead);
    WGPUBuffer unused = buffer(&s, 16, WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead);
    WGPUCommandBuffer commands[2] = {copy(&s, source, target), copy(&s, source, target)};
    native_device *device = (native_device *)s.device;
    native_lock(device); /* The worker ends nothing before all of it was asked for. */
    record_with = recording;
    refuse_with = queue;
    wgpuQueueSubmit(s.queue, 1, &commands[0]);
    assert(!strcmp(seen.order, order));
    assert(strstr(seen.loss, "a submission could not run") && strstr(seen.loss, cause));
    WGPUFuture ends[3] = {request_wait(&s, &seen), request_map(target, &seen), request_map(unused, &seen)};
    native_unlock(device);
    for (unsigned i = 0; i < 3; ++i) wait_future(&s, ends[i]);
    assert(seen.waits == 1 && seen.maps == 2);

    const unsigned before = atomic_load(&submissions);
    const uint32_t words[4] = {1, 2, 3, 4};
    wgpuQueueWriteBuffer(s.queue, source, 0, words, sizeof(words));
    wgpuQueueSubmit(s.queue, 1, &commands[1]);
    WGPUBuffer late = buffer(&s, 16, WGPUBufferUsage_CopySrc | WGPUBufferUsage_CopyDst);
    assert(late);
    WGPUCommandBuffer last = copy(&s, late, target);
    wgpuQueueSubmit(s.queue, 1, &last);
    wait_future(&s, request_wait(&s, &seen));
    assert(seen.waits == 2 && atomic_load(&submissions) == before && !strcmp(seen.order, order));

    wgpuDeviceDestroy(s.device);
    assert(!strcmp(seen.order, order));
    wgpuCommandBufferRelease(last);
    for (unsigned i = 0; i < 2; ++i) wgpuCommandBufferRelease(commands[i]);
    wgpuBufferRelease(late);
    wgpuBufferRelease(source);
    wgpuBufferRelease(target);
    wgpuBufferRelease(unused);
    consumer_finish(&s);
}

static void application_mistake(void)
{
    events seen = {0};
    state s = {0};
    consumer_init(&s);
    wgpuDeviceSetUncapturedErrorCallback(s.device, on_error, &seen, NULL);
    wgpuDeviceSetDeviceLostCallback(s.device, on_lost, &seen, NULL);
    WGPUBuffer source = buffer(&s, 16, WGPUBufferUsage_CopySrc | WGPUBufferUsage_CopyDst);
    WGPUBuffer destroyed = buffer(&s, 16, WGPUBufferUsage_CopySrc | WGPUBufferUsage_CopyDst);
    WGPUBuffer target = buffer(&s, 16, WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead);
    WGPUCommandBuffer wrong = copy(&s, destroyed, target), right = copy(&s, source, target);
    const uint32_t words[4] = {1, 2, 3, 4};
    wgpuQueueWriteBuffer(s.queue, source, 0, words, sizeof(words));
    wgpuBufferDestroy(destroyed);
    wgpuQueueSubmit(s.queue, 1, &wrong);
    assert(!strcmp(seen.order, "v"));
    wgpuQueueSubmit(s.queue, 1, &right);
    assert(!memcmp(map(&s, target, sizeof(words)), words, sizeof(words)));
    wgpuBufferUnmap(target);
    assert(!strcmp(seen.order, "v"));
    wgpuDeviceSetDeviceLostCallback(s.device, NULL, NULL, NULL); /* The release below ends it as destroyed. */
    wgpuCommandBufferRelease(wrong);
    wgpuCommandBufferRelease(right);
    wgpuBufferRelease(source);
    wgpuBufferRelease(destroyed);
    wgpuBufferRelease(target);
    consumer_finish(&s);
}

int main(void)
{
    cannot_run(NATIVE_OK, NATIVE_OUT_OF_MEMORY, "oL", "stand-in queue (native=-77)");
    cannot_run(NATIVE_OK, NATIVE_FAILURE, "iL", "stand-in queue (native=-77)");
    cannot_run(NATIVE_OUT_OF_MEMORY, NATIVE_OK, "oL", "stand-in recording (native=-77)");
    cannot_run(NATIVE_FAILURE, NATIVE_OK, "iL", "stand-in recording (native=-77)");
    application_mistake();
    printf("PASS device refusal: a submission that cannot be recorded or that the queue refuses reports its error, then loses the device once and gives the cause; open maps and waits end, later calls submit and report nothing, destroy and release work; a validation error loses nothing %s\n",
        adapter_class_scope());
}
