// Handle table shared by the Metal transport's Objective-C files.
#pragma once
#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#import <QuartzCore/CAMetalLayer.h>
#include "metal-abi.h"

typedef enum {
    DOE_FREE, DOE_DEVICE, DOE_QUEUE, DOE_EVENT, DOE_BUFFER, DOE_TEXTURE, DOE_SAMPLER, DOE_LIBRARY, DOE_FUNCTION,
    DOE_COMPUTE, DOE_RENDER, DOE_DEPTH, DOE_COUNTERS, DOE_LAYER, DOE_DRAWABLE,
} DoeKind;

typedef struct {
    void *object;
    uint32_t handle; // The live handle, or the next free index while the kind is DOE_FREE.
    DoeKind kind;
} DoeSlot;

enum { DOE_INDEX_BITS = 22, DOE_INDEX_MASK = (1 << DOE_INDEX_BITS) - 1, DOE_REASON_BYTES = 1024 };

struct DoeMetal {
    DoeSlot *slots;
    uint32_t capacity, free_index;
    char error[DOE_REASON_BYTES];
    // Written by Metal's completion thread. Serials are whole numbers below 2^53.
    _Atomic uint64_t completed, armed, submitted, failed;
    char failure[DOE_REASON_BYTES];
    DoeMetalWake wake;
    void *wake_data;
    dispatch_group_t running;
};

int32_t doe_fail(DoeMetal *metal, const char *operation, NSError *error);
uint32_t doe_save(DoeMetal *metal, const char *operation, void *object, DoeKind kind, NSError *error);

static inline void *doe_get(DoeMetal *metal, uint32_t handle, DoeKind kind) {
    const uint32_t index = handle & DOE_INDEX_MASK;
    if (index >= metal->capacity || metal->slots[index].kind != kind || metal->slots[index].handle != handle) return NULL;
    return metal->slots[index].object;
}
