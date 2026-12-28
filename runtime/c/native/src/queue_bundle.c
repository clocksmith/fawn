/* SPDX-License-Identifier: MIT
 * Small submissions cost the driver and the GPU much more one by one than in one
 * recording. For a queue that asks for it (doeNativeQueueBundle), the
 * recording of a submission stays open and the next submissions continue it, as
 * if the program had passed all their command buffers to one wgpuQueueSubmit.
 * Validation, errors, single use, resource states and the order on the queue are
 * those of the calls; only the driver's submit waits. The open recording is not on the
 * pending list: everything that settles, waits or makes a recording of its own
 * hands it over first (native_hand_over).
 * Work items are dispatches and draws. The limits count them, not submissions,
 * because one submission may hold any number of them. An unproven item counts as
 * several (its weight): nobody knows yet how long it takes.
 * Vulkan, Direct3D 12 and Metal do this. */
#include "pending.h"
#include "queue_bundle.h"
#include "vulkan_writes.h"
#include "d3d12_frontend.h"
#include "program_journal.h"
#include "doe_native_queue.h"
#include "../../backends/metal/src/progress.h"
#include <stdlib.h>

/* The times and counts below are chosen, and no comparison with other values is
 * recorded, except where a comment names one. */
/* Once the queue has nothing else to do, no work waits longer than this for
 * company, whatever the program does. */
#define BUNDLE_WAIT_NS UINT64_C(4000000)
/* A driver ends a recording that runs for too long (amdgpu: 2 s with current
 * kernels), and a program may have split its work for that reason. So a
 * recording takes only as many items as should finish in this time, going by
 * those that finished before. It also is how long other programs may wait. */
#define BUNDLE_BUDGET_NS UINT64_C(50000000)
/* A submission that keeps the GPU busy for this long has nothing to gain from
 * company, and the GPU may run dry while it waits. */
#define BUNDLE_ENOUGH_NS UINT64_C(2000000)
/* A full recording holds this many unproven items: any item as long as nothing
 * has finished, and later a dispatch with more than BUNDLE_GROWTH times the
 * workgroups that its pipeline has finished in one. Warming up with small work
 * says nothing about the first real pass. */
#define BUNDLE_UNPROVEN 8u
#define BUNDLE_GROWTH 4u
/* Five applications on one integrated Radeon 8060S (RADV, Mesa 26.0.3).
 * Across four MiniLM rounds the mean fell from 12.945 ms at 128 to 10.089 ms
 * at 16. Discrete AMD GPUs and other AMD drivers were not measured.
 * Intel Vulkan fluid ran faster at 128. */
#define BUNDLE_VULKAN_ITEMS 16u
/* Commit b7e1a3d602 says that more than this made applications slower on AMD's
 * Direct3D driver, because the GPU ran dry; it has the times with this value only. */
#define BUNDLE_D3D12_ITEMS 16u
/* Commit bb72e97199 has the times with this value on an Apple M3, against no
 * sharing; no comparison with a larger value is recorded. */
#define BUNDLE_METAL_ITEMS 4u
/* Staging memory that one recording may keep, as for writes that wait. */
#define BUNDLE_WRITE_BYTES (UINT64_C(16) << 20)

native_pending *native_bundle_open(native_device *device) { return device->bundle.open; }

/* The size of an indirect dispatch is not known here. */
static uint64_t workgroups(const doe_resource_command *record)
{
    return record->kind == DOE_COMMAND_DISPATCH_INDIRECT ? 1 :
        (uint64_t)record->value.dispatch.x * record->value.dispatch.y * record->value.dispatch.z;
}

static bool dispatches(const doe_resource_command *record)
{
    return record->kind == DOE_COMMAND_DISPATCH || record->kind == DOE_COMMAND_DISPATCH_INDIRECT;
}

void native_bundle_weigh(const native_device *device, native_pending *pending)
{
    uint64_t work = 0, unproven = 0;
    for (size_t i = 0; i < pending->count; ++i) {
        size_t records = 0;
        const doe_resource_command *record = doe_resource_commands_borrow(pending->resources[i], &records);
        for (; records; --records, ++record) {
            if (record->kind == DOE_COMMAND_RENDER) work += doe_resource_render_record_draw_count(record->value.render);
            if (!dispatches(record)) continue;
            const native_pipeline *pipeline = doe_resource_pipeline_native(record->value.dispatch.pipeline);
            ++work;
            unproven += workgroups(record) > BUNDLE_GROWTH * pipeline->proven_groups;
        }
    }
    if (!work) work = 1;
    if (!device->bundle.item_ns) unproven = work;
    const uint32_t weight = device->bundle.limit > BUNDLE_UNPROVEN ? device->bundle.limit / BUNDLE_UNPROVEN : 1;
    pending->work = work;
    pending->weight = work + unproven * (weight - 1);
}

void native_bundle_proven(const native_pending *pending)
{
    if (pending->weight == pending->work) return;
    for (size_t i = 0; i < pending->count; ++i) {
        size_t records = 0;
        const doe_resource_command *record = doe_resource_commands_borrow(pending->resources[i], &records);
        for (; records; --records, ++record) {
            if (!dispatches(record)) continue;
            native_pipeline *pipeline = doe_resource_pipeline_native(record->value.dispatch.pipeline);
            if (workgroups(record) > pipeline->proven_groups) pipeline->proven_groups = workgroups(record);
        }
    }
}

static bool fits(const native_device *device, uint64_t work, uint64_t weight)
{
    return weight <= device->bundle.limit && (!device->bundle.item_ns || work <= BUNDLE_BUDGET_NS / device->bundle.item_ns);
}

static bool full(const native_device *device, uint64_t work, uint64_t weight)
{
    return !fits(device, work + 1, weight + 1);
}

static bool enough(const native_device *device, uint64_t work)
{
    return device->bundle.item_ns && work > BUNDLE_ENOUGH_NS / device->bundle.item_ns;
}

static uint32_t item_limit(const native_device *device)
{
    if (device->backend.kind == WGPUBackendType_Vulkan)
        return (device->backend.value.vulkan.caps.resource_profile & DOE_VK_RESOURCE_SHORT_BUNDLES) ?
            BUNDLE_VULKAN_ITEMS : UINT32_MAX;
    if (device->backend.kind == WGPUBackendType_D3D12) return BUNDLE_D3D12_ITEMS;
    if (device->backend.kind == WGPUBackendType_Metal) return BUNDLE_METAL_ITEMS;
    return 0;
}

static bool shares(const native_device *device)
{
    if (device->backend.kind == WGPUBackendType_Metal &&
        !doe_mtl_context_orders_textures(device->backend.value.metal.context)) return false;
    return item_limit(device) && device->bundle.limit > 1 && !device->bundle.forbidden &&
        !device->snapshot && !device->access_batch.kind && !native_journal_enabled();
}

/* A Metal recording writes each timestamp once, and its timestamps belong to it
 * until it has finished. */
static bool timed(const native_pending *pending)
{
    for (size_t i = 0; i < pending->count; ++i) {
        if (doe_resource_commands_have_pass_timestamps(pending->resources[i])) return true;
        size_t records = 0;
        const doe_resource_command *record = doe_resource_commands_borrow(pending->resources[i], &records);
        for (; records; --records, ++record)
            if (record->kind == DOE_COMMAND_WRITE_TIMESTAMP || (record->kind == DOE_COMMAND_RESOLVE_QUERY &&
                    doe_resource_query_set_type(record->value.resolve.set) == WGPUQueryType_Timestamp)) return true;
    }
    return false;
}

bool native_bundle_admits(native_device *device, const native_pending *pending)
{
    const native_pending *open = device->bundle.open;
    if (!shares(device)) return false;
    if (!open) return true;
    if (!fits(device, open->work + pending->work, open->weight + pending->weight)) return false;
    if (device->backend.kind == WGPUBackendType_D3D12) return native_d3d12_continues(open, pending);
    return device->backend.kind != WGPUBackendType_Metal || (!timed(pending) && native_metal_order_known(device));
}

bool native_bundle_reserve(native_pending *open, size_t count)
{
    if (count > SIZE_MAX / sizeof(*open->resources) - open->count) return false;
    doe_resource_commands **grown = realloc(open->resources, (open->count + count) * sizeof(*grown));
    if (grown) open->resources = grown;
    return grown != NULL;
}

bool native_bundle_waits(const native_device *device, const native_pending *pending)
{
    if (!shares(device) || full(device, pending->work, pending->weight) || enough(device, pending->work)) return false;
    for (const native_pending *running = device->pending; running; running = running->next)
        if (running->kind == NATIVE_PENDING_COMMANDS && native_command_in_flight(&running->native)) return true;
    return false;
}

void native_bundle_begin(native_device *device, native_pending *pending)
{
    struct timespec now;
    device->bundle.open = pending;
    device->bundle.write_bytes = doe_vk_writes_bytes(device->vulkan_writes);
    if (pending->open_writes == NATIVE_OPEN_WRITES_ADOPTED) doe_vk_writes_clear(device->vulkan_writes);
    /* Without a clock it is due at once. */
    device->bundle.due = (struct timespec){0};
    if (doe_monotonic_now(&now).status == DOE_HOST_OK)
        (void)doe_time_add(&now, BUNDLE_WAIT_NS, &device->bundle.due);
    native_pending_progress_wake(device);
}

native_failure native_bundle_join(native_device *device, native_pending *pending)
{
    native_pending *open = device->bundle.open;
    for (size_t i = 0; i < pending->count; ++i) open->resources[open->count++] = pending->resources[i];
    if (pending->open_writes == NATIVE_OPEN_WRITES_ADOPTED) {
        device->bundle.write_bytes += doe_vk_writes_bytes(device->vulkan_writes);
        doe_vk_writes_clear(device->vulkan_writes);
    }
    open->work += pending->work;
    open->weight += pending->weight;
    const bool ends = full(device, open->work, open->weight) || enough(device, pending->work) ||
        device->bundle.write_bytes >= BUNDLE_WRITE_BYTES;
    free(pending->resources);
    free(pending);
    native_device_release(device); /* The open record and this call have leases of their own. */
    return ends ? native_hand_over(device) : native_failure_status(NATIVE_OK);
}

native_failure native_bundle_wrote(native_device *device, uint64_t bytes)
{
    device->bundle.write_bytes += bytes;
    return device->bundle.write_bytes >= BUNDLE_WRITE_BYTES ? native_hand_over(device) : native_failure_status(NATIVE_OK);
}

/* The refused submission is partly in the recording, and nothing can take that
 * out again. So a refusal that alone would be an error ends the others' work,
 * and thereby the device. The resource owner has admitted the commands before:
 * nothing it admits may be refused for its arguments while it is recorded. */
void native_bundle_abandon(native_device *device, native_failure failure)
{
    native_pending *open = device->bundle.open;
    device->bundle.open = NULL;
    if (open->native.kind == WGPUBackendType_Vulkan)
        doe_vk_commands_abandon(open->native.value.vulkan, native_to_vulkan(failure.status));
    else if (open->native.kind == WGPUBackendType_Metal) device->metal_write_count = 0; /* The recording held their buffers. */
    if (native_command_release(&open->native) != NATIVE_OK) abort();
    native_settle_resources(open, false);
    device->queue_failed = true;
    native_device_refused(device, failure);
}

native_failure native_hand_over(native_device *device)
{
    native_pending *open = device->bundle.open;
    if (!open) return native_failure_status(NATIVE_OK);
    device->bundle.open = NULL;
    open->open_writes = NATIVE_OPEN_WRITES_INDEPENDENT; /* Those that wait now came later. */
    /* A recording that refuses its writes refuses to be submitted too, with the same failure. */
    if (open->native.kind == WGPUBackendType_Metal) (void)native_metal_encode_writes(device, &open->native);
    return native_submit_pending_async(device, open);
}

void native_hand_over_quietly(native_device *device)
{
    native_failure failure = native_hand_over(device);
    if (failure.status == NATIVE_OK || device->retired_failure.status != NATIVE_OK) return;
    device->retired_failure = failure;
    device->retired_failure_serial = device->submitted_serial;
}

void native_bundle_started(native_device *device, native_pending *pending)
{
    if (device->bundle.limit < 2) return;
    if (!pending->work) native_bundle_weigh(device, pending);
    if (doe_monotonic_now(&pending->started).status != DOE_HOST_OK) pending->started = (struct timespec){0};
}

void native_bundle_finished(native_device *device, const struct timespec *started, uint64_t work)
{
    struct timespec now;
    if ((!started->tv_sec && !started->tv_nsec) || doe_monotonic_now(&now).status != DOE_HOST_OK) return;
    /* The first began when the queue got it or when the work before it ended. */
    const struct timespec *begin = doe_time_reached(started, &device->bundle.finished) ? started : &device->bundle.finished;
    const int64_t elapsed = (int64_t)(now.tv_sec - begin->tv_sec) * 1000000000 + (now.tv_nsec - begin->tv_nsec);
    device->bundle.finished = now;
    native_bundle_took(device, elapsed > 0 ? (uint64_t)elapsed : 0, work);
}

void native_bundle_took(native_device *device, uint64_t taken_ns, uint64_t work)
{
    /* Long work counts at once. One short piece does not prove that the rest is short. */
    const uint64_t item = taken_ns / work + 1, half = device->bundle.item_ns / 2;
    device->bundle.item_ns = item > half ? item : half;
}

bool native_bundle_due(const native_device *device, struct timespec *due)
{
    if (!device->bundle.open) return false;
    *due = device->bundle.due;
    return true;
}

void native_bundle_forbid(native_device *device)
{
    native_hand_over_quietly(device);
    device->bundle.forbidden = true;
}

bool doeNativeQueueBundle(WGPUQueue handle, uint32_t limit)
{
    native_device *device = (native_device *)handle;
    const uint32_t most = device ? item_limit(device) : 0;
    if (!most) return false;
    native_lock(device);
    native_hand_over_quietly(device);
    device->bundle.limit = limit < most ? limit : most;
    native_unlock(device);
    return true;
}

void doeNativeQueueHandOver(WGPUQueue handle)
{
    native_device *device = (native_device *)handle;
    if (!device) return;
    native_device_retain(device);
    native_lock(device);
    native_failure failure = native_hand_over(device);
    native_unlock(device);
    if (failure.status != NATIVE_OK) {
        char message[NATIVE_FAILURE_MESSAGE_CAPACITY];
        native_failure_format(&failure, "queue submission failed; unresolved work stays retained", message);
        native_error(device, native_result_error(failure.status), message);
    }
    native_device_release(device);
}
