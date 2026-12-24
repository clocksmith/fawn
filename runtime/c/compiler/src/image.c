/* SPDX-License-Identifier: MIT
 * Copyright (c) 2026 Doe contributors */
#include "internal.h"
#include <string.h>

bool type_handle(const CompilerWorkspace *c, TypeId type) {
    return type >= IR_PRIMITIVE_COUNT && (c->types[type - IR_PRIMITIVE_COUNT].kind == TYPE_TEXTURE || c->types[type - IR_PRIMITIVE_COUNT].kind == TYPE_SAMPLER);
}
bool type_image_named(const Source *s, NameSpan name) {
    return source_span_is(s, name, "sampler") || source_span_is(s, name, "sampler_comparison") ||
        (name.length >= 8u && memcmp(s->source + name.offset, "texture_", 8u) == 0);
}
bool image_arrayed(uint32_t dimension) {
    return dimension == DOE_COMPILER_VIEW_2D_ARRAY || dimension == DOE_COMPILER_VIEW_CUBE_ARRAY;
}
bool image_sampling(ImageOperation operation) {
    return operation == IMAGE_SAMPLE_BASE_CLAMP || operation == IMAGE_SAMPLE_LEVEL || operation == IMAGE_SAMPLE_COMPARE_LEVEL ||
        operation == IMAGE_SAMPLE || operation == IMAGE_SAMPLE_COMPARE ||
        operation == IMAGE_SAMPLE_GRAD || operation == IMAGE_SAMPLE_BIAS ||
        operation == IMAGE_GATHER || operation == IMAGE_GATHER_COMPARE;
}
bool image_comparison(ImageOperation operation) {
    return operation == IMAGE_SAMPLE_COMPARE_LEVEL || operation == IMAGE_SAMPLE_COMPARE || operation == IMAGE_GATHER_COMPARE;
}
bool image_implicit(ImageOperation operation) {
    return operation == IMAGE_SAMPLE || operation == IMAGE_SAMPLE_COMPARE || operation == IMAGE_SAMPLE_BIAS;
}
/* A depth texture has one component, so its gather names none. */
bool image_gather_component(ImageType image) {
    return (image.flags & DOE_COMPILER_HANDLE_DEPTH) == 0u;
}
uint32_t image_sample_arity(ImageType image,ImageOperation operation) {
    if (operation==IMAGE_SAMPLE_BASE_CLAMP) return 3u;
    const bool bare = operation == IMAGE_SAMPLE || (operation == IMAGE_GATHER && !image_gather_component(image));
    return 3u + (image_arrayed(image.dimension) ? 1u : 0u) + (bare ? 0u : operation == IMAGE_SAMPLE_GRAD ? 2u : 1u);
}
uint32_t image_offset_width(ImageType image,ImageOperation operation) {
    if (!image_sampling(operation) || operation==IMAGE_SAMPLE_BASE_CLAMP) return 0u;
    if (image.dimension == DOE_COMPILER_VIEW_2D || image.dimension == DOE_COMPILER_VIEW_2D_ARRAY) return 2u;
    return !image_comparison(operation) && image.dimension == DOE_COMPILER_VIEW_3D ? 3u : 0u;
}
uint32_t image_coordinate_width(uint32_t dimension) {
    if (dimension == DOE_COMPILER_VIEW_1D) return 1u;
    if (dimension == DOE_COMPILER_VIEW_2D || dimension == DOE_COMPILER_VIEW_2D_ARRAY) return 2u;
    return 3u;
}
bool type_image_intern(Source *s, uint32_t kind, TypeId scalar, ImageType image, TypeId *out) {
    CompilerWorkspace *c = s->compiler;
    for (uint32_t i = 0u; i < c->type_count; ++i) {
        const TypeRecord *t = &c->types[i];
        if (t->kind == kind && t->element == scalar &&
            t->state.image.dimension == image.dimension && t->state.image.format == image.format &&
            t->state.image.access == image.access && t->state.image.flags == image.flags) {
            *out = i + IR_PRIMITIVE_COUNT;
            return true;
        }
    }
    if (c->type_count == c->limits.types)
        return source_pool_error(s, DOE_COMPILER_POOL_TYPES, (size_t)c->type_count + 1u, s->length, "handle type capacity exceeded");
    const TypeRecord t = {.kind = kind, .flags = TYPE_RESOLVED, .element = scalar,
        .state.image = image, .target = NO_ID, .aux = NO_ID};
    *out = c->type_count + IR_PRIMITIVE_COUNT;
    c->types[c->type_count++] = t;
    return true;
}
/* Every WGSL texel format. The device decides at pipeline creation which of
 * them its features admit; a module may name any. */
static const struct { const char *name; uint32_t format; TypeId scalar; uint32_t channels; } image_formats[] = {
    {"rgba32float", DOE_COMPILER_FORMAT_RGBA32FLOAT, IR_F32, 4u},
    {"rgba16float", DOE_COMPILER_FORMAT_RGBA16FLOAT, IR_F32, 4u},
    {"r32float", DOE_COMPILER_FORMAT_R32FLOAT, IR_F32, 1u},
    {"rgba8unorm", DOE_COMPILER_FORMAT_RGBA8UNORM, IR_F32, 4u},
    {"rgba8snorm", DOE_COMPILER_FORMAT_RGBA8SNORM, IR_F32, 4u},
    {"rg32float", DOE_COMPILER_FORMAT_RG32FLOAT, IR_F32, 2u},
    {"rg16float", DOE_COMPILER_FORMAT_RG16FLOAT, IR_F32, 2u},
    {"rg11b10ufloat", DOE_COMPILER_FORMAT_RG11B10UFLOAT, IR_F32, 3u},
    {"r16float", DOE_COMPILER_FORMAT_R16FLOAT, IR_F32, 1u},
    {"rgba16unorm", DOE_COMPILER_FORMAT_RGBA16UNORM, IR_F32, 4u},
    {"rgb10a2unorm", DOE_COMPILER_FORMAT_RGB10A2UNORM, IR_F32, 4u},
    {"rg16unorm", DOE_COMPILER_FORMAT_RG16UNORM, IR_F32, 2u},
    {"rg8unorm", DOE_COMPILER_FORMAT_RG8UNORM, IR_F32, 2u},
    {"r16unorm", DOE_COMPILER_FORMAT_R16UNORM, IR_F32, 1u},
    {"r8unorm", DOE_COMPILER_FORMAT_R8UNORM, IR_F32, 1u},
    {"rgba16snorm", DOE_COMPILER_FORMAT_RGBA16SNORM, IR_F32, 4u},
    {"rg16snorm", DOE_COMPILER_FORMAT_RG16SNORM, IR_F32, 2u},
    {"rg8snorm", DOE_COMPILER_FORMAT_RG8SNORM, IR_F32, 2u},
    {"r16snorm", DOE_COMPILER_FORMAT_R16SNORM, IR_F32, 1u},
    {"r8snorm", DOE_COMPILER_FORMAT_R8SNORM, IR_F32, 1u},
    {"rgba32sint", DOE_COMPILER_FORMAT_RGBA32SINT, IR_I32, 4u},
    {"rgba16sint", DOE_COMPILER_FORMAT_RGBA16SINT, IR_I32, 4u},
    {"rgba8sint", DOE_COMPILER_FORMAT_RGBA8SINT, IR_I32, 4u},
    {"r32sint", DOE_COMPILER_FORMAT_R32SINT, IR_I32, 1u},
    {"rg32sint", DOE_COMPILER_FORMAT_RG32SINT, IR_I32, 2u},
    {"rg16sint", DOE_COMPILER_FORMAT_RG16SINT, IR_I32, 2u},
    {"rg8sint", DOE_COMPILER_FORMAT_RG8SINT, IR_I32, 2u},
    {"r16sint", DOE_COMPILER_FORMAT_R16SINT, IR_I32, 1u},
    {"r8sint", DOE_COMPILER_FORMAT_R8SINT, IR_I32, 1u},
    {"rgba32uint", DOE_COMPILER_FORMAT_RGBA32UINT, IR_U32, 4u},
    {"rgba16uint", DOE_COMPILER_FORMAT_RGBA16UINT, IR_U32, 4u},
    {"rgba8uint", DOE_COMPILER_FORMAT_RGBA8UINT, IR_U32, 4u},
    {"r32uint", DOE_COMPILER_FORMAT_R32UINT, IR_U32, 1u},
    {"rgb10a2uint", DOE_COMPILER_FORMAT_RGB10A2UINT, IR_U32, 4u},
    {"rg32uint", DOE_COMPILER_FORMAT_RG32UINT, IR_U32, 2u},
    {"rg16uint", DOE_COMPILER_FORMAT_RG16UINT, IR_U32, 2u},
    {"rg8uint", DOE_COMPILER_FORMAT_RG8UINT, IR_U32, 2u},
    {"r16uint", DOE_COMPILER_FORMAT_R16UINT, IR_U32, 1u},
    {"r8uint", DOE_COMPILER_FORMAT_R8UINT, IR_U32, 1u},
    {"bgra8unorm", DOE_COMPILER_FORMAT_BGRA8UNORM, IR_F32, 4u},
};
bool image_format(const Source *s, NameSpan name, uint32_t *format, TypeId *scalar) {
    for (size_t i = 0u; i < sizeof(image_formats) / sizeof(image_formats[0]); ++i)
        if (source_span_is(s, name, image_formats[i].name)) {
            *format = image_formats[i].format;
            *scalar = image_formats[i].scalar;
            return true;
        }
    return false;
}
uint32_t image_format_channels(const TypeRecord *storage) {
    for (size_t i = 0u; i < sizeof(image_formats) / sizeof(image_formats[0]); ++i)
        if (image_formats[i].format == storage->state.image.format && image_formats[i].scalar == storage->element)
            return image_formats[i].channels;
    return 0u;
}
size_t reflect_handle_count(const CompilerWorkspace *c) {
    size_t count = 0u;
    for (uint32_t i = 0u; i < c->resource_count; ++i)
        if (type_handle(c, c->resources[i].type)) ++count;
    return count;
}
bool reflect_buffers_only(Source *s) {
    const CompilerWorkspace *c = s->compiler;
    for (uint32_t i = 0u; i < c->resource_count; ++i)
        if (type_handle(c, c->resources[i].type))
            return source_error(s, DOE_COMPILER_UNSUPPORTED, c->resources[i].name.offset,
                "texture and sampler reflection requires resource ABI6");
    return true;
}
void reflect_handles(const CompilerWorkspace *c, DoeCompilerHandleV6 *handles) {
    size_t count = 0u;
    for (uint32_t i = 0u; i < c->resource_count; ++i) {
        const TypeId type = c->resources[i].type;
        if (!type_handle(c, type)) continue;
        const TypeRecord *t = &c->types[type - IR_PRIMITIVE_COUNT];
        DoeCompilerHandleV6 *out = &handles[count++];
        memset(out, 0, sizeof(*out));
        out->resource_index = i;
        out->view_dimension = t->state.image.dimension;
        out->sample_scalar = t->element;
        out->storage_format = t->state.image.format;
        out->flags = t->state.image.flags;
    }
}
