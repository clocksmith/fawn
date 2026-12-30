/* SPDX-License-Identifier: MIT */
// One Objective-C call per function. JavaScript decides what to create, when to encode it and when to release it.
#include "metal-internal-abi.h"

enum { INITIAL_SLOTS = 256, INFO_WORDS = 24, NAME_BYTES_MIN = 2 };

int32_t doe_fail(DoeMetal *metal, const char *operation, NSError *error) {
    const char *reason = error ? [[error localizedDescription] UTF8String] : NULL;
    snprintf(metal->error, sizeof(metal->error), "Metal %s: %s", operation, reason ? reason : "returned no object");
    return -1;
}

static bool grow(DoeMetal *metal) {
    const uint32_t capacity = metal->capacity ? metal->capacity * 2 : INITIAL_SLOTS;
    if (capacity > DOE_INDEX_MASK) return false;
    DoeSlot *slots = realloc(metal->slots, capacity * sizeof(*slots));
    if (!slots) return false;
    metal->slots = slots;
    // Index 0 stays unused so that handle 0 always means "none".
    for (uint32_t i = metal->capacity ? metal->capacity : 1; i < capacity; i++)
        slots[i] = (DoeSlot){NULL, i + 1 < capacity ? i + 1 : 0, DOE_FREE};
    if (!metal->capacity) slots[0] = (DoeSlot){NULL, 0, DOE_FREE};
    metal->free_index = metal->capacity ? metal->capacity : 1;
    metal->capacity = capacity;
    return true;
}

static void drop(void *object, DoeKind kind) {
    if (kind == DOE_JOB) doe_free_job(object);
    else [(id)object release];
}

// Takes over the caller's +1 reference. The generation lives in the object field while a slot is free.
uint32_t doe_save(DoeMetal *metal, const char *operation, void *object, DoeKind kind, NSError *error) {
    if (!object) { doe_fail(metal, operation, error); return 0; }
    if (!metal->free_index && !grow(metal)) {
        drop(object, kind);
        snprintf(metal->error, sizeof(metal->error), "Metal %s: too many live objects", operation);
        return 0;
    }
    const uint32_t index = metal->free_index;
    DoeSlot *slot = &metal->slots[index];
    metal->free_index = slot->handle;
    const uint32_t generation = (uint32_t)(uintptr_t)slot->object;
    *slot = (DoeSlot){object, generation << DOE_INDEX_BITS | index, kind};
    return slot->handle;
}

int32_t doe_js_mtl_release(DoeMetal *metal, uint32_t handle) {
    const uint32_t index = handle & DOE_INDEX_MASK;
    if (!index || index >= metal->capacity) return -1;
    DoeSlot *slot = &metal->slots[index];
    if (slot->kind == DOE_FREE || slot->handle != handle) return -1;
    @autoreleasepool { drop(slot->object, slot->kind); }
    const uint32_t generation = (handle >> DOE_INDEX_BITS) + 1;
    *slot = (DoeSlot){(void *)(uintptr_t)generation, metal->free_index, DOE_FREE};
    metal->free_index = index;
    return 0;
}

void *doe_js_mtl_object(DoeMetal *metal, uint32_t handle) {
    const uint32_t index = handle & DOE_INDEX_MASK;
    if (index >= metal->capacity || metal->slots[index].kind == DOE_FREE || metal->slots[index].handle != handle) return NULL;
    return metal->slots[index].object;
}

DoeMetal *doe_js_mtl_open(void) {
    DoeMetal *metal = calloc(1, sizeof(*metal));
    if (!metal) return NULL;
    if (!grow(metal)) { free(metal); return NULL; }
    metal->running = dispatch_group_create();
    metal->starts = dispatch_queue_create("doe.pipelines", DISPATCH_QUEUE_SERIAL);
    atomic_store(&metal->armed, UINT64_MAX);
    return metal;
}

void doe_js_mtl_drain(DoeMetal *metal) {
    atomic_store(&metal->is_closing, true);
    dispatch_group_wait(metal->running, DISPATCH_TIME_FOREVER);
}

void doe_js_mtl_close(DoeMetal *metal) {
    if (!metal) return;
    doe_js_mtl_drain(metal);
    @autoreleasepool {
        for (uint32_t i = 1; i < metal->capacity; i++)
            if (metal->slots[i].kind != DOE_FREE) drop(metal->slots[i].object, metal->slots[i].kind);
    }
    dispatch_release(metal->starts);
    dispatch_release(metal->running);
    free(metal->slots);
    free(metal);
}

const char *doe_js_mtl_error(DoeMetal *metal) { return metal->error; }

// A process waits about 14 ms for its first pipeline, whatever its size: Metal has to reach its compiler. This does it on
// another thread, while the program still prepares its buffers and shaders.
static void meet_compiler(DoeMetal *metal, id<MTLDevice> device) {
    dispatch_group_enter(metal->running);
    dispatch_async(metal->starts, ^{
        [device newLibraryWithSource:@"kernel void meet() {}" options:nil completionHandler:^(id<MTLLibrary> library, NSError *error) {
            (void)error; // A program's own pipelines will tell.
            id<MTLFunction> function = atomic_load(&metal->is_closing) ? nil : [[library newFunctionWithName:@"meet"] autorelease];
            if (!function) {
                dispatch_group_leave(metal->running);
                return;
            }
            [device newComputePipelineStateWithFunction:function completionHandler:^(id<MTLComputePipelineState> pipeline, NSError *failure) {
                (void)pipeline;
                (void)failure;
                dispatch_group_leave(metal->running);
            }];
        }];
    });
}

// The only device is the default one. In a new process the list costs less than half of asking for the default device,
// which looks for the one that drives a display.
static id<MTLDevice> default_device(void) {
    NSArray<id<MTLDevice>> *all = [MTLCopyAllDevices() autorelease];
    return all.count == 1 ? [all[0] retain] : MTLCreateSystemDefaultDevice();
}

uint32_t doe_js_mtl_device(DoeMetal *metal) {
    @autoreleasepool { return doe_save(metal, "system device", default_device(), DOE_DEVICE, nil); }
}

static uint32_t highest_apple_family(id<MTLDevice> device) {
    for (uint32_t n = 12; n > 0; n--)
        if ([device supportsFamily:(MTLGPUFamily)(1000 + n)]) return n;
    return 0;
}

int32_t doe_js_mtl_device_info(DoeMetal *metal, uint32_t handle, uint32_t *words, uint8_t *name, uint32_t capacity) {
    id<MTLDevice> device = doe_get(metal, handle, DOE_DEVICE);
    if (!device || capacity < NAME_BYTES_MIN) return doe_fail(metal, "device info", nil);
    @autoreleasepool {
        const uint64_t registry = [device registryID], length = [device maxBufferLength];
        const MTLSize threads = [device maxThreadsPerThreadgroup];
        const uint32_t values[INFO_WORDS] = {
            (uint32_t)registry, (uint32_t)(registry >> 32), (uint32_t)length, (uint32_t)(length >> 32),
            [device hasUnifiedMemory], highest_apple_family(device), [device supportsFamily:MTLGPUFamilyMac2],
            (uint32_t)threads.width, (uint32_t)threads.height, (uint32_t)threads.depth,
            (uint32_t)[device maxThreadgroupMemoryLength], [device supportsBCTextureCompression],
            [device supports32BitFloatFiltering], [device supports32BitMSAA],
            [device supportsCounterSampling:MTLCounterSamplingPointAtStageBoundary],
            [device supportsCounterSampling:MTLCounterSamplingPointAtBlitBoundary],
            [device supportsShaderBarycentricCoordinates], [device supportsFamily:MTLGPUFamilyMetal3],
            [device isLowPower], [device isRemovable],
        };
        memcpy(words, values, sizeof(values));
        strlcpy((char *)name, [[device name] UTF8String], capacity);
    }
    return 0;
}

int32_t doe_js_mtl_device_clocks(DoeMetal *metal, uint32_t handle, double *cpu_gpu) {
    id<MTLDevice> device = doe_get(metal, handle, DOE_DEVICE);
    if (!device) return doe_fail(metal, "device clocks", nil);
    MTLTimestamp cpu = 0, gpu = 0;
    [device sampleTimestamps:&cpu gpuTimestamp:&gpu];
    cpu_gpu[0] = (double)cpu;
    cpu_gpu[1] = (double)gpu;
    return 0;
}

uint32_t doe_js_mtl_format_samples(DoeMetal *metal, uint32_t handle, uint32_t count) {
    id<MTLDevice> device = doe_get(metal, handle, DOE_DEVICE);
    return device && [device supportsTextureSampleCount:count];
}

uint32_t doe_js_mtl_queue(DoeMetal *metal, uint32_t handle) {
    id<MTLDevice> device = doe_get(metal, handle, DOE_DEVICE);
    if (device) meet_compiler(metal, device);
    @autoreleasepool { return doe_save(metal, "command queue", [device newCommandQueue], DOE_QUEUE, nil); }
}

// Shared, because only a shared event makes later work wait until the timestamps of earlier encoders are written.
uint32_t doe_js_mtl_event(DoeMetal *metal, uint32_t handle) {
    id<MTLDevice> device = doe_get(metal, handle, DOE_DEVICE);
    @autoreleasepool { return doe_save(metal, "event", [device newSharedEvent], DOE_EVENT, nil); }
}

uint32_t doe_js_mtl_buffer(DoeMetal *metal, uint32_t handle, double size, uint32_t options) {
    id<MTLDevice> device = doe_get(metal, handle, DOE_DEVICE);
    @autoreleasepool {
        return doe_save(metal, "buffer", [device newBufferWithLength:(NSUInteger)size options:(MTLResourceOptions)options],
                        DOE_BUFFER, nil);
    }
}

double doe_js_mtl_buffer_size(DoeMetal *metal, uint32_t buffer) {
    return (double)[(id<MTLBuffer>)doe_get(metal, buffer, DOE_BUFFER) length];
}

static uint8_t *range(DoeMetal *metal, uint32_t handle, double offset, double length) {
    id<MTLBuffer> buffer = doe_get(metal, handle, DOE_BUFFER);
    const double size = (double)[buffer length];
    uint8_t *contents = [buffer contents];
    if (!contents || !(offset >= 0) || !(length >= 0) || offset > size || length > size - offset) return NULL;
    return contents + (size_t)offset;
}

int32_t doe_js_mtl_write(DoeMetal *metal, uint32_t buffer, double offset, const uint8_t *bytes, double length) {
    uint8_t *target = range(metal, buffer, offset, length);
    if (!target) return doe_fail(metal, "buffer write range", nil);
    memcpy(target, bytes, (size_t)length);
    return 0;
}

int32_t doe_js_mtl_read(DoeMetal *metal, uint32_t buffer, double offset, uint8_t *bytes, double length) {
    const uint8_t *source = range(metal, buffer, offset, length);
    if (!source) return doe_fail(metal, "buffer read range", nil);
    memcpy(bytes, source, (size_t)length);
    return 0;
}

int32_t doe_js_mtl_copy(DoeMetal *metal, uint32_t source, double source_offset, uint32_t target, double target_offset,
                        double length) {
    const uint8_t *from = range(metal, source, source_offset, length);
    uint8_t *to = range(metal, target, target_offset, length);
    if (!from || !to) return doe_fail(metal, "buffer copy range", nil);
    memmove(to, from, (size_t)length);
    return 0;
}

#include "metal-shader-abi.m"
#include "metal-resource-abi.m"
#include "metal-render-abi.m"
#include "metal-stream-abi.m"
#include "metal-surface-abi.m"
