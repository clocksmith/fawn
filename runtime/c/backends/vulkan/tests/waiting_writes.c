/* SPDX-License-Identifier: MIT */
#include "../src/internal.h"
#include <assert.h>
#include <stdio.h>

/* Waiting host writes against a small software queue. It runs a submission only
 * when the test completes it, so staging that is reused too early shows, and it
 * refuses copies that overlap without a barrier between them. */
enum { MAX_OBJECTS = 4096, MAX_OPS = 2048, MAX_COMMANDS = 256, MAX_QUEUED = 64, SIZE = 65536, BUFFERS = 4 };
typedef struct operation {
    enum { OP_BARRIER, OP_COPY, OP_FILL } kind;
    uint64_t source, destination;
    VkBufferCopy region;
} operation;
typedef struct recorded { operation ops[MAX_OPS]; size_t count, barriers, copies; } recorded;
static struct {
    uint8_t *memory[MAX_OBJECTS], *data[MAX_OBJECTS];
    uint64_t objects;
    recorded *commands[MAX_COMMANDS];
    uint64_t command_count;
    struct { recorded *work; uint64_t fence; } queue[MAX_QUEUED];
    size_t queued;
    bool fence_done[MAX_OBJECTS];
    unsigned submits;
    VkResult end_result, submit_result, memory_result;
} gpu;

static uint64_t object(void) { assert(gpu.objects + 1 < MAX_OBJECTS); return ++gpu.objects; }

static VkResult create_buffer(VkDevice d, const VkBufferCreateInfo *i, const VkAllocationCallbacks *a, VkBuffer *out) {
    (void)d; (void)i; (void)a; *out = object(); return 0;
}
static void destroy_buffer(VkDevice d, VkBuffer b, const VkAllocationCallbacks *a) { (void)d; (void)a; gpu.data[b] = NULL; }
static void requirements(VkDevice d, VkBuffer b, VkMemoryRequirements *out) {
    (void)d; (void)b; *out = (VkMemoryRequirements){ .size = 1u << 20, .alignment = 16, .memoryTypeBits = 1 };
}
static VkResult allocate_memory(VkDevice d, const VkMemoryAllocateInfo *i, const VkAllocationCallbacks *a, VkDeviceMemory *out) {
    (void)d; (void)a;
    if (gpu.memory_result != 0) return gpu.memory_result;
    *out = object();
    gpu.memory[*out] = calloc(1, (size_t)i->allocationSize);
    assert(gpu.memory[*out]);
    return 0;
}
static void free_memory(VkDevice d, VkDeviceMemory m, const VkAllocationCallbacks *a) { (void)d; (void)a; free(gpu.memory[m]); gpu.memory[m] = NULL; }
static VkResult bind_memory(VkDevice d, VkBuffer b, VkDeviceMemory m, uint64_t offset) { (void)d; gpu.data[b] = gpu.memory[m] + offset; return 0; }
static VkResult map_memory(VkDevice d, VkDeviceMemory m, uint64_t offset, uint64_t size, VkFlags f, void **out) {
    (void)d; (void)size; (void)f; *out = gpu.memory[m] + offset; return 0;
}
static void unmap_memory(VkDevice d, VkDeviceMemory m) { (void)d; (void)m; }

static VkResult create_pool(VkDevice d, const VkCommandPoolCreateInfo *i, const VkAllocationCallbacks *a, VkCommandPool *out) {
    (void)d; (void)i; (void)a; *out = object(); return 0;
}
static void destroy_pool(VkDevice d, VkCommandPool p, const VkAllocationCallbacks *a) { (void)d; (void)p; (void)a; }
static VkResult reset_pool(VkDevice d, VkCommandPool p, VkFlags f) { (void)d; (void)p; (void)f; return 0; }
static VkResult allocate_commands(VkDevice d, const VkCommandBufferAllocateInfo *i, VkCommandBuffer *out) {
    (void)d; (void)i;
    assert(gpu.command_count + 1 < MAX_COMMANDS);
    gpu.commands[++gpu.command_count] = calloc(1, sizeof(recorded));
    *out = (VkCommandBuffer)(uintptr_t)gpu.command_count;
    return 0;
}
static recorded *work(VkCommandBuffer c) { return gpu.commands[(uintptr_t)c]; }
static VkResult begin(VkCommandBuffer c, const VkCommandBufferBeginInfo *i) { (void)i; *work(c) = (recorded){0}; return 0; }
static VkResult end(VkCommandBuffer c) { (void)c; return gpu.end_result; }
static void put(VkCommandBuffer c, operation op) { assert(work(c)->count < MAX_OPS); work(c)->ops[work(c)->count++] = op; }
static void barrier(VkCommandBuffer c, VkFlags s, VkFlags t, VkFlags f, uint32_t memory, const void *m,
    uint32_t buffers, const void *b, uint32_t images, const void *i) {
    (void)s; (void)t; (void)f; (void)memory; (void)m; (void)buffers; (void)b; (void)images; (void)i;
    put(c, (operation){ .kind = OP_BARRIER });
    ++work(c)->barriers;
}
static void copy_buffer(VkCommandBuffer c, VkBuffer source, VkBuffer destination, uint32_t count, const VkBufferCopy *regions) {
    assert(count != 0);
    for (uint32_t i = 0; i < count; ++i) put(c, (operation){ OP_COPY, source, destination, regions[i] });
    ++work(c)->copies;
}
static void fill_buffer(VkCommandBuffer c, VkBuffer b, uint64_t offset, uint64_t size, uint32_t value) {
    assert(value == 0);
    put(c, (operation){ OP_FILL, 0, b, { 0, offset, size } });
}

static VkResult create_fence(VkDevice d, const VkFenceCreateInfo *i, const VkAllocationCallbacks *a, VkFence *out) {
    (void)d; (void)i; (void)a; *out = object(); return 0;
}
static void destroy_fence(VkDevice d, VkFence f, const VkAllocationCallbacks *a) { (void)d; (void)f; (void)a; }
static VkResult reset_fences(VkDevice d, uint32_t n, const VkFence *f) { (void)d; assert(n == 1); gpu.fence_done[*f] = false; return 0; }
static VkResult fence_status(VkDevice d, VkFence f) { (void)d; return gpu.fence_done[f] ? 0 : 1; }
static VkResult submit(VkQueue q, uint32_t n, const VkSubmitInfo *i, VkFence f) {
    (void)q;
    assert(n == 1 && i->commandBufferCount == 1 && gpu.queued < MAX_QUEUED);
    if (gpu.submit_result != 0) return gpu.submit_result;
    gpu.queue[gpu.queued].work = work(i->pCommandBuffers[0]);
    gpu.queue[gpu.queued++].fence = f;
    ++gpu.submits;
    return 0;
}
static void run_oldest(void) {
    assert(gpu.queued != 0);
    const recorded *r = gpu.queue[0].work;
    size_t since = 0;
    for (size_t i = 0; i < r->count; ++i) {
        const operation *op = &r->ops[i];
        if (op->kind == OP_BARRIER) { since = i + 1; continue; }
        for (size_t j = since; j < i; ++j) {
            const operation *earlier = &r->ops[j];
            assert(earlier->destination != op->destination ||
                op->region.dstOffset >= earlier->region.dstOffset + earlier->region.size ||
                earlier->region.dstOffset >= op->region.dstOffset + op->region.size);
        }
        uint8_t *to = gpu.data[op->destination] + op->region.dstOffset;
        if (op->kind == OP_FILL) memset(to, 0, (size_t)op->region.size);
        else memcpy(to, gpu.data[op->source] + op->region.srcOffset, (size_t)op->region.size);
    }
    gpu.fence_done[gpu.queue[0].fence] = true;
    memmove(gpu.queue, gpu.queue + 1, --gpu.queued * sizeof(gpu.queue[0]));
}
static VkResult idle(VkQueue q) { (void)q; while (gpu.queued) run_oldest(); return 0; }

static doe_vk_context context(void) {
    doe_vk_context value = { .references = 1, .queue = (VkQueue)(uintptr_t)1, .device = (VkDevice)(uintptr_t)1 };
    value.memory.memoryTypeCount = 1;
    value.memory.memoryTypes[0].propertyFlags = VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT |
        VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT;
    value.memory.memoryHeapCount = 1;
    value.memory.memoryHeaps[0].size = UINT64_C(1) << 32;
    value.vk = (doe_vk_functions){
        .vkCreateBuffer = create_buffer, .vkDestroyBuffer = destroy_buffer, .vkGetBufferMemoryRequirements = requirements,
        .vkAllocateMemory = allocate_memory, .vkFreeMemory = free_memory, .vkBindBufferMemory = bind_memory,
        .vkMapMemory = map_memory, .vkUnmapMemory = unmap_memory, .vkCreateCommandPool = create_pool,
        .vkDestroyCommandPool = destroy_pool, .vkResetCommandPool = reset_pool, .vkAllocateCommandBuffers = allocate_commands,
        .vkBeginCommandBuffer = begin, .vkEndCommandBuffer = end, .vkCmdPipelineBarrier = barrier,
        .vkCmdCopyBuffer = copy_buffer, .vkCmdFillBuffer = fill_buffer, .vkCreateFence = create_fence,
        .vkDestroyFence = destroy_fence, .vkResetFences = reset_fences, .vkGetFenceStatus = fence_status,
        .vkQueueSubmit = submit, .vkQueueWaitIdle = idle
    };
    return value;
}

static uint32_t seed = 1;
static uint32_t pick(uint32_t n) { seed = seed * 1664525u + 1013904223u; return (seed >> 8) % n; }
static doe_vk_commands *recording(doe_vk_context *ctx) {
    doe_vk_commands *commands = NULL;
    assert(doe_vk_commands_create(ctx, &commands, NULL) == DOE_VK_OK);
    return commands;
}
static void add(doe_vk_writes *writes, doe_vk_buffer *b, uint64_t offset, uint32_t value) {
    assert(doe_vk_writes_add(writes, b, offset, &value, sizeof(value), NULL) == DOE_VK_OK);
}
static uint32_t word(const doe_vk_buffer *b, uint64_t offset) {
    uint32_t value;
    memcpy(&value, gpu.data[b->buffer] + offset, sizeof(value));
    return value;
}

/* Random writes, submissions, completions and failures against plain memory. */
static void check_model(doe_vk_context *ctx, doe_vk_writes *writes) {
    doe_vk_buffer *buffers[BUFFERS];
    static uint32_t model[BUFFERS][SIZE / 4];
    doe_vk_commands *flight[8];
    size_t flying = 0;
    memset(model, 0, sizeof(model));
    for (int i = 0; i < BUFFERS; ++i)
        assert(doe_vk_buffer_create(ctx, SIZE, DOE_VK_BUFFER_COPY_DST | DOE_VK_BUFFER_COPY_SRC,
            i & 1 ? DOE_VK_MEMORY_DEVICE : DOE_VK_MEMORY_HOST, &buffers[i], NULL) == DOE_VK_OK);
    for (int step = 0; step < 12000; ++step) {
        const uint32_t choice = pick(100), target = pick(BUFFERS);
        if (choice < 80) {
            uint32_t words[SIZE / 4];
            const uint32_t count = 1 + pick(choice < 20 ? SIZE / 4 : 12), at = pick(SIZE / 4 - count + 1);
            for (uint32_t i = 0; i < count; ++i) words[i] = pick(1u << 24);
            memcpy(&model[target][at], words, count * 4);
            if (doe_vk_buffer_write(buffers[target], at * 4, words, count * 4) != DOE_VK_OK)
                assert(doe_vk_writes_add(writes, buffers[target], at * 4, words, count * 4, NULL) == DOE_VK_OK);
        } else if (choice < 92 && flying < 8 && doe_vk_writes_count(writes)) {
            doe_vk_commands *commands = recording(ctx);
            assert(doe_vk_writes_record(writes, commands, NULL) == DOE_VK_OK);
            const uint32_t outcome = pick(4);
            const size_t before = doe_vk_writes_count(writes);
            if (outcome == 1) gpu.end_result = -1;
            if (outcome != 0) (void)doe_vk_commands_submit(commands, NULL);
            gpu.end_result = 0;
            assert(doe_vk_commands_attempted(commands) == (outcome > 1));
            if (outcome > 1) {
                doe_vk_writes_clear(writes);
                flight[flying++] = commands;
            } else {
                assert(doe_vk_commands_release(commands) == DOE_VK_OK && doe_vk_writes_count(writes) == before);
            }
        } else if (flying) {
            run_oldest();
            assert(doe_vk_commands_poll(flight[0], NULL) == DOE_VK_OK && doe_vk_commands_release(flight[0]) == DOE_VK_OK);
            memmove(flight, flight + 1, --flying * sizeof(flight[0]));
        }
    }
    doe_vk_commands *last = recording(ctx);
    assert(doe_vk_writes_record(writes, last, NULL) == DOE_VK_OK && doe_vk_commands_submit(last, NULL) == DOE_VK_OK);
    doe_vk_writes_clear(writes);
    flight[flying++] = last;
    while (gpu.queued) run_oldest();
    for (size_t i = 0; i < flying; ++i)
        assert(doe_vk_commands_poll(flight[i], NULL) == DOE_VK_OK && doe_vk_commands_release(flight[i]) == DOE_VK_OK);
    for (int i = 0; i < BUFFERS; ++i) {
        assert(!doe_vk_buffer_busy(buffers[i]) && memcmp(gpu.data[buffers[i]->buffer], model[i], SIZE) == 0);
        doe_vk_buffer_release(buffers[i]);
    }
}

static doe_vk_buffer *target(doe_vk_context *ctx) {
    doe_vk_buffer *buffer = NULL;
    assert(doe_vk_buffer_create(ctx, SIZE, DOE_VK_BUFFER_COPY_DST, DOE_VK_MEMORY_HOST, &buffer, NULL) == DOE_VK_OK);
    return buffer;
}

/* destroy() frees the buffer while others still refer to it, but never under a
 * recording: a submitted one until it finishes, a waiting write until it is
 * dropped, a sealed one not at all, since it cannot run again. */
static void check_destroy(doe_vk_context *ctx, doe_vk_writes *writes) {
    doe_vk_buffer *held = target(ctx);
    uint64_t native = held->buffer;
    assert(doe_vk_buffer_retain(held) == DOE_VK_OK && gpu.data[native]);
    assert(doe_vk_buffer_evict(held) == DOE_VK_OK && !gpu.data[native] && !held->buffer && !held->mapped);
    assert(doe_vk_buffer_evict(held) == DOE_VK_OK && doe_vk_buffer_size(held) == SIZE);
    uint32_t value = 0;
    assert(doe_vk_buffer_write(held, 0, &value, 4) == DOE_VK_INVALID_STATE);
    assert(doe_vk_buffer_read(held, 0, &value, 4) == DOE_VK_INVALID_STATE);
    assert(doe_vk_writes_add(writes, held, 0, &value, 4, NULL) == DOE_VK_INVALID_STATE);
    doe_vk_commands *commands = recording(ctx);
    assert(doe_vk_use_buffer(commands, held) == DOE_VK_INVALID_STATE && doe_vk_commands_release(commands) == DOE_VK_OK);
    doe_vk_buffer_release(held);
    doe_vk_buffer_release(held);

    doe_vk_buffer *running = target(ctx), *waiting = target(ctx), *other = target(ctx);
    add(writes, running, 0, 3);
    commands = recording(ctx);
    assert(doe_vk_writes_record(writes, commands, NULL) == DOE_VK_OK && doe_vk_commands_submit(commands, NULL) == DOE_VK_OK);
    doe_vk_writes_clear(writes);
    native = running->buffer;
    assert(doe_vk_buffer_evict(running) == DOE_VK_OK && gpu.data[native]);
    run_oldest();
    assert(word(running, 0) == 3);
    assert(doe_vk_commands_poll(commands, NULL) == DOE_VK_OK && !gpu.data[native] && !running->buffer);
    assert(doe_vk_commands_release(commands) == DOE_VK_OK);

    add(writes, waiting, 0, 4);
    add(writes, other, 0, 5);
    native = waiting->buffer;
    assert(doe_vk_buffer_evict(waiting) == DOE_VK_OK && gpu.data[native]);
    commands = recording(ctx);
    assert(doe_vk_writes_record(writes, commands, NULL) == DOE_VK_OK && work(commands->command)->copies == 1);
    assert(doe_vk_commands_submit(commands, NULL) == DOE_VK_OK);
    doe_vk_writes_clear(writes);
    assert(!gpu.data[native]);
    run_oldest();
    assert(word(other, 0) == 5);
    assert(doe_vk_commands_poll(commands, NULL) == DOE_VK_OK && doe_vk_commands_release(commands) == DOE_VK_OK);

    other->needs_zero = false;
    assert(doe_vk_commands_create_reusable(ctx, &commands, NULL) == DOE_VK_OK);
    assert(doe_vk_use_buffer(commands, other) == DOE_VK_OK && doe_vk_commands_seal(commands, NULL) == DOE_VK_OK);
    native = other->buffer;
    assert(doe_vk_buffer_evict(other) == DOE_VK_OK && !gpu.data[native]);
    const unsigned submits = gpu.submits;
    assert(doe_vk_commands_submit(commands, NULL) == DOE_VK_INVALID_STATE && gpu.submits == submits);
    assert(doe_vk_commands_release(commands) == DOE_VK_OK && other->references == 1);
    doe_vk_buffer_release(running);
    doe_vk_buffer_release(waiting);
    doe_vk_buffer_release(other);
}

int main(void) {
    doe_vk_context ctx = context();
    doe_vk_writes *writes = NULL;
    doe_vk_buffer *a = NULL, *b = NULL;
    assert(doe_vk_writes_create(&ctx, &writes, NULL) == DOE_VK_OK);
    assert(doe_vk_buffer_create(&ctx, SIZE, DOE_VK_BUFFER_COPY_DST, DOE_VK_MEMORY_HOST, &a, NULL) == DOE_VK_OK);
    assert(doe_vk_buffer_create(&ctx, SIZE, DOE_VK_BUFFER_COPY_DST, DOE_VK_MEMORY_HOST, &b, NULL) == DOE_VK_OK);

    /* Neighbouring writes share one copy command and need one barrier. */
    for (uint32_t i = 0; i < 50; ++i) add(writes, a, i * 4, i + 1);
    assert(doe_vk_buffer_busy(a) && !doe_vk_buffer_busy(b));
    assert(doe_vk_buffer_write(a, 0, "abcd", 4) == DOE_VK_BUSY);
    doe_vk_commands *commands = recording(&ctx);
    assert(doe_vk_writes_record(writes, commands, NULL) == DOE_VK_OK);
    assert(work(commands->command)->copies == 1 && work(commands->command)->barriers == 1);
    assert(doe_vk_commands_release(commands) == DOE_VK_OK && doe_vk_writes_count(writes) == 50);

    /* A repeated write needs a barrier of its own, and the last one wins. */
    add(writes, a, 0, 77);
    add(writes, b, 0, 5);
    commands = recording(&ctx);
    assert(doe_vk_writes_record(writes, commands, NULL) == DOE_VK_OK && work(commands->command)->barriers == 2);
    assert(doe_vk_commands_submit(commands, NULL) == DOE_VK_OK && doe_vk_commands_attempted(commands));
    doe_vk_writes_clear(writes);
    run_oldest();
    assert(word(a, 0) == 77 && word(a, 4) == 2 && word(a, 196) == 50 && word(b, 0) == 5);
    assert(doe_vk_commands_poll(commands, NULL) == DOE_VK_OK && doe_vk_commands_release(commands) == DOE_VK_OK);
    assert(!doe_vk_buffer_busy(a) && !doe_vk_buffer_busy(b));

    /* Refused writes leave earlier ones alone. */
    add(writes, a, 0, 8);
    static uint8_t large[1 << 17];
    assert(doe_vk_writes_add(writes, a, 2, large, 4, NULL) == DOE_VK_INVALID_ARGUMENT);
    assert(doe_vk_writes_add(writes, a, SIZE, large, 4, NULL) == DOE_VK_INVALID_ARGUMENT);
    assert(doe_vk_writes_count(writes) == 1 && doe_vk_writes_bytes(writes) == 4);

    /* A submission the queue refused poisons its destinations, never the shared
     * staging: later writes to other buffers still arrive. */
    commands = recording(&ctx);
    assert(doe_vk_writes_record(writes, commands, NULL) == DOE_VK_OK);
    add(writes, b, 8, 9);
    gpu.submit_result = -1;
    assert(doe_vk_commands_submit(commands, NULL) != DOE_VK_OK && doe_vk_commands_attempted(commands));
    gpu.submit_result = 0;
    assert(doe_vk_commands_recover(commands, NULL) != DOE_VK_OK && doe_vk_commands_release(commands) == DOE_VK_OK);
    assert(a->content_status != DOE_VK_OK && b->content_status == DOE_VK_OK);
    assert(doe_vk_writes_add(writes, a, 0, large, 4, NULL) != DOE_VK_OK);
    commands = recording(&ctx);
    assert(doe_vk_writes_record(writes, commands, NULL) == DOE_VK_OK && doe_vk_commands_submit(commands, NULL) == DOE_VK_OK);
    doe_vk_writes_clear(writes);
    run_oldest();
    assert(word(b, 8) == 9 && word(b, 0) == 5);
    assert(doe_vk_commands_poll(commands, NULL) == DOE_VK_OK && doe_vk_commands_release(commands) == DOE_VK_OK);

    /* More than one chunk may wait: no write gets staging that another still needs. */
    doe_vk_buffer *c = NULL;
    static uint8_t filled[48 << 10];
    assert(doe_vk_buffer_create(&ctx, SIZE, DOE_VK_BUFFER_COPY_DST, DOE_VK_MEMORY_HOST, &c, NULL) == DOE_VK_OK);
    for (uint32_t i = 0; i < 20; ++i) {
        memset(filled, (int)i + 1, sizeof(filled));
        assert(doe_vk_writes_add(writes, i ? b : c, 0, filled, sizeof(filled), NULL) == DOE_VK_OK);
    }
    commands = recording(&ctx);
    assert(doe_vk_writes_record(writes, commands, NULL) == DOE_VK_OK && doe_vk_commands_submit(commands, NULL) == DOE_VK_OK);
    doe_vk_writes_clear(writes);
    run_oldest();
    assert(word(c, 0) == 0x01010101u && word(c, sizeof(filled) - 4) == 0x01010101u && word(b, 0) == 0x14141414u);
    assert(doe_vk_commands_poll(commands, NULL) == DOE_VK_OK && doe_vk_commands_release(commands) == DOE_VK_OK);
    doe_vk_buffer_release(c);

    check_destroy(&ctx, writes);
    check_model(&ctx, writes);

    /* Writes that never reached the queue are released with their leases. */
    add(writes, b, 0, 1);
    doe_vk_writes_release(writes);
    assert(!doe_vk_buffer_busy(b));
    doe_vk_buffer_release(a);
    doe_vk_buffer_release(b);
    doe_vk_command_spares_clear(&ctx);
    doe_vk_memory_blocks_clear(&ctx);
    assert(ctx.references == 1);
    for (uint64_t i = 1; i <= gpu.command_count; ++i) free(gpu.commands[i]);
    printf("PASS waiting writes: %u submissions keep call order, survive dropped recordings and never reuse staging in flight\n", gpu.submits);
    return 0;
}
