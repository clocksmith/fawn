/* SPDX-License-Identifier: MIT
 * Resolve the selected function closure once, and mark the types that helpers
 * are needed for in one pass. Shared DAG edges never expand into repeated
 * subtrees, so the work grows with the size of the module and not with a
 * product of its types, instructions and calls. */
#ifndef DOE_TARGET_CLOSURE_H
#define DOE_TARGET_CLOSURE_H
#include "scratch.h"
#include <string.h>
enum { TARGET_CLOSURE_DEPTH = 96 };
typedef struct {
    unsigned char *functions, *types;
    unsigned char *handles; /* Textures and samplers each function reaches, or NULL. */
    uint32_t function_count, type_count, handle_stride;
} TargetClosure;
static inline bool target_spend_count(uint64_t *work, uint64_t count, const char **error) {
    if (*work < count) {
        *error = "target closure exceeds bounded traversal work";
        return false;
    }
    *work -= count;
    return true;
}
static inline bool target_spend(uint64_t *work, const char **error) {
    return target_spend_count(work, 1u, error);
}
static inline bool target_closure_bind(const CompilerWorkspace *c, DoeTargetScratch scratch,
        bool handles, TargetClosure *closure) {
    size_t bytes;
    if (!doe_target_scratch_bytes(c, handles, &bytes) || scratch.data == NULL ||
        scratch.capacity < bytes) return false;
    unsigned char *types = scratch.data + c->function_count;
    *closure = (TargetClosure){.functions = scratch.data, .types = types,
        .handles = handles ? types + c->type_count + IR_PRIMITIVE_COUNT : NULL,
        .function_count = c->function_count, .type_count = c->type_count + IR_PRIMITIVE_COUNT,
        .handle_stride = doe_target_handle_stride(c->resource_count)};
    return true;
}
/* A caller reaches every texture and sampler that its callee does. */
static inline bool target_handles_inherit(TargetClosure *closure, uint32_t caller, uint32_t callee,
        uint64_t *work, const char **error) {
    if (closure->handles == NULL) return true;
    if (!target_spend_count(work, closure->handle_stride, error)) return false;
    unsigned char *into = closure->handles + (size_t)caller * closure->handle_stride;
    const unsigned char *from = closure->handles + (size_t)callee * closure->handle_stride;
    for (uint32_t i = 0u; i < closure->handle_stride; ++i) into[i] |= from[i];
    return true;
}
static inline bool target_function_handle(const TargetClosure *closure, uint32_t function, uint32_t resource) {
    return ((uint32_t)closure->handles[(size_t)function * closure->handle_stride + resource / 8u] >> (resource % 8u) & 1u) != 0u;
}
static inline bool target_closure_build(const CompilerWorkspace *c, uint32_t selected,
        TargetClosure *closure, uint64_t *work, const char **error) {
    struct { uint32_t function, cursor; } frames[TARGET_CLOSURE_DEPTH];
    if (!target_spend_count(work, closure->function_count, error)) return false;
    memset(closure->functions, 0, closure->function_count);
    if (closure->handles != NULL) {
        if (!target_spend_count(work, (uint64_t)closure->function_count * closure->handle_stride, error)) return false;
        memset(closure->handles, 0, (size_t)closure->function_count * closure->handle_stride);
    }
    for (uint32_t entry = 0u; entry < c->entry_count; ++entry) {
        if (selected != NO_ID && selected != entry) continue;
        uint32_t depth = 0u, function = c->entries[entry].function;
        if (function >= closure->function_count) {
            *error = "target entry function identity is invalid";
            return false;
        }
        if (closure->functions[function] == 2u) continue;
        closure->functions[function] = 1u;
        frames[0].function = function;
        frames[0].cursor = c->functions[function].instruction_start;
        for (;;) {
            if (!target_spend(work, error)) return false;
            function = frames[depth].function;
            const FunctionRecord *f = &c->functions[function];
            if (f->instruction_start > f->instruction_end || f->instruction_end > c->instruction_count) {
                *error = "target function instruction range is invalid";
                return false;
            }
            if (frames[depth].cursor == f->instruction_end) {
                closure->functions[function] = 2u;
                if (depth == 0u) break;
                --depth;
                if (!target_handles_inherit(closure, frames[depth].function, function, work, error)) return false;
                continue;
            }
            const IrInstruction *ir = &c->instructions[frames[depth].cursor++];
            if (ir->opcode == IR_HANDLE && closure->handles != NULL) {
                const uint32_t resource = ir->operands.scalar.binding;
                if (resource >= c->resource_count) {
                    *error = "target handle does not identify its declared typed resource";
                    return false;
                }
                closure->handles[(size_t)function * closure->handle_stride + resource / 8u] |=
                    (unsigned char)(1u << (resource % 8u));
                continue;
            }
            if (ir->opcode != IR_CALL) continue;
            const uint32_t callee = ir->operands.scalar.binding;
            if (callee >= closure->function_count) {
                *error = "target call graph has an invalid function identity";
                return false;
            }
            if (closure->functions[callee] == 2u) {
                if (!target_handles_inherit(closure, function, callee, work, error)) return false;
                continue;
            }
            if (closure->functions[callee] == 1u) {
                *error = "target call graph is cyclic";
                return false;
            }
            if (depth + 1u == TARGET_CLOSURE_DEPTH) {
                *error = "target call graph exceeds bounded nesting";
                return false;
            }
            closure->functions[callee] = 1u;
            ++depth;
            frames[depth].function = callee;
            frames[depth].cursor = c->functions[callee].instruction_start;
        }
    }
    return true;
}
static inline bool target_function_used(const TargetClosure *closure, uint32_t function) {
    return function < closure->function_count && closure->functions[function] == 2u;
}
/* Whether a used function calls a builtin of the kinds first to last. */
static inline bool target_uses_builtin(const CompilerWorkspace *c, const TargetClosure *closure,
        uint32_t first, uint32_t last) {
    for (uint32_t f = 0u; f < c->function_count; ++f) {
        if (!target_function_used(closure, f)) continue;
        for (uint32_t i = c->functions[f].instruction_start; i < c->functions[f].instruction_end; ++i) {
            const IrInstruction *ir = &c->instructions[i];
            if (ir->opcode == IR_BUILTIN && ir->operands.scalar.literal >= first &&
                ir->operands.scalar.literal <= last) return true;
        }
    }
    return false;
}
/* Bits in the type map answer "is a helper for this type needed?" for up to
 * eight kinds of helper. Clear once, mark every root, then read. */
static inline bool target_marks_begin(TargetClosure *closure, uint64_t *work, const char **error) {
    if (!target_spend_count(work, closure->type_count, error)) return false;
    memset(closure->types, 0, closure->type_count);
    return true;
}
static inline bool target_type_marked(const TargetClosure *closure, TypeId type, unsigned bit) {
    return (closure->types[type] & bit) != 0u;
}
/* Mark a type and all it contains. Array and structure helpers call those of
 * their children; vectors are leaves. The children of a marked type are marked
 * too, so each type is walked at most once per bit however many roots there are. */
static inline bool target_mark_memory(const CompilerWorkspace *c, TargetClosure *closure,
        TypeId root, unsigned bit, uint64_t *work, const char **error) {
    struct { TypeId type; uint32_t child; } frames[TARGET_CLOSURE_DEPTH];
    if (root >= closure->type_count) {
        *error = "target memory type identity is invalid";
        return false;
    }
    if (!target_spend(work, error)) return false;
    if (target_type_marked(closure, root, bit)) return true;
    uint32_t depth = 0u;
    frames[0].type = root;
    frames[0].child = 0u;
    closure->types[root] = (unsigned char)(closure->types[root] | bit);
    for (;;) {
        if (!target_spend(work, error)) return false;
        const TypeId type = frames[depth].type;
        const TypeRecord *t = type >= IR_PRIMITIVE_COUNT ? &c->types[type - IR_PRIMITIVE_COUNT] : NULL;
        const bool structure = t != NULL && t->kind == TYPE_STRUCT;
        const uint32_t children = structure ? t->count :
            t != NULL && (t->kind == TYPE_ARRAY || t->kind == TYPE_MATRIX) ? 1u : 0u;
        if (structure && (t->element > c->member_count || t->count > c->member_count - t->element)) {
            *error = "target memory member range is invalid";
            return false;
        }
        if (frames[depth].child == children) {
            if (depth == 0u) return true;
            --depth;
            continue;
        }
        const TypeId child = structure ? c->members[t->element + frames[depth].child].type : t->element;
        ++frames[depth].child;
        if (child >= closure->type_count) {
            *error = "target memory type identity is invalid";
            return false;
        }
        if (target_type_marked(closure, child, bit)) continue;
        if (depth + 1u == TARGET_CLOSURE_DEPTH) {
            *error = "target memory type exceeds bounded nesting";
            return false;
        }
        closure->types[child] = (unsigned char)(closure->types[child] | bit);
        ++depth;
        frames[depth].type = child;
        frames[depth].child = 0u;
    }
}
/* Reuse the type map during declaration ordering, before memory-helper queries.
 * Values0/1 mean unseen/active; completed depth d is encoded as d+2. */
static inline bool target_type_order_begin(TargetClosure *closure, uint64_t *work,
        const char **error) {
    if (!target_spend_count(work, closure->type_count, error)) return false;
    memset(closure->types, 0, closure->type_count);
    return true;
}
static inline bool target_type_depth(const CompilerWorkspace *c, TargetClosure *closure,
        TypeId root, unsigned *out, uint64_t *work, const char **error) {
    struct { TypeId type; uint32_t child, maximum; } frames[TARGET_CLOSURE_DEPTH];
    if (root >= closure->type_count) {
        *error = "target declaration type identity is invalid";
        return false;
    }
    if (closure->types[root] >= 2u) {
        *out = (unsigned)closure->types[root] - 2u;
        return true;
    }
    uint32_t depth = 0u;
    frames[0].type = root;
    frames[0].child = frames[0].maximum = 0u;
    closure->types[root] = 1u;
    for (;;) {
        if (!target_spend(work, error)) return false;
        const TypeId type = frames[depth].type;
        const TypeRecord *t = type >= IR_PRIMITIVE_COUNT ? &c->types[type - IR_PRIMITIVE_COUNT] : NULL;
        const bool sequential = t != NULL &&
            (t->kind == TYPE_ARRAY || t->kind == TYPE_RUNTIME_ARRAY || t->kind == TYPE_MATRIX);
        const bool structure = t != NULL && t->kind == TYPE_STRUCT;
        /* Builtin results are declared too, with scalars and vectors inside. */
        const bool result = t != NULL && (t->kind == TYPE_ATOMIC_RESULT || t->kind == TYPE_FREXP_RESULT ||
            t->kind == TYPE_MODF_RESULT);
        const uint32_t children = structure ? t->count : sequential ? 1u : 0u;
        if (structure && (t->element > c->member_count || t->count > c->member_count - t->element)) {
            *error = "target declaration member range is invalid";
            return false;
        }
        if (frames[depth].child == children) {
            const uint32_t value = frames[depth].maximum + (sequential || structure || result ? 1u : 0u);
            if (value >= TARGET_CLOSURE_DEPTH) {
                *error = "target declaration type exceeds bounded nesting";
                return false;
            }
            closure->types[type] = (unsigned char)(value + 2u);
            if (depth == 0u) { *out = value; return true; }
            --depth;
            continue;
        }
        const TypeId child = structure ? c->members[t->element + frames[depth].child].type : t->element;
        if (child >= closure->type_count) {
            *error = "target declaration child identity is invalid";
            return false;
        }
        if (closure->types[child] >= 2u) {
            const uint32_t value = (uint32_t)closure->types[child] - 2u;
            if (value > frames[depth].maximum) frames[depth].maximum = value;
            ++frames[depth].child;
            continue;
        }
        if (closure->types[child] == 1u || depth + 1u == TARGET_CLOSURE_DEPTH) {
            *error = "target declaration graph is cyclic or exceeds nesting";
            return false;
        }
        closure->types[child] = 1u;
        ++depth;
        frames[depth].type = child;
        frames[depth].child = frames[depth].maximum = 0u;
    }
}
#endif
