/* SPDX-License-Identifier: MIT */
/* Handles, adapters, the device, worker pool, and completion. */
#include "d3d12-internal-abi.h"
#include <process.h>

enum {
    DOE_WARP_PREFERENCE = 3u,
    DOE_JOB_WAITING = 0,
    DOE_JOB_RUNNING = 1,
    DOE_JOB_ENDED = 2
};

static void doe_workers_unlink_wait(DoeWorkerPool *pool, DoeWorkerEntry *entry)
{
    if (entry->wait_prev) entry->wait_prev->wait_next = entry->wait_next;
    else pool->wait_head = entry->wait_next;
    if (entry->wait_next) entry->wait_next->wait_prev = entry->wait_prev;
    else pool->wait_tail = entry->wait_prev;
    entry->wait_prev = NULL;
    entry->wait_next = NULL;
    pool->waiting_count--;
}

static unsigned __stdcall doe_workers_thread(void *arg)
{
    DoeWorkerPool *pool = (DoeWorkerPool *)arg;
    AcquireSRWLockExclusive(&pool->lock);
    for (;;) {
        while (!pool->is_stopping && !pool->wait_head) {
            SleepConditionVariableSRW(&pool->added, &pool->lock, INFINITE, 0);
        }
        if (pool->is_stopping) {
            ReleaseSRWLockExclusive(&pool->lock);
            return 0;
        }
        DoeWorkerEntry *entry = pool->wait_head;
        doe_workers_unlink_wait(pool, entry);
        entry->state = DOE_JOB_RUNNING;
        pool->idle--;
        ReleaseSRWLockExclusive(&pool->lock);

        entry->run(entry->job);

        AcquireSRWLockExclusive(&pool->lock);
        entry->state = DOE_JOB_ENDED;
        pool->idle++;
        WakeAllConditionVariable(&pool->ended);
        pool->wake(pool->wake_data);
    }
}

void doe_workers_init(DoeWorkerPool *pool)
{
    InitializeSRWLock(&pool->lock);
    InitializeConditionVariable(&pool->added);
    InitializeConditionVariable(&pool->ended);
}

void doe_workers_start(DoeWorkerPool *pool, void (*wake)(void *), void *data)
{
    pool->wake = wake;
    pool->wake_data = data;
    pool->is_open = wake != NULL;
}

static size_t doe_workers_find_index(const DoeWorkerPool *pool, uint32_t id)
{
    for (size_t i = 0; i < pool->job_count; i++) {
        if (pool->jobs[i]->id == id) return i;
    }
    return (size_t)-1;
}

uint32_t doe_workers_add(DoeWorkerPool *pool, void *job, DoeWorkerRun run, DoeWorkerFree destroy)
{
    if (!pool->is_open || !job || !run) {
        if (job && destroy) destroy(job);
        return 0;
    }
    DWORD cores = GetActiveProcessorCount(ALL_PROCESSOR_GROUPS);
    if (cores < 2) cores = 2;
    if (cores > DOE_WORKER_MAX_THREADS + 1u) cores = DOE_WORKER_MAX_THREADS + 1u;
    const size_t limit = (size_t)(cores - 1u);

    DoeWorkerEntry *entry = (DoeWorkerEntry *)calloc(1, sizeof(*entry));
    if (!entry) {
        if (destroy) destroy(job);
        return 0;
    }
    entry->state = DOE_JOB_WAITING;
    entry->job = job;
    entry->run = run;
    entry->destroy = destroy;

    AcquireSRWLockExclusive(&pool->lock);
    if (pool->job_count == pool->job_cap) {
        const size_t next_cap = pool->job_cap ? pool->job_cap * 2u : 16u;
        DoeWorkerEntry **grown = (DoeWorkerEntry **)realloc(pool->jobs, next_cap * sizeof(*grown));
        if (!grown) {
            ReleaseSRWLockExclusive(&pool->lock);
            free(entry);
            if (destroy) destroy(job);
            return 0;
        }
        pool->jobs = grown;
        pool->job_cap = next_cap;
    }
    if (pool->idle <= pool->waiting_count && pool->thread_count < limit) {
        uintptr_t handle = _beginthreadex(NULL, 0, doe_workers_thread, pool, 0, NULL);
        if (handle) {
            pool->threads[pool->thread_count++] = (HANDLE)handle;
            pool->idle++;
        } else if (pool->thread_count == 0) {
            ReleaseSRWLockExclusive(&pool->lock);
            free(entry);
            if (destroy) destroy(job);
            return 0;
        }
    }
    do {
        pool->next_id++;
    } while (!pool->next_id || doe_workers_find_index(pool, pool->next_id) != (size_t)-1);
    entry->id = pool->next_id;
    pool->jobs[pool->job_count++] = entry;
    entry->wait_prev = pool->wait_tail;
    if (pool->wait_tail) pool->wait_tail->wait_next = entry;
    else pool->wait_head = entry;
    pool->wait_tail = entry;
    pool->waiting_count++;
    WakeConditionVariable(&pool->added);
    ReleaseSRWLockExclusive(&pool->lock);
    return entry->id;
}

int doe_workers_has_ended(DoeWorkerPool *pool, uint32_t id)
{
    AcquireSRWLockExclusive(&pool->lock);
    const size_t idx = doe_workers_find_index(pool, id);
    const int ended = (idx == (size_t)-1) || (pool->jobs[idx]->state == DOE_JOB_ENDED);
    ReleaseSRWLockExclusive(&pool->lock);
    return ended;
}

void *doe_workers_take(DoeWorkerPool *pool, uint32_t id)
{
    AcquireSRWLockExclusive(&pool->lock);
    const size_t idx = doe_workers_find_index(pool, id);
    if (idx == (size_t)-1) {
        ReleaseSRWLockExclusive(&pool->lock);
        return NULL;
    }
    DoeWorkerEntry *entry = pool->jobs[idx];
    pool->jobs[idx] = pool->jobs[--pool->job_count];
    if (entry->state == DOE_JOB_WAITING) {
        doe_workers_unlink_wait(pool, entry);
        ReleaseSRWLockExclusive(&pool->lock);
        entry->run(entry->job);
        void *job = entry->job;
        free(entry);
        return job;
    }
    while (entry->state != DOE_JOB_ENDED) {
        SleepConditionVariableSRW(&pool->ended, &pool->lock, INFINITE, 0);
    }
    ReleaseSRWLockExclusive(&pool->lock);
    void *job = entry->job;
    free(entry);
    return job;
}

void doe_workers_stop(DoeWorkerPool *pool)
{
    pool->is_open = 0;
    AcquireSRWLockExclusive(&pool->lock);
    while (pool->wait_head) doe_workers_unlink_wait(pool, pool->wait_head);
    pool->is_stopping = 1;
    ReleaseSRWLockExclusive(&pool->lock);

    WakeAllConditionVariable(&pool->added);
    for (size_t i = 0; i < pool->thread_count; i++) {
        WaitForSingleObject(pool->threads[i], INFINITE);
        CloseHandle(pool->threads[i]);
        pool->threads[i] = NULL;
    }
    pool->thread_count = 0;
    for (size_t i = 0; i < pool->job_count; i++) {
        DoeWorkerEntry *entry = pool->jobs[i];
        if (entry->job && entry->destroy) entry->destroy(entry->job);
        free(entry);
    }
    free(pool->jobs);
    pool->jobs = NULL;
    pool->job_count = 0;
    pool->job_cap = 0;
    pool->idle = 0;
    pool->is_stopping = 0;
}

static void CALLBACK doe_completed_cb(void *data, BOOLEAN timed_out)
{
    const DoeD3D12 *dx = (const DoeD3D12 *)data;
    (void)timed_out;
    dx->wake(dx->wake_data);
}

static void doe_free_slot(DoeD3D12 *dx, DoeD3D12Slot *slot)
{
    if (slot->kind == DOE_KIND_SHADER) {
        free(slot->shader_bytes);
        return;
    }
    if (slot->mapped) {
        ID3D12Resource_Unmap((ID3D12Resource *)slot->object, 0, NULL);
    }
    if (slot->object) IUnknown_Release(slot->object);
    if (slot->second) IUnknown_Release(slot->second);
    if (slot->block) doe_d3d12_give_back(dx, slot->block, slot->pages);
}

static DoeD3D12Slot *doe_alloc_slot(DoeD3D12 *dx, DoeD3D12Kind kind)
{
    uint32_t index = dx->free_index;
    if (index) {
        dx->free_index = dx->slots[index].next;
    } else {
        if (dx->slot_count > DOE_INDEX_MASK) {
            doe_d3d12_fail(dx, "object table", E_OUTOFMEMORY);
            return NULL;
        }
        if (dx->slot_count == dx->slot_cap) {
            const size_t next_cap = dx->slot_cap ? dx->slot_cap * 2u : 16u;
            DoeD3D12Slot *grown = (DoeD3D12Slot *)realloc(dx->slots, next_cap * sizeof(*grown));
            if (!grown) {
                doe_d3d12_fail(dx, "object table", E_OUTOFMEMORY);
                return NULL;
            }
            dx->slots = grown;
            dx->slot_cap = next_cap;
        }
        index = (uint32_t)dx->slot_count++;
        memset(&dx->slots[index], 0, sizeof(dx->slots[index]));
    }
    DoeD3D12Slot *slot = &dx->slots[index];
    const uint32_t generation = slot->handle >> DOE_INDEX_BITS;
    memset(slot, 0, sizeof(*slot));
    slot->kind = kind;
    slot->handle = ((generation + 1u) << DOE_INDEX_BITS) | index;
    return slot;
}

uint32_t doe_d3d12_save(DoeD3D12 *dx, DoeD3D12Kind kind, IUnknown *object)
{
    DoeD3D12Slot *slot = doe_alloc_slot(dx, kind);
    if (!slot) {
        if (object) IUnknown_Release(object);
        return 0;
    }
    slot->object = object;
    return slot->handle;
}

uint32_t doe_d3d12_save_shader_bytes(DoeD3D12 *dx, uint8_t *bytes, size_t size)
{
    DoeD3D12Slot *slot = doe_alloc_slot(dx, DOE_KIND_SHADER);
    if (!slot) {
        free(bytes);
        return 0;
    }
    slot->shader_bytes = bytes;
    slot->size = size;
    return slot->handle;
}

DoeD3D12 *doe_js_d3d12_open(void)
{
    DoeD3D12 *dx = (DoeD3D12 *)calloc(1, sizeof(*dx));
    if (!dx) return NULL;
    dx->slots = (DoeD3D12Slot *)calloc(16, sizeof(*dx->slots));
    if (!dx->slots) {
        free(dx);
        return NULL;
    }
    dx->slot_count = 1;
    dx->slot_cap = 16;
    dx->code = S_OK;
    doe_workers_init(&dx->workers);
    dx->event = CreateEventW(NULL, FALSE, FALSE, NULL);
    if (dx->event) return dx;
    free(dx->slots);
    free(dx);
    return NULL;
}

void doe_js_d3d12_drain(DoeD3D12 *dx)
{
    /* Without an event the call itself waits. A removed device has completed everything. */
    if (dx->fence && ID3D12Fence_GetCompletedValue(dx->fence) < dx->submitted) {
        ID3D12Fence_SetEventOnCompletion(dx->fence, dx->submitted, NULL);
    }
}

void doe_js_d3d12_close(DoeD3D12 *dx)
{
    if (!dx) return;
    doe_js_d3d12_drain(dx);
    doe_js_d3d12_set_wake(dx, NULL, NULL);
    CloseHandle(dx->event);
    for (size_t i = 0; i < dx->slot_count; i++) {
        if (dx->slots[i].kind != DOE_KIND_FREE) doe_free_slot(dx, &dx->slots[i]);
    }
    free(dx->slots);
    for (size_t i = 0; i < dx->block_count; i++) {
        if (dx->blocks[i]->heap) ID3D12Heap_Release(dx->blocks[i]->heap);
        free(dx->blocks[i]);
    }
    free(dx->blocks);
    if (dx->depth_target) ID3D12DescriptorHeap_Release(dx->depth_target);
    if (dx->targets) ID3D12DescriptorHeap_Release(dx->targets);
    if (dx->fence) ID3D12Fence_Release(dx->fence);
    if (dx->device) ID3D12Device_Release(dx->device);
    if (dx->tested) ID3D12Device_Release(dx->tested);
    if (dx->factory) IDXGIFactory4_Release(dx->factory);
    if (dx->compiler_library) FreeLibrary(dx->compiler_library);
    free(dx);
}

const char *doe_js_d3d12_error(DoeD3D12 *dx) { return dx->error; }
uint32_t doe_js_d3d12_error_code(DoeD3D12 *dx) { return (uint32_t)dx->code; }

int32_t doe_js_d3d12_release(DoeD3D12 *dx, uint32_t handle)
{
    const uint32_t index = handle & DOE_INDEX_MASK;
    if (!index || index >= dx->slot_count) return -1;
    DoeD3D12Slot *slot = &dx->slots[index];
    if (slot->kind == DOE_KIND_FREE || slot->handle != handle) return -1;
    doe_free_slot(dx, slot);
    memset(slot, 0, sizeof(*slot));
    slot->handle = handle; /* keeps the generation */
    slot->next = dx->free_index;
    dx->free_index = index;
    return 0;
}

int32_t doe_js_d3d12_debug(DoeD3D12 *dx)
{
    ID3D12Debug *debug = NULL;
    const HRESULT hr = D3D12GetDebugInterface(&IID_ID3D12Debug, (void **)&debug);
    if (FAILED(hr)) return doe_d3d12_fail(dx, "debug layer", hr);
    ID3D12Debug_EnableDebugLayer(debug);
    ID3D12Debug1 *validation = NULL;
    if (SUCCEEDED(ID3D12Debug_QueryInterface(debug, &IID_ID3D12Debug1, (void **)&validation))) {
        ID3D12Debug1_SetEnableGPUBasedValidation(validation, TRUE);
        ID3D12Debug1_Release(validation);
    }
    ID3D12Debug_Release(debug);
    return 0;
}

uint32_t doe_js_d3d12_message(DoeD3D12 *dx, uint32_t handle, uint8_t *text, uint32_t capacity)
{
    ID3D12Device *device = doe_d3d12_device_of(dx, handle);
    ID3D12InfoQueue *queue = NULL;
    if (!device || !capacity ||
        FAILED(ID3D12Device_QueryInterface(device, &IID_ID3D12InfoQueue, (void **)&queue))) {
        return 0;
    }
    const UINT64 count = ID3D12InfoQueue_GetNumStoredMessagesAllowedByRetrievalFilter(queue);
    if (!count) {
        ID3D12InfoQueue_Release(queue);
        return 0;
    }
    SIZE_T size = 0;
    ID3D12InfoQueue_GetMessage(queue, 0, NULL, &size);
    int length = 0;
    if (size) {
        D3D12_MESSAGE *message = (D3D12_MESSAGE *)malloc(size);
        if (message) {
            if (SUCCEEDED(ID3D12InfoQueue_GetMessage(queue, 0, message, &size))) {
                length = snprintf((char *)text, capacity, "%d/%d: %s",
                    (int)message->Severity, (int)message->ID, message->pDescription);
            }
            free(message);
        }
    }
    /* The queue has no call that removes one message, so the rest is stored again without it. */
    const UINT64 kept_count = count > 1 ? count - 1 : 0;
    D3D12_MESSAGE **rest = kept_count ? (D3D12_MESSAGE **)calloc((size_t)kept_count, sizeof(*rest)) : NULL;
    if (rest) {
        for (UINT64 i = 1; i < count; i++) {
            SIZE_T bytes = 0;
            ID3D12InfoQueue_GetMessage(queue, i, NULL, &bytes);
            if (!bytes) continue;
            rest[i - 1] = (D3D12_MESSAGE *)malloc(bytes);
            if (rest[i - 1]) {
                if (FAILED(ID3D12InfoQueue_GetMessage(queue, i, rest[i - 1], &bytes))) {
                    free(rest[i - 1]);
                    rest[i - 1] = NULL;
                }
            }
        }
    }
    ID3D12InfoQueue_ClearStoredMessages(queue);
    if (rest) {
        for (UINT64 i = 0; i < kept_count; i++) {
            if (rest[i]) {
                ID3D12InfoQueue_AddMessage(queue, rest[i]->Category, rest[i]->Severity,
                    rest[i]->ID, rest[i]->pDescription);
                free(rest[i]);
            }
        }
        free(rest);
    }
    ID3D12InfoQueue_Release(queue);
    return length > 0 ? (uint32_t)length : 0;
}

uint32_t doe_js_d3d12_adapter(DoeD3D12 *dx, uint32_t index, uint32_t preference)
{
    if (!dx->factory) {
        const HRESULT hr = CreateDXGIFactory2(0, &IID_IDXGIFactory4, (void **)&dx->factory);
        if (FAILED(hr)) {
            doe_d3d12_fail(dx, "DXGI factory", hr);
            return 0;
        }
    }
    IDXGIAdapter1 *adapter = NULL;
    HRESULT hr = E_FAIL;
    if (preference == DOE_WARP_PREFERENCE) {
        hr = index ? DXGI_ERROR_NOT_FOUND
                   : IDXGIFactory4_EnumWarpAdapter(dx->factory, &IID_IDXGIAdapter1, (void **)&adapter);
    } else {
        IDXGIFactory6 *ordered = NULL;
        if (SUCCEEDED(IDXGIFactory4_QueryInterface(dx->factory, &IID_IDXGIFactory6, (void **)&ordered))) {
            hr = IDXGIFactory6_EnumAdapterByGpuPreference(ordered, index,
                (DXGI_GPU_PREFERENCE)preference, &IID_IDXGIAdapter1, (void **)&adapter);
            IDXGIFactory6_Release(ordered);
        } else {
            hr = IDXGIFactory4_EnumAdapters1(dx->factory, index, &adapter);
        }
    }
    if (FAILED(hr)) {
        doe_d3d12_fail(dx, "adapter", hr);
        return 0;
    }
    return doe_d3d12_save(dx, DOE_KIND_ADAPTER, (IUnknown *)adapter);
}

int32_t doe_js_d3d12_adapter_info(DoeD3D12 *dx, uint32_t handle, uint32_t *words, uint8_t *name, uint32_t capacity)
{
    IDXGIAdapter1 *adapter = (IDXGIAdapter1 *)doe_d3d12_get(dx, handle, DOE_KIND_ADAPTER);
    if (!adapter) return -1;
    DXGI_ADAPTER_DESC1 desc = {0};
    HRESULT hr = IDXGIAdapter1_GetDesc1(adapter, &desc);
    if (FAILED(hr)) return doe_d3d12_fail(dx, "adapter description", hr);
    LARGE_INTEGER driver = {0};
    IDXGIAdapter1_CheckInterfaceSupport(adapter, &IID_IDXGIDevice, &driver); /* zeros where there is no version */
    if (dx->tested) {
        ID3D12Device_Release(dx->tested);
        dx->tested = NULL;
    }
    uint32_t level = 0;
    if (SUCCEEDED(D3D12CreateDevice((IUnknown *)adapter, D3D_FEATURE_LEVEL_11_0,
            &IID_ID3D12Device, (void **)&dx->tested))) {
        static const D3D_FEATURE_LEVEL levels[] = {
            D3D_FEATURE_LEVEL_11_0, D3D_FEATURE_LEVEL_11_1, D3D_FEATURE_LEVEL_12_0,
            D3D_FEATURE_LEVEL_12_1, D3D_FEATURE_LEVEL_12_2
        };
        D3D12_FEATURE_DATA_FEATURE_LEVELS query = {
            (UINT)(sizeof(levels) / sizeof(levels[0])), levels, D3D_FEATURE_LEVEL_11_0
        };
        /* A runtime that does not know the newest level rejects the whole list. */
        while (FAILED(ID3D12Device_CheckFeatureSupport(dx->tested, D3D12_FEATURE_FEATURE_LEVELS,
                &query, sizeof(query))) && --query.NumFeatureLevels) {}
        level = (uint32_t)query.MaxSupportedFeatureLevel;
    }
    const uint32_t values[12] = {
        desc.VendorId, desc.DeviceId, desc.SubSysId, desc.Revision, desc.Flags,
        desc.AdapterLuid.LowPart, (uint32_t)desc.AdapterLuid.HighPart,
        HIWORD(driver.HighPart), LOWORD(driver.HighPart),
        HIWORD(driver.LowPart), LOWORD(driver.LowPart), level
    };
    memcpy(words, values, sizeof(values));
    if (!WideCharToMultiByte(CP_UTF8, 0, desc.Description, -1, (char *)name, (int)capacity, NULL, NULL)) {
        return doe_d3d12_fail(dx, "adapter name", HRESULT_FROM_WIN32(GetLastError()));
    }
    return 0;
}

uint32_t doe_js_d3d12_device(DoeD3D12 *dx, uint32_t handle)
{
    IDXGIAdapter1 *adapter = (IDXGIAdapter1 *)doe_d3d12_get(dx, handle, DOE_KIND_ADAPTER);
    if (!adapter) return 0;
    ID3D12Device *device = NULL;
    const HRESULT hr = D3D12CreateDevice((IUnknown *)adapter, D3D_FEATURE_LEVEL_11_0,
        &IID_ID3D12Device, (void **)&device);
    if (dx->tested) {
        ID3D12Device_Release(dx->tested);
        dx->tested = NULL;
    }
    if (FAILED(hr)) {
        doe_d3d12_fail(dx, "device", hr);
        return 0;
    }
    DXGI_ADAPTER_DESC1 desc = {0};
    if (SUCCEEDED(IDXGIAdapter1_GetDesc1(adapter, &desc))) {
        dx->memory = (uint64_t)desc.DedicatedVideoMemory +
            (uint64_t)desc.DedicatedSystemMemory + (uint64_t)desc.SharedSystemMemory;
    }
    return doe_d3d12_save(dx, DOE_KIND_DEVICE, (IUnknown *)device);
}

int32_t doe_js_d3d12_feature(DoeD3D12 *dx, uint32_t handle, uint32_t feature, uint32_t *words, uint32_t count)
{
    ID3D12Device *device = doe_d3d12_device_of(dx, handle);
    if (!device) return -1;
    const HRESULT hr = ID3D12Device_CheckFeatureSupport(device, (D3D12_FEATURE)feature,
        words, count * (uint32_t)sizeof(uint32_t));
    return FAILED(hr) ? doe_d3d12_fail(dx, "feature support", hr) : 0;
}

uint32_t doe_js_d3d12_queue(DoeD3D12 *dx, uint32_t handle)
{
    ID3D12Device *device = doe_d3d12_device_of(dx, handle);
    if (!device) return 0;
    if (dx->device) {
        doe_d3d12_fail(dx, "second queue", E_NOTIMPL);
        return 0;
    }
    D3D12_COMMAND_QUEUE_DESC desc = {0};
    desc.Type = D3D12_COMMAND_LIST_TYPE_DIRECT;
    ID3D12CommandQueue *queue = NULL;
    ID3D12Fence *fence = NULL;
    ID3D12DescriptorHeap *targets = NULL;
    ID3D12DescriptorHeap *depth_target = NULL;

    HRESULT hr = ID3D12Device_CreateCommandQueue(device, &desc, &IID_ID3D12CommandQueue, (void **)&queue);
    if (SUCCEEDED(hr)) {
        hr = ID3D12Device_CreateFence(device, 0, D3D12_FENCE_FLAG_NONE, &IID_ID3D12Fence, (void **)&fence);
    }
    if (SUCCEEDED(hr)) {
        D3D12_DESCRIPTOR_HEAP_DESC heap = {D3D12_DESCRIPTOR_HEAP_TYPE_RTV, DOE_COLOR_SLOTS, D3D12_DESCRIPTOR_HEAP_FLAG_NONE, 0};
        hr = ID3D12Device_CreateDescriptorHeap(device, &heap, &IID_ID3D12DescriptorHeap, (void **)&targets);
    }
    if (SUCCEEDED(hr)) {
        D3D12_DESCRIPTOR_HEAP_DESC heap = {D3D12_DESCRIPTOR_HEAP_TYPE_DSV, 1, D3D12_DESCRIPTOR_HEAP_FLAG_NONE, 0};
        hr = ID3D12Device_CreateDescriptorHeap(device, &heap, &IID_ID3D12DescriptorHeap, (void **)&depth_target);
    }
    if (FAILED(hr)) {
        if (depth_target) ID3D12DescriptorHeap_Release(depth_target);
        if (targets) ID3D12DescriptorHeap_Release(targets);
        if (fence) ID3D12Fence_Release(fence);
        if (queue) ID3D12CommandQueue_Release(queue);
        doe_d3d12_fail(dx, "queue", hr);
        return 0;
    }
    const uint32_t result = doe_d3d12_save(dx, DOE_KIND_QUEUE, (IUnknown *)queue);
    if (!result) {
        ID3D12DescriptorHeap_Release(depth_target);
        ID3D12DescriptorHeap_Release(targets);
        ID3D12Fence_Release(fence);
        return 0;
    }
    ID3D12Device_AddRef(device);
    dx->device = device;
    dx->fence = fence;
    dx->targets = targets;
    dx->depth_target = depth_target;
    dx->target_stride = ID3D12Device_GetDescriptorHandleIncrementSize(device, D3D12_DESCRIPTOR_HEAP_TYPE_RTV);
    return result;
}

double doe_js_d3d12_timestamp_frequency(DoeD3D12 *dx, uint32_t handle)
{
    ID3D12CommandQueue *queue = (ID3D12CommandQueue *)doe_d3d12_get(dx, handle, DOE_KIND_QUEUE);
    UINT64 frequency = 0;
    if (!queue) return 0.0;
    const HRESULT hr = ID3D12CommandQueue_GetTimestampFrequency(queue, &frequency);
    if (FAILED(hr)) {
        doe_d3d12_fail(dx, "timestamp frequency", hr);
        return 0.0;
    }
    return (double)frequency;
}

uint32_t doe_js_d3d12_commands(DoeD3D12 *dx, uint32_t handle)
{
    ID3D12Device *device = doe_d3d12_device_of(dx, handle);
    if (!device) return 0;
    ID3D12CommandAllocator *allocator = NULL;
    ID3D12GraphicsCommandList *list = NULL;
    HRESULT hr = ID3D12Device_CreateCommandAllocator(device, D3D12_COMMAND_LIST_TYPE_DIRECT,
        &IID_ID3D12CommandAllocator, (void **)&allocator);
    if (SUCCEEDED(hr)) {
        hr = ID3D12Device_CreateCommandList(device, 0, D3D12_COMMAND_LIST_TYPE_DIRECT, allocator,
            NULL, &IID_ID3D12GraphicsCommandList, (void **)&list);
    }
    if (SUCCEEDED(hr)) hr = ID3D12GraphicsCommandList_Close(list);
    if (FAILED(hr)) {
        if (list) ID3D12GraphicsCommandList_Release(list);
        if (allocator) ID3D12CommandAllocator_Release(allocator);
        doe_d3d12_fail(dx, "command list", hr);
        return 0;
    }
    const uint32_t result = doe_d3d12_save(dx, DOE_KIND_COMMANDS, (IUnknown *)list);
    if (!result) {
        ID3D12CommandAllocator_Release(allocator);
        return 0;
    }
    doe_d3d12_find(dx, result, DOE_KIND_COMMANDS)->second = (IUnknown *)allocator;
    return result;
}

double doe_js_d3d12_completed(DoeD3D12 *dx)
{
    if (!dx->fence) return 0.0;
    const uint64_t value = ID3D12Fence_GetCompletedValue(dx->fence);
    return (double)(value > dx->submitted ? dx->submitted : value); /* removal reports the largest number */
}

int32_t doe_js_d3d12_failed(DoeD3D12 *dx, uint8_t *reason, uint32_t capacity)
{
    const HRESULT hr = dx->device ? ID3D12Device_GetDeviceRemovedReason(dx->device) : S_OK;
    if (SUCCEEDED(hr) && !dx->failure[0]) return 0;
    if (dx->failure[0]) snprintf((char *)reason, capacity, "%s", dx->failure);
    else snprintf((char *)reason, capacity, "device removed: HRESULT 0x%08lx", (unsigned long)hr);
    return 1;
}

int32_t doe_js_d3d12_arm(DoeD3D12 *dx, double serial)
{
    const uint64_t value = (uint64_t)serial;
    if (!dx->fence || ID3D12Fence_GetCompletedValue(dx->fence) >= value) return 1;
    /* The event is signaled at once when the fence got there in between. */
    return FAILED(ID3D12Fence_SetEventOnCompletion(dx->fence, value, dx->event)) ? 1 : 0;
}

void doe_js_d3d12_set_wake(DoeD3D12 *dx, void (*wake)(void *), void *data)
{
    /* Waits for a callback that is running, so that afterwards nothing uses the old function or its data. */
    if (dx->registration) UnregisterWaitEx(dx->registration, INVALID_HANDLE_VALUE);
    dx->registration = NULL;
    doe_workers_stop(&dx->workers);
    dx->wake = wake;
    dx->wake_data = data;
    doe_workers_start(&dx->workers, wake, data);
    if (wake) {
        RegisterWaitForSingleObject(&dx->registration, dx->event, doe_completed_cb, dx, INFINITE, WT_EXECUTEINWAITTHREAD);
    }
}
