/* SPDX-License-Identifier: MIT
 * Copyright (c) 2026 Doe contributors
 * Index clamps: every index that is not provably in range takes one
 * OpULessThan/OpSelect pair (runtime tails add one more for max(length, 1) - 1),
 * for resources, workgroup, private and function variables and for values, with
 * no branch and no OpPhi zero merge. A literal index or an AND with a literal
 * mask below the length takes none. With
 * DOE_COMPILER_BOUNDED_BUFFER_ACCESS (module ABI) runtime tails take no clamp
 * and no OpArrayLength; fixed extents still clamp; the typed ABI rejects it. */
#include "../include/doe_compiler_v2.h"
#include "../include/doe_compiler_typed.h"
#include "../include/doe_compiler_module.h"
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static DoeCompilerWorkspaceRequirements requirements;
static void *workspace;
static uint32_t words[DOE_COMPILER_MAX_WORDS];

typedef struct { unsigned merges, selects, phis, lengths; } Shape;
static Shape count(size_t word_count) {
    Shape out = {0u, 0u, 0u, 0u};
    for (size_t at = 5u; at < word_count;) {
        const uint32_t size = words[at] >> 16u, opcode = words[at] & 0xffffu;
        assert(size != 0u && at + size <= word_count);
        if (opcode == 247u) ++out.merges; /* OpSelectionMerge */
        if (opcode == 169u) ++out.selects; /* OpSelect */
        if (opcode == 245u) ++out.phis; /* OpPhi */
        if (opcode == 68u) ++out.lengths; /* OpArrayLength */
        at += size;
    }
    return out;
}
static Shape shape(const char *text, int length) {
    assert(length > 0);
    DoeCompilerResultV2 result;
    const DoeCompilerStatus status = doe_compiler_compile_v2(2u, workspace, requirements.size_bytes, text,
        (size_t)length, words, DOE_COMPILER_MAX_WORDS, &result, sizeof(result));
    if (status != DOE_COMPILER_OK) fprintf(stderr, "%s: %s\n", text, result.diagnostic.message);
    assert(status == DOE_COMPILER_OK);
    return count(result.word_count);
}
/* Selects in one compiled kernel storing to the workgroup array w[INDEX]: the
 * loop that zeroes w and the runtime tail o have their own. */
static unsigned selects(const char *index) {
    char text[512];
    const int length = snprintf(text, sizeof(text),
        "var<workgroup> w:array<atomic<u32>,256>;"
        "@group(0) @binding(0) var<storage,read_write> o:array<u32>;"
        "@compute @workgroup_size(1) fn m(@builtin(local_invocation_index) i:u32){"
        "let v=o[0];atomicStore(&w[%s],v);}", index);
    assert((size_t)length < sizeof(text));
    const Shape out = shape(text, length);
    assert(out.merges == 0u);
    return out.selects;
}
/* Typed ABI: reflects fixed storage arrays, vectors and uniform roots. */
static const DoeCompilerTypedCapacities caps = {.source_bytes = 8192u, .tokens = 1024u, .statements = 64u,
    .expressions = 256u, .types = 32u, .members = 64u, .resources = 8u, .access_steps = 320u, .constants = 64u,
    .constant_edges = 128u, .ir_instructions = 1600u, .ir_operands = 256u, .target_declarations = 512u,
    .traversal_items = 97u, .words = 8192u, .expression_depth = 32u, .control_depth = 16u, .type_syntax_depth = 32u};
static Shape resource(const char *body) {
    char text[512];
    const int length = snprintf(text, sizeof(text),
        "@group(0) @binding(0) var<storage,read_write> o:array<u32>;"
        "@group(0) @binding(1) var<storage,read_write> f:array<vec4<u32>,8>;"
        "@group(0) @binding(2) var<uniform> u:array<vec4<u32>,4>;"
        "@compute @workgroup_size(1) fn m(@builtin(local_invocation_index) i:u32){%s}", body);
    assert(length > 0 && (size_t)length < sizeof(text));
    DoeCompilerWorkspaceRequirements typed;
    assert(doe_compiler_typed_requirements(4u, &caps, sizeof(caps), &typed, sizeof(typed)) == DOE_COMPILER_OK);
    void *space = malloc(typed.size_bytes);
    assert(space != NULL);
    const DoeCompilerTypedOutputs outputs = {.words = words, .word_capacity = caps.words,
        .type_record_size = sizeof(DoeCompilerTypeV4), .member_record_size = sizeof(DoeCompilerMemberV4),
        .resource_record_size = sizeof(DoeCompilerResourceV4)};
    DoeCompilerTypedResult result;
    const DoeCompilerStatus status = doe_compiler_compile_typed(4u, &caps, sizeof(caps), space, typed.size_bytes,
        text, (size_t)length, DOE_COMPILER_TYPED_WORDS, &outputs, sizeof(outputs), &result, sizeof(result));
    if (status != DOE_COMPILER_OK) fprintf(stderr, "%s: %d %s\n", text, (int)status, result.diagnostic.message);
    assert(status == DOE_COMPILER_OK);
    free(space);
    return count(result.published.words);
}
/* Module ABI: the same kernel with and without bounded buffer access. */
static const DoeCompilerModuleCapacities module_caps = {.typed = {.source_bytes = 8192u, .tokens = 1024u,
    .statements = 64u, .expressions = 256u, .types = 32u, .members = 64u, .resources = 8u, .access_steps = 320u,
    .constants = 64u, .constant_edges = 128u, .ir_instructions = 1600u, .ir_operands = 256u,
    .target_declarations = 512u, .traversal_items = 97u, .words = 8192u, .expression_depth = 32u,
    .control_depth = 16u, .type_syntax_depth = 32u}, .entries = 4u, .entry_inputs = 16u, .entry_references = 32u};
static Shape module_shape(const char *body, uint32_t flags, DoeCompilerStatus expected) {
    char text[512];
    const int length = snprintf(text, sizeof(text),
        "@group(0) @binding(0) var<storage,read_write> o:array<u32>;"
        "@group(0) @binding(1) var<storage,read> t:array<vec4<u32>>;"
        "@group(0) @binding(2) var<storage,read_write> f:array<vec4<u32>,8>;"
        "@compute @workgroup_size(1) fn m(@builtin(local_invocation_index) i:u32){%s}", body);
    assert(length > 0 && (size_t)length < sizeof(text));
    DoeCompilerWorkspaceRequirements module;
    assert(doe_compiler_module_requirements(5u, &module_caps, sizeof(module_caps), &module, sizeof(module)) ==
        DOE_COMPILER_OK);
    void *space = malloc(module.size_bytes);
    assert(space != NULL);
    const DoeCompilerEntrySelectionV5 selection = {DOE_COMPILER_SELECT_NONE, 0u, NULL, 0u};
    const DoeCompilerModuleOutputs outputs = {.words = words, .word_capacity = module_caps.typed.words,
        .type_record_size = sizeof(DoeCompilerTypeV4), .member_record_size = sizeof(DoeCompilerMemberV4),
        .resource_record_size = sizeof(DoeCompilerResourceV4), .workgroup_record_size = sizeof(DoeCompilerWorkgroupV5),
        .entry_record_size = sizeof(DoeCompilerEntryV5)};
    DoeCompilerModuleResult result;
    const DoeCompilerStatus status = doe_compiler_compile_module(5u, &module_caps, sizeof(module_caps), space,
        module.size_bytes, text, (size_t)length, &selection, sizeof(selection), DOE_COMPILER_MODULE_WORDS | flags,
        &outputs, sizeof(outputs), &result, sizeof(result));
    if (status != expected) fprintf(stderr, "%s: %d %s\n", text, (int)status, result.diagnostic.message);
    assert(status == expected);
    free(space);
    return status == DOE_COMPILER_OK ? count(result.published.words) : (Shape){0u, 0u, 0u, 0u};
}
int main(void) {
    assert(doe_compiler_workspace_requirements(2u, &requirements, sizeof(requirements)) == DOE_COMPILER_OK);
    workspace = malloc(requirements.size_bytes);
    assert(workspace != NULL);
    const unsigned unclamped = selects("7u"), clamped_once = unclamped + 1u;
    assert(selects("v") == clamped_once);
    assert(selects("v&255u") == unclamped);
    assert(selects("255u&v") == unclamped);
    assert(selects("i32(v)&255") == unclamped);
    assert(selects("v&256u") == clamped_once);      /* Mask reaches the length. */
    assert(selects("i32(v)&-1") == clamped_once);   /* Negative mask: no proof. */
    assert(selects("v|255u") == clamped_once);      /* OR is unbounded. */
    assert(selects("i") == clamped_once);           /* Builtin range is not assumed. */
    /* Function variables, pointers to them, values and vector steps. */
    Shape r = resource("var a=array<u32,4>(1u,2u,3u,4u);a[i]=5u;let p=&a;f[0][0]=(*p)[i];");
    assert(r.merges == 0u && r.phis == 0u && r.selects == 2u);
    r = resource("let a=array<vec4<u32>,4>();f[0][0]=a[i][i];");
    assert(r.merges == 0u && r.phis == 0u && r.selects == 2u);
    /* Resource indices. */
    r = resource("o[i]=7u;");
    assert(r.merges == 0u && r.phis == 0u && r.selects == 2u); /* runtime tail */
    r = resource("o[i32(i)-1]=o[i+1u];");
    assert(r.merges == 0u && r.phis == 0u && r.selects == 4u); /* signed, load and store */
    r = resource("f[i][i]=u[i][i];");
    assert(r.merges == 0u && r.phis == 0u && r.selects == 4u); /* fixed array and vector steps */
    r = resource("f[3][i&3u]=u[1][2];");
    assert(r.merges == 0u && r.phis == 0u && r.selects == 0u); /* provably in range: no clamp */
    /* Bounded buffer access: runtime tails unclamped, fixed extents still clamped. */
    const char *tails = "o[i]=t[i*4u+3u].x;";
    Shape clamped = module_shape(tails, 0u, DOE_COMPILER_OK);
    assert(clamped.lengths == 2u && clamped.selects == 4u && clamped.merges == 0u);
    Shape bounded = module_shape(tails, DOE_COMPILER_BOUNDED_BUFFER_ACCESS, DOE_COMPILER_OK);
    assert(bounded.lengths == 0u && bounded.selects == 0u && bounded.merges == 0u && bounded.phis == 0u);
    bounded = module_shape("o[i32(i)-1]=f[i][i];", DOE_COMPILER_BOUNDED_BUFFER_ACCESS, DOE_COMPILER_OK);
    assert(bounded.lengths == 0u && bounded.selects == 2u); /* fixed array and vector steps only */
    bounded = module_shape("let n=arrayLength(&o);o[0]=n;", DOE_COMPILER_BOUNDED_BUFFER_ACCESS, DOE_COMPILER_OK);
    assert(bounded.lengths == 1u); /* WGSL arrayLength itself is unchanged */
    /* The typed ABI has no consumer contract for it and rejects the flag. */
    DoeCompilerWorkspaceRequirements typed;
    assert(doe_compiler_typed_requirements(4u, &caps, sizeof(caps), &typed, sizeof(typed)) == DOE_COMPILER_OK);
    void *space = malloc(typed.size_bytes);
    assert(space != NULL);
    const DoeCompilerTypedOutputs typed_outputs = {.words = words, .word_capacity = caps.words,
        .type_record_size = sizeof(DoeCompilerTypeV4), .member_record_size = sizeof(DoeCompilerMemberV4),
        .resource_record_size = sizeof(DoeCompilerResourceV4)};
    DoeCompilerTypedResult typed_result;
    assert(doe_compiler_compile_typed(4u, &caps, sizeof(caps), space, typed.size_bytes, tails, strlen(tails),
        DOE_COMPILER_TYPED_WORDS | DOE_COMPILER_BOUNDED_BUFFER_ACCESS, &typed_outputs, sizeof(typed_outputs),
        &typed_result, sizeof(typed_result)) == DOE_COMPILER_INPUT_ERROR);
    free(space);
    free(workspace);
    puts("Index clamps: literal and masked-below-length indices unclamped; dynamic, wide, negative and OR masks clamped "
        "branch-free for every root and for values; bounded buffer access drops only runtime-tail clamps");
    return 0;
}
