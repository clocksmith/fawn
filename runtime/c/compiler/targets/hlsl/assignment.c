/* SPDX-License-Identifier: MIT
 * Copyright (c) 2026 Doe contributors
 * Definite assignment for HLSL value locals. A value needs no zero initializer
 * only when its first assignment is written unconditionally at its own statement
 * (hlsl_define) and every later reference lies after it, in the same structured
 * region or one nested inside it. If/else arms, switch cases and short-circuit
 * right sides are separate regions. So are a loop's body and continuing, inside
 * the region of its header: a value defined in the body and read in continuing
 * (reachable through continue) keeps its initializer. Any
 * reference before the definition, outside its region, or without a recorded
 * definition keeps the initializer. The analysis walks the same emission code
 * without output. Its regions lie in the module's values, which hold one word per
 * instruction and which only the SPIR-V target and earlier analyses use. DXC needs
 * many times longer for a large function whose values all start as zero.
 *
 * The same walk finds moves: swizzles, fixed parts of values, vector constructors
 * and vector constants. They calculate nothing and read no memory. One whose value
 * is written once, in the region that assigns it, needs no variable: its text
 * stands at that use. Its operands are values, which nothing assigns in between. */
#include "private.h"
enum { USES_SHIFT = 28, USED_ONCE = 1, USED_OFTEN = 2, MAX_MOVE_DEPTH = 8 };

static bool local_index(const HlslAssignment *a, uint32_t id, uint32_t *index) {
    if (a == NULL || !a->valid || id == 0u || id - 1u < a->first || id - 1u - a->first >= a->count) return false;
    *index = id - 1u - a->first;
    return true;
}
void hlsl_define(HlslEmitter *e, uint32_t id) {
    HlslAssignment *a = e->assignment;
    uint32_t index;
    if (!local_index(a, id, &index) || (a->region[index] & HLSL_NEEDS_ZERO) != 0u) return;
    if (a->depth == 0u) { a->valid = false; return; }
    a->region[index] |= a->stack[a->depth - 1u];
}
void hlsl_assign(HlslEmitter *e, uint32_t id) {
    hlsl_define(e, id);
    hlsl_format(e, "v%u = ", id);
}
void hlsl_assignment_keep(HlslEmitter *e, uint32_t id) {
    uint32_t index;
    if (local_index(e->assignment, id, &index))
        e->assignment->region[index] = (e->assignment->region[index] & HLSL_NEEDS_ZERO) | (uint32_t)USED_OFTEN << USES_SHIFT;
}
void hlsl_assignment_use(HlslEmitter *e, uint32_t id) {
    HlslAssignment *a = e->assignment;
    uint32_t index;
    if (!local_index(a, id, &index)) return;
    const uint32_t region = a->region[index] & HLSL_NEEDS_ZERO;
    if (a->region[index] >> USES_SHIFT == 0u && a->depth != 0u && a->stack[a->depth - 1u] == region)
        a->region[index] |= (uint32_t)USED_ONCE << USES_SHIFT;
    else hlsl_assignment_keep(e, id);
    for (uint32_t i = 0u; i < a->depth; ++i)
        if (a->stack[i] == region) return;
    a->region[index] |= HLSL_NEEDS_ZERO;
}
bool hlsl_assignment_enter(HlslEmitter *e) {
    HlslAssignment *a = e->assignment;
    if (a == NULL) return true;
    if (a->depth >= sizeof(a->stack) / sizeof(*a->stack) || a->regions == HLSL_NEEDS_ZERO - 1u) { a->valid = false; return false; }
    a->stack[a->depth++] = ++a->regions;
    return true;
}
void hlsl_assignment_leave(HlslEmitter *e) {
    HlslAssignment *a = e->assignment;
    if (a != NULL && a->depth != 0u) --a->depth;
}
static bool vector_type(const CompilerWorkspace *c, TypeId type) {
    return type >= IR_PRIMITIVE_COUNT && type - IR_PRIMITIVE_COUNT < c->type_count &&
        c->types[type - IR_PRIMITIVE_COUNT].kind == TYPE_VECTOR;
}
static uint32_t move_depth(const HlslAssignment *a, uint32_t id) {
    uint32_t index;
    return local_index(a, id, &index) ? a->region[index] >> USES_SHIFT : 0u;
}
/* How many moves its text would nest, itself included. 0 for an instruction that is no move. */
static uint32_t nested_moves(const HlslEmitter *e, const HlslAssignment *a, const IrInstruction *ir) {
    const CompilerWorkspace *c = e->module;
    if (ir->opcode == IR_SWIZZLE) return 1u + move_depth(a, ir->operands.scalar.left);
    if (hlsl_part_fixed(e, ir)) return 1u + move_depth(a, ir->operands.access.root);
    if (!vector_type(c, ir->type)) return 0u;
    if (ir->opcode == IR_CONSTANT) return ir->operands.scalar.left != 0u ? 1u : 0u;
    const uint32_t first = ir->operands.composite.first, count = ir->operands.composite.count;
    if (ir->opcode != IR_COMPOSITE || count == 0u || first > c->operand_count || count > c->operand_count - first) return 0u;
    uint32_t deepest = 0u;
    for (uint32_t i = 0u; i < count; ++i) {
        const uint32_t depth = move_depth(a, c->typed_operands[first + i]);
        if (depth > deepest) deepest = depth;
    }
    return 1u + deepest;
}
/* Replaces each count of uses by the depth of the move, or 0. Operands come before their uses. */
static void find_moves(const HlslEmitter *e, HlslAssignment *a) {
    for (uint32_t i = 0u; i < a->count; ++i) {
        const IrInstruction *ir = &e->module->instructions[a->first + i];
        const uint32_t uses = a->region[i] >> USES_SHIFT, region = a->region[i] & HLSL_NEEDS_ZERO;
        a->region[i] = region;
        if (uses != USED_ONCE || region == 0u || region == HLSL_NEEDS_ZERO || ir->result != a->first + i + 1u) continue;
        const uint32_t depth = nested_moves(e, a, ir);
        if (depth <= MAX_MOVE_DEPTH) a->region[i] |= depth << USES_SHIFT;
    }
}
void hlsl_assignment_analyze(HlslEmitter *e, uint32_t function, HlslAssignment *a) {
    const FunctionRecord *f = &e->module->functions[function];
    a->first = f->instruction_start;
    a->count = f->instruction_end - f->instruction_start;
    a->regions = a->depth = 0u;
    a->region = e->module->values + a->first;
    for (uint32_t i = 0u; i < a->count; ++i) a->region[i] = 0u;
    a->valid = true;
    /* The walk writes no text and leaves no emitter state behind. */
    const HlslEmitter saved = *e;
    e->output = NULL;
    e->position = 0u;
    e->assignment = a;
    e->function_end = f->instruction_end;
    uint32_t cursor = f->instruction_start;
    hlsl_block(e, &cursor, 0u, NO_ID, false);
    const bool walked = !e->failed && cursor == f->instruction_end;
    *e = saved;
    if (!walked) a->valid = false;
    if (a->valid) find_moves(e, a);
}
bool hlsl_assigned(const HlslAssignment *a, uint32_t id) {
    uint32_t index;
    if (!local_index(a, id, &index)) return false;
    const uint32_t region = a->region[index] & HLSL_NEEDS_ZERO;
    return region != 0u && region != HLSL_NEEDS_ZERO;
}
bool hlsl_moved(const HlslAssignment *a, uint32_t id) {
    return move_depth(a, id) != 0u;
}
