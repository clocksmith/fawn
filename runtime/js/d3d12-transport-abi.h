/* SPDX-License-Identifier: MIT */
// The D3D12 calls that the JavaScript driver makes. JavaScript owns every decision; each function here is one step of
// the native API. Handles are 32-bit numbers, and 0 means failure with the reason in error().
#ifndef DOE_JS_D3D12_TRANSPORT_ABI_H
#define DOE_JS_D3D12_TRANSPORT_ABI_H
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct DoeD3D12 DoeD3D12;

DoeD3D12 *doe_js_d3d12_open(void);
void doe_js_d3d12_close(DoeD3D12 *dx);
const char *doe_js_d3d12_error(DoeD3D12 *dx);
uint32_t doe_js_d3d12_error_code(DoeD3D12 *dx); // the HRESULT of the last failure
int32_t doe_js_d3d12_release(DoeD3D12 *dx, uint32_t handle);

// Turns on the debug layer. Must come before device().
int32_t doe_js_d3d12_debug(DoeD3D12 *dx);
// Moves the oldest debug message out as text. Returns 0 when there is none.
uint32_t doe_js_d3d12_message(DoeD3D12 *dx, uint32_t device, uint8_t *text, uint32_t capacity);

// `preference` is a DXGI_GPU_PREFERENCE, or 3 for the WARP software adapter.
uint32_t doe_js_d3d12_adapter(DoeD3D12 *dx, uint32_t index, uint32_t preference);
// 12 words: vendor, device, subsystem, revision, flags, LUID low and high, driver version (4), feature level.
int32_t doe_js_d3d12_adapter_info(DoeD3D12 *dx, uint32_t adapter, uint32_t *words, uint8_t *name, uint32_t capacity);
uint32_t doe_js_d3d12_device(DoeD3D12 *dx, uint32_t adapter);
// CheckFeatureSupport. `words` is the feature's structure, in and out.
int32_t doe_js_d3d12_feature(DoeD3D12 *dx, uint32_t device, uint32_t feature, uint32_t *words, uint32_t count);

uint32_t doe_js_d3d12_queue(DoeD3D12 *dx, uint32_t device);
double doe_js_d3d12_timestamp_frequency(DoeD3D12 *dx, uint32_t queue);
uint32_t doe_js_d3d12_commands(DoeD3D12 *dx, uint32_t device); // an allocator and its list

uint32_t doe_js_d3d12_buffer(DoeD3D12 *dx, uint32_t device, double size, uint32_t heap, uint32_t flags);
int32_t doe_js_d3d12_write(DoeD3D12 *dx, uint32_t buffer, double offset, const uint8_t *bytes, uint32_t count);
int32_t doe_js_d3d12_read(DoeD3D12 *dx, uint32_t buffer, double offset, uint8_t *bytes, uint32_t count);
// dimension, format, width, height, depth or layers, mips, samples, flags, first state.
uint32_t doe_js_d3d12_texture(DoeD3D12 *dx, uint32_t device, const uint32_t *words);
uint32_t doe_js_d3d12_heap(DoeD3D12 *dx, uint32_t device, uint32_t type, uint32_t count, uint32_t is_visible);
int32_t doe_js_d3d12_describe(DoeD3D12 *dx, uint32_t device, const uint32_t *words, uint32_t count);
uint32_t doe_js_d3d12_query_heap(DoeD3D12 *dx, uint32_t device, uint32_t type, uint32_t count);

int32_t doe_js_d3d12_dxc(DoeD3D12 *dx, const uint8_t *path, uint32_t length);
// The loaded DXC's link time stamp, image size and checksum.
int32_t doe_js_d3d12_dxc_build(DoeD3D12 *dx, uint32_t *words);
// `options` are the DXC arguments, each ending in a zero byte.
uint32_t doe_js_d3d12_compile(DoeD3D12 *dx, const uint8_t *source, uint32_t length, const uint8_t *options, uint32_t options_length);
// The same on a worker thread. Returns the number of the job, or 0 when no thread can run it.
uint32_t doe_js_d3d12_compile_later(DoeD3D12 *dx, const uint8_t *source, uint32_t length, const uint8_t *options, uint32_t options_length);
int32_t doe_js_d3d12_job_ended(DoeD3D12 *dx, uint32_t job);
// The shader of a job, which is then forgotten. Waits for it if necessary.
uint32_t doe_js_d3d12_compiled(DoeD3D12 *dx, uint32_t job);
// The DXIL container of a shader, and a shader from such a container, which needs no DXC.
uint32_t doe_js_d3d12_shader_size(DoeD3D12 *dx, uint32_t shader);
int32_t doe_js_d3d12_shader_bytes(DoeD3D12 *dx, uint32_t shader, uint8_t *bytes, uint32_t count);
uint32_t doe_js_d3d12_shader(DoeD3D12 *dx, const uint8_t *bytes, uint32_t count);
uint32_t doe_js_d3d12_root_signature(DoeD3D12 *dx, uint32_t device, const uint32_t *words, uint32_t count);
uint32_t doe_js_d3d12_command_signature(DoeD3D12 *dx, uint32_t device, const uint32_t *words, uint32_t count);
uint32_t doe_js_d3d12_compute_pipeline(DoeD3D12 *dx, uint32_t device, uint32_t root, uint32_t shader);
uint32_t doe_js_d3d12_render_pipeline(DoeD3D12 *dx, uint32_t device, const uint32_t *words, uint32_t count);

// Replays `words` into the list of `commands`, runs it, and signals `serial`.
int32_t doe_js_d3d12_submit(DoeD3D12 *dx, uint32_t queue, uint32_t commands, const uint32_t *words, uint32_t count, double serial);
double doe_js_d3d12_completed(DoeD3D12 *dx);
// Writes why the device was lost and returns 1, or returns 0.
int32_t doe_js_d3d12_failed(DoeD3D12 *dx, uint8_t *reason, uint32_t capacity);
// Asks for one wake when `serial` completes. Returns 1 when it already has. Every job ends with a wake too.
int32_t doe_js_d3d12_arm(DoeD3D12 *dx, double serial);
void doe_js_d3d12_set_wake(DoeD3D12 *dx, void (*wake)(void *), void *data);
void doe_js_d3d12_drain(DoeD3D12 *dx);

#ifdef __cplusplus
}
#endif

#endif
