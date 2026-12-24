/* SPDX-License-Identifier: MIT
 * Copyright (c) 2026 Doe contributors
 * Whether a loop must end. Metal and Direct3D compilers may assume that every
 * loop does, and then drop one that does not together with the bounds checks
 * that its exit condition seems to make needless. Text targets count the
 * rounds of every other loop, so that it ends as well.
 *
 * DXC drops such a loop too, but was not seen to drop a bounds check. The
 * driver's own compiler comes after it, so HLSL keeps the counter, although an
 * endless loop then runs until the device is lost. WebGPU allows a lost device
 * there, but never an access outside a binding.
 *
 * A loop must end when one local integer changes by a constant in every round
 * and a comparison with it leaves the loop. The rule is the one of
 * runtime/js/wgsl-loop-bounds.js. It only reads the IR. */
#ifndef DOE_TARGET_LOOP_BOUNDS_H
#define DOE_TARGET_LOOP_BOUNDS_H
#include "../src/internal.h"

typedef struct TargetLoopBound {
    bool ends;
    /* A counter could jump over a limit near the end of the integer range and
     * so never stop. If the loop has no other way out, lowering that limit
     * changes no loop that ends: this comparison uses `last` where its limit
     * is beyond it. 0 for none. */
    uint32_t compare;
    bool limit_left;
    uint32_t last;
} TargetLoopBound;
/* Give up on longer conditions and on loops with more comparisons, and count the rounds instead. */
enum { TARGET_LOOP_TERMS = 16, TARGET_LOOP_CANDIDATES = 8, TARGET_LOOP_VALUES = 32 };
typedef struct TargetLoop {
    const CompilerWorkspace *c;
    uint32_t begin, test, continuing, end;
    uint32_t first_continue; /* NO_ID without one. */
    uint32_t exits;
    uint32_t candidates;
} TargetLoop;
typedef struct TargetLoopTerm { uint32_t value; bool negated, only; } TargetLoopTerm; /* `only`: the sole way out. */

static inline const IrInstruction *target_loop_value(const TargetLoop *loop, uint32_t id) {
    if (id == 0u || id > loop->c->instruction_count || loop->c->instructions[id - 1u].result != id) return NULL;
    return &loop->c->instructions[id - 1u];
}
/* +1 at the start of a structured region, -1 at its end. */
static inline int target_region_step(IrOpcode opcode) {
    if (opcode == IR_IF || opcode == IR_SWITCH_BEGIN || opcode == IR_SHORT_BEGIN || opcode == IR_LOOP_BEGIN) return 1;
    if (opcode == IR_END_IF || opcode == IR_END_SWITCH || opcode == IR_SHORT_END || opcode == IR_END_LOOP) return -1;
    return 0;
}
static inline bool target_loop_parts(TargetLoop *loop, uint32_t function_end) {
    uint32_t nested = 0u;
    loop->test = loop->continuing = loop->first_continue = NO_ID;
    for (uint32_t i = loop->begin + 1u; i < function_end; ++i) {
        const IrOpcode opcode = loop->c->instructions[i].opcode;
        if (opcode == IR_RETURN || (nested == 0u && (opcode == IR_BREAK || opcode == IR_BREAK_IF ||
            (opcode == IR_LOOP_TEST && loop->c->instructions[i].operands.scalar.left != 0u)))) ++loop->exits;
        if (opcode == IR_LOOP_BEGIN) ++nested;
        else if (nested != 0u) nested -= opcode == IR_END_LOOP ? 1u : 0u;
        else if (opcode == IR_LOOP_TEST) loop->test = i;
        else if (opcode == IR_CONTINUE && loop->first_continue == NO_ID) loop->first_continue = i;
        else if (opcode == IR_LOOP_CONTINUING) loop->continuing = i;
        else if (opcode == IR_END_LOOP) {
            loop->end = i;
            return loop->test != NO_ID && loop->continuing != NO_ID;
        }
    }
    return false;
}
/* The local i32 or u32 variable that a value inside the loop reads, or NO_ID. */
static inline uint32_t target_loop_counter(const TargetLoop *loop, uint32_t id) {
    const IrInstruction *ir = target_loop_value(loop, id);
    if (ir == NULL || id - 1u <= loop->begin || ir->opcode != IR_LOCAL_LOAD || (ir->type != IR_I32 && ir->type != IR_U32)) return NO_ID;
    return ir->operands.scalar.binding;
}
static inline bool target_loop_constant(const TargetLoop *loop, uint32_t id, int64_t *value) {
    const IrInstruction *ir = target_loop_value(loop, id);
    if (ir == NULL || ir->opcode != IR_CONSTANT || ir->operands.scalar.left != 0u ||
        (ir->type != IR_I32 && ir->type != IR_U32)) return false;
    const uint32_t bits = ir->operands.scalar.literal;
    *value = ir->type == IR_I32 && bits > INT32_MAX ? (int64_t)bits - (INT64_C(1) << 32) : (int64_t)bits;
    return true;
}
static inline bool target_loop_passes_pointer(const TargetLoop *loop, const IrInstruction *call, uint32_t local) {
    const uint32_t first = call->operands.scalar.left, count = call->operands.scalar.right;
    if (first > loop->c->operand_count || count > loop->c->operand_count - first) return true;
    for (uint32_t i = 0u; i < count; ++i) {
        const IrInstruction *argument = target_loop_value(loop, loop->c->typed_operands[first + i]);
        if (argument != NULL && argument->opcode == IR_ADDRESS &&
            argument->operands.access.category == ROOT_LOCAL && argument->operands.access.root == local) return true;
    }
    return false;
}
/* What every round adds to the counter, or 0 unless one statement that every round reaches does nothing else. */
static inline int64_t target_loop_step(const TargetLoop *loop, uint32_t local) {
    const IrInstruction *store = NULL;
    int depth = 0;
    for (uint32_t i = loop->begin + 1u; i < loop->end; ++i) {
        const IrInstruction *ir = &loop->c->instructions[i];
        depth += target_region_step(ir->opcode);
        if (ir->opcode == IR_LOCAL_STORE && ir->operands.scalar.binding == local) {
            if (store != NULL || depth != 0 || (loop->first_continue != NO_ID && i < loop->continuing)) return 0;
            store = ir;
        } else if (ir->opcode == IR_ACCESS_STORE && ir->operands.access.category == ROOT_LOCAL &&
            ir->operands.access.root == local) return 0;
        else if (ir->opcode == IR_CALL && target_loop_passes_pointer(loop, ir, local)) return 0;
    }
    const IrInstruction *sum = store == NULL ? NULL : target_loop_value(loop, store->operands.scalar.right);
    int64_t step;
    if (sum == NULL || (sum->opcode != IR_ADD && sum->opcode != IR_SUBTRACT)) return 0;
    const uint32_t left = sum->operands.scalar.left, right = sum->operands.scalar.right;
    if (target_loop_counter(loop, left) == local && target_loop_constant(loop, right, &step))
        return sum->opcode == IR_ADD ? step : -step;
    return sum->opcode == IR_ADD && target_loop_counter(loop, right) == local && target_loop_constant(loop, left, &step) ? step : 0;
}
static inline bool target_loop_memory_fixed(const CompilerWorkspace *c, const IrInstruction *ir) {
    const uint32_t root = ir->operands.access.root;
    if (ir->operands.access.category == ROOT_RESOURCE)
        return root < c->resource_count && c->resources[root].access != DOE_COMPILER_READ_WRITE;
    return ir->operands.access.category == ROOT_WORKGROUP && root < c->workgroup_count &&
        c->workgroups[root].state.resolved.address_space == MODULE_IMMEDIATE;
}
static inline bool target_loop_arithmetic(IrOpcode opcode) {
    return opcode == IR_ADD || opcode == IR_SUBTRACT || opcode == IR_MULTIPLY || opcode == IR_DIVIDE ||
        opcode == IR_REMAINDER || opcode == IR_BIT_AND || opcode == IR_BIT_OR || opcode == IR_BIT_XOR ||
        opcode == IR_SHIFT_LEFT || opcode == IR_SHIFT_RIGHT;
}
/* Whether a value is the same in every round: made before the loop, or only from such values. */
static inline bool target_loop_fixed(const TargetLoop *loop, uint32_t id) {
    const CompilerWorkspace *c = loop->c;
    uint32_t pending[TARGET_LOOP_VALUES] = {id}, count = 1u, budget = TARGET_LOOP_VALUES;
    while (count != 0u) {
        id = pending[--count];
        if (id > c->limits.instructions || (id != 0u && id - 1u < loop->begin)) continue; /* A parameter, or older. */
        const IrInstruction *ir = target_loop_value(loop, id);
        if (ir == NULL || budget-- == 0u || count + 2u > TARGET_LOOP_VALUES) return false;
        const IrOpcode opcode = ir->opcode;
        if (opcode == IR_CONSTANT || opcode == IR_ARRAY_LENGTH || opcode == IR_INPUT || opcode == IR_STAGE_INPUT) continue;
        const bool pair = target_loop_arithmetic(opcode);
        if (pair || opcode == IR_NEGATE || opcode == IR_COMPLEMENT || opcode == IR_CONVERT || opcode == IR_BITCAST) {
            pending[count++] = ir->operands.scalar.left;
            if (pair) pending[count++] = ir->operands.scalar.right;
            continue;
        }
        if (opcode != IR_ACCESS_LOAD || !target_loop_memory_fixed(c, ir)) return false;
        for (uint32_t path = ir->operands.access.path; path != NO_ID; path = c->accesses[path].parent) {
            if (path >= c->access_count || count == TARGET_LOOP_VALUES) return false;
            const AccessStep *step = &c->accesses[path];
            if (step->parent != NO_ID && step->parent >= path) return false;
            if (step->kind == ACCESS_INDEX_U32 || step->kind == ACCESS_INDEX_I32) pending[count++] = step->index;
        }
    }
    return true;
}
/* Whether `counter op limit` becomes false in some round when each adds `step`. The counter wraps, so in the end it
 * takes every value that differs from its start by a multiple of `gap`, the largest power of two in the step. */
static inline bool target_loop_runs_out(const TargetLoop *loop, uint32_t compare, bool limit_left,
        Comparison op, int64_t step, bool only, TargetLoopBound *bound) {
    const IrInstruction *ir = &loop->c->instructions[compare - 1u];
    const uint32_t limit = limit_left ? ir->operands.scalar.left : ir->operands.scalar.right;
    const uint32_t bits = (uint32_t)step;
    const int64_t gap = (int64_t)(bits & (0u - bits));
    if (gap == 1 && (op == COMPARE_LESS || op == COMPARE_GREATER)) return true; /* The extreme value fails. */
    if (!target_loop_fixed(loop, limit)) return false;
    if (op == COMPARE_NOT_EQUAL) return gap == 1;
    const bool is_signed = target_loop_value(loop, limit_left ? ir->operands.scalar.right : ir->operands.scalar.left)->type == IR_I32;
    const int64_t minimum = is_signed ? INT32_MIN : 0, maximum = is_signed ? INT32_MAX : UINT32_MAX;
    const bool up = op == COMPARE_LESS || op == COMPARE_LESS_EQUAL;
    const int64_t last = up ? maximum - gap + (op == COMPARE_LESS ? 1 : 0) : minimum + gap - (op == COMPARE_GREATER ? 1 : 0);
    int64_t value;
    if (target_loop_constant(loop, limit, &value) && (up ? value <= last : value >= last)) return true;
    if (!up || step < 0 || !only) return false;
    bound->compare = compare;
    bound->limit_left = limit_left;
    bound->last = (uint32_t)last;
    return true;
}
/* The loop goes on only while each of these terms holds. True when one must fail in the end. */
static inline bool target_loop_condition(TargetLoop *loop, uint32_t value, bool negated, TargetLoopBound *bound) {
    static const Comparison opposite[] = {COMPARE_NOT_EQUAL, COMPARE_EQUAL, COMPARE_GREATER_EQUAL, COMPARE_GREATER,
        COMPARE_LESS_EQUAL, COMPARE_LESS};
    static const Comparison mirrored[] = {COMPARE_EQUAL, COMPARE_NOT_EQUAL, COMPARE_GREATER, COMPARE_GREATER_EQUAL,
        COMPARE_LESS, COMPARE_LESS_EQUAL};
    TargetLoopTerm terms[TARGET_LOOP_TERMS] = {{value, negated, loop->exits == 1u}};
    uint32_t count = 1u;
    while (count != 0u) {
        const TargetLoopTerm term = terms[--count];
        const IrInstruction *ir = target_loop_value(loop, term.value);
        if (ir == NULL || count + 2u > TARGET_LOOP_TERMS) continue;
        const uint32_t left = ir->operands.scalar.left, right = ir->operands.scalar.right;
        const bool either = ir->opcode == IR_BIT_OR || (ir->opcode == IR_SHORT_END && ir->operands.scalar.literal != 0u);
        if (ir->opcode == IR_NOT) terms[count++] = (TargetLoopTerm){left, !term.negated, term.only};
        else if (ir->opcode == IR_BIT_AND || ir->opcode == IR_BIT_OR || ir->opcode == IR_SHORT_END) {
            if (ir->type != IR_BOOL || either != term.negated) continue;
            terms[count++] = (TargetLoopTerm){left, term.negated, false};
            terms[count++] = (TargetLoopTerm){right, term.negated, false};
        } else if (ir->opcode == IR_COMPARE && ir->operands.scalar.literal <= COMPARE_GREATER_EQUAL) {
            const Comparison own = (Comparison)ir->operands.scalar.literal, op = term.negated ? opposite[own] : own;
            for (unsigned side = 0u; side < 2u && op != COMPARE_EQUAL; ++side) {
                const uint32_t local = target_loop_counter(loop, side == 0u ? left : right);
                if (local == NO_ID || loop->candidates++ >= TARGET_LOOP_CANDIDATES) continue;
                const int64_t step = target_loop_step(loop, local);
                if (step != 0 && target_loop_runs_out(loop, term.value, side != 0u,
                    side == 0u ? op : mirrored[op], step, term.only, bound)) return true;
            }
        }
    }
    return false;
}
/* `begin` is the loop's IR_LOOP_BEGIN. A loop that this cannot follow counts as one that may never end. */
static inline TargetLoopBound target_loop_bound(const CompilerWorkspace *c, uint32_t begin, uint32_t function_end) {
    TargetLoop loop = {.c = c, .begin = begin};
    TargetLoopBound bound = {0};
    if (!target_loop_parts(&loop, function_end)) return bound;
    const uint32_t test = c->instructions[loop.test].operands.scalar.left;
    bound.ends = test != 0u && target_loop_condition(&loop, test, false, &bound);
    /* A branch of the body that always leaves the loop: its condition is one more way out, if every round reaches it. */
    int depth = 0;
    uint32_t condition = 0u;
    for (uint32_t i = loop.test + 1u; i < loop.continuing && !bound.ends; ++i) {
        const IrInstruction *ir = &c->instructions[i];
        if (depth == 0 && ir->opcode == IR_IF) condition = ir->operands.scalar.left;
        if (depth == 1 && ir->opcode == IR_ELSE && condition != 0u) {
            if (i > loop.first_continue) break;
            const IrOpcode before = c->instructions[i - 1u].opcode;
            if (before == IR_BREAK || before == IR_RETURN) bound.ends = target_loop_condition(&loop, condition, true, &bound);
            condition = 0u;
        }
        depth += target_region_step(ir->opcode);
    }
    for (uint32_t i = loop.continuing + 1u; i < loop.end && !bound.ends; ++i) {
        const IrInstruction *ir = &c->instructions[i];
        if (depth == 0 && ir->opcode == IR_BREAK_IF)
            bound.ends = target_loop_condition(&loop, ir->operands.scalar.left, true, &bound);
        depth += target_region_step(ir->opcode);
    }
    return bound;
}
#endif
