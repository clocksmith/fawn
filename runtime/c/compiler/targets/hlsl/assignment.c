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
 * many times longer for a large function whose values all start as zero. */
#include "private.h"

static bool local_index(const HlslAssignment *a, uint32_t id, uint32_t *index) {
    if (a == NULL || !a->valid || id == 0u || id - 1u < a->first || id - 1u - a->first >= a->count) return false;
    *index = id - 1u - a->first;
    return true;
}
void hlsl_define(HlslEmitter *e, uint32_t id) {
    HlslAssignment *a = e->assignment;
    uint32_t index;
    if (!local_index(a, id, &index) || a->region[index] != 0u) return;
    if (a->depth == 0u) { a->valid = false; return; }
    a->region[index] = a->stack[a->depth - 1u];
}
void hlsl_assignment_use(HlslEmitter *e, uint32_t id) {
    HlslAssignment *a = e->assignment;
    uint32_t index;
    if (!local_index(a, id, &index)) return;
    for (uint32_t i = 0u; i < a->depth; ++i)
        if (a->stack[i] == a->region[index]) return;
    a->region[index] = HLSL_NEEDS_ZERO;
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
}
bool hlsl_assigned(const HlslAssignment *a, uint32_t id) {
    uint32_t index;
    return local_index(a, id, &index) && a->region[index] != 0u && a->region[index] != HLSL_NEEDS_ZERO;
}
