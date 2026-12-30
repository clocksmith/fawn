/* SPDX-License-Identifier: MIT */
// C entry points of the Metal transport. Node and Bun call the same functions.
//
// JavaScript sees each native object as a 32-bit handle: a table index plus a generation, checked for
// kind on every use. A stale or foreign handle fails with a message and never reaches Metal.
#pragma once
#include <stdatomic.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct DoeMetal DoeMetal;
typedef void (*DoeMetalWake)(void *data);

// Every function that creates an object returns 0 on failure and leaves the reason in doe_js_mtl_error.
// Functions that return int32_t return 0 on success.
DoeMetal *doe_js_mtl_open(void);
void doe_js_mtl_close(DoeMetal *metal);
const char *doe_js_mtl_error(DoeMetal *metal);
int32_t doe_js_mtl_release(DoeMetal *metal, uint32_t handle);
// The Objective-C object behind a live handle, or NULL. It carries no new reference.
void *doe_js_mtl_object(DoeMetal *metal, uint32_t handle);

uint32_t doe_js_mtl_device(DoeMetal *metal);
int32_t doe_js_mtl_device_info(DoeMetal *metal, uint32_t device, uint32_t *words, uint8_t *name, uint32_t capacity);
int32_t doe_js_mtl_device_clocks(DoeMetal *metal, uint32_t device, double *cpu_gpu);
uint32_t doe_js_mtl_format_samples(DoeMetal *metal, uint32_t device, uint32_t count);
uint32_t doe_js_mtl_queue(DoeMetal *metal, uint32_t device);
uint32_t doe_js_mtl_event(DoeMetal *metal, uint32_t device);

uint32_t doe_js_mtl_buffer(DoeMetal *metal, uint32_t device, double size, uint32_t options);
double doe_js_mtl_buffer_size(DoeMetal *metal, uint32_t buffer);
int32_t doe_js_mtl_write(DoeMetal *metal, uint32_t buffer, double offset, const uint8_t *bytes, double length);
int32_t doe_js_mtl_read(DoeMetal *metal, uint32_t buffer, double offset, uint8_t *bytes, double length);
int32_t doe_js_mtl_copy(DoeMetal *metal, uint32_t source, double source_offset, uint32_t target, double target_offset,
                        double length);

uint32_t doe_js_mtl_texture(DoeMetal *metal, uint32_t device, const uint32_t *words);
uint32_t doe_js_mtl_texture_view(DoeMetal *metal, uint32_t texture, const uint32_t *words);
int32_t doe_js_mtl_replace_region(DoeMetal *metal, uint32_t texture, const uint32_t *words, const uint8_t *bytes,
                                  double length);
uint32_t doe_js_mtl_sampler(DoeMetal *metal, uint32_t device, const uint32_t *words, const float *floats);

uint32_t doe_js_mtl_library(DoeMetal *metal, uint32_t device, const uint8_t *source, uint32_t length, uint32_t options);
uint32_t doe_js_mtl_function(DoeMetal *metal, uint32_t library, const uint8_t *name, uint32_t length);
uint32_t doe_js_mtl_compute_pipeline(DoeMetal *metal, uint32_t device, uint32_t function, uint32_t *limits);
uint32_t doe_js_mtl_render_pipeline(DoeMetal *metal, uint32_t device, const uint32_t *words, uint32_t count);
// The same on threads of Metal. Each returns a job: compute_later for a function and, on demand, its compute pipeline,
// render_later for a render pipeline. The wake comes when a job has ended. job_result waits for it and ends its handle.
// words: function or 0, pipeline or 0, then the limits of compute_pipeline.
uint32_t doe_js_mtl_compute_later(DoeMetal *metal, uint32_t device, const uint8_t *source, uint32_t length, const uint8_t *name,
                                  uint32_t name_length, uint32_t with_pipeline);
uint32_t doe_js_mtl_render_later(DoeMetal *metal, uint32_t device, const uint32_t *words, uint32_t count);
int32_t doe_js_mtl_job_ended(DoeMetal *metal, uint32_t job);
int32_t doe_js_mtl_job_result(DoeMetal *metal, uint32_t job, uint32_t *words);
uint32_t doe_js_mtl_depth_state(DoeMetal *metal, uint32_t device, const uint32_t *words);
uint32_t doe_js_mtl_counters(DoeMetal *metal, uint32_t device, uint32_t count);

uint32_t doe_js_mtl_layer(DoeMetal *metal, uint32_t device);
int32_t doe_js_mtl_layer_configure(DoeMetal *metal, uint32_t layer, const uint32_t *words);
uint32_t doe_js_mtl_next_drawable(DoeMetal *metal, uint32_t layer, uint32_t *texture);

// Submits one command stream (metal-stream-abi.m) as one command buffer. `serial` names it in completion.
int32_t doe_js_mtl_submit(DoeMetal *metal, uint32_t queue, const uint32_t *words, uint32_t count, double serial);
double doe_js_mtl_completed(DoeMetal *metal);
double doe_js_mtl_failed(DoeMetal *metal, uint8_t *reason, uint32_t capacity);
// Asks for one wake once `serial` has completed. Returns 1 when it already has, and then never wakes.
int32_t doe_js_mtl_arm(DoeMetal *metal, double serial);
void doe_js_mtl_set_wake(DoeMetal *metal, DoeMetalWake wake, void *data);
// Blocks the calling thread. Only device shutdown uses it.
void doe_js_mtl_drain(DoeMetal *metal);

#ifdef __cplusplus
}
#endif
