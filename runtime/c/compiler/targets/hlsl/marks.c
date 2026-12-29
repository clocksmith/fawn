/* SPDX-License-Identifier: MIT
 * Copyright (c) 2026 Doe contributors */
#include "private.h"
#include "../../src/stage.h"
#include <inttypes.h>

/* Opt-in write marks (DOE_COMPILER_WRITE_MARKS, HLSL target).
 *
 * Matches compiler/src/spirv_marks.c semantics:
 * - Every store or write-atomic on a read_write storage buffer marks each
 *   64 KiB page touched (plus tail page when value size exceeds guaranteed
 *   binding alignment of min(type_alignment, 32)).
 * - Every textureStore on a 2D or 2D-array storage texture marks its 256x256
 *   texel tile in that layer.
 * - Hidden UAV mark buffer at DOE_COMPILER_WRITE_MARK_GROUP (space0),
 *   DOE_COMPILER_WRITE_MARK_BINDING (u1000) as RWStructuredBuffer<uint>.
 * - Hidden root-constant cbuffer at b1, space7 carrying two uint words per
 *   writable storage resource (slot k = source-order rank among writable
 *   storage resources): word 2k = first mark index, word 2k + 1 = binding byte
 *   offset (buffer), tiles per row (2D texture), or (tiles_y << 16) | tiles_x
 *   (2D-array texture).
 * - Indices are clamped to len - 1, which the consumer reserves as a sink. */

enum { MARK_PAGE_BYTES = 1u << DOE_COMPILER_WRITE_MARK_PAGE_SHIFT, MARK_BINDING_ALIGNMENT = 32u };

static bool writable_resource(const ResourceRecord *r) {
    return (r->kind == DOE_COMPILER_STORAGE_BUFFER && r->access == DOE_COMPILER_READ_WRITE) ||
        (r->kind == DOE_COMPILER_STORAGE_TEXTURE &&
         (r->access == DOE_COMPILER_WRITE || r->access == DOE_COMPILER_READ_WRITE));
}

static uint32_t mark_slot(const CompilerWorkspace *c, uint32_t resource) {
    uint32_t slot = 0u;
    for (uint32_t i = 0u; i < resource; ++i)
        if (writable_resource(&c->resources[i])) ++slot;
    return slot;
}

static uint64_t stored_size(const CompilerWorkspace *c, const IrInstruction *ir) {
    return atomic_opcode(ir->opcode) ? 4u : type_size(c, ir->type);
}

static uint64_t stored_alignment(const CompilerWorkspace *c, const IrInstruction *ir) {
    return atomic_opcode(ir->opcode) ? 4u : type_alignment(c, ir->type);
}

static bool marks_tail(const CompilerWorkspace *c, const IrInstruction *ir) {
    const uint64_t alignment = stored_alignment(c, ir);
    return stored_size(c, ir) > (alignment < MARK_BINDING_ALIGNMENT ? alignment : MARK_BINDING_ALIGNMENT);
}

bool hlsl_marks_active(const HlslEmitter *e) {
    return e->uses_write_marks;
}

bool hlsl_marks_buffer_write(const HlslEmitter *e, const IrInstruction *ir) {
    const CompilerWorkspace *c = e->module;
    const bool write = ir->opcode == IR_ACCESS_STORE ||
        (atomic_opcode(ir->opcode) && ir->opcode != IR_ATOMIC_LOAD);
    if (!e->uses_write_marks || !write || ir->operands.access.category != ROOT_RESOURCE ||
        ir->operands.access.root >= c->resource_count) return false;
    const ResourceRecord *r = &c->resources[ir->operands.access.root];
    return r->kind == DOE_COMPILER_STORAGE_BUFFER && r->access == DOE_COMPILER_READ_WRITE;
}

void hlsl_marks_declare(HlslEmitter *e) {
    const CompilerWorkspace *c = e->module;
    e->uses_write_marks = false;
    if ((c->module_flags & MODULE_WRITE_MARKS) == 0u) return;
    if (stage_kind(&c->functions[c->entries[e->entry].function]) == DOE_COMPILER_STAGE_VERTEX) return;
    uint32_t count = 0u;
    for (uint32_t i = 0u; i < c->resource_count; ++i) {
        const ResourceRecord *r = &c->resources[i];
        if (!writable_resource(r)) continue;
        if (r->group == DOE_COMPILER_WRITE_MARK_GROUP && r->binding == DOE_COMPILER_WRITE_MARK_BINDING) {
            e->offset = r->source_offset;
            hlsl_error(e, "binding is reserved for write marks");
            return;
        }
        ++count;
    }
    if (count == 0u) return;
    if (count > DOE_COMPILER_WRITE_MARK_MAX_SLOTS) {
        hlsl_error(e, "write marks support at most 16 writable storage resources per module");
        return;
    }
    for (uint32_t i = 0u; i < c->workgroup_count; ++i) {
        if (c->workgroups[i].state.resolved.address_space == MODULE_IMMEDIATE) {
            hlsl_error(e, "write marks use the immediate range; var<immediate> is refused");
            return;
        }
    }
    e->uses_write_marks = true;
    hlsl_format(e, "RWStructuredBuffer<uint> doe_write_marks : register(u%u, space%u);\n",
        DOE_COMPILER_WRITE_MARK_BINDING, DOE_COMPILER_WRITE_MARK_GROUP);
    hlsl_format(e, "cbuffer DoeWriteMarkBases : register(b%u, space%u) {\n",
        DOE_COMPILER_HLSL_IMMEDIATE_REGISTER, DOE_COMPILER_HLSL_IMMEDIATE_SPACE);
    for (uint32_t i = 0u; i < 2u * count && !e->failed; ++i)
        hlsl_format(e, "    uint doe_mark_w%u;\n", i);
    hlsl_text(e, "};\n");
    hlsl_text(e, "void doe_mark_word(uint index) {\n");
    hlsl_text(e, "    uint len = 0u, stride = 0u;\n");
    hlsl_text(e, "    doe_write_marks.GetDimensions(len, stride);\n");
    hlsl_text(e, "    uint last = len - 1u;\n");
    hlsl_text(e, "    doe_write_marks[index < last ? index : last] = 1u;\n");
    hlsl_text(e, "}\n");
}

void hlsl_marks_buffer(HlslEmitter *e, const IrInstruction *ir) {
    if (!hlsl_marks_buffer_write(e, ir)) return;
    const CompilerWorkspace *c = e->module;
    const uint64_t size = stored_size(c, ir);
    if (size == 0u || size > MARK_PAGE_BYTES) {
        e->offset = ir->source_offset;
        hlsl_error(e, "write marks refuse a storage store larger than one 64 KiB page");
        return;
    }
    const uint32_t slot = mark_slot(c, ir->operands.access.root);
    hlsl_indent(e);
    hlsl_format(e, "doe_mark_word(doe_mark_w%u + ((doe_mark_w%u + offset) >> %uu));\n",
        2u * slot, 2u * slot + 1u, DOE_COMPILER_WRITE_MARK_PAGE_SHIFT);
    if (marks_tail(c, ir)) {
        hlsl_indent(e);
        hlsl_format(e, "doe_mark_word(doe_mark_w%u + ((doe_mark_w%u + offset + %" PRIu64 "u) >> %uu));\n",
            2u * slot, 2u * slot + 1u, size - 1u, DOE_COMPILER_WRITE_MARK_PAGE_SHIFT);
    }
}

void hlsl_marks_texel(HlslEmitter *e, const IrInstruction *ir, uint32_t texture, uint32_t coordinates,
    uint32_t layer, uint32_t dimension) {
    if (!e->uses_write_marks) return;
    const CompilerWorkspace *c = e->module;
    if (texture == 0u || texture > c->instruction_count || c->instructions[texture - 1u].opcode != IR_HANDLE) {
        e->offset = ir->source_offset;
        hlsl_error(e, "write marks refuse textureStore through a function parameter");
        return;
    }
    const uint32_t resource = c->instructions[texture - 1u].operands.scalar.binding;
    if (resource >= c->resource_count ||
        (dimension != DOE_COMPILER_VIEW_2D && dimension != DOE_COMPILER_VIEW_2D_ARRAY)) {
        e->offset = ir->source_offset;
        hlsl_error(e, "write marks support textureStore on 2D and 2D-array storage textures only");
        return;
    }
    const uint32_t slot = mark_slot(c, resource);
    hlsl_indent(e);
    hlsl_text(e, "uint2 doe_mc = uint2(");
    hlsl_value(e, coordinates);
    hlsl_text(e, ");\n");
    if (dimension == DOE_COMPILER_VIEW_2D_ARRAY) {
        hlsl_indent(e);
        hlsl_text(e, "uint doe_ml = uint(");
        hlsl_value(e, layer);
        hlsl_text(e, ");\n");
        hlsl_indent(e);
        hlsl_format(e, "uint doe_tx = doe_mark_w%u & 65535u;\n", 2u * slot + 1u);
        hlsl_indent(e);
        hlsl_format(e, "uint doe_ty = doe_mark_w%u >> 16u;\n", 2u * slot + 1u);
        hlsl_indent(e);
        hlsl_format(e,
            "doe_mark_word(doe_mark_w%u + doe_ml * (doe_tx * doe_ty) + (doe_mc.y >> %uu) * doe_tx + (doe_mc.x >> %uu));\n",
            2u * slot, DOE_COMPILER_WRITE_MARK_TILE_SHIFT, DOE_COMPILER_WRITE_MARK_TILE_SHIFT);
        return;
    }
    hlsl_indent(e);
    hlsl_format(e, "doe_mark_word(doe_mark_w%u + (doe_mc.y >> %uu) * doe_mark_w%u + (doe_mc.x >> %uu));\n",
        2u * slot, DOE_COMPILER_WRITE_MARK_TILE_SHIFT, 2u * slot + 1u, DOE_COMPILER_WRITE_MARK_TILE_SHIFT);
}
