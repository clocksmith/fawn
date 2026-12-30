/* SPDX-License-Identifier: MIT */
/* Replays command records: one Vulkan command each, in order. Included by vulkan-abi.c.
 * A record is its opcode, its operands, then for some opcodes a counted tail. vulkan-stream.js writes them. */
#include "vulkan-internal-abi.h"

enum {
    OP_NONE,
    OP_BARRIER, /* source stages, source access, destination stages, destination access */
    OP_IMAGE_BARRIER, /* as OP_BARRIER, then old layout, image, aspects; every level and layer goes to GENERAL */
    OP_FILL, /* buffer, offset x2, size x2, value */
    OP_COPY_BUFFER, /* source, offset x2, destination, offset x2, size x2 */
    OP_BUFFER_TO_IMAGE, /* buffer, offset x2, row length, image height, image, region (REGION words), extent x3 */
    OP_IMAGE_TO_BUFFER, /* the same */
    OP_COPY_IMAGE, /* image, region, image, region, extent x3 */
    OP_CLEAR_COLOR, /* image, base level, levels, base layer, layers, value x4 */
    OP_CLEAR_DEPTH_STENCIL, /* image, base level, levels, base layer, layers, aspects, depth, stencil */
    OP_BIND_PIPELINE, /* bind point, pipeline */
    OP_BIND_SET, /* bind point, layout, index, set, offset count, offsets */
    OP_PUSH_CONSTANTS, /* layout, stages, byte offset, word count, words */
    OP_DISPATCH, /* x, y, z */
    OP_DISPATCH_INDIRECT, /* buffer, offset x2 */
    OP_BEGIN_RENDERING, /* width, height, color count, has depth, has stencil, attachments (ATTACHMENT words): colors, depth, stencil */
    OP_END_RENDERING,
    OP_VERTEX_BUFFER, /* slot, buffer, offset x2, size x2 */
    OP_INDEX_BUFFER, /* buffer, offset x2, size x2, index type */
    OP_DRAW, /* vertices, instances, first vertex, first instance */
    OP_DRAW_INDEXED, /* indices, instances, first index, base vertex, first instance */
    OP_DRAW_INDIRECT, /* buffer, offset x2 */
    OP_DRAW_INDEXED_INDIRECT, /* buffer, offset x2 */
    OP_VIEWPORT, /* x, y, width, height, near, far as floats */
    OP_SCISSOR, /* x, y, width, height */
    OP_BLEND_CONSTANT, /* four floats */
    OP_STENCIL_REFERENCE, /* reference */
    OP_BEGIN_QUERY, /* pool, index */
    OP_END_QUERY, /* pool, index */
    OP_RESET_QUERIES, /* pool, first, count */
    OP_TIMESTAMP, /* stage, pool, index */
    OP_COPY_QUERIES, /* pool, first, count, buffer, offset x2; 64-bit values */
    OP_COUNT
};
enum { REGION = 7, /* aspect, level, base layer, layers, x, y, z */
    ATTACHMENT = 8 /* view, resolve view, load op, store op, value x4 (depth: a float, stencil: an integer) */ };

static const uint8_t operand_counts[OP_COUNT] = {0, 4, 7, 6, 8, 6 + REGION + 3, 6 + REGION + 3, 2 * (1 + REGION) + 3, 9, 8, 2, 5, 4, 3, 3, 5, 0, 6, 6, 4, 5,
    3, 3, 6, 4, 4, 1, 2, 2, 3, 3, 6};

static VkImageSubresourceLayers layers_of(const uint32_t *w) { return (VkImageSubresourceLayers){w[0], w[1], w[2], w[3]}; }
static VkOffset3D offset_of(const uint32_t *w) { return (VkOffset3D){(int32_t)w[4], (int32_t)w[5], (int32_t)w[6]}; }

static VkBufferImageCopy buffer_image_copy(const uint32_t *w) {
    return (VkBufferImageCopy){.bufferOffset = wide(w + 1), .bufferRowLength = w[3], .bufferImageHeight = w[4],
        .imageSubresource = layers_of(w + 6), .imageOffset = offset_of(w + 6), .imageExtent = {w[6 + REGION], w[7 + REGION], w[8 + REGION]}};
}

static VkRenderingAttachmentInfo attachment_of(DoeVulkan *vk, const uint32_t *w, bool is_color, bool resolves_average) {
    VkRenderingAttachmentInfo info = {.sType = VK_STRUCTURE_TYPE_RENDERING_ATTACHMENT_INFO, .imageView = HANDLE(VkImageView, w[0]),
        .imageLayout = VK_IMAGE_LAYOUT_GENERAL, .resolveImageView = HANDLE(VkImageView, w[1]), .resolveImageLayout = VK_IMAGE_LAYOUT_GENERAL,
        .resolveMode = w[1] && resolves_average ? VK_RESOLVE_MODE_AVERAGE_BIT : VK_RESOLVE_MODE_NONE,
        .loadOp = (VkAttachmentLoadOp)w[2], .storeOp = (VkAttachmentStoreOp)w[3]};
    if (is_color) memcpy(&info.clearValue.color, w + 4, sizeof info.clearValue.color);
    else info.clearValue.depthStencil = (VkClearDepthStencilValue){real(w[4]), w[4]};
    return info;
}

static void begin_rendering(DoeVulkan *vk, VkCommandBuffer commands, const uint32_t *w) {
    VkRenderingAttachmentInfo colors[MAX_COLOR_ATTACHMENTS], depth, stencil;
    const uint32_t *a = w + 5;
    for (uint32_t i = 0; i < w[2]; ++i, a += ATTACHMENT) colors[i] = attachment_of(vk, a, true, true);
    if (w[3]) { depth = attachment_of(vk, a, false, false); a += ATTACHMENT; }
    if (w[4]) stencil = attachment_of(vk, a, false, false);
    const VkRenderingInfo info = {.sType = VK_STRUCTURE_TYPE_RENDERING_INFO, .renderArea = {.extent = {w[0], w[1]}}, .layerCount = 1,
        .colorAttachmentCount = w[2], .pColorAttachments = colors, .pDepthAttachment = w[3] ? &depth : NULL, .pStencilAttachment = w[4] ? &stencil : NULL};
    vk->CmdBeginRendering(commands, &info);
}

/* Words after the fixed operands, or -1 when the counts are out of bounds. */
static int64_t tail_length(uint32_t op, const uint32_t *w) {
    switch (op) {
    case OP_BIND_SET: return w[4] <= MAX_DYNAMIC_OFFSETS ? (int64_t)w[4] : -1;
    case OP_PUSH_CONSTANTS: return w[3] <= MAX_PUSH_WORDS ? (int64_t)w[3] : -1;
    case OP_BEGIN_RENDERING: return w[2] <= MAX_COLOR_ATTACHMENTS ? (int64_t)(w[2] + (w[3] != 0) + (w[4] != 0)) * ATTACHMENT : -1;
    default: return 0;
    }
}

/* `w` and `last` are operands of OP_INDEX_BUFFER; `last` is NULL for the first in a command buffer. */
static void bind_index_buffer(DoeVulkan *vk, VkCommandBuffer commands, const uint32_t *w, const uint32_t *last) {
    const VkBuffer buffer = HANDLE(VkBuffer, w[0]);
    const VkIndexType type = (VkIndexType)w[5];
    if (!vk->has_index_buffer_size) {
        vk->CmdBindIndexBuffer(commands, buffer, wide(w + 1), type);
        return;
    }
    /* Mesa's Intel driver before 24.3 keeps the old size when nothing else changes. The other type makes it look. */
    if (last && w[0] == last[0] && w[1] == last[1] && w[2] == last[2] && w[5] == last[5] && (w[3] != last[3] || w[4] != last[4]))
        vk->CmdBindIndexBuffer(commands, buffer, 0, type == VK_INDEX_TYPE_UINT16 ? VK_INDEX_TYPE_UINT32 : VK_INDEX_TYPE_UINT16);
    vk->CmdBindIndexBuffer2(commands, buffer, wide(w + 1), wide(w + 3), type);
}

static int32_t replay(DoeVulkan *vk, VkCommandBuffer commands, const uint32_t *words, uint32_t count) {
    const uint32_t *last_index = NULL;
    for (uint32_t i = 0; i < count;) {
        const uint32_t op = words[i];
        if (op == OP_NONE || op >= OP_COUNT || count - i - 1 < operand_counts[op]) return malformed(vk, "command stream opcode");
        const uint32_t *w = words + i + 1;
        const int64_t tail = tail_length(op, w);
        if (tail < 0 || (int64_t)count - i - 1 - operand_counts[op] < tail) return malformed(vk, "command stream length");
        i += 1 + operand_counts[op] + (uint32_t)tail;
        switch (op) {
        case OP_BARRIER: {
            const VkMemoryBarrier barrier = {.sType = VK_STRUCTURE_TYPE_MEMORY_BARRIER, .srcAccessMask = w[1], .dstAccessMask = w[3]};
            vk->CmdPipelineBarrier(commands, w[0], w[2], 0, 1, &barrier, 0, NULL, 0, NULL);
            break;
        }
        case OP_IMAGE_BARRIER: {
            const VkImageMemoryBarrier barrier = {.sType = VK_STRUCTURE_TYPE_IMAGE_MEMORY_BARRIER, .srcAccessMask = w[1], .dstAccessMask = w[3],
                .oldLayout = (VkImageLayout)w[4], .newLayout = VK_IMAGE_LAYOUT_GENERAL, .srcQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED,
                .dstQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED, .image = HANDLE(VkImage, w[5]),
                .subresourceRange = {w[6], 0, VK_REMAINING_MIP_LEVELS, 0, VK_REMAINING_ARRAY_LAYERS}};
            vk->CmdPipelineBarrier(commands, w[0], w[2], 0, 0, NULL, 0, NULL, 1, &barrier);
            break;
        }
        case OP_FILL: vk->CmdFillBuffer(commands, HANDLE(VkBuffer, w[0]), wide(w + 1), wide(w + 3), w[5]); break;
        case OP_COPY_BUFFER: {
            const VkBufferCopy region = {wide(w + 1), wide(w + 4), wide(w + 6)};
            vk->CmdCopyBuffer(commands, HANDLE(VkBuffer, w[0]), HANDLE(VkBuffer, w[3]), 1, &region);
            break;
        }
        case OP_BUFFER_TO_IMAGE: {
            const VkBufferImageCopy region = buffer_image_copy(w);
            vk->CmdCopyBufferToImage(commands, HANDLE(VkBuffer, w[0]), HANDLE(VkImage, w[5]), VK_IMAGE_LAYOUT_GENERAL, 1, &region);
            break;
        }
        case OP_IMAGE_TO_BUFFER: {
            const VkBufferImageCopy region = buffer_image_copy(w);
            vk->CmdCopyImageToBuffer(commands, HANDLE(VkImage, w[5]), VK_IMAGE_LAYOUT_GENERAL, HANDLE(VkBuffer, w[0]), 1, &region);
            break;
        }
        case OP_COPY_IMAGE: {
            const uint32_t *d = w + 1 + REGION, *e = d + 1 + REGION;
            const VkImageCopy region = {layers_of(w + 1), offset_of(w + 1), layers_of(d + 1), offset_of(d + 1), {e[0], e[1], e[2]}};
            vk->CmdCopyImage(commands, HANDLE(VkImage, w[0]), VK_IMAGE_LAYOUT_GENERAL, HANDLE(VkImage, d[0]), VK_IMAGE_LAYOUT_GENERAL, 1, &region);
            break;
        }
        case OP_CLEAR_COLOR: {
            const VkImageSubresourceRange range = {VK_IMAGE_ASPECT_COLOR_BIT, w[1], w[2], w[3], w[4]};
            VkClearColorValue value;
            memcpy(&value, w + 5, sizeof value);
            vk->CmdClearColorImage(commands, HANDLE(VkImage, w[0]), VK_IMAGE_LAYOUT_GENERAL, &value, 1, &range);
            break;
        }
        case OP_CLEAR_DEPTH_STENCIL: {
            const VkImageSubresourceRange range = {w[5], w[1], w[2], w[3], w[4]};
            const VkClearDepthStencilValue value = {real(w[6]), w[7]};
            vk->CmdClearDepthStencilImage(commands, HANDLE(VkImage, w[0]), VK_IMAGE_LAYOUT_GENERAL, &value, 1, &range);
            break;
        }
        case OP_BIND_PIPELINE: vk->CmdBindPipeline(commands, (VkPipelineBindPoint)w[0], HANDLE(VkPipeline, w[1])); break;
        case OP_BIND_SET: {
            const VkDescriptorSet set = HANDLE(VkDescriptorSet, w[3]);
            vk->CmdBindDescriptorSets(commands, (VkPipelineBindPoint)w[0], HANDLE(VkPipelineLayout, w[1]), w[2], 1, &set, w[4], w + 5);
            break;
        }
        case OP_PUSH_CONSTANTS: vk->CmdPushConstants(commands, HANDLE(VkPipelineLayout, w[0]), w[1], w[2], w[3] * 4, w + 4); break;
        case OP_DISPATCH: vk->CmdDispatch(commands, w[0], w[1], w[2]); break;
        case OP_DISPATCH_INDIRECT: vk->CmdDispatchIndirect(commands, HANDLE(VkBuffer, w[0]), wide(w + 1)); break;
        case OP_BEGIN_RENDERING: begin_rendering(vk, commands, w); break;
        case OP_END_RENDERING: vk->CmdEndRendering(commands); break;
        case OP_VERTEX_BUFFER: {
            const VkBuffer buffer = HANDLE(VkBuffer, w[1]);
            const VkDeviceSize offset = wide(w + 2), size = wide(w + 4);
            vk->CmdBindVertexBuffers2(commands, w[0], 1, &buffer, &offset, &size, NULL);
            break;
        }
        case OP_INDEX_BUFFER:
            bind_index_buffer(vk, commands, w, last_index);
            last_index = w;
            break;
        case OP_DRAW: vk->CmdDraw(commands, w[0], w[1], w[2], w[3]); break;
        case OP_DRAW_INDEXED: vk->CmdDrawIndexed(commands, w[0], w[1], w[2], (int32_t)w[3], w[4]); break;
        case OP_DRAW_INDIRECT: vk->CmdDrawIndirect(commands, HANDLE(VkBuffer, w[0]), wide(w + 1), 1, 0); break;
        case OP_DRAW_INDEXED_INDIRECT: vk->CmdDrawIndexedIndirect(commands, HANDLE(VkBuffer, w[0]), wide(w + 1), 1, 0); break;
        case OP_VIEWPORT: {
            const VkViewport viewport = {real(w[0]), real(w[1]), real(w[2]), real(w[3]), real(w[4]), real(w[5])};
            vk->CmdSetViewport(commands, 0, 1, &viewport);
            break;
        }
        case OP_SCISSOR: {
            const VkRect2D scissor = {{(int32_t)w[0], (int32_t)w[1]}, {w[2], w[3]}};
            vk->CmdSetScissor(commands, 0, 1, &scissor);
            break;
        }
        case OP_BLEND_CONSTANT: {
            const float color[4] = {real(w[0]), real(w[1]), real(w[2]), real(w[3])};
            vk->CmdSetBlendConstants(commands, color);
            break;
        }
        case OP_STENCIL_REFERENCE: vk->CmdSetStencilReference(commands, VK_STENCIL_FACE_FRONT_AND_BACK, w[0]); break;
        case OP_BEGIN_QUERY: vk->CmdBeginQuery(commands, HANDLE(VkQueryPool, w[0]), w[1], 0); break;
        case OP_END_QUERY: vk->CmdEndQuery(commands, HANDLE(VkQueryPool, w[0]), w[1]); break;
        case OP_RESET_QUERIES: vk->CmdResetQueryPool(commands, HANDLE(VkQueryPool, w[0]), w[1], w[2]); break;
        case OP_TIMESTAMP: vk->CmdWriteTimestamp(commands, (VkPipelineStageFlagBits)w[0], HANDLE(VkQueryPool, w[1]), w[2]); break;
        case OP_COPY_QUERIES:
            vk->CmdCopyQueryPoolResults(commands, HANDLE(VkQueryPool, w[0]), w[1], w[2], HANDLE(VkBuffer, w[3]), wide(w + 4), sizeof(uint64_t),
                VK_QUERY_RESULT_64_BIT | VK_QUERY_RESULT_WAIT_BIT);
            break;
        default: return malformed(vk, "command stream opcode");
        }
    }
    return VK_SUCCESS;
}
