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
VkResult doe_vk_set_layout(VkDevice device, const uint32_t *indices, uint32_t count, VkDescriptorSetLayout *out);
void doe_vk_destroy_set_layout(VkDevice device, VkDescriptorSetLayout layout);
VkResult doe_vk_pipeline_layout(VkDevice device, const VkDescriptorSetLayout *sets,
                                uint32_t count, VkPipelineLayout *out);
void doe_vk_destroy_pipeline_layout(VkDevice device, VkPipelineLayout layout);
VkResult doe_vk_compute_pipeline(VkDevice device, VkShaderModule shader, const char *entry,
                                 VkPipelineLayout layout, VkPipeline *out);
void doe_vk_destroy_pipeline(VkDevice device, VkPipeline pipeline);
VkResult doe_vk_descriptor_pool(VkDevice device, uint32_t sets, uint32_t buffers, VkDescriptorPool *out);
void doe_vk_destroy_descriptor_pool(VkDevice device, VkDescriptorPool pool);
VkResult doe_vk_sets(VkDevice device, VkDescriptorPool pool, const VkDescriptorSetLayout *layouts,
                     uint32_t count, VkDescriptorSet *sets);
void doe_vk_storage(VkDevice device, VkDescriptorSet set, uint32_t binding, VkBuffer buffer, VkDeviceSize size);
void doe_vk_bind_pipeline(VkCommandBuffer cmd, VkPipeline pipeline);
void doe_vk_bind_sets(VkCommandBuffer cmd, VkPipelineLayout layout, const VkDescriptorSet *sets, uint32_t count);
void doe_vk_dispatch(VkCommandBuffer cmd, uint32_t x, uint32_t y, uint32_t z);
VkResult doe_vk_render_image(VkDevice, uint32_t width, uint32_t height, uint32_t usage, VkImage*);
VkResult doe_vk_render_pass(VkDevice, uint32_t load, uint32_t store, uint32_t layout, VkRenderPass*);
void doe_vk_destroy_render_pass(VkDevice, VkRenderPass);
VkResult doe_vk_framebuffer(VkDevice, VkRenderPass, VkImageView, uint32_t width, uint32_t height, VkFramebuffer*);
void doe_vk_destroy_framebuffer(VkDevice, VkFramebuffer);
void doe_vk_begin_render(VkCommandBuffer, VkRenderPass, VkFramebuffer, uint32_t width, uint32_t height, const float color[4]);
void doe_vk_end_render(VkCommandBuffer);
VkResult doe_vk_image(VkDevice, uint32_t, uint32_t, VkImage*);
void doe_vk_destroy_image(VkDevice, VkImage);
void doe_vk_image_requirements(VkDevice, VkImage, uint64_t*, uint32_t*);
VkResult doe_vk_bind_image(VkDevice, VkImage, VkDeviceMemory);
VkResult doe_vk_image_view(VkDevice, VkImage, VkImageView*);
void doe_vk_destroy_view(VkDevice, VkImageView);
VkResult doe_vk_sampler(VkDevice, VkSampler*);
void doe_vk_destroy_sampler(VkDevice, VkSampler);
void doe_vk_image_barrier(VkCommandBuffer,VkImage,uint32_t,uint32_t,uint32_t,uint32_t,uint32_t,uint32_t);
void doe_vk_clear_color(VkCommandBuffer,VkImage);
void doe_vk_buffer_to_image(VkCommandBuffer,VkBuffer,VkImage,uint64_t,uint32_t,uint32_t,uint32_t,uint32_t,uint32_t);
void doe_vk_image_to_buffer(VkCommandBuffer,VkBuffer,VkImage,uint64_t,uint32_t,uint32_t,uint32_t,uint32_t,uint32_t);
#ifdef __cplusplus
}
#endif
