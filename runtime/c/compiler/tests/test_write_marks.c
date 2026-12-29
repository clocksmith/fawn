/* SPDX-License-Identifier: MIT
 * DOE_COMPILER_WRITE_MARKS: the hidden mark binding appears exactly when the
 * flag is set and the module has a writable storage resource, the default is
 * unchanged, and every case the marks cannot represent is refused. With an
 * output directory, marked modules are saved for spirv-val (Makefile). The
 * execution checks are native/tests/snapshot_canary.c and snapshot_ledger.c. */
#include "hlsl_fixture.h"
#include <assert.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum { WORDS = 16384 };

typedef struct compiled {
    DoeCompilerStatus status;
    uint32_t words[WORDS];
    size_t word_count;
    char message[256];
} compiled;

static void compile(const char *source, uint32_t flags, compiled *out)
{
    DoeCompilerTextCapacities caps = hlsl_capacities();
    caps.stages.module.typed.words = WORDS;
    caps.stages.module.typed.target_declarations = 2048;
    HlslFixture *fixture = calloc(1, sizeof(*fixture));
    assert(fixture);
    DoeCompilerHlslOutputs hlsl = hlsl_outputs(fixture);
    const DoeCompilerEntrySelectionV5 selection = {DOE_COMPILER_SELECT_NONE, 0, NULL, 0};
    DoeCompilerWorkspaceRequirements required;
    assert(doe_compiler_stage_requirements(9, &caps.stages, sizeof(caps.stages), &required, sizeof(required)) == DOE_COMPILER_OK);
    void *workspace = malloc(required.size_bytes);
    assert(workspace);
    DoeCompilerStageOutputs stages = hlsl.stages;
    stages.resources.module.words = out->words;
    stages.resources.module.word_capacity = WORDS;
    DoeCompilerStageResult result;
    out->status = doe_compiler_compile_stages(9, &caps.stages, sizeof(caps.stages), workspace, required.size_bytes,
        source, strlen(source), &selection, sizeof(selection), 3 | flags, &stages, sizeof(stages), &result, sizeof(result));
    out->word_count = out->status == DOE_COMPILER_OK ? result.resources.module.published.words : 0;
    snprintf(out->message, sizeof(out->message), "%s", result.resources.module.diagnostic.message);
    free(workspace);
    free(fixture);
}

/* OpDecorate <id> Binding 1000 and OpDecorate <same id> DescriptorSet 0. */
static bool hidden_binding(const compiled *c)
{
    for (size_t at = 5; at < c->word_count; at += c->words[at] >> 16) {
        if ((c->words[at] & 0xffffu) != 71u || (c->words[at] >> 16) != 4u || c->words[at + 2] != 33u ||
            c->words[at + 3] != DOE_COMPILER_WRITE_MARK_BINDING) continue;
        for (size_t set = 5; set < c->word_count; set += c->words[set] >> 16)
            if ((c->words[set] & 0xffffu) == 71u && (c->words[set] >> 16) == 4u &&
                c->words[set + 1] == c->words[at + 1] && c->words[set + 2] == 34u)
                return c->words[set + 3] == DOE_COMPILER_WRITE_MARK_GROUP;
    }
    return false;
}

static size_t opcode_count(const compiled *c, uint32_t opcode)
{
    size_t count = 0;
    for (size_t at = 5; at < c->word_count; at += c->words[at] >> 16) count += (c->words[at] & 0xffffu) == opcode;
    return count;
}

static void save(const char *directory, const char *name, const compiled *c)
{
    if (!directory) return;
    char path[1024];
    int length = snprintf(path, sizeof(path), "%s/%s", directory, name);
    assert(length > 0 && (size_t)length < sizeof(path));
    FILE *file = fopen(path, "wb");
    assert(file && fwrite(c->words, sizeof(uint32_t), c->word_count, file) == c->word_count && !fclose(file));
}

static void refused(const char *source, const char *expected)
{
    static compiled c;
    compile(source, DOE_COMPILER_WRITE_MARKS, &c);
    if (c.status == DOE_COMPILER_OK || !strstr(c.message, expected)) {
        fprintf(stderr, "expected refusal \"%s\", got %u: %s\n", expected, (unsigned)c.status, c.message);
        abort();
    }
}

/* count read_write storage buffers, eight per group, each written once. */
static const char *writable_module(uint32_t count)
{
    static char source[4096];
    size_t at = 0;
    for (uint32_t k = 0; k < count; ++k)
        at += (size_t)snprintf(source + at, sizeof(source) - at,
            "@group(%u) @binding(%u) var<storage, read_write> a%u: array<u32>;\n", k / 8u, k % 8u, k);
    at += (size_t)snprintf(source + at, sizeof(source) - at, "@compute @workgroup_size(1) fn main() {");
    for (uint32_t k = 0; k < count; ++k)
        at += (size_t)snprintf(source + at, sizeof(source) - at, " a%u[%u] = %uu;", k, 16384u * k, k);
    snprintf(source + at, sizeof(source) - at, " }\n");
    assert(at < sizeof(source) - 4);
    return source;
}

/* Every marked access form: scalar, struct member vector component, whole
 * struct, fixed array element of a struct, matrix column, atomic, a store
 * through a pointer parameter, and a 2D textureStore. */
static const char marked_source[] =
    "struct Cell { a: u32, b: vec4<f32>, m: mat2x2<f32>, tail: array<u32, 3> }\n"
    "@group(0) @binding(0) var<storage, read_write> words: array<u32>;\n"
    "@group(0) @binding(1) var<storage, read_write> cells: array<Cell>;\n"
    "@group(0) @binding(2) var<storage, read_write> counters: array<atomic<u32>, 4>;\n"
    "@group(0) @binding(3) var<storage, read> input: array<u32>;\n"
    "@group(1) @binding(0) var image: texture_storage_2d<rgba8unorm, write>;\n"
    "fn put(p: ptr<storage, u32, read_write>, v: u32) { *p = v; }\n"
    "@compute @workgroup_size(8) fn main(@builtin(global_invocation_id) g: vec3<u32>) {\n"
    "  let i = g.x;\n"
    "  words[i] = input[i];\n"
    "  cells[i].b.y = 2.0;\n"
    "  cells[i + 1u] = Cell(1u, vec4<f32>(1.0), mat2x2<f32>(), array<u32, 3>(1u, 2u, 3u));\n"
    "  cells[i].tail[i % 3u] = i;\n"
    "  cells[i].m[1] = vec2<f32>(3.0, 4.0);\n"
    "  atomicAdd(&counters[i % 4u], 1u);\n"
    "  put(&words[i + 64u], i);\n"
    "  textureStore(image, vec2<u32>(i, 2u * i), vec4<f32>(0.5));\n"
    "}\n"
    "@compute @workgroup_size(1) fn reader() { _ = input[0]; }\n";

static void compile_hlsl(const char *source, uint32_t flags, DoeCompilerStatus *status,
    uint32_t *entry_flags, char *text, size_t text_cap, char *message, size_t message_cap)
{
    DoeCompilerTextCapacities caps = hlsl_capacities();
    caps.stages.module.typed.resources = 32;
    caps.stages.module.typed.target_declarations = 2048;
    caps.text_bytes = text_cap;
    HlslFixture *fixture = calloc(1, sizeof(*fixture));
    assert(fixture);
    DoeCompilerHlslOutputs hlsl = hlsl_outputs(fixture);
    hlsl.text = text;
    hlsl.text_capacity = text_cap;
    const DoeCompilerEntrySelectionV5 selection = {DOE_COMPILER_SELECT_NONE, 0, NULL, 0};
    DoeCompilerWorkspaceRequirements required;
    assert(doe_compiler_hlsl_requirements(DOE_COMPILER_HLSL_ABI_VERSION, &caps, sizeof(caps),
        &required, sizeof(required)) == DOE_COMPILER_OK);
    void *workspace = malloc(required.size_bytes);
    assert(workspace);
    DoeCompilerTextResult result;
    *status = doe_compiler_compile_hlsl(DOE_COMPILER_HLSL_ABI_VERSION, &caps, sizeof(caps), workspace,
        required.size_bytes, source, strlen(source), &selection, sizeof(selection),
        DOE_COMPILER_TEXT_CODE | DOE_COMPILER_TEXT_REFLECTION | DOE_COMPILER_CORE_BINDING_NUMBERS | flags,
        &hlsl, sizeof(hlsl), &result, sizeof(result));
    if (*status == DOE_COMPILER_OK) {
        assert(result.published_text_bytes < text_cap);
        text[result.published_text_bytes] = '\0';
        *entry_flags = result.published_entries ? hlsl.entries[0].flags : 0u;
    } else {
        text[0] = '\0';
        *entry_flags = 0u;
    }
    snprintf(message, message_cap, "%s", result.stages.resources.module.diagnostic.message);
    free(workspace);
    free(fixture);
}

static size_t count_substr(const char *haystack, const char *needle)
{
    size_t count = 0, len = strlen(needle);
    for (const char *p = haystack; (p = strstr(p, needle)) != NULL; p += len) ++count;
    return count;
}

static void refused_hlsl(const char *source, const char *expected)
{
    static char text[65536];
    char message[256];
    DoeCompilerStatus status;
    uint32_t entry_flags = 0u;
    compile_hlsl(source, DOE_COMPILER_WRITE_MARKS, &status, &entry_flags, text, sizeof(text), message, sizeof(message));
    if (status == DOE_COMPILER_OK || !strstr(message, expected)) {
        fprintf(stderr, "HLSL expected refusal \"%s\", got %u: %s\n", expected, (unsigned)status, message);
        abort();
    }
}

static void check_hlsl_write_marks(void)
{
    static char off_text[65536], on_text[65536], plain_text[65536], wide_text[65536], slots_text[65536], array_text[65536];
    char msg[256];
    DoeCompilerStatus st = DOE_COMPILER_OK;
    uint32_t off_flags = 0u, on_flags = 0u, plain_flags = 0u, wide_flags = 0u, slots_flags = 0u, array_flags = 0u;

    compile_hlsl(marked_source, 0u, &st, &off_flags, off_text, sizeof(off_text), msg, sizeof(msg));
    assert(st == DOE_COMPILER_OK && !(off_flags & DOE_COMPILER_HLSL_ENTRY_WRITE_MARKS));
    assert(!strstr(off_text, "doe_write_marks") && !strstr(off_text, "DoeWriteMarkBases"));

    compile_hlsl(marked_source, DOE_COMPILER_WRITE_MARKS, &st, &on_flags, on_text, sizeof(on_text), msg, sizeof(msg));
    if (st != DOE_COMPILER_OK) fprintf(stderr, "HLSL marked_source failed: %s\n", msg);
    assert(st == DOE_COMPILER_OK && (on_flags & DOE_COMPILER_HLSL_ENTRY_WRITE_MARKS));
    assert(strstr(on_text, "RWStructuredBuffer<uint> doe_write_marks : register(u1000, space0);"));
    assert(strstr(on_text, "cbuffer DoeWriteMarkBases : register(b1, space7)"));
    assert(strstr(on_text, "doe_mark_w7;"));
    assert(!strstr(on_text, "doe_mark_w8;"));
    assert(count_substr(on_text, "doe_mark_word(") >= 9u);

    compile_hlsl("@group(0) @binding(0) var<storage, read> a: array<u32>;\n"
                 "@group(0) @binding(1) var<uniform> u: vec4<u32>;\n"
                 "@compute @workgroup_size(1) fn main() { _ = a[u.x]; }\n",
                 DOE_COMPILER_WRITE_MARKS, &st, &plain_flags, plain_text, sizeof(plain_text), msg, sizeof(msg));
    assert(st == DOE_COMPILER_OK && !(plain_flags & DOE_COMPILER_HLSL_ENTRY_WRITE_MARKS));
    assert(!strstr(plain_text, "doe_write_marks"));

    compile_hlsl("struct Wide { @align(512) head: u32, body: array<u32, 127> }\n"
                 "@group(0) @binding(0) var<storage, read_write> w: array<Wide>;\n"
                 "@compute @workgroup_size(1) fn main() { w[127] = Wide(0u, array<u32, 127>()); }\n",
                 DOE_COMPILER_WRITE_MARKS, &st, &wide_flags, wide_text, sizeof(wide_text), msg, sizeof(msg));
    assert(st == DOE_COMPILER_OK && (wide_flags & DOE_COMPILER_HLSL_ENTRY_WRITE_MARKS));
    /* Definition + head mark + tail (+ 511u) mark = 3 occurrences of doe_mark_word(. */
    assert(count_substr(wide_text, "doe_mark_word(") == 3u && strstr(wide_text, "+ 511u"));

    compile_hlsl("@group(0) @binding(0) var image: texture_storage_2d_array<r32uint, write>;\n"
                 "@compute @workgroup_size(1) fn main(@builtin(global_invocation_id) g: vec3<u32>) {\n"
                 "  textureStore(image, vec2<u32>(g.x, g.y), g.z, vec4<u32>(1u));\n"
                 "}\n",
                 DOE_COMPILER_WRITE_MARKS, &st, &array_flags, array_text, sizeof(array_text), msg, sizeof(msg));
    if (st != DOE_COMPILER_OK) fprintf(stderr, "HLSL 2d-array failed: %s\n", msg);
    assert(st == DOE_COMPILER_OK && (array_flags & DOE_COMPILER_HLSL_ENTRY_WRITE_MARKS));
    assert(strstr(array_text, "doe_mark_w1 & 65535u") && strstr(array_text, "doe_mark_w1 >> 16u") &&
           strstr(array_text, "doe_ml * (doe_tx * doe_ty)"));

    refused_hlsl("requires immediate_address_space; struct P { v: u32 } var<immediate> p: P;\n"
                 "@group(0) @binding(0) var<storage, read_write> d: array<u32>;\n"
                 "@compute @workgroup_size(1) fn main() { d[0] = p.v; }\n", "var<immediate>");
    refused_hlsl("@group(0) @binding(0) var<storage, read_write> d: array<array<u32, 16385>, 2>;\n"
                 "@compute @workgroup_size(1) fn main() { d[1] = d[0]; }\n", "larger than one 64 KiB page");
    refused_hlsl("@group(0) @binding(0) var image: texture_storage_1d<r32uint, write>;\n"
                 "@compute @workgroup_size(1) fn main() { textureStore(image, 0u, vec4<u32>(1u)); }\n",
                 "2D and 2D-array storage textures only");
    refused_hlsl("@group(0) @binding(0) var image: texture_storage_3d<r32uint, write>;\n"
                 "@compute @workgroup_size(1) fn main() { textureStore(image, vec3<u32>(0u), vec4<u32>(1u)); }\n",
                 "2D and 2D-array storage textures only");
    refused_hlsl("@group(0) @binding(0) var image: texture_storage_2d<r32uint, write>;\n"
                 "fn put(t: texture_storage_2d<r32uint, write>) { textureStore(t, vec2<u32>(0u), vec4<u32>(1u)); }\n"
                 "@compute @workgroup_size(1) fn main() { put(image); }\n",
                 "function parameter");
    refused_hlsl(writable_module(17u), "at most 16 writable storage resources");

    compile_hlsl(writable_module(16u), DOE_COMPILER_WRITE_MARKS, &st, &slots_flags, slots_text, sizeof(slots_text), msg, sizeof(msg));
    if (st != DOE_COMPILER_OK) fprintf(stderr, "HLSL 16-slot failed: %s\n", msg);
    assert(st == DOE_COMPILER_OK && (slots_flags & DOE_COMPILER_HLSL_ENTRY_WRITE_MARKS));
    assert(strstr(slots_text, "doe_mark_w31;") && !strstr(slots_text, "doe_mark_w32;"));
}

int main(int argc, char **argv)
{
    assert(argc == 1 || argc == 2);
    const char *directory = argc == 2 ? argv[1] : NULL;
    static compiled off, on, plain;
    compile(marked_source, 0, &off);
    compile(marked_source, DOE_COMPILER_WRITE_MARKS, &on);
    if (on.status != DOE_COMPILER_OK) fprintf(stderr, "%s\n", on.message);
    assert(off.status == DOE_COMPILER_OK && on.status == DOE_COMPILER_OK);
    /* Default compilation is unchanged; the flag adds the hidden binding and
     * one mark store per page a store can touch. */
    assert(!hidden_binding(&off) && hidden_binding(&on));
    assert(opcode_count(&on, 62u) > opcode_count(&off, 62u));
    assert(opcode_count(&on, 68u) > opcode_count(&off, 68u)); /* OpArrayLength of the mark buffer. */
    save(directory, "write-marks.spv", &on);
    save(directory, "write-marks-off.spv", &off);
    /* No writable resource: the flag emits nothing. */
    compile("@group(0) @binding(0) var<storage, read> a: array<u32>;\n"
            "@group(0) @binding(1) var<uniform> u: vec4<u32>;\n"
            "@compute @workgroup_size(1) fn main() { _ = a[u.x]; }\n", DOE_COMPILER_WRITE_MARKS, &plain);
    assert(plain.status == DOE_COMPILER_OK && !hidden_binding(&plain));
    save(directory, "write-marks-plain.spv", &plain);
    /* A struct no wider than its 512-byte alignment is only 32-byte aligned in
     * the buffer (the binding offset), so it can cross a page: two mark
     * stores, each after an OpArrayLength of the mark buffer, besides the
     * clamp's OpArrayLength of w. */
    static compiled wide;
    compile("struct Wide { @align(512) head: u32, body: array<u32, 127> }\n"
            "@group(0) @binding(0) var<storage, read_write> w: array<Wide>;\n"
            "@compute @workgroup_size(1) fn main() { w[127] = Wide(0u, array<u32, 127>()); }\n",
        DOE_COMPILER_WRITE_MARKS, &wide);
    assert(wide.status == DOE_COMPILER_OK && opcode_count(&wide, 68u) == 3u);
    save(directory, "write-marks-wide.spv", &wide);
    static compiled array2d;
    compile("@group(0) @binding(0) var image: texture_storage_2d_array<r32uint, write>;\n"
            "@compute @workgroup_size(1) fn main(@builtin(global_invocation_id) g: vec3<u32>) {\n"
            "  textureStore(image, vec2<u32>(g.x, g.y), g.z, vec4<u32>(1u));\n"
            "}\n", DOE_COMPILER_WRITE_MARKS, &array2d);
    if (array2d.status != DOE_COMPILER_OK) fprintf(stderr, "SPIR-V 2d-array failed: %s\n", array2d.message);
    assert(array2d.status == DOE_COMPILER_OK && hidden_binding(&array2d) && opcode_count(&array2d, 199u) >= 1u);
    save(directory, "write-marks-2d-array.spv", &array2d);
    refused("requires immediate_address_space; struct P { v: u32 } var<immediate> p: P;\n"
            "@group(0) @binding(0) var<storage, read_write> d: array<u32>;\n"
            "@compute @workgroup_size(1) fn main() { d[0] = p.v; }\n", "var<immediate>");
    refused("@group(0) @binding(0) var<storage, read_write> d: array<array<u32, 16385>, 2>;\n"
            "@compute @workgroup_size(1) fn main() { d[1] = d[0]; }\n", "larger than one 64 KiB page");
    refused("@group(0) @binding(0) var image: texture_storage_1d<r32uint, write>;\n"
            "@compute @workgroup_size(1) fn main() { textureStore(image, 0u, vec4<u32>(1u)); }\n",
            "2D and 2D-array storage textures only");
    refused("@group(0) @binding(0) var image: texture_storage_3d<r32uint, write>;\n"
            "@compute @workgroup_size(1) fn main() { textureStore(image, vec3<u32>(0u), vec4<u32>(1u)); }\n",
            "2D and 2D-array storage textures only");
    refused("@group(0) @binding(0) var image: texture_storage_2d<r32uint, write>;\n"
            "fn put(t: texture_storage_2d<r32uint, write>) { textureStore(t, vec2<u32>(0u), vec4<u32>(1u)); }\n"
            "@compute @workgroup_size(1) fn main() { put(image); }\n",
            "function parameter");
    /* Sixteen writable resources fit: two words each, 128 immediate bytes,
     * Vulkan's guaranteed push range. A seventeenth exceeds this fixture's
     * resource capacity; native/tests/snapshot_canary.c shows its refusal. */
    static compiled slots;
    compile(writable_module(16u), DOE_COMPILER_WRITE_MARKS, &slots);
    if (slots.status != DOE_COMPILER_OK) fprintf(stderr, "%s\n", slots.message);
    assert(slots.status == DOE_COMPILER_OK && hidden_binding(&slots));
    save(directory, "write-marks-slots.spv", &slots);
    check_hlsl_write_marks();
    printf("PASS write marks: SPIR-V + HLSL hidden binding only under the flag and only with writable storage, "
        "%zu extra SPIR-V stores, 16 slots, refusals; no device used\n", opcode_count(&on, 62u) - opcode_count(&off, 62u));
    return 0;
}
