/* SPDX-License-Identifier: MIT
 * Copyright (c) 2026 Doe contributors */
#include "test_support.h"
#include "../../tests/component_math_source.h"
#include <assert.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

void test_component_math(const char *path) {
    static const char *const names[][2] = {
        {"floor", "floor("},
        {"round", "round("},
        {"trunc", "trunc("},
        {"sin", "sin("},
        {"cos", "cos("},
        {"tan", "tan("},
        {"asin", "asin("},
        {"acos", "acos("},
        {"atan", "atan("},
        {"sinh", "sinh("},
        {"cosh", "cosh("},
        {"asinh", " < 0.0f ? -1.0f : 1.0f) * log(abs("},
        {"acosh", " - 1.0f))"},
        {"atanh", "0.5f * log((1.0f + "},
        {"log", "log("},
        {"log2", "log2("},
        {"exp2", "exp2("},
        {"inverseSqrt", "rsqrt("},
    };
    for (size_t i = 0u; i < sizeof(names) / sizeof(*names); ++i) {
        char source[512];
        snprintf(source, sizeof(source),
            "@group(0) @binding(0) var<storage,read_write> data:array<vec4f>;"
            "@compute @workgroup_size(1) fn main(){data[1]=%s(data[0]);}", names[i][0]);
        Fixture *f = prepare(source);
        char *text = emit(f, 0u);
        has(text, names[i][1]);
        free(text);
        release(f);
    }
    for (size_t i = 0u; i < 2u; ++i) {
        char source[512];
        const char *name = i == 0u ? "atan2" : "pow";
        snprintf(source, sizeof(source),
            "@group(0) @binding(0) var<storage,read_write> data:array<vec4f>;"
            "@compute @workgroup_size(1) fn main(){data[2]=%s(data[0],data[1]);}", name);
        Fixture *binary = prepare(source);
        char *output = emit(binary, 0u);
        has(output, i == 0u ? "atan2(" : "pow(");
        free(output);
        release(binary);
    }
    static const char *const halves[] = {"sign", "asinh", "acosh", "atanh"};
    for (size_t i = 0u; i < sizeof(halves) / sizeof(*halves); ++i) {
        char source[512];
        snprintf(source, sizeof(source),
            "enable f16;@group(0) @binding(0) var<storage,read_write> data:array<vec2h>;"
            "@compute @workgroup_size(1) fn main(){data[1].x=%s(data[0].y);}", halves[i]);
        Fixture *half = prepare(source);
        char *output = emit(half, 0u);
        has(output, i == 0u ? " = float16_t((" : i == 3u ? " = float16_t(0.5f * " : " = float16_t(");
        free(output);
        release(half);
    }
    Fixture *integers = prepare(
        "@group(0) @binding(0) var<storage,read_write> data:array<u32>;"
        "@compute @workgroup_size(1) fn bits(){"
        "data[1]=countOneBits(data[0]);"
        "data[2]=u32(countOneBits(bitcast<i32>(data[0])));"
        "data[3]=countOneBits(vec2u(data[0],data[1])).y;"
        "data[4]=unpack4xU8(data[0]).z;}");
    char *integer_text = emit(integers, 0u);
    has(integer_text, "countbits(");
    has(integer_text, "0x000000ffu");
    free(integer_text);
    release(integers);
    Fixture *f = prepare(component_math_source);
    char *text = emit(f, 0u);
    has(text, " - floor(");
    has(text, "asint(0u - asuint(");
    if (path != NULL) {
        FILE *file = fopen(path, "wb");
        assert(file != NULL);
        assert(fwrite(text, 1u, strlen(text), file) == strlen(text));
        assert(fclose(file) == 0);
    }
    assert(component_math_expected[6] == 0x80000000u);
    free(text);
    release(f);
    puts("Hlsl component math: closed mappings, signed minimum, ties-even and fractional lowering passed.");
}
