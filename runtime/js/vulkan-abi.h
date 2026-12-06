#pragma once
#include <vulkan/vulkan.h>

#ifdef __cplusplus
extern "C" {
#endif
VkResult doe_vk_instance(VkInstance *out);
void doe_vk_destroy_instance(VkInstance instance);
VkResult doe_vk_physical_devices(VkInstance instance, uint32_t *count, VkPhysicalDevice *out);
void doe_vk_properties(VkPhysicalDevice gpu, uint32_t *values, char *name);
void doe_vk_queue_families(VkPhysicalDevice gpu, uint32_t *count, VkQueueFamilyProperties *out);
uint32_t doe_vk_queue_family_stride(void);
uint32_t doe_vk_queue_family_flags(const VkQueueFamilyProperties *families, uint32_t index);
uint32_t doe_vk_memory_types(VkPhysicalDevice gpu, uint32_t *flags);
VkResult doe_vk_device(VkPhysicalDevice gpu, uint32_t family, VkDevice *out);
VkResult doe_vk_device_robust(VkPhysicalDevice gpu, uint32_t family, VkDevice *out);
void doe_vk_destroy_device(VkDevice device);
void doe_vk_queue(VkDevice device, uint32_t family, VkQueue *out);
VkResult doe_vk_buffer(VkDevice device, VkDeviceSize size, uint32_t usage, VkBuffer *out);
void doe_vk_destroy_buffer(VkDevice device, VkBuffer buffer);
void doe_vk_requirements(VkDevice device, VkBuffer buffer, VkDeviceSize *size, uint32_t *bits);
VkResult doe_vk_allocate(VkDevice device, VkDeviceSize size, uint32_t type, VkDeviceMemory *out);
void doe_vk_free(VkDevice device, VkDeviceMemory memory);
VkResult doe_vk_bind(VkDevice device, VkBuffer buffer, VkDeviceMemory memory);
VkResult doe_vk_map(VkDevice device, VkDeviceMemory memory, VkDeviceSize size, void **out);
void doe_vk_unmap(VkDevice device, VkDeviceMemory memory);
VkResult doe_vk_pool(VkDevice device, uint32_t family, VkCommandPool *out);
void doe_vk_destroy_pool(VkDevice device, VkCommandPool pool);
VkResult doe_vk_command(VkDevice device, VkCommandPool pool, VkCommandBuffer *out);
void doe_vk_free_command(VkDevice device, VkCommandPool pool, VkCommandBuffer command);
VkResult doe_vk_begin(VkCommandBuffer command);
void doe_vk_copy(VkCommandBuffer command, VkBuffer src, VkBuffer dst,
                 VkDeviceSize src_offset, VkDeviceSize dst_offset, VkDeviceSize size);
void doe_vk_barrier(VkCommandBuffer command, uint32_t src_stage, uint32_t dst_stage,
                    uint32_t src_access, uint32_t dst_access);
VkResult doe_vk_end(VkCommandBuffer command);
VkResult doe_vk_fence(VkDevice device, VkFence *out);
void doe_vk_destroy_fence(VkDevice device, VkFence fence);
VkResult doe_vk_submit(VkQueue queue, VkCommandBuffer command, VkFence fence);
VkResult doe_vk_status(VkDevice device, VkFence fence);
VkResult doe_vk_shader(VkDevice device, const uint32_t *words, size_t bytes, VkShaderModule *out);
void doe_vk_destroy_shader(VkDevice device, VkShaderModule shader);
VkResult doe_vk_set_layout(VkDevice device, const uint32_t *entries, uint32_t count, VkDescriptorSetLayout *out);
void doe_vk_destroy_set_layout(VkDevice device, VkDescriptorSetLayout layout);
VkResult doe_vk_pipeline_layout(VkDevice device, const VkDescriptorSetLayout *sets,
                                uint32_t count, VkPipelineLayout *out);
void doe_vk_destroy_pipeline_layout(VkDevice device, VkPipelineLayout layout);
VkResult doe_vk_compute_pipeline(VkDevice device, VkShaderModule shader, const char *entry,
                                 VkPipelineLayout layout, VkPipeline *out);
void doe_vk_destroy_pipeline(VkDevice device, VkPipeline pipeline);
VkResult doe_vk_descriptor_pool(VkDevice device, uint32_t sets, const uint32_t *sizes, uint32_t count,
                                VkDescriptorPool *out);
void doe_vk_destroy_descriptor_pool(VkDevice device, VkDescriptorPool pool);
VkResult doe_vk_sets(VkDevice device, VkDescriptorPool pool, const VkDescriptorSetLayout *layouts,
                     uint32_t count, VkDescriptorSet *sets);
void doe_vk_write_buffer(VkDevice device, VkDescriptorSet set, uint32_t binding, uint32_t type,
                         VkBuffer buffer, VkDeviceSize offset, VkDeviceSize size);
void doe_vk_write_image(VkDevice device, VkDescriptorSet set, uint32_t binding, uint32_t type,
                        VkImageView view, VkSampler sampler);
void doe_vk_bind_pipeline(VkCommandBuffer cmd, uint32_t point, VkPipeline pipeline);
void doe_vk_bind_sets(VkCommandBuffer cmd, uint32_t point, VkPipelineLayout layout, uint32_t first,
                      const VkDescriptorSet *sets, uint32_t count, const uint32_t *offsets, uint32_t offsetCount);
void doe_vk_dispatch(VkCommandBuffer cmd, uint32_t x, uint32_t y, uint32_t z);
uint32_t doe_vk_features(VkPhysicalDevice gpu);
uint32_t doe_vk_format_features(VkPhysicalDevice gpu, uint32_t format);
VkResult doe_vk_texture_image(VkDevice device, const uint32_t *desc, VkImage *out);
VkResult doe_vk_image_supported(VkPhysicalDevice gpu, const uint32_t *desc);
void doe_vk_destroy_image(VkDevice device, VkImage image);
void doe_vk_image_requirements(VkDevice device, VkImage image, uint64_t *size, uint32_t *bits);
VkResult doe_vk_bind_image(VkDevice device, VkImage image, VkDeviceMemory memory);
VkResult doe_vk_texture_view(VkDevice device, VkImage image, const uint32_t *desc, VkImageView *out);
void doe_vk_destroy_view(VkDevice device, VkImageView view);
VkResult doe_vk_texture_sampler(VkDevice device, const uint32_t *desc, const float *lod, VkSampler *out);
void doe_vk_destroy_sampler(VkDevice device, VkSampler sampler);
void doe_vk_subresource_barrier(VkCommandBuffer command, VkImage image, const uint32_t *desc);
void doe_vk_clear_image(VkCommandBuffer command, VkImage image, const uint32_t *range);
void doe_vk_copy_buffer_image(VkCommandBuffer command, VkBuffer buffer, VkImage image,
                              uint32_t upload, const uint32_t *desc);
VkResult doe_vk_graphics_pass(VkDevice device, const uint32_t *attachments, uint32_t count,
                              const uint32_t *refs, uint32_t colors, VkRenderPass *out);
void doe_vk_destroy_render_pass(VkDevice device, VkRenderPass pass);
VkResult doe_vk_framebuffer_views(VkDevice device, VkRenderPass pass, const VkImageView *views, uint32_t count,
                                  uint32_t width, uint32_t height, VkFramebuffer *out);
void doe_vk_destroy_framebuffer(VkDevice device, VkFramebuffer framebuffer);
void doe_vk_begin_pass(VkCommandBuffer command, VkRenderPass pass, VkFramebuffer framebuffer,
                       uint32_t width, uint32_t height, const uint32_t *clears, uint32_t count);
void doe_vk_end_render(VkCommandBuffer command);
VkResult doe_vk_graphics_pipeline(VkDevice device, const VkShaderModule *modules, const char *names,
                                  VkPipelineLayout layout, VkRenderPass pass,
                                  const uint32_t *state, uint32_t length, VkPipeline *out);
void doe_vk_vertex_buffer(VkCommandBuffer command, uint32_t slot, VkBuffer buffer, VkDeviceSize offset);
void doe_vk_index_buffer(VkCommandBuffer command, VkBuffer buffer, VkDeviceSize offset, uint32_t type);
void doe_vk_draw(VkCommandBuffer command, uint32_t vertices, uint32_t instances, uint32_t first, uint32_t base);
void doe_vk_draw_indexed(VkCommandBuffer command, uint32_t indices, uint32_t instances, uint32_t first,
                         int32_t vertex, uint32_t base);
void doe_vk_draw_indirect(VkCommandBuffer command, VkBuffer buffer, VkDeviceSize offset, uint32_t indexed);
void doe_vk_viewport(VkCommandBuffer command, const float *v);
void doe_vk_scissor(VkCommandBuffer command, const uint32_t *r);
void doe_vk_blend_constants(VkCommandBuffer command, const float *c);
void doe_vk_stencil_reference(VkCommandBuffer command, uint32_t reference);
#ifdef __cplusplus
}
#endif
