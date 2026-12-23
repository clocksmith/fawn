/* SPDX-License-Identifier: MIT
 * Whole arrays, structs and matrices read, written and copied through pointers
 * to private, workgroup, function and storage memory, with exact values. A
 * driver can run a module with a wrong pointer type and give zeros without an
 * error, so only the values show that a copy arrived. */
#include "consumer.h"
#include <stdlib.h>

/* Slots of `results` in the shader below. */
enum { BEFORE, LET, FORWARDED, WRITTEN, RETURNED, COPIED, LOCAL_COPY, PART, PART_RETURNED,
    PART_BEFORE, PART_AFTER, SLOTS };
static const char *const slot_names[SLOTS] = {"before any write", "let pointer", "forwarded parameter",
    "written by a function", "returned by a function", "pointer to pointer", "copy in a local",
    "one part written", "one part returned", "the part before", "the part after"};
enum { MAX_WORDS = 64, POISON = 0x5a5a5a5a, CODE_BYTES = 4096, SELECTED_PART = 1, PARTS = 3 };

/* One 'x' per data word and one '.' per padding word, which a copy may skip. */
typedef struct shape {
    const char *type, *declarations, *words;
} shape;
#define ITEM_WORDS "xxx.xxx.xxx.x..."
static const shape shapes[] = {
    {"vec3u", "", "xxx."},
    {"mat4x2f", "", "xxxxxxxx"},
    {"mat3x3f", "", "xxx.xxx.xxx."},
    {"array<u32, 5>", "", "xxxxx"},
    {"array<vec4f, 3>", "", "xxxxxxxxxxxx"},
    {"array<vec3u, 2>", "", "xxx.xxx."},
    {"array<array<vec2u, 3>, 2>", "", "xxxxxxxxxxxx"},
    {"array<mat2x3f, 2>", "", "xxx.xxx.xxx.xxx."},
    {"Flat", "struct Flat { a: u32, b: vec3f, c: array<vec2u, 2> }", "x...xxx.xxxx"},
    {"Nested", "struct Item { m: mat3x3f, k: u32 } struct Nested { a: u32, items: array<Item, 2>, m: mat2x2f }",
        "x..." ITEM_WORDS ITEM_WORDS "xxxx"},
};

typedef struct space {
    const char *name, *pointer, *module, *local;
} space;
static const space spaces[] = {
    {"private", "private, T", "var<private> first: T; var<private> second: T; var<private> third: T;"
        "var<private> outer: Outer;", ""},
    {"workgroup", "workgroup, T", "var<workgroup> first: T; var<workgroup> second: T; var<workgroup> third: T;"
        "var<workgroup> outer: Outer;", ""},
    {"function", "function, T", "", "var first: T; var second: T; var third: T; var outer: Outer;"},
    {"storage", "storage, T, read_write", "@group(0) @binding(3) var<storage, read_write> first: T;"
        "@group(0) @binding(4) var<storage, read_write> second: T;"
        "@group(0) @binding(5) var<storage, read_write> third: T;"
        "@group(0) @binding(6) var<storage, read_write> outer: Outer;", ""},
};

/* The functions come before the variables: WGSL gives module scope no order. */
static const char functions[] =
    "struct Outer { head: u32, parts: array<T, 3> }"
    "@group(0) @binding(0) var<storage, read> source: T;"
    "@group(0) @binding(1) var<storage, read_write> results: array<T, 11>;"
    "@group(0) @binding(2) var<uniform> selected: u32;"
    "fn give(p: P) -> T { return *p; }"
    "fn fill(p: P) { *p = source; }"
    "fn publish(p: P) { results[2] = *p; }"
    "fn forward(p: P) { publish(p); }"
    "fn copy(into: P, origin: P) { *into = *origin; }"
    "fn local_copy(p: P) -> T { var value = *p; let again = &value; return *again; }";
static const char statements[] =
    "results[0] = first; let p = &first; *p = source; results[1] = *p;"
    "forward(&first);"
    "fill(&second); results[3] = second; results[4] = give(&second);"
    "copy(&third, &first); results[5] = third; results[6] = local_copy(&third);"
    "fill(&outer.parts[selected]); results[7] = outer.parts[selected];"
    "results[8] = give(&outer.parts[selected]);"
    "results[9] = outer.parts[selected - 1u]; results[10] = outer.parts[selected + 1u];";

static uint32_t float_word(size_t index)
{
    float value = (float)(index + 1);
    uint32_t word;
    memcpy(&word, &value, sizeof(word));
    return word;
}

static unsigned check(const shape *shape, const space *space, const uint32_t *results)
{
    const size_t words = strlen(shape->words);
    unsigned wrong = 0;
    for (size_t slot = 0; slot < SLOTS; ++slot) {
        const bool zero = slot == BEFORE || slot == PART_BEFORE || slot == PART_AFTER;
        for (size_t word = 0; word < words; ++word) {
            const uint32_t expected = zero ? 0 : float_word(word), found = results[slot * words + word];
            if (shape->words[word] != 'x' || found == expected) continue;
            fprintf(stderr, "%s %s, %s: word %zu is 0x%08x, expected 0x%08x\n", space->name, shape->type,
                slot_names[slot], word, found, expected);
            ++wrong;
            break;
        }
    }
    return wrong;
}

static unsigned run(state *s, const shape *shape, const space *space)
{
    char code[CODE_BYTES];
    int length = snprintf(code, sizeof(code), "%s alias T = %s; alias P = ptr<%s>; %s %s"
        "@compute @workgroup_size(1) fn main() { %s %s }", shape->declarations, shape->type, space->pointer,
        functions, space->module, space->local, statements);
    assert(length > 0 && (size_t)length < sizeof(code));

    const size_t words = strlen(shape->words), bytes = words * sizeof(uint32_t);
    assert(words <= MAX_WORDS);
    uint32_t values[MAX_WORDS], poison[SLOTS * MAX_WORDS];
    for (size_t i = 0; i < words; ++i) values[i] = float_word(i);
    for (size_t i = 0; i < SLOTS * words; ++i) poison[i] = POISON;
    const uint32_t selected[4] = {SELECTED_PART};

    enum { BINDINGS = 7, INPUTS = 3 };
    const WGPUBufferUsage storage = WGPUBufferUsage_Storage | WGPUBufferUsage_CopySrc | WGPUBufferUsage_CopyDst;
    /* `head` takes at most one 16-byte row before the parts. */
    const uint64_t sizes[BINDINGS] = {bytes, SLOTS * bytes, sizeof(selected), bytes, bytes, bytes,
        sizeof(selected) + PARTS * bytes};
    const size_t count = strcmp(space->name, "storage") == 0 ? BINDINGS : INPUTS;
    WGPUBuffer buffers[BINDINGS];
    WGPUBindGroupEntry entries[BINDINGS];
    for (size_t i = 0; i < count; ++i) {
        buffers[i] = buffer(s, sizes[i], i == 2 ? WGPUBufferUsage_Uniform | WGPUBufferUsage_CopyDst : storage);
        entries[i] = (WGPUBindGroupEntry){.binding = (uint32_t)i, .buffer = buffers[i], .size = sizes[i]};
    }
    wgpuQueueWriteBuffer(s->queue, buffers[0], 0, values, bytes);
    wgpuQueueWriteBuffer(s->queue, buffers[1], 0, poison, SLOTS * bytes);
    wgpuQueueWriteBuffer(s->queue, buffers[2], 0, selected, sizeof(selected));

    WGPUComputePipeline compute = pipeline(s, code);
    WGPUBindGroup bound = group(s, compute, entries, count);
    WGPUBuffer staging = buffer(s, SLOTS * bytes, WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst);
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    WGPUComputePassEncoder pass = wgpuCommandEncoderBeginComputePass(encoder, NULL);
    wgpuComputePassEncoderSetPipeline(pass, compute);
    wgpuComputePassEncoderSetBindGroup(pass, 0, bound, 0, NULL);
    wgpuComputePassEncoderDispatchWorkgroups(pass, 1, 1, 1);
    wgpuComputePassEncoderEnd(pass);
    wgpuComputePassEncoderRelease(pass);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, buffers[1], 0, staging, 0, SLOTS * bytes);
    submit(s, encoder);
    const unsigned wrong = check(shape, space, map(s, staging, SLOTS * bytes));

    wgpuBufferUnmap(staging);
    wgpuBufferRelease(staging);
    wgpuBindGroupRelease(bound);
    wgpuComputePipelineRelease(compute);
    for (size_t i = 0; i < count; ++i) wgpuBufferRelease(buffers[i]);
    return wrong;
}

int main(void)
{
    consumer_line_output();
    state s = {0};
    consumer_init(&s);
    unsigned wrong = 0;
    for (size_t type = 0; type < sizeof(shapes) / sizeof(*shapes); ++type)
        for (size_t memory = 0; memory < sizeof(spaces) / sizeof(*spaces); ++memory)
            wrong += run(&s, &shapes[type], &spaces[memory]);
    consumer_finish(&s);
    if (wrong) {
        fprintf(stderr, "FAIL whole-object-pointers: %u wrong copies\n", wrong);
        return EXIT_FAILURE;
    }
    puts("PASS whole-object-pointers: arrays, structs and matrices through private, workgroup, function and storage pointers");
    return EXIT_SUCCESS;
}
