/* SPDX-License-Identifier: MIT
 * Copyright (c) 2026 Doe contributors */
#include "private.h"

static bool marker(MetalEmitter *e, uint32_t cursor, IrOpcode opcode) {
    if (cursor < e->function_end && e->module->instructions[cursor].opcode == opcode) return true;
    metal_error(e, "Metal structured IR is missing its required boundary");
    return false;
}
static void selection(MetalEmitter *e, uint32_t *cursor, unsigned depth, uint32_t loop, bool continuing) {
    const IrInstruction *ir = &e->module->instructions[(*cursor)++];
    metal_indent(e);
    metal_text(e, "if (");
    metal_value(e, ir->operands.scalar.left);
    metal_text(e, ") {\n");
    ++e->indent;
    metal_block(e, cursor, depth + 1u, loop, continuing);
    --e->indent;
    if (!marker(e, *cursor, IR_ELSE)) return;
    ++*cursor;
    metal_line(e, "} else {");
    ++e->indent;
    metal_block(e, cursor, depth + 1u, loop, continuing);
    --e->indent;
    if (!marker(e, *cursor, IR_END_IF)) return;
    ++*cursor;
    metal_line(e, "}");
}
static void switch_body(MetalEmitter *e, uint32_t *cursor, unsigned depth, uint32_t loop, bool continuing) {
    const IrInstruction *begin = &e->module->instructions[(*cursor)++];
    const TypeId type = metal_value_type(e, begin->operands.scalar.left);
    metal_indent(e);
    metal_text(e, "switch (");
    metal_value(e, begin->operands.scalar.left);
    metal_text(e, ") {\n");
    ++e->indent;
    while (*cursor < e->function_end && e->module->instructions[*cursor].opcode == IR_SWITCH_CASE) {
        do {
            const IrInstruction *label = &e->module->instructions[(*cursor)++];
            metal_indent(e);
            if (label->operands.scalar.right) metal_text(e, "default:\n");
            else if (type == IR_U32) metal_format(e, "case %uu:\n", label->operands.scalar.literal);
            else {
                const uint32_t bits = label->operands.scalar.literal;
                if (bits == UINT32_C(2147483648)) metal_text(e, "case (-2147483647 - 1):\n");
                else if (bits > INT32_MAX) metal_format(e, "case -%u:\n", UINT32_MAX - bits + 1u);
                else metal_format(e, "case %u:\n", bits);
            }
        } while (*cursor < e->function_end && e->module->instructions[*cursor].opcode == IR_SWITCH_CASE);
        metal_line(e, "{");
        ++e->indent;
        metal_block(e, cursor, depth + 1u, loop, continuing);
        if (!marker(e, *cursor, IR_END_CASE)) return;
        ++*cursor;
        metal_line(e, "break;");
        --e->indent;
        metal_line(e, "}");
    }
    if (!marker(e, *cursor, IR_END_SWITCH)) return;
    ++*cursor;
    --e->indent;
    metal_line(e, "}");
    /* A continue inside a case first leaves that switch, then propagates across
     * enclosing switches to the loop's do-once body and its continuing block. */
    if (loop != NO_ID && !continuing) {
        metal_indent(e);
        metal_format(e, "if (loopControl%u != 0u) break;\n", loop);
    }
}
static void short_circuit(MetalEmitter *e, uint32_t *cursor, unsigned depth, uint32_t loop, bool continuing) {
    const IrInstruction *begin = &e->module->instructions[(*cursor)++];
    const uint32_t start = *cursor;
    unsigned nesting = 0u;
    uint32_t finish = start;
    for (; finish < e->function_end; ++finish) {
        const IrOpcode opcode = e->module->instructions[finish].opcode;
        if (opcode == IR_SHORT_BEGIN) ++nesting;
        if (opcode == IR_SHORT_END) {
            if (nesting == 0u) break;
            --nesting;
        }
    }
    if (!marker(e, finish, IR_SHORT_END)) return;
    const IrInstruction *end = &e->module->instructions[finish];
    metal_indent(e);
    metal_define(e, end->result);
    metal_value(e, end->result);
    metal_text(e, " = ");
    metal_value(e, begin->operands.scalar.left);
    metal_text(e, ";\n");
    metal_indent(e);
    metal_text(e, begin->operands.scalar.literal != 0u ? "if (!" : "if (");
    metal_value(e, begin->operands.scalar.left);
    metal_text(e, ") {\n");
    ++e->indent;
    metal_block(e, cursor, depth + 1u, loop, continuing);
    if (*cursor != finish) {
        metal_error(e, "Metal short-circuit boundaries are inconsistent");
        return;
    }
    metal_indent(e);
    metal_value(e, end->result);
    metal_text(e, " = ");
    metal_value(e, end->operands.scalar.right);
    metal_text(e, ";\n");
    --e->indent;
    metal_line(e, "}");
    ++*cursor;
}
/* True when the body of the loop beginning at `loop` needs no do-once funnel:
 * it has no continue and no switch of its own (nested loops own theirs). A
 * break there leaves the while directly and skips continuing, as WGSL requires,
 * and fall-through reaches continuing. The funnel hides the loop from the Metal
 * compiler's loop optimizations, which costs measurable GPU time. Bounded by
 * the function's instruction range; malformed nesting keeps the funnel. */
static bool loop_body_direct(const MetalEmitter *e, uint32_t loop) {
    unsigned nesting = 0u;
    for (uint32_t i = loop + 1u; i < e->function_end; ++i) {
        const IrOpcode opcode = e->module->instructions[i].opcode;
        if (opcode == IR_LOOP_BEGIN) {
            ++nesting;
        } else if (opcode == IR_END_LOOP) {
            if (nesting == 0u) return false;
            --nesting;
        } else if (nesting == 0u) {
            if (opcode == IR_LOOP_CONTINUING) return true;
            if (opcode == IR_CONTINUE || opcode == IR_SWITCH_BEGIN) return false;
        }
    }
    return false;
}
/* A loop that may never end stops after almost 2^64 rounds (see loop_bounds.h).
 * An outer loop counts the upper half, because a 64-bit counter in the loop
 * itself makes a small loop much slower. The round that wraps the counter to 0
 * does nothing else, so each way out of the body leaves it above 0. */
static void rounds_open(MetalEmitter *e, uint32_t loop) {
    e->counted_loop = true;
    metal_indent(e);
    metal_format(e, "for (uint outer%u = 0u; outer%u != 0xffffffffu; ++outer%u) {\n", loop, loop, loop);
    ++e->indent;
    metal_indent(e);
    metal_format(e, "uint rounds%u = 0u;\n", loop);
}
static void rounds_count(MetalEmitter *e, uint32_t loop) {
    metal_indent(e);
    metal_format(e, "if (++rounds%u == 0u) break;\n", loop);
}
static void rounds_close(MetalEmitter *e, uint32_t loop) {
    metal_indent(e);
    metal_format(e, "if (rounds%u != 0u) break;\n", loop);
    --e->indent;
    metal_line(e, "}");
}
static void loop_text(MetalEmitter *e, uint32_t *cursor, unsigned depth, bool ends) {
    const uint32_t loop = (*cursor)++;
    const bool direct = loop_body_direct(e, loop);
    metal_line(e, "while (true) {");
    ++e->indent;
    if (!ends) rounds_count(e, loop);
    metal_block(e, cursor, depth + 1u, loop, false);
    if (!marker(e, *cursor, IR_LOOP_TEST)) return;
    const IrInstruction *test = &e->module->instructions[(*cursor)++];
    if (test->operands.scalar.left != 0u) {
        metal_indent(e);
        metal_text(e, "if (!");
        metal_value(e, test->operands.scalar.left);
        metal_text(e, ") break;\n");
    }
    if (direct) {
        metal_block(e, cursor, depth + 1u, loop, false);
        if (!marker(e, *cursor, IR_LOOP_CONTINUING)) return;
        ++*cursor;
    } else {
        metal_indent(e);
        metal_format(e, "uint loopControl%u = 0u;\n", loop);
        metal_line(e, "do {");
        ++e->indent;
        metal_block(e, cursor, depth + 1u, loop, false);
        --e->indent;
        if (!marker(e, *cursor, IR_LOOP_CONTINUING)) return;
        ++*cursor;
        metal_line(e, "} while (false);");
        metal_indent(e);
        metal_format(e, "if (loopControl%u == 1u) break;\n", loop);
    }
    metal_block(e, cursor, depth + 1u, loop, true);
    if (!marker(e, *cursor, IR_END_LOOP)) return;
    ++*cursor;
    --e->indent;
    metal_line(e, "}");
}
static void loop_body(MetalEmitter *e, uint32_t *cursor, unsigned depth) {
    const uint32_t loop = *cursor;
    const TargetLoopBound bound = target_loop_bound(e->module, loop, e->function_end);
    const TargetLoopBound *const enclosing = e->loop_bound;
    e->loop_bound = &bound;
    if (!bound.ends) rounds_open(e, loop);
    loop_text(e, cursor, depth, bound.ends);
    if (!bound.ends) rounds_close(e, loop);
    e->loop_bound = enclosing;
}
static void block_walk(MetalEmitter *e, uint32_t *cursor, unsigned depth, uint32_t loop, bool continuing);
void metal_block(MetalEmitter *e, uint32_t *cursor, unsigned depth, uint32_t loop, bool continuing) {
    const bool entered = metal_assignment_enter(e); /* One structured region. */
    block_walk(e, cursor, depth, loop, continuing);
    if (entered) metal_assignment_leave(e);
}
static void block_walk(MetalEmitter *e, uint32_t *cursor, unsigned depth, uint32_t loop, bool continuing) {
    if (depth > DOE_METAL_MAX_DEPTH) {
        metal_error(e, "Metal structured control exceeds target traversal budget");
        return;
    }
    while (*cursor < e->function_end && !e->failed) {
        const IrInstruction *ir = &e->module->instructions[*cursor];
        e->offset = ir->source_offset;
        if (ir->opcode == IR_ELSE || ir->opcode == IR_END_IF || ir->opcode == IR_SHORT_END ||
            ir->opcode == IR_LOOP_TEST || ir->opcode == IR_LOOP_CONTINUING || ir->opcode == IR_END_LOOP ||
            ir->opcode == IR_END_CASE || ir->opcode == IR_END_SWITCH) return;
        if (ir->opcode == IR_IF) {
            selection(e, cursor, depth, loop, continuing);
            continue;
        }
        if (ir->opcode == IR_SHORT_BEGIN) {
            short_circuit(e, cursor, depth, loop, continuing);
            continue;
        }
        if (ir->opcode == IR_SWITCH_BEGIN) {
            switch_body(e, cursor, depth, loop, continuing);
            continue;
        }
        if (ir->opcode == IR_LOOP_BEGIN) {
            loop_body(e, cursor, depth);
            continue;
        }
        ++*cursor;
        if (target_inline_constant(ir)) continue; /* Constants: written at each use. */
        if (ir->opcode == IR_ACCESS_LOAD || ir->opcode == IR_ACCESS_STORE || ir->opcode == IR_VALUE_ACCESS ||
            atomic_opcode(ir->opcode)) {
            metal_access(e, ir);
            continue;
        }
        if (ir->opcode == IR_ADDRESS) {
            if (ir->operands.access.category == ROOT_LOCAL || ir->operands.access.category == ROOT_POINTER) metal_address(e, ir);
            continue;
        }
        if (ir->opcode == IR_HANDLE) {
            metal_handle(e, ir);
            continue;
        }
        if (ir->opcode == IR_IMAGE) {
            metal_image(e, ir);
            continue;
        }
        metal_indent(e);
        switch (ir->opcode) {
            case IR_DISCARD:
                metal_text(e, "discard_fragment();\n");
                break;
            case IR_WORKGROUP_BARRIER:
                switch ((BarrierMemory)ir->operands.scalar.literal) {
                    case BARRIER_WORKGROUP: metal_text(e, "threadgroup_barrier(mem_flags::mem_threadgroup);\n"); break;
                    case BARRIER_STORAGE: metal_text(e, "threadgroup_barrier(mem_flags::mem_device);\n"); break;
                    case BARRIER_TEXTURE: metal_text(e, "threadgroup_barrier(mem_flags::mem_texture);\n"); break;
                    default: metal_error(e, "invalid barrier memory class"); return;
                }
                break;
            case IR_LOCAL_STORE:
                metal_format(e, "l%u = ", ir->operands.scalar.binding);
                metal_value(e, ir->operands.scalar.right);
                metal_text(e, ";\n");
                break;
            case IR_RETURN:
                metal_text(e, "return");
                if (ir->type != IR_VOID) {
                    metal_text(e, " ");
                    metal_value(e, ir->operands.scalar.left);
                }
                metal_text(e, ";\n");
                break;
            case IR_SWITCH_BREAK:
                metal_text(e, "break;\n");
                break;
            case IR_BREAK: case IR_CONTINUE: case IR_BREAK_IF:
                if (loop == NO_ID) {
                    metal_error(e, "Metal loop control has no enclosing loop");
                    break;
                }
                if (ir->opcode == IR_BREAK_IF) {
                    if (!continuing) {
                        metal_error(e, "Metal break-if is outside continuing");
                        break;
                    }
                    metal_text(e, "if (");
                    metal_value(e, ir->operands.scalar.left);
                    metal_text(e, ") break;\n");
                } else {
                    if (continuing) {
                        metal_error(e, "Metal unconditional loop control in continuing is unsupported");
                        break;
                    }
                    /* A direct body has no continue, and its break leaves the while. */
                    if (ir->opcode == IR_BREAK && loop_body_direct(e, loop)) {
                        metal_text(e, "break;\n");
                        break;
                    }
                    if (ir->opcode == IR_BREAK) metal_format(e, "loopControl%u = 1u; ", loop);
                    else metal_format(e, "loopControl%u = 2u; ", loop);
                    /* The do-once body funnels every continue through continuing. */
                    metal_text(e, "break;\n");
                }
                break;
            case IR_STAGE_INPUT: case IR_ARRAY_LENGTH: case IR_INPUT: case IR_CONSTANT: case IR_ADD: case IR_SUBTRACT: case IR_MULTIPLY:
            case IR_COMPARE: case IR_NOT: case IR_LOCAL_LOAD: case IR_NEGATE: case IR_COMPLEMENT:
            case IR_DIVIDE: case IR_REMAINDER: case IR_BIT_AND: case IR_BIT_OR: case IR_BIT_XOR:
            case IR_SHIFT_LEFT: case IR_SHIFT_RIGHT: case IR_CONVERT: case IR_BITCAST: case IR_CALL:
            case IR_BUILTIN: case IR_COMPOSITE: case IR_SWIZZLE: case IR_SELECT:
                if (ir->result != 0u) {
                    metal_define(e, ir->result);
                    metal_value(e, ir->result);
                    metal_text(e, " = ");
                } else if (ir->opcode != IR_CALL) {
                    metal_error(e, "Metal expression is missing a result identity");
                    break;
                }
                metal_expression(e, ir);
                metal_text(e, ";\n");
                break;
            case IR_HANDLE: case IR_IMAGE: case IR_ROBUST_LOAD: case IR_UNIFORM_LOAD: case IR_ROBUST_STORE: case IR_MAX:
            case IR_SWITCH_BEGIN: case IR_SWITCH_CASE: case IR_END_CASE: case IR_END_SWITCH:
            case IR_IF: case IR_ELSE: case IR_END_IF: case IR_SHORT_BEGIN: case IR_SHORT_END:
            case IR_LOOP_BEGIN: case IR_LOOP_TEST: case IR_LOOP_CONTINUING: case IR_END_LOOP:
            case IR_ACCESS_LOAD: case IR_ACCESS_STORE: case IR_VALUE_ACCESS:
            case IR_DEFERRED_OVERRIDE:
            case IR_ADDRESS:
            case IR_ATOMIC_LOAD: case IR_ATOMIC_STORE: case IR_ATOMIC_ADD: case IR_ATOMIC_SUBTRACT:
            case IR_ATOMIC_MAX: case IR_ATOMIC_MIN: case IR_ATOMIC_AND: case IR_ATOMIC_OR:
            case IR_ATOMIC_XOR: case IR_ATOMIC_EXCHANGE: case IR_ATOMIC_COMPARE_EXCHANGE:
            default:
                metal_error(e, "Metal IR operation has no implemented lowering at this boundary");
                break;
        }
    }
}
