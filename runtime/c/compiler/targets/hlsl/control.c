/* SPDX-License-Identifier: MIT
 * Copyright (c) 2026 Doe contributors */
#include "private.h"

static void block_walk(HlslEmitter *e, uint32_t *cursor, unsigned depth, uint32_t loop, bool continuing);
static bool marker(HlslEmitter *e, uint32_t cursor, IrOpcode opcode) {
    if (cursor < e->function_end && e->module->instructions[cursor].opcode == opcode) return true;
    hlsl_error(e, "Hlsl structured IR is missing its required boundary");
    return false;
}
static void selection(HlslEmitter *e, uint32_t *cursor, unsigned depth, uint32_t loop, bool continuing) {
    const IrInstruction *ir = &e->module->instructions[(*cursor)++];
    hlsl_indent(e);
    hlsl_text(e, "if (");
    hlsl_value(e, ir->operands.scalar.left);
    hlsl_text(e, ") {\n");
    ++e->indent;
    hlsl_block(e, cursor, depth + 1u, loop, continuing);
    --e->indent;
    if (!marker(e, *cursor, IR_ELSE)) return;
    ++*cursor;
    /* An else block that emits no statement is dropped, not printed empty. */
    const size_t before_else = e->position;
    hlsl_line(e, "} else {");
    const size_t else_body = e->position;
    ++e->indent;
    hlsl_block(e, cursor, depth + 1u, loop, continuing);
    --e->indent;
    if (!e->failed && e->position == else_body) e->position = before_else;
    if (!marker(e, *cursor, IR_END_IF)) return;
    ++*cursor;
    hlsl_line(e, "}");
}
/* Whether the switch whose cases start here has one body, which then always runs. */
static bool switch_once(const HlslEmitter *e, uint32_t cursor) {
    unsigned nesting = 0u;
    for (; cursor + 1u < e->function_end; ++cursor) {
        const IrOpcode opcode = e->module->instructions[cursor].opcode;
        if (opcode == IR_SWITCH_BEGIN) ++nesting;
        else if (opcode == IR_END_SWITCH) {
            if (nesting == 0u) return false;
            --nesting;
        } else if (opcode == IR_END_CASE && nesting == 0u)
            return e->module->instructions[cursor + 1u].opcode == IR_END_SWITCH;
    }
    return false;
}
/* FXC drops the only body of a switch on a constant, so the text has no switch.
 * Every way out of the body is a break, which leaves this block just as well. */
static void switch_body_once(HlslEmitter *e, uint32_t *cursor, unsigned depth, uint32_t loop, bool continuing) {
    while (e->module->instructions[*cursor].opcode == IR_SWITCH_CASE) ++*cursor;
    hlsl_line(e, "do {");
    ++e->indent;
    hlsl_block(e, cursor, depth + 1u, loop, continuing);
    --e->indent;
    if (!marker(e, *cursor, IR_END_CASE)) return;
    ++*cursor;
    hlsl_line(e, "} while (false);");
}
static void switch_cases(HlslEmitter *e, uint32_t *cursor, unsigned depth, uint32_t loop, bool continuing,
    const IrInstruction *begin) {
    const TypeId type = hlsl_value_type(e, begin->operands.scalar.left);
    hlsl_indent(e);
    hlsl_text(e, "switch (");
    hlsl_value(e, begin->operands.scalar.left);
    hlsl_text(e, ") {\n");
    ++e->indent;
    while (*cursor < e->function_end && e->module->instructions[*cursor].opcode == IR_SWITCH_CASE) {
        do {
            const IrInstruction *label = &e->module->instructions[(*cursor)++];
            hlsl_indent(e);
            if (label->operands.scalar.right) hlsl_text(e, "default:\n");
            else if (type == IR_U32) hlsl_format(e, "case %uu:\n", label->operands.scalar.literal);
            else {
                const uint32_t bits = label->operands.scalar.literal;
                if (bits == UINT32_C(2147483648)) hlsl_text(e, "case (-2147483647 - 1):\n");
                else if (bits > INT32_MAX) hlsl_format(e, "case -%u:\n", UINT32_MAX - bits + 1u);
                else hlsl_format(e, "case %u:\n", bits);
            }
        } while (*cursor < e->function_end && e->module->instructions[*cursor].opcode == IR_SWITCH_CASE);
        hlsl_line(e, "{");
        ++e->indent;
        hlsl_block(e, cursor, depth + 1u, loop, continuing);
        if (!marker(e, *cursor, IR_END_CASE)) return;
        ++*cursor;
        hlsl_line(e, "break;");
        --e->indent;
        hlsl_line(e, "}");
    }
    --e->indent;
    hlsl_line(e, "}");
}
static void switch_body(HlslEmitter *e, uint32_t *cursor, unsigned depth, uint32_t loop, bool continuing) {
    const IrInstruction *begin = &e->module->instructions[(*cursor)++];
    if (switch_once(e, *cursor)) switch_body_once(e, cursor, depth, loop, continuing);
    else switch_cases(e, cursor, depth, loop, continuing, begin);
    if (e->failed || !marker(e, *cursor, IR_END_SWITCH)) return;
    ++*cursor;
    /* A continue inside a case first leaves that switch, then propagates across
     * enclosing switches to the loop's do-once body and its continuing block. */
    if (loop != NO_ID && !continuing) {
        hlsl_indent(e);
        hlsl_format(e, "if (loopControl%u != 0u) break;\n", loop);
    }
}
static void short_circuit(HlslEmitter *e, uint32_t *cursor, unsigned depth, uint32_t loop, bool continuing) {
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
    hlsl_indent(e);
    hlsl_define(e, end->result);
    hlsl_value(e, end->result);
    hlsl_text(e, " = ");
    hlsl_value(e, begin->operands.scalar.left);
    hlsl_text(e, ";\n");
    hlsl_indent(e);
    hlsl_text(e, begin->operands.scalar.literal != 0u ? "if (!" : "if (");
    hlsl_value(e, begin->operands.scalar.left);
    hlsl_text(e, ") {\n");
    ++e->indent;
    const bool entered = hlsl_assignment_enter(e); /* Up to the assignment of the right side. */
    block_walk(e, cursor, depth + 1u, loop, continuing);
    if (*cursor != finish) {
        hlsl_error(e, "Hlsl short-circuit boundaries are inconsistent");
        return;
    }
    hlsl_indent(e);
    hlsl_value(e, end->result);
    hlsl_text(e, " = ");
    hlsl_value(e, end->operands.scalar.right);
    hlsl_text(e, ";\n");
    if (entered) hlsl_assignment_leave(e);
    --e->indent;
    hlsl_line(e, "}");
    ++*cursor;
}
/* A loop that may never end stops after almost 2^64 rounds (see loop_bounds.h).
 * An outer loop counts the upper half, because a 64-bit counter in the loop
 * itself makes a small loop much slower. The round that wraps the counter to 0
 * does nothing else, so each way out of the body leaves it above 0. */
static void rounds_open(HlslEmitter *e, uint32_t loop) {
    e->counted_loop = true;
    hlsl_indent(e);
    hlsl_format(e, "for (uint outer%u = 0u; outer%u != 0xffffffffu; ++outer%u) {\n", loop, loop, loop);
    ++e->indent;
    hlsl_indent(e);
    hlsl_format(e, "uint rounds%u = 0u;\n", loop);
}
static void rounds_count(HlslEmitter *e, uint32_t loop) {
    hlsl_indent(e);
    hlsl_format(e, "if (++rounds%u == 0u) break;\n", loop);
}
static void rounds_close(HlslEmitter *e, uint32_t loop) {
    hlsl_indent(e);
    hlsl_format(e, "if (rounds%u != 0u) break;\n", loop);
    --e->indent;
    hlsl_line(e, "}");
}
static void loop_text(HlslEmitter *e, uint32_t *cursor, unsigned depth, bool ends) {
    const uint32_t loop = (*cursor)++;
    hlsl_line(e, "while (true) {");
    ++e->indent;
    if (!ends) rounds_count(e, loop);
    const bool entered = hlsl_assignment_enter(e); /* The header runs before all else in the round. */
    block_walk(e, cursor, depth + 1u, loop, false);
    if (!marker(e, *cursor, IR_LOOP_TEST)) return;
    const IrInstruction *test = &e->module->instructions[(*cursor)++];
    if (test->operands.scalar.left != 0u) {
        hlsl_indent(e);
        hlsl_text(e, "if (!");
        hlsl_value(e, test->operands.scalar.left);
        hlsl_text(e, ") break;\n");
    }
    hlsl_indent(e);
    hlsl_format(e, "uint loopControl%u = 0u;\n", loop);
    hlsl_line(e, "do {");
    ++e->indent;
    hlsl_block(e, cursor, depth + 1u, loop, false);
    --e->indent;
    if (!marker(e, *cursor, IR_LOOP_CONTINUING)) return;
    ++*cursor;
    hlsl_line(e, "} while (false);");
    hlsl_indent(e);
    hlsl_format(e, "if (loopControl%u == 1u) break;\n", loop);
    hlsl_block(e, cursor, depth + 1u, loop, true);
    if (!marker(e, *cursor, IR_END_LOOP)) return;
    ++*cursor;
    if (entered) hlsl_assignment_leave(e);
    --e->indent;
    hlsl_line(e, "}");
}
static void loop_body(HlslEmitter *e, uint32_t *cursor, unsigned depth) {
    const uint32_t loop = *cursor;
    const TargetLoopBound bound = target_loop_bound(e->module, loop, e->function_end);
    const TargetLoopBound *const enclosing = e->loop_bound;
    e->loop_bound = &bound;
    if (!bound.ends) rounds_open(e, loop);
    loop_text(e, cursor, depth, bound.ends);
    if (!bound.ends) rounds_close(e, loop);
    e->loop_bound = enclosing;
}
void hlsl_block(HlslEmitter *e, uint32_t *cursor, unsigned depth, uint32_t loop, bool continuing) {
    const bool entered = hlsl_assignment_enter(e); /* One structured region. */
    block_walk(e, cursor, depth, loop, continuing);
    if (entered) hlsl_assignment_leave(e);
}
static void block_walk(HlslEmitter *e, uint32_t *cursor, unsigned depth, uint32_t loop, bool continuing) {
    if (depth > DOE_HLSL_MAX_DEPTH) {
        hlsl_error(e, "Hlsl structured control exceeds target traversal budget");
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
        if (ir->opcode == IR_ADDRESS || target_inline_constant(ir)) continue; /* Constants: written at each use. */
        if (ir->opcode == IR_ACCESS_LOAD || ir->opcode == IR_ACCESS_STORE || ir->opcode == IR_VALUE_ACCESS ||
            atomic_opcode(ir->opcode)) {
            hlsl_access(e, ir);
            continue;
        }
        if (ir->opcode == IR_HANDLE) {
            hlsl_handle(e, ir);
            continue;
        }
        if (ir->opcode == IR_IMAGE) {
            hlsl_image(e, ir);
            continue;
        }
        if (ir->opcode == IR_COMPOSITE) {
            hlsl_composite(e, ir);
            continue;
        }
        hlsl_indent(e);
        switch (ir->opcode) {
            case IR_DISCARD:
                /* Fragment-only (sema): the lane stops writing, as Metal's discard_fragment. */
                hlsl_text(e, "discard;\n");
                break;
            case IR_WORKGROUP_BARRIER:
                switch ((BarrierMemory)ir->operands.scalar.literal) {
                    case BARRIER_WORKGROUP: hlsl_text(e, "GroupMemoryBarrierWithGroupSync();\n"); break;
                    case BARRIER_STORAGE: case BARRIER_TEXTURE:
                        hlsl_text(e, "DeviceMemoryBarrierWithGroupSync();\n"); break;
                    default: hlsl_error(e, "invalid barrier memory class"); return;
                }
                break;
            case IR_LOCAL_STORE:
                hlsl_format(e, "l%u = ", ir->operands.scalar.binding);
                hlsl_value(e, ir->operands.scalar.right);
                hlsl_text(e, ";\n");
                break;
            case IR_RETURN:
                hlsl_text(e, "return");
                if (ir->type != IR_VOID) {
                    hlsl_text(e, " ");
                    hlsl_value(e, ir->operands.scalar.left);
                }
                hlsl_text(e, ";\n");
                break;
            case IR_SWITCH_BREAK:
                hlsl_text(e, "break;\n");
                break;
            case IR_BREAK: case IR_CONTINUE: case IR_BREAK_IF:
                if (loop == NO_ID) {
                    hlsl_error(e, "Hlsl loop control has no enclosing loop");
                    break;
                }
                if (ir->opcode == IR_BREAK_IF) {
                    if (!continuing) {
                        hlsl_error(e, "Hlsl break-if is outside continuing");
                        break;
                    }
                    hlsl_text(e, "if (");
                    hlsl_value(e, ir->operands.scalar.left);
                    hlsl_text(e, ") break;\n");
                } else {
                    if (continuing) {
                        hlsl_error(e, "Hlsl unconditional loop control in continuing is unsupported");
                        break;
                    }
                    if (ir->opcode == IR_BREAK) hlsl_format(e, "loopControl%u = 1u; ", loop);
                    else hlsl_format(e, "loopControl%u = 2u; ", loop);
                    /* The do-once body funnels every continue through continuing. */
                    hlsl_text(e, "break;\n");
                }
                break;
            case IR_STAGE_INPUT: case IR_ARRAY_LENGTH: case IR_INPUT: case IR_CONSTANT: case IR_ADD: case IR_SUBTRACT: case IR_MULTIPLY:
            case IR_COMPARE: case IR_NOT: case IR_LOCAL_LOAD: case IR_NEGATE: case IR_COMPLEMENT:
            case IR_DIVIDE: case IR_REMAINDER: case IR_BIT_AND: case IR_BIT_OR: case IR_BIT_XOR:
            case IR_SHIFT_LEFT: case IR_SHIFT_RIGHT: case IR_CONVERT: case IR_BITCAST: case IR_CALL:
            case IR_BUILTIN: case IR_COMPOSITE: case IR_SWIZZLE: case IR_SELECT:
                if (ir->result != 0u) {
                    hlsl_define(e, ir->result);
                    hlsl_value(e, ir->result);
                    hlsl_text(e, " = ");
                } else if (ir->opcode != IR_CALL) {
                    hlsl_error(e, "Hlsl expression is missing a result identity");
                    break;
                }
                hlsl_expression(e, ir);
                hlsl_text(e, ";\n");
                break;
            case IR_ROBUST_LOAD: case IR_UNIFORM_LOAD: case IR_ROBUST_STORE: case IR_MAX:
            case IR_SWITCH_BEGIN: case IR_SWITCH_CASE: case IR_END_CASE: case IR_END_SWITCH:
            case IR_IF: case IR_ELSE: case IR_END_IF: case IR_SHORT_BEGIN: case IR_SHORT_END:
            case IR_LOOP_BEGIN: case IR_LOOP_TEST: case IR_LOOP_CONTINUING: case IR_END_LOOP:
            case IR_ACCESS_LOAD: case IR_ACCESS_STORE: case IR_VALUE_ACCESS:
            case IR_HANDLE: case IR_IMAGE:
            case IR_DEFERRED_OVERRIDE:
            case IR_ADDRESS:
            case IR_ATOMIC_LOAD: case IR_ATOMIC_STORE: case IR_ATOMIC_ADD: case IR_ATOMIC_SUBTRACT:
            case IR_ATOMIC_MAX: case IR_ATOMIC_MIN: case IR_ATOMIC_AND: case IR_ATOMIC_OR:
            case IR_ATOMIC_XOR: case IR_ATOMIC_EXCHANGE: case IR_ATOMIC_COMPARE_EXCHANGE:
            default:
                hlsl_error(e, "Hlsl IR operation has no implemented lowering at this boundary");
                break;
        }
    }
}
