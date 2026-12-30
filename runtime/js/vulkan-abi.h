/* SPDX-License-Identifier: MIT */
/* Thin Vulkan 1.3 transport for the JavaScript driver. Each function forwards to one Vulkan call, or replays one
 * command per record. All decisions are made in JavaScript.
 *
 * Objects live in a table. JavaScript picks a slot number for each new object and passes slot numbers as handles.
 * Slot 0 is VK_NULL_HANDLE. Words are uint32_t; 64-bit values take two, low word first; floats keep their bits.
 * Functions return a VkResult, 0 for success. doe_js_vk_error names the call that failed last.
 *
 * One thread uses a transport, except that other threads may call doe_js_vk_completed, doe_js_vk_wait and
 * doe_js_vk_pipeline_make between doe_js_vk_device and doe_js_vk_close. A device has one queue and one timeline
 * semaphore that counts its submissions. */
#ifndef DOE_JS_VULKAN_ABI_H
#define DOE_JS_VULKAN_ABI_H
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif

typedef struct DoeVulkan DoeVulkan;

/* Object kinds and their words for doe_js_vk_create. */
enum {
    DOE_VK_NONE,
    DOE_VK_PIPELINE, /* made by the pipeline functions only */
    DOE_VK_SHADER, /* made by doe_js_vk_shader only */
    DOE_VK_PIPELINE_LAYOUT, /* set count, push constant bytes, push constant stages, set layouts */
    DOE_VK_SET_LAYOUT, /* binding count, then binding, descriptor type, stages */
    DOE_VK_DESCRIPTOR_POOL, /* largest set count, size count, then descriptor type, count */
    DOE_VK_SET, /* made by doe_js_vk_allocate_sets, freed with its pool */
    DOE_VK_VIEW, /* image, view type, format, aspects, base level, levels, base layer, layers, swizzle x4, usage */
    DOE_VK_SAMPLER, /* mag, min, mip filter, address u, v, w, compare enable, compare op, anisotropy (float, 0 off), lod range x2 */
    DOE_VK_QUERY_POOL, /* query type, count */
    DOE_VK_BUFFER, /* size x2, usage */
    DOE_VK_IMAGE, /* flags, type, format, width, height, depth, levels, layers, samples, usage, view format count, formats */
    DOE_VK_MEMORY, /* size x2, memory type, map (0 no, 1 coherent, 2 not coherent), dedicated buffer, dedicated image */
    DOE_VK_COMMAND_POOL, /* queue family */
    DOE_VK_COMMAND_BUFFER, /* command pool; freed with it */
    DOE_VK_KIND_COUNT
};

#define DOE_VK_ADAPTER_WORDS 192
#define DOE_VK_ADAPTER_LIMITS 64
#define DOE_VK_FEATURE_WORDS 2

DoeVulkan *doe_js_vk_open(void); /* NULL when this machine has no usable Vulkan loader or instance */
void doe_js_vk_close(DoeVulkan *vk); /* waits for the device, then destroys everything still in the table */
const char *doe_js_vk_error(DoeVulkan *vk);

/* Adapters. `words` and `limits` are described by vulkan-adapter.js, in the order adapter() in vulkan-abi.c writes. */
uint32_t doe_js_vk_adapter_count(DoeVulkan *vk);
int32_t doe_js_vk_adapter(DoeVulkan *vk, uint32_t index, uint32_t *words, double *limits, uint8_t *name, uint32_t name_bytes);
int32_t doe_js_vk_format(DoeVulkan *vk, uint32_t index, uint32_t format, uint32_t *words); /* with optimal tiling: features, sample counts, 3D */
int32_t doe_js_vk_device(DoeVulkan *vk, uint32_t index, uint32_t queue_family, const uint32_t *features);

/* Objects. */
int32_t doe_js_vk_reserve(DoeVulkan *vk, uint32_t slots);
int32_t doe_js_vk_create(DoeVulkan *vk, uint32_t kind, uint32_t slot, const uint32_t *words, uint32_t count);
void doe_js_vk_destroy(DoeVulkan *vk, const uint32_t *slots, uint32_t count);
int32_t doe_js_vk_shader(DoeVulkan *vk, uint32_t slot, const uint32_t *spirv, uint32_t count);
/* Pipelines. `kind` is a VkPipelineBindPoint. Compute words: layout, shader. Render words: see vulkan-pipelines-abi.c.
 * `names` holds the zero-terminated entry points. */
int32_t doe_js_vk_pipeline(DoeVulkan *vk, uint32_t slot, uint32_t kind, const uint32_t *words, uint32_t count, const uint8_t *names, uint32_t name_bytes);
/* The same in three steps, because drivers compile in the second. begin copies its arguments, and returns NULL when they
 * are wrong. Any thread may call make, while the layout and shaders exist. end frees `pipeline`, and drops what was made
 * when `slot` is 0. */
typedef struct DoeVulkanPipeline DoeVulkanPipeline;
DoeVulkanPipeline *doe_js_vk_pipeline_begin(DoeVulkan *vk, uint32_t kind, const uint32_t *words, uint32_t count, const uint8_t *names, uint32_t name_bytes);
void doe_js_vk_pipeline_make(DoeVulkanPipeline *pipeline);
int32_t doe_js_vk_pipeline_end(DoeVulkan *vk, DoeVulkanPipeline *pipeline, uint32_t slot);
int32_t doe_js_vk_allocate_sets(DoeVulkan *vk, uint32_t pool, uint32_t layout, const uint32_t *slots, uint32_t count);
/* Records of eight words: set, binding, descriptor type, resource, offset x2, size x2. A view or sampler uses no range. */
void doe_js_vk_write_sets(DoeVulkan *vk, const uint32_t *words, uint32_t count);

/* Memory. requirements: size x2, alignment x2, memory type bits, 1 when a dedicated allocation is wanted. */
void doe_js_vk_requirements(DoeVulkan *vk, uint32_t slot, uint32_t *words);
int32_t doe_js_vk_bind(DoeVulkan *vk, uint32_t slot, uint32_t memory, double offset);
/* These do nothing outside the mapped range. They flush and invalidate memory mapped as not coherent. */
void doe_js_vk_write(DoeVulkan *vk, uint32_t memory, double offset, const uint8_t *bytes, uint32_t length);
void doe_js_vk_read(DoeVulkan *vk, uint32_t memory, double offset, uint8_t *bytes, uint32_t length);
void doe_js_vk_zero(DoeVulkan *vk, uint32_t memory, double offset, double length);

/* Queue. submit begins `command_buffer`, replays the records of vulkan-stream-abi.c, ends it, and submits it so that
 * the timeline reaches `value` when it completes. Nothing is submitted when a call before that fails. */
int32_t doe_js_vk_submit(DoeVulkan *vk, uint32_t command_buffer, double value, const uint32_t *words, uint32_t count);
/* The two halves of submit, for a command buffer that runs many times, also while an earlier run is pending. */
int32_t doe_js_vk_record(DoeVulkan *vk, uint32_t command_buffer, const uint32_t *words, uint32_t count);
int32_t doe_js_vk_submit_recorded(DoeVulkan *vk, uint32_t command_buffer, double value);
double doe_js_vk_completed(DoeVulkan *vk); /* negative when the device is lost */
int32_t doe_js_vk_wait(DoeVulkan *vk, double value, double timeout_ns); /* 2 (VK_TIMEOUT) when the value is not reached */

#ifdef __cplusplus
}
#endif
#endif
