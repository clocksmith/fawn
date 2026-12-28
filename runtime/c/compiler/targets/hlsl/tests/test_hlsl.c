/* SPDX-License-Identifier: MIT
 * Copyright (c) 2026 Doe contributors */
#include "test_support.h"
#include "../../tests/array_length_source.h"
#include "../../tests/closure_source.h"
#include "../../../src/numeric.h"
#include "../../../src/stage.h"
#include <assert.h>
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static const DoeCompilerModuleCapacities capacities = {
    .typed = {.source_bytes = 16384u, .tokens = 2048u, .statements = 256u, .expressions = 1024u,
        .types = 64u, .members = 128u, .resources = 32u, .access_steps = 1024u,
        .constants = 256u, .constant_edges = 512u, .ir_instructions = 4096u,
        .ir_operands = 1024u, .target_declarations = 2048u, .traversal_items = 193u,
        .words = 32768u, .expression_depth = 32u, .control_depth = 16u, .type_syntax_depth = 32u},
    .entries = 8u, .entry_inputs = 32u, .entry_references = 256u
};
static Fixture *prepare_mode(const char *text, bool graphics) {
    Fixture *f = calloc(1u, sizeof(*f));
    assert(f != NULL);
    CompilerLimits limits;
    size_t bytes = 0u, base = 0u;
    const DoeCompilerStageCapacities stage_caps = {.module = capacities,
        .interface_attributes = 256u, .stage_interfaces = 256u};
    if (graphics) assert(stage_layout(&stage_caps, &limits, &base, &bytes));
    else assert(compiler_module_layout(&capacities, &limits, &bytes));
    f->storage = malloc(bytes);
    assert(f->storage != NULL);
    f->module = f->storage;
    compiler_job_bind(f->module, f->storage, &limits);
    f->source = (Source){.source = text, .length = strlen(text), .diagnostic = &f->diagnostic,
        .limits = &f->module->limits, .compiler = f->module};
    if (graphics) stage_bind(&f->source, f->storage, &stage_caps, base);
    bool okay = lex_source(&f->source, f->module) && parse_tokens(&f->source, f->module);
    if (okay) {
        for (uint32_t i = 0u; i < f->module->expression_count; ++i)
            f->module->expression_references[i] = (SourceReference){SOURCE_NONE, NO_ID};
        for (uint32_t i = 0u; i < f->module->statement_count; ++i)
            f->module->statement_references[i] = (SourceReference){SOURCE_NONE, NO_ID};
        NumericEnvironment environment;
        okay = numeric_environment_begin(&f->source, &environment);
        if (okay) {
            okay = validate_syntax(&f->source, f->module);
            okay = numeric_environment_end(&f->source, &environment) && okay;
        }
    }
    if (!okay) fprintf(stderr, "source failed at %zu: %s\n%s\n", f->diagnostic.offset, f->diagnostic.message, text);
    assert(okay);
    assert(doe_target_scratch_bytes(f->module, false, &f->scratch.capacity));
    f->scratch.data = malloc(f->scratch.capacity);
    assert(f->scratch.data != NULL);
    return f;
}
Fixture *prepare(const char *text) { return prepare_mode(text, false); }
Fixture *prepare_graphics(const char *text) { return prepare_mode(text, true); }
void release(Fixture *f) {
    free(f->scratch.data);
    free(f->storage);
    free(f);
}
char *emit(Fixture *f, uint32_t selected) {
    DoeHlslResult measure;
    errno = EDOM;
    const DoeCompilerStatus status = doe_hlsl_emit(&f->source, f->module, selected, f->scratch, NULL, 0u, &measure);
    if (status != DOE_COMPILER_OK) fprintf(stderr, "Hlsl rejected at %zu: %s\n", f->diagnostic.offset, f->diagnostic.message);
    assert(status == DOE_COMPILER_OK);
    assert(errno == EDOM);
    assert(measure.required_bytes != 0u && measure.written_bytes == 0u);
    char *text = malloc(measure.required_bytes + 1u);
    assert(text != NULL);
    memset(text, 0xa5, measure.required_bytes + 1u);
    DoeHlslResult result;
    assert(doe_hlsl_emit(&f->source, f->module, selected, f->scratch, text, measure.required_bytes - 1u, &result) == DOE_COMPILER_OUTPUT_TOO_SMALL);
    assert(result.written_bytes == 0u && (unsigned char)text[0] == 0xa5u);
    assert(doe_hlsl_emit(&f->source, f->module, selected, f->scratch, text, measure.required_bytes, &result) == DOE_COMPILER_OK);
    assert(result.required_bytes == measure.required_bytes && result.written_bytes == measure.required_bytes);
    assert((unsigned char)text[measure.required_bytes] == 0xa5u);
    text[measure.required_bytes] = '\0';
    return text;
}
void has(const char *text, const char *needle) {
    if (strstr(text, needle) == NULL) fprintf(stderr, "missing emission: %s\n", needle);
    assert(strstr(text, needle) != NULL);
}
static void test_shared_call_dag(void) {
    char source[2048];
    assert(target_type_dag_source(source, sizeof(source)));
    Fixture *types = prepare(source);
    char *ordered = emit(types, 0u);
    has(ordered, "struct DoeT");
    free(ordered);
    release(types);
    assert(target_dag_source(source, sizeof(source)));
    Fixture *f = prepare(source);
    char *text = emit(f, 0u);
    has(text, "doe_fn24(");
    assert(strstr(text, "doe_fn25(") == NULL); /* unrelated function */
    free(text);
    DoeHlslResult result;
    unsigned char untouched[16];
    memset(untouched, 0xa5, sizeof(untouched));
    DoeTargetScratch short_scratch = f->scratch;
    --short_scratch.capacity;
    assert(doe_hlsl_emit(&f->source, f->module, 0u, short_scratch,
        (char *)untouched, sizeof(untouched), &result) == DOE_COMPILER_INPUT_ERROR);
    for (size_t i = 0u; i < sizeof(untouched); ++i) assert(untouched[i] == 0xa5u);
    text = emit(f, 0u); /* failure permits scratch reuse without reset */
    free(text);
    release(f);
}
static void test_helper_closure(void) {
    Fixture *f = prepare(target_closure_source);
    char *text = emit(f, 0u);
    /* Direct 32-bit scalar accesses are written at their sites: no scalar helpers. */
    has(text, "r0[min(uint(");
    has(text, "] = asuint(");
    assert(strstr(text, "doe_r0_store3(") == NULL);
    assert(strstr(text, "doe_r0_load3(uint offset") == NULL);
    assert(strstr(text, "doe_r0_store4(uint offset") == NULL);
    assert(strstr(text, "doe_r1_load") == NULL);
    assert(strstr(text, "doe_fn1(") == NULL);
    free(text);
    text = emit(f, 1u);
    /* The Pair load keeps its member helpers; the direct f32 store is inline. */
    has(text, "doe_r1_load3(uint offset");
    has(text, "doe_r1_load4(uint offset");
    has(text, "r2[min(uint(");
    assert(strstr(text, "doe_r2_store4(") == NULL);
    assert(strstr(text, "doe_r2_store3(uint offset") == NULL);
    assert(strstr(text, "doe_r0_") == NULL);
    free(text);
    release(f);
}
static void test_residual(void) {
    const char *source = "struct Params { count:u32, }"
        "@group(0) @binding(0) var<storage,read> left:array<f32>;"
        "@group(0) @binding(1) var<storage,read> right:array<f32>;"
        "@group(0) @binding(2) var<storage,read_write> output:array<f32>;"
        "@group(0) @binding(3) var<uniform> params:Params;"
        "@compute @workgroup_size(64) fn residual(@builtin(global_invocation_id) id:vec3u){"
        "if(id.x<params.count){output[id.x]=left[id.x]+right[id.x];}}";
    Fixture *f = prepare(source);
    char *text = emit(f, 0u);
    has(text, "void residual(");
    /* Runtime-array sizes come from the view, which covers exactly the bound range. */
    has(text, "uint doe_r0_bytes() { uint words, stride; r0.GetDimensions(words, stride); return words * 4u; }");
    assert(strstr(text, "DoeStorageSizes") == NULL);
    assert(strstr(text, "doe_r3_bytes") == NULL); /* Nobody asks for the size of the uniform. */
    has(text, "cbuffer DoeUniform3 : register(b3, space0)");
    /* Word-indexed scalar accesses: one statement, no offset temporary. */
    has(text, "asfloat(r0[min(uint(");
    has(text, "asfloat(r1[min(uint(");
    has(text, "r2[min(uint(");
    assert(strstr(text, "uint offset") == NULL);
    assert(strstr(text, "doe_r0_load4") == NULL && strstr(text, "doe_r2_store4") == NULL);
    has(text, "SV_DispatchThreadID");
    free(text);
    release(f);
}
static void test_layout(void) {
    const char *source = "struct Item { @align(16) a:vec3f, b:f32, @size(16) c:u32, }"
        "struct Buffer { prefix:vec4u, data:array<Item>, }"
        "@group(1) @binding(2) var<storage,read_write> items:Buffer;"
        "@compute @workgroup_size(1) fn layout_test(){let x=items.data[0];items.data[1]=x;}";
    Fixture *f = prepare(source);
    char *text = emit(f, 0u);
    has(text, "r0 : register(u2, space1)");
    has(text, "asfloat(r0[(offset + 8u) / 4u])");
    has(text, "value.m1 = doe_r0_load4(offset + 12u)");
    /* Clamp to the last whole element after the 16-byte prefix; fewer than one
     * element clamps to index zero. No access guard remains. */
    has(text, "min(uint(0x00000000u), (max((doe_r0_bytes() - min(doe_r0_bytes(), 16u)) / 32u, 1u) - 1u)) * 32u");
    assert(strstr(text, "if (") == NULL);
    free(text);
    release(f);
}
/* Definite assignment: straight-line values drop the zero initializer; a loop
 * body value read in continuing (reachable through continue) keeps it. A value
 * read at the end of its short-circuit region does not. Scalar constants have no local. */
static void test_definite_assignment(void) {
    const char *source = "@group(0) @binding(0) var<storage,read_write> o:array<u32>;"
        "@compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id:vec3u){"
        "var i=0u;loop{let a=o[i]+3u;if(a>9u){continue;}o[i]=a;"
        "continuing{let b=a*2u;i=i+b;break if i>4u;}}"
        "let d=(id.x>1u)&&(o[0]>2u);if(d){o[1]=i;}"
        "o[2]=bitcast<u32>(f32(o[3])*1.5);}";
    Fixture *f = prepare(source);
    char *text = emit(f, 0u);
    has(text, "    uint v6;\n");
    has(text, "    uint v8 = (uint)0;\n");
    has(text, "v19 = (v8 * 0x00000002u);");
    has(text, "asfloat(0x3fc00000u)");
    assert(strstr(text, "v6 = (uint)0") == NULL && strstr(text, " = (bool)0") == NULL);
    free(text);
    release(f);
}
static void test_workgroup(void) {
    const char *source = "var<workgroup> tile:array<u32,4>;"
        "@group(0) @binding(0) var<storage,read_write> output:array<u32>;"
        "@compute @workgroup_size(4) fn group(@builtin(local_invocation_index) lane:u32){"
        "tile[lane]=lane;workgroupBarrier();output[lane]=tile[3u-lane];}";
    Fixture *f = prepare(source);
    char *text = emit(f, 0u);
    has(text, "groupshared uint w0[4];");
    /* Every invocation zeroes its strided share; no single-writer aggregate. */
    has(text, "for (uint doe_z = input4; doe_z < 4u;) {\n"
        "        w0[(doe_z / 1u) % 4u] = (uint)0;\n"
        "        if (4u - doe_z <= 4u) break;\n"
        "        doe_z += 4u;\n    }\n    GroupMemoryBarrierWithGroupSync();");
    assert(strstr(text, "if (input4 == 0u)") == NULL);
    has(text, "w0[min(uint(");
    free(text);
    release(f);
    /* Nested arrays flatten into one domain; struct members, vectors and
     * atomics are separate typed leaves; a lone scalar has one writer. */
    const char *nested = "struct Shared { values:array<array<vec2u,17>,3>,"
        " counters:array<atomic<i32>,53>, scalar:u32 }"
        "var<workgroup> tile:Shared;"
        "@group(0) @binding(0) var<storage,read_write> output:array<u32>;"
        "@compute @workgroup_size(2,3,4) fn group(){"
        "output[0]=tile.scalar+tile.values[1][2].x+u32(atomicLoad(&tile.counters[5]));}";
    f = prepare(nested);
    text = emit(f, 0u);
    has(text, "for (uint doe_z = input4; doe_z < 51u;) {\n"
        "        w0.m0.elements[(doe_z / 17u) % 3u].elements[(doe_z / 1u) % 17u] = (uint2)0;\n"
        "        if (51u - doe_z <= 24u) break;");
    has(text, "for (uint doe_z = input4; doe_z < 53u;) {\n"
        "        w0.m1.elements[(doe_z / 1u) % 53u] = (uint)0;");
    has(text, "for (uint doe_z = input4; doe_z < 1u;) {\n        w0.m2 = (uint)0;\n"
        "        if (1u - doe_z <= 24u) break;");
    free(text);
    release(f);
}
static void test_workgroup_dimensions(void) {
    const char *source =
        "alias Row=array<vec2u,3>;alias Tile=array<Row,5>;"
        "var<workgroup> tile:Tile;var<private> p:Tile;"
        "@group(0) @binding(0) var<storage,read_write> output:array<u32>;"
        "fn save(){tile[1]=Row();}"
        "@compute @workgroup_size(1) fn write_row(){save();output[0]=tile[1][2].x;}"
        "@compute @workgroup_size(1) fn read_row(){let r=tile[3];output[0]=r[2].x;}"
        "@compute @workgroup_size(1) fn read_all(){let t=tile;output[0]=t[3][2].x;}"
        "@compute @workgroup_size(4) fn cells(@builtin(local_invocation_index)i:u32){"
        "p[i][1]=tile[i][i];tile[i][i]=p[i][1];output[i]=p[i][1].x;}";
    Fixture *f = prepare(source);
    /* A whole row used by a helper or directly remains a value. The other
     * dimension is still native, including in cooperative initialization. */
    for (uint32_t i = 0u; i < 2u; ++i) {
        char *text = emit(f, i);
        has(text, "groupshared DoeT");
        has(text, " w0[5];");
        has(text, "w0[(doe_z / 3u) % 5u].elements[(doe_z / 1u) % 3u] = (uint2)0;");
        if (i == 0u) {
            has(text, "w0[1u] = v");
            has(text, "w0[1u].elements[2u][0]");
        } else has(text, " = w0[3u];");
        free(text);
    }
    char *text = emit(f, 2u);
    has(text, " w0;");
    has(text, " = w0;");
    has(text, "w0.elements[(doe_z / 3u) % 5u].elements[(doe_z / 1u) % 3u]");
    free(text);
    /* Other entries' copies and private roots of the same type must not
     * change a cell-only entry's dimensions, clamps or initialization. */
    text = emit(f, 3u);
    has(text, "groupshared uint2 w0[5][3];");
    has(text, "w0[(doe_z / 3u) % 5u][(doe_z / 1u) % 3u] = (uint2)0;");
    has(text, " = w0[min(uint(");
    has(text, ", 4u)][min(uint(");
    has(text, ", 2u)] = v");
    has(text, "ctx.w1.elements[min(uint(");
    assert(!strstr(text, "w0.elements"));
    free(text);
    release(f);

    /* The first wrapper ends native indexing, including any arrays inside
     * the copied plane or a structure. Atomic targets share the same paths. */
    f = prepare("struct Cell { values:array<u32,3> }"
        "var<workgroup> cells:array<Cell,2>;"
        "var<workgroup> words:array<array<atomic<u32>,3>,2>;"
        "var<workgroup> tiles:array<array<array<u32,4>,3>,2>;"
        "@group(0) @binding(0) var<storage,read_write> output:array<u32>;"
        "@compute @workgroup_size(1) fn main(){"
        "let plane=tiles[0];cells[1].values[2]=tiles[1][2][3];"
        "output[0]=atomicAdd(&words[1][2],cells[1].values[2]+plane[2][3]);}");
    text = emit(f, 0u);
    has(text, "w0[1u].m0.elements[2u]");
    has(text, "w0[(doe_z / 3u) % 2u].m0.elements[(doe_z / 1u) % 3u]");
    has(text, "groupshared uint w1[2][3];");
    has(text, "InterlockedAdd(w1[1u][2u],");
    has(text, " = w2[0u];");
    has(text, "w2[1u].elements[2u].elements[3u]");
    has(text, "w2[(doe_z / 12u) % 2u].elements[(doe_z / 4u) % 3u].elements[(doe_z / 1u) % 4u]");
    free(text);
    release(f);
}
static void test_vectors_and_builtins(void) {
    const char *source = "@group(0) @binding(0) var<storage,read_write> output:array<f32>;"
        "fn arithmetic(x:vec4f)->vec4f{return normalize(x)+clamp(x,vec4f(1),vec4f(4));}"
        "@compute @workgroup_size(4) fn vector_test(@builtin(global_invocation_id) id:vec3u,"
        "@builtin(local_invocation_id) local:vec3u,@builtin(workgroup_id) group:vec3u,"
        "@builtin(num_workgroups) groups:vec3u,@builtin(local_invocation_index) lane:u32){"
        "let x=arithmetic(vec4f(f32(id.x),2,3,4));let y=x.wzyx;"
        "output[lane]=dot(x,y)+length(x)+distance(x,y)+exp(x.x)+tanh(x.y)+sqrt(x.z);"
        "output[local.x]=f32(group.x+groups.x);"
        "let numbers=array<vec2i,2>(vec2i(1),vec2i(2));let index=lane;"
        "let item=numbers[index];output[3]=f32(dot(item,vec2i(7)));}";
    Fixture *f = prepare(source);
    char *text = emit(f, 0u);
    has(text, "normalize(");
    has(text, ".wzyx");
    has(text, "doe_num_workgroups");
    has(text, "SV_GroupID");
    has(text, "SV_GroupThreadID");
    has(text, "uint(");
    free(text);
    release(f);
}
static void test_entries_and_rejection(void) {
    const char *source = "@group(0) @binding(0) var<storage,read_write> first:array<u32>;"
        "@group(0) @binding(0) var<storage,read_write> second:array<u32>;"
        "@compute @workgroup_size(1) fn alpha(){first[0]=7u;}"
        "@compute @workgroup_size(1) fn beta(){second[0]=9u;}";
    Fixture *f = prepare(source);
    char *text = emit(f, NO_ID);
    has(text, "void alpha(");
    has(text, "void beta(");
    free(text);
    text = emit(f, 1u);
    assert(strstr(text, "void alpha(") == NULL);
    has(text, "void beta(");
    assert(strstr(text, "r0 : register(") == NULL);
    assert(strstr(text, "doe_fn0(") == NULL);
    free(text);
    f->module->resources[1].tail_stride = UINT64_MAX;
    char untouched[32];
    memset(untouched, 0x5a, sizeof(untouched));
    DoeHlslResult result;
    assert(doe_hlsl_emit(&f->source, f->module, 1u, f->scratch, untouched, sizeof(untouched), &result) == DOE_COMPILER_UNSUPPORTED);
    assert(result.required_bytes == 0u && result.written_bytes == 0u && untouched[0] == 0x5a);
    has(f->diagnostic.message, "32-bit byte addressing");
    release(f);
}
static void test_float_remainder(void) {
    Fixture *f = prepare("@group(0) @binding(0) var<storage,read_write> data:array<vec2f>;"
        "@compute @workgroup_size(1) fn main(){data[0]=data[1]%data[2];}");
    char *text = emit(f, 0u);
    has(text, "inline float doe_fmod(float a, float b) { return a - b * trunc(a / b); }");
    has(text, "doe_fmod(v3[1], v5[1])");
    assert(strstr(text, " fmod(") == NULL && strstr(text, "(fmod(") == NULL && strstr(text, "doe_fmod16") == NULL);
    free(text);
    release(f);
}
/* FXC drops the only body of a switch on a constant. */
static void test_switch_with_one_body(void) {
    Fixture *f = prepare("@group(0) @binding(0) var<storage,read_write> data:array<u32>;"
        "@compute @workgroup_size(1) fn main(){for(var i=0u;i<4;i++){"
        "switch(4){case 1,default:{if(data[i]==7){break;}if(data[i]==8){continue;}"
        "switch(i){case 2:{data[0]=1;}default:{data[1]=2;}}}}data[3]=5;}}");
    char *text = emit(f, 0u);
    const char *inner = strstr(text, "switch (");
    assert(inner != NULL && strstr(inner + 1, "switch (") == NULL && strstr(text, "case 2u:") != NULL);
    assert(strstr(text, "case 1:") == NULL && strstr(text, "switch (asint(0x00000004u))") == NULL);
    free(text);
    release(f);
}
static void test_control_and_host_fixture(const char *output_path) {
    const char *source = "@group(0) @binding(0) var<storage,read_write> output:array<i32>;"
        "fn bump(x:i32)->i32{output[0]=output[0]+1;return x+1;}"
        "@compute @workgroup_size(1) fn control(){"
        "var x:i32=0;var sum:i32=0;"
        "for(var i:i32=0;i<5;i++){if(i==2){continue;}sum+=i;}"
        "loop{x+=1;if(x==2){continue;}sum+=x;continuing {break if x>=3;}}"
        "let skip=false && bump(9)>0;"
        "let call=(sum>0) && bump(sum)>0;"
        "let maximum:i32=2147483647;let minimum:i32=-2147483648;let zero:i32=0;let negative:i32=-1;output[1]=sum;output[2]=maximum+1;"
        "output[3]=minimum/negative;output[4]=(-7)/zero;"
        "output[5]=output[negative];output[6]=bump(5);}";
    Fixture *f = prepare(source);
    char *text = emit(f, 0u);
    has(text, "do {\n");
    has(text, "} while (false);");
    has(text, "doe_div(");
    /* Only the reachable signed i32 division emits its helper; unused u32 and
     * float-to-integer helpers are not printed. */
    has(text, "bool bad = bool((b == 0) | ((a == asint(0x80000000u)) & (b == -1)));");
    assert(strstr(text, "a % (b == 0u ? 1u : b)") == NULL && strstr(text, "doe_u32(") == NULL);
    has(text, "asint((asuint(");
    /* The negative storage index clamps; no signed guard or access branch. */
    has(text, "min(uint(");
    assert(strstr(text, " >= 0)") == NULL && strstr(text, "if ((uint(") == NULL);
    if (output_path != NULL) {
        FILE *file = fopen(output_path, "wb");
        assert(file != NULL);
        assert(fwrite(text, 1u, strlen(text), file) == strlen(text));
        assert(fclose(file) == 0);
    }
    /* Mutation control: an obsolete but well-typed opcode must not become fake output. */
    f->module->instructions[0].opcode = IR_MAX;
    char untouched[32];
    memset(untouched, 0x5a, sizeof(untouched));
    DoeHlslResult result;
    assert(doe_hlsl_emit(&f->source, f->module, NO_ID, f->scratch, untouched, sizeof(untouched), &result) == DOE_COMPILER_UNSUPPORTED);
    assert(untouched[0] == 0x5a && result.written_bytes == 0u);
    free(text);
    release(f);
}
static void test_aggregate_host_fixture(const char *output_path) {
    const char *source = "struct Data { @align(16) first:u32, @size(16) second:u32, tail:array<u32,3>, }"
        "@group(0) @binding(0) var<storage,read_write> output:array<i32>;"
        "@group(0) @binding(1) var<storage,read_write> data:Data;"
        "@compute @workgroup_size(1) fn aggregate_test(){var value=data;"
        "output[0]=i32(value.first+value.second+value.tail[2]);"
        "value.first+=3u;value.tail[1]=8u;data=value;"
        "let negative=-1;output[1]=i32(value.tail[negative]);}";
    Fixture *f = prepare(source);
    char *text = emit(f, 0u);
    has(text, "offset + 20u");
    if (output_path != NULL) {
        FILE *file = fopen(output_path, "wb");
        assert(file != NULL);
        assert(fwrite(text, 1u, strlen(text), file) == strlen(text));
        assert(fclose(file) == 0);
    }
    free(text);
    release(f);
}
static void test_effects_host_fixture(const char *output_path) {
    const char *source = "@group(0) @binding(0) var<storage,read_write> output:array<i32>;"
        "@group(0) @binding(1) var<storage,read> indices:array<i32>;"
        "fn tick()->i32{let n=output[0];output[0]=n+1;return n;}"
        "fn pair(a:i32,b:i32)->i32{return a*100+b;}"
        "@compute @workgroup_size(1) fn effects(){output[0]=1;"
        "let pair_value=pair(tick(),tick());output[1]=pair_value;"
        "output[2]=tick()+tick();output[tick()]+=tick();"
        "let indexed=output[tick()];output[3]=indexed;"
        "let negative=-1;output[4]=output[indices[negative]];output[10]=tick();output[6]=output[10];}";
    Fixture *f = prepare(source);
    char *text = emit(f, 0u);
    has(text, "doe_r1_bytes()");
    has(text, "doe_fn0(ctx)");
    if (output_path != NULL) {
        FILE *file = fopen(output_path, "wb");
        assert(file != NULL);
        assert(fwrite(text, 1u, strlen(text), file) == strlen(text));
        assert(fclose(file) == 0);
    }
    free(text);
    release(f);
}
static void test_target_rejection(void) {
    static const char *const sources[] = {
        "@group(0) @binding(0) var<storage,read_write> output:array<u32>;"
        "@compute @workgroup_size(1) fn r0(){output[0]=1u;}",
        "struct Params{count:u32,} @group(1) @binding(0) var<uniform> params:Params;"
        "@group(0) @binding(0) var<storage,read_write> output:array<u32>;"
        "@compute @workgroup_size(1) fn dispatch(@builtin(num_workgroups) groups:vec3u){output[0]=groups.x+params.count;}",
        "@compute @workgroup_size(1,1,65) fn oversized(){}",
        "enable f16; struct Item {v:vec4u,h:f16}"
        "@group(0) @binding(2) var<uniform> params:vec4u;"
        "@group(0) @binding(0) var<storage,read_write> output:array<Item>;"
        "@compute @workgroup_size(1) fn main(){output[0].v=max(params,vec4u(1));}"
    };
    for (size_t i = 0u; i < sizeof(sources) / sizeof(sources[0]); ++i) {
        Fixture *f = prepare(sources[i]);
        if (i == 1u || i == 3u) f->module->resources[0].group = 7u;
        char output[32] = "intact";
        DoeHlslResult result;
        assert(doe_hlsl_emit_mode(&f->source, f->module, 0u, f->scratch, i == 3u,
            output, sizeof(output), &result) == DOE_COMPILER_UNSUPPORTED);
        assert(strcmp(output, "intact") == 0 && result.required_bytes == 0u);
        if (i == 3u) assert(strstr(f->diagnostic.message, "b2, space7"));
        release(f);
    }
}
static void test_subgroup_inputs(void) {
    const char *source = "enable subgroups;"
        "@group(0) @binding(0) var<storage,read_write> output:array<u32>;"
        "@compute @workgroup_size(32) fn wave_inputs(@builtin(subgroup_size) size:u32,"
        "@builtin(subgroup_invocation_id) lane:u32){output[lane]=size;}";
    Fixture *f = prepare(source);
    char *text = emit(f, 0u);
    has(text, "ctx.input5 = WaveGetLaneCount();");
    has(text, "ctx.input6 = WaveGetLaneIndex();");
    has(text, "uint input5;");
    assert(strstr(text, "ctx.input5[") == NULL);
    free(text);
    release(f);
    /* HLSL has no intrinsic for these two: the lanes count their waves. */
    f = prepare("enable subgroups;"
        "@group(0) @binding(0) var<storage,read_write> output:array<u32>;"
        "@compute @workgroup_size(32) fn wave_ids(@builtin(num_subgroups) count:u32,"
        "@builtin(subgroup_id) id:u32){output[id]=count;}");
    text = emit(f, 0u);
    has(text, "if (WaveIsFirstLane()) InterlockedAdd(doe_wave_count, 1u, doe_wave_id);");
    has(text, "ctx.input8 = WaveReadLaneFirst(doe_wave_id);");
    has(text, "ctx.input7 = ");
    free(text);
    release(f);
}
static void test_subgroups(void) {
    const char *source = "enable subgroups;"
        "@group(0) @binding(0) var<storage,read_write> output:array<u32>;"
        "@compute @workgroup_size(32) fn wave(@builtin(local_invocation_index) lane:u32){"
        "output[0]=subgroupAdd(lane);output[1]=subgroupMin(lane);output[2]=subgroupMax(lane);"
        "output[3]=subgroupMul(lane);output[4]=subgroupAnd(lane);output[5]=subgroupOr(lane);"
        "output[6]=subgroupXor(lane);output[7]=subgroupExclusiveAdd(lane);"
        "output[8]=subgroupInclusiveAdd(lane);output[9]=subgroupExclusiveMul(lane);"
        "output[10]=subgroupInclusiveMul(lane);output[11]=u32(subgroupAdd(i32(lane)));}";
    Fixture *f = prepare(source);
    char *text = emit(f, 0u);
    static const char *const intrinsics[] = {"WaveActiveSum(", "WaveActiveMin(", "WaveActiveMax(",
        "WaveActiveProduct(", "WaveActiveBitAnd(", "WaveActiveBitOr(", "WaveActiveBitXor(",
        "WavePrefixSum(", "WavePrefixProduct(", "asint(WaveActiveSum(asuint("};
    for (size_t i = 0u; i < sizeof(intrinsics) / sizeof(intrinsics[0]); ++i) has(text, intrinsics[i]);
    assert(strstr(text, "subgroupAdd(") == NULL);
    DoeHlslResult result;
    assert(doe_hlsl_emit(&f->source, f->module, 0u, f->scratch, NULL, 0u, &result) == DOE_COMPILER_OK);
    assert(result.uses_subgroups);
    for (uint32_t i = 0u; i < f->module->instruction_count; ++i) {
        if (f->module->instructions[i].opcode == IR_BUILTIN) {
            f->module->instructions[i].operands.scalar.literal = UINT32_MAX;
            break;
        }
    }
    char untouched[8] = "intact";
    assert(doe_hlsl_emit(&f->source, f->module, 0u, f->scratch, untouched, sizeof(untouched), &result) == DOE_COMPILER_UNSUPPORTED);
    assert(strcmp(untouched, "intact") == 0 && result.written_bytes == 0u);
    free(text);
    release(f);
}
static void test_graphics_stage_rejection(void) {
    Fixture *f = prepare("@compute @workgroup_size(1) fn main(){}");
    const uint32_t function = f->module->entries[0].function;
    for (unsigned stage = 0u; stage < 2u; ++stage) {
        f->module->functions[function].flags = FUNCTION_ENTRY |
            (stage == 0u ? FUNCTION_VERTEX : FUNCTION_FRAGMENT);
        char untouched[8] = "intact";
        DoeHlslResult result;
        assert(doe_hlsl_emit(&f->source, f->module, 0u, f->scratch, untouched,
                            sizeof(untouched), &result) == DOE_COMPILER_UNSUPPORTED);
        assert(result.required_bytes == 0u && result.written_bytes == 0u);
        assert(strcmp(untouched, "intact") == 0);
    }
    release(f);
}
static void test_array_length(const char *path) {
    Fixture *f = prepare(array_length_source);
    char *text = emit(f, 0u);
    if (path != NULL) {
        FILE *file = fopen(path, "wb");
        assert(file != NULL);
        assert(fwrite(text, 1u, strlen(text), file) == strlen(text));
        assert(fclose(file) == 0);
    }
    free(text);
    release(f);
}
/* Function pointers reach the target as references or as the variable itself. */
static void test_function_pointers(void) {
    static const char *const sources[] = {
        "fn write(p:ptr<function,u32>){*p=7u;}"
        "@compute @workgroup_size(1) fn main(){var value=0u;write(&value);}",
        "@compute @workgroup_size(1) fn main(){var value=0u;let p=&value;*p=7u;}"
    };
    for (size_t i = 0u; i < sizeof(sources) / sizeof(sources[0]); ++i) {
        Fixture *f = prepare(sources[i]);
        char *text = emit(f, 0u);
        assert(strstr(text, "0x00000007u") != NULL);
        assert((strstr(text, "doe_fn0(inout DoeContext ctx, inout uint ") != NULL) == (i == 0u));
        free(text);
        release(f);
    }
}
int main(int argc, char **argv) {
    test_linkage(argc > 11 ? argv[11] : NULL);
    test_readonly_images(argc > 10 ? argv[10] : NULL);
    test_atomics(argc > 9 ? argv[9] : NULL);
    test_component_math(argc > 8 ? argv[8] : NULL);
    test_function_pointers();
    test_matrices(argc > 7 ? argv[7] : NULL);
    test_array_length(argc > 6 ? argv[6] : NULL);
    test_graphics(argc > 5 ? argv[5] : NULL);
    test_images(argc > 4 ? argv[4] : NULL);
    test_effects_host_fixture(argc > 3 ? argv[3] : NULL);
    test_target_rejection();
    test_graphics_stage_rejection();
    test_subgroup_inputs();
    test_subgroups();
    test_shared_call_dag();
    test_helper_closure();
    test_residual();
    test_layout();
    test_definite_assignment();
    test_workgroup();
    test_workgroup_dimensions();
    test_vectors_and_builtins();
    test_entries_and_rejection();
    test_float_remainder();
    test_switch_with_one_body();
    test_control_and_host_fixture(argc > 1 ? argv[1] : NULL);
    test_aggregate_host_fixture(argc > 2 ? argv[2] : NULL);
    puts("HLSL developer checks passed: typed source, layout, entry closures, workgroups, control and atomics.");
    return 0;
}
