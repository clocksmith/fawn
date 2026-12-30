/* SPDX-License-Identifier: MIT */
// Handle table shared by the Metal transport's Objective-C files.
#pragma once
#include <stdbool.h>
#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#import <QuartzCore/CAMetalLayer.h>
#include "metal-abi.h"

typedef enum {
    DOE_FREE, DOE_DEVICE, DOE_QUEUE, DOE_EVENT, DOE_BUFFER, DOE_TEXTURE, DOE_SAMPLER, DOE_LIBRARY, DOE_FUNCTION,
    DOE_COMPUTE, DOE_RENDER, DOE_DEPTH, DOE_COUNTERS, DOE_LAYER, DOE_DRAWABLE, DOE_JOB,
} DoeKind;

typedef struct {
    void *object; // An Objective-C object, or a DoeJob for DOE_JOB.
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
    dispatch_queue_t starts; // hands the texts to compile to Metal, one after the other
    _Atomic bool is_closing; // Jobs end early.
};

// Something that Metal compiles on its own threads.
typedef struct {
    dispatch_group_t work; // Empty once the job has ended. Until then only Metal's thread uses the rest.
    id function, pipeline;
    DoeKind pipeline_kind;
    const char *failed_step; // NULL on success
    NSError *error;
} DoeJob;

void doe_free_job(DoeJob *job);

int32_t doe_fail(DoeMetal *metal, const char *operation, NSError *error);
uint32_t doe_save(DoeMetal *metal, const char *operation, void *object, DoeKind kind, NSError *error);

static inline void *doe_get(DoeMetal *metal, uint32_t handle, DoeKind kind) {
    const uint32_t index = handle & DOE_INDEX_MASK;
    if (index >= metal->capacity || metal->slots[index].kind != kind || metal->slots[index].handle != handle) return NULL;
    return metal->slots[index].object;
}
