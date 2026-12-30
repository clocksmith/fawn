/* SPDX-License-Identifier: MIT
 * Immediate reads use flattened root scalars without CBV arrays: by name at a
 * known offset, through a bounded selection at a computed one. */
#include "hlsl_fixture.h"
#include "../include/doe_compiler_module_specialization.h"
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>

static const char source[] =
    "enable f16;struct Params{prefix:u32,values:vec4h}"
    "var<immediate> params:Params;"
    "@group(0) @binding(0) var<storage,read_write> output:array<u32>;"
    "@compute @workgroup_size(1) fn run(@builtin(global_invocation_id) id:vec3u){"
    "output[0]=params.prefix+u32(params.values[id.x]);}";

/* Every read here has a known word-aligned offset, one f16 member aside. */
static const char known[] =
    "enable f16;struct Inner{a:vec2f,b:vec4i,c:vec4i}"
    "struct Params{scale:f32,count:u32,pair:vec2u,inner:Inner,color:vec3f,half:f16,m:mat2x2f}"
    "var<immediate> params:Params;"
    "@group(0) @binding(0) var<storage,read_write> output:array<vec4f>;"
    "@compute @workgroup_size(1) fn run(@builtin(global_invocation_id) id:vec3u){"
    "output[0]=vec4f(params.scale,f32(params.count),vec2f(params.pair));"
    "output[1]=vec4f(params.inner.c);"
    "output[2]=vec4f(params.color,f32(params.inner.b.z));"
    "output[3]=vec4f(params.color[id.x],f32(params.inner.b[id.y]),f32(params.half),params.m[1].y);"
    "output[4]=vec4f(params.m[0],params.m[id.x]);}";

static void specialize(const char *wgsl, HlslFixture *fixture)
{
    DoeCompilerSpecializationCapacities caps = {hlsl_capacities(),0u};
    DoeCompilerWorkspaceRequirements requirements;
    assert(doe_compiler_module_specialization_requirements(14u,DOE_COMPILER_TARGET_HLSL,
        &caps,sizeof(caps),&requirements,sizeof(requirements)) == DOE_COMPILER_OK);
    void *workspace = malloc(requirements.size_bytes);
    assert(workspace);
    memset(fixture,0,sizeof(*fixture));
    DoeCompilerSpecializationOutputs outputs = {.hlsl=hlsl_outputs(fixture)};
    DoeCompilerTextResult result;
    DoeCompilerStatus status = doe_compiler_specialize_module(14u,DOE_COMPILER_TARGET_HLSL,
        &caps,sizeof(caps),workspace,requirements.size_bytes,wgsl,strlen(wgsl),
        NULL,0u,sizeof(DoeCompilerOverrideValueV13),3u,&outputs,sizeof(outputs),&result,sizeof(result));
    if (status != DOE_COMPILER_OK) fprintf(stderr,"%s\n",result.stages.resources.module.diagnostic.message);
    assert(status == DOE_COMPILER_OK);
    assert(result.published_entries == 1u && result.published_bindings == 1u);
    assert(result.published_text_bytes < sizeof(fixture->text));
    fixture->text[result.published_text_bytes] = '\0';
    free(workspace);
}

static void has(const char *text, const char *part)
{
    if (!strstr(text,part)) { fprintf(stderr,"missing: %s\n%s\n",part,text); abort(); }
}

int main(void)
{
    HlslFixture *fixture = calloc(1,sizeof(*fixture));
    assert(fixture);
    specialize(source,fixture);
    assert(strstr(fixture->text,"cbuffer DoeImmediate : register(b1, space7)"));
    assert(strstr(fixture->text,"uint r1_word0;"));
    assert(strstr(fixture->text,"uint r1_word3;"));
    assert(!strstr(fixture->text,"r1_data["));
    assert(!strstr(fixture->text,"r1_word4;"));
    assert(strstr(fixture->text,"if (index == 3u) return r1_word3;"));
    assert(strstr(fixture->text,"doe_r1_word(byte / 4u)"));
    assert(strstr(fixture->text,"doe_r1_word((offset + 0u) / 4u)"));
    has(fixture->text," = uint(r1_word0);");

    /* Offsets: scale 0, count 4, pair 8, inner.b 32, inner.c 48, color 64, half 76, m 80. */
    specialize(known,fixture);
    has(fixture->text," = asfloat(r1_word0);");
    has(fixture->text," = uint(r1_word1);");
    has(fixture->text," = uint2(uint(r1_word2), uint(r1_word3));");
    has(fixture->text," = int4(asint(r1_word12), asint(r1_word13), asint(r1_word14), asint(r1_word15));");
    has(fixture->text," = float3(asfloat(r1_word16), asfloat(r1_word17), asfloat(r1_word18));");
    has(fixture->text," = asint(r1_word10);");
    has(fixture->text," = asfloat(r1_word23);");
    has(fixture->text," = float2(asfloat(r1_word20), asfloat(r1_word21));");
    /* A computed index and an f16 member keep the bounded selection, zero past the end. */
    has(fixture->text,"(0u + 64u + min(uint(");
    has(fixture->text,"(0u + 16u + 16u + min(uint(");
    has(fixture->text,"(0u + 80u + min(uint(");
    has(fixture->text,"(0u + 76u);");
    has(fixture->text,"    if (index == 23u) return r1_word23;\n    return 0u;\n}");
    free(fixture);
    puts("PASS HLSL scalar immediate carrier, named words, dynamic integer/half loads, exact byte layout, no root arrays");
    return 0;
}
