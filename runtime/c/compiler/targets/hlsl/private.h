/* SPDX-License-Identifier: MIT
 * Copyright (c) 2026 Doe contributors */
#ifndef DOE_HLSL_PRIVATE_H
#define DOE_HLSL_PRIVATE_H
#include "hlsl.h"
#include "../closure.h"
#include "../ir_view.h"
#include "../loop_bounds.h"
#include "../../include/doe_compiler_translation.h"
/* Definite assignment of one function's values over its structured regions
 * (assignment.c). A value's region is where it is first assigned: 0 before that,
 * HLSL_NEEDS_ZERO if it may be read elsewhere. */
#define HLSL_NEEDS_ZERO UINT32_C(0x0fffffff)
typedef struct {
    uint32_t first, count, regions, depth;
    bool valid;
    uint32_t stack[2u * DOE_HLSL_MAX_DEPTH + 2u]; /* A loop level opens two: header and body. */
    uint32_t *region; /* The top four bits count uses during the walk, then hold the depth of a move. */
} HlslAssignment;
typedef struct {
    Source *source;
    TargetClosure closure;
    const CompilerWorkspace *module;
    char *output;
    size_t capacity, position;
    uint64_t traversal_left;
    uint32_t selected_entry, entry, function_end, offset;
    unsigned indent;
    bool failed, needs_dispatch, uses_subgroups, uses_native16, uses_wave_counter, uses_array_views, uses_raw_storage;
    bool raw_compute, uses_draw_offsets, uses_storage_sizes, uses_write_marks, uses_indexed_aggregate_loads, uses_indexed_object_stores;
    uint32_t shader_model;
    DoeHlslMetadata metadata;
    const TargetLoopBound *loop_bound; /* Of the innermost loop being written, or NULL. */
    bool counted_loop; /* The function being written has a loop that stops when its counter runs out. */
    HlslAssignment *assignment; /* Non-NULL only during a function's analysis walk. */
    const HlslAssignment *moves; /* Non-NULL only while a function's body is written. */
} HlslEmitter;
/* Records value id's first assignment, written unconditionally where it stands. */
void hlsl_define(HlslEmitter *, uint32_t id);
/* The same, and writes "vN = ". */
void hlsl_assign(HlslEmitter *, uint32_t id);
void hlsl_assignment_use(HlslEmitter *, uint32_t id);
/* Value id must stay a variable. */
void hlsl_assignment_keep(HlslEmitter *, uint32_t id);
bool hlsl_assignment_enter(HlslEmitter *);
void hlsl_assignment_leave(HlslEmitter *);
/* Walks the function body without output; true when value id needs no zero initializer. */
void hlsl_assignment_analyze(HlslEmitter *, uint32_t function, HlslAssignment *);
bool hlsl_assigned(const HlslAssignment *, uint32_t id);
/* True when value id has no variable: its text stands at its one use. */
bool hlsl_moved(const HlslAssignment *, uint32_t id);
/* Whether a value access reads a part known to the compiler. */
bool hlsl_part_fixed(const HlslEmitter *, const IrInstruction *);
void hlsl_part(HlslEmitter *, const IrInstruction *);
void hlsl_vector(HlslEmitter *, const IrInstruction *);
void hlsl_text(HlslEmitter *, const char *);
void hlsl_format(HlslEmitter *, const char *, ...);
void hlsl_line(HlslEmitter *, const char *);
void hlsl_indent(HlslEmitter *);
void hlsl_error(HlslEmitter *, const char *);
void hlsl_type(HlslEmitter *, TypeId);
void hlsl_zero(HlslEmitter *, TypeId);
void hlsl_value(HlslEmitter *, uint32_t);
TypeId hlsl_value_type(HlslEmitter *, uint32_t);
void hlsl_constant(HlslEmitter *, TypeId, uint64_t, bool);
void hlsl_types(HlslEmitter *);
void hlsl_constants(HlslEmitter *);
void hlsl_resources(HlslEmitter *);
bool hlsl_raw_storage(const HlslEmitter *, uint32_t);
bool hlsl_dxc_compute(HlslEmitter *);
/* 32-bit scalar storage/uniform accesses are written at the access site, not
 * through a doe_rN_load/store helper; aggregate helpers still call scalar ones. */
bool hlsl_inline_scalar(const CompilerWorkspace *, TypeId);
void hlsl_inline_load(HlslEmitter *, uint32_t resource, TypeId type);
void hlsl_inline_store_open(HlslEmitter *, uint32_t resource);
void hlsl_inline_store_close(HlslEmitter *, uint32_t resource);
void hlsl_register(HlslEmitter *, uint32_t resource, uint32_t kind, uint32_t stride);
void hlsl_handle_type(HlslEmitter *, TypeId);
void hlsl_image_resource(HlslEmitter *, uint32_t);
void hlsl_image(HlslEmitter *, const IrInstruction *);
void hlsl_handle(HlslEmitter *, const IrInstruction *);
bool hlsl_image_uav(const TypeRecord *);
uint32_t hlsl_image_components(HlslEmitter *, const TypeRecord *);
void hlsl_numeric_helpers(HlslEmitter *);
void hlsl_expression(HlslEmitter *, const IrInstruction *);
void hlsl_composite(HlslEmitter *, const IrInstruction *);
void hlsl_array_length(HlslEmitter *, const IrInstruction *);
void hlsl_access(HlslEmitter *, const IrInstruction *);
void hlsl_private_initialization(HlslEmitter *);
/* True when the selected entry needs a binding length from its view or size table. */
bool hlsl_storage_size_used(HlslEmitter *, uint32_t resource);
void hlsl_functions(HlslEmitter *);
void hlsl_entry_name(HlslEmitter *, uint32_t);
bool hlsl_graphics_admit(HlslEmitter *);
void hlsl_graphics_context(HlslEmitter *);
void hlsl_graphics_wrapper(HlslEmitter *);
void hlsl_stage_input(HlslEmitter *, const IrInstruction *);
void hlsl_block(HlslEmitter *, uint32_t *, unsigned, uint32_t, bool);
bool hlsl_entry_resource(HlslEmitter *, uint32_t);
bool hlsl_entry_workgroup(HlslEmitter *, uint32_t);
bool hlsl_native_dimension(const HlslEmitter *, TypeId);
bool hlsl_function_used(HlslEmitter *, uint32_t);
void hlsl_float_pack_helpers(HlslEmitter *);
void hlsl_float_pack_expression(HlslEmitter *, const IrInstruction *, NumericBuiltinKind);
void hlsl_subgroup(HlslEmitter *, const IrInstruction *, NumericBuiltinKind);
bool hlsl_marks_active(const HlslEmitter *);
bool hlsl_marks_buffer_write(const HlslEmitter *, const IrInstruction *);
void hlsl_marks_declare(HlslEmitter *);
void hlsl_marks_buffer(HlslEmitter *, const IrInstruction *);
void hlsl_marks_texel(HlslEmitter *, const IrInstruction *, uint32_t texture, uint32_t coordinates,
    uint32_t layer, uint32_t dimension);
uint32_t hlsl_profile(HlslEmitter *);
#endif
