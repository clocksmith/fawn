/* SPDX-License-Identifier: MIT
 * Copyright (c) 2026 Doe contributors */
#include "sema.h"
#include "stage.h"
#include <string.h>

/* Compute inputs written as a structure of builtins, or as a builtin whose type
 * is an alias. Each builtin becomes an ordinary compute input of its entry, so
 * the targets see only those; the parameter itself is a value built from them. */
static bool compute_kind(uint32_t builtin, InputKind *kind) {
    if (builtin == DOE_COMPILER_BUILTIN_SUBGROUP_SIZE) *kind = INPUT_SUBGROUP_SIZE;
    else if (builtin == DOE_COMPILER_BUILTIN_SUBGROUP_INVOCATION_ID) *kind = INPUT_SUBGROUP_INVOCATION;
    else if (builtin >= STAGE_COMPUTE_BUILTIN) *kind = (InputKind)(builtin - STAGE_COMPUTE_BUILTIN);
    else return false;
    return true;
}
static const TypeRecord *structure(const CompilerWorkspace *c, TypeId type) {
    if (type < IR_PRIMITIVE_COUNT || c->types[type - IR_PRIMITIVE_COUNT].kind != TYPE_STRUCT) return NULL;
    return &c->types[type - IR_PRIMITIVE_COUNT];
}
static bool add_input(Source *source, uint32_t index, InputKind kind, uint32_t offset) {
    CompilerWorkspace *c = source->compiler;
    if (c->entry_input_count == c->limits.entry_inputs)
        return source_pool_error(source, DOE_COMPILER_POOL_ENTRY_INPUTS, (size_t)c->entry_input_count + 1u,
            offset, "entry input capacity exceeded");
    EntryRecord *entry = &c->entries[index];
    const uint32_t at = entry->input_first + entry->input_count;
    memmove(&c->entry_inputs[at + 1u], &c->entry_inputs[at],
        (size_t)(c->entry_input_count - at) * sizeof(*c->entry_inputs));
    /* No name: source text can reach this input only through its parameter. */
    c->entry_inputs[at] = (EntryInput){.name = {offset, 0u}, .kind = kind};
    ++c->entry_input_count;
    ++entry->input_count;
    for (uint32_t i = index + 1u; i < c->entry_count; ++i) ++c->entries[i].input_first;
    return true;
}
/* A linear index is no input of its own: *linear collects them for linear_inputs. */
static bool insert_input(Source *source, uint32_t index, uint32_t owner, uint32_t leaf, NameSpan name, uint32_t *linear) {
    const InterfaceAttribute *attribute = stage_attribute(source, owner, leaf, name.offset, false);
    InputKind kind;
    if (attribute == NULL || !compute_kind(attribute->builtin, &kind))
        return source_error(source, DOE_COMPILER_SEMANTIC_ERROR, name.offset,
            "every compute entry input requires a compute builtin");
    if (!input_linear(kind)) return add_input(source, index, kind, name.offset);
    if ((*linear & 1u << kind) != 0u)
        return source_error_cause(source, DOE_COMPILER_SEMANTIC_ERROR, SOURCE_CAUSE_DUPLICATE_SYMBOL,
            name.offset, "duplicate compute input name or builtin");
    *linear |= 1u << kind;
    return true;
}
static uint32_t entry_input(const CompilerWorkspace *c, const EntryRecord *entry, InputKind kind) {
    for (uint32_t i = entry->input_first; i < entry->input_first + entry->input_count; ++i)
        if (c->entry_inputs[i].kind == kind) return i;
    return NO_ID;
}
static InputKind linear_base(InputKind kind) {
    return kind == INPUT_GLOBAL_INDEX ? INPUT_GLOBAL_INVOCATION : INPUT_WORKGROUP;
}
/* Add what the linear indexes are computed from, where the entry does not declare it. */
static bool linear_inputs(Source *source, uint32_t index, uint32_t linear) {
    CompilerWorkspace *c = source->compiler;
    EntryRecord *entry = &c->entries[index];
    const uint32_t offset = c->functions[entry->function].name.offset;
    entry->source_input_mask |= linear; /* A declared index bounds the dispatch, read or not. */
    for (uint32_t kind = INPUT_GLOBAL_INDEX; kind <= INPUT_WORKGROUP_INDEX; ++kind) {
        if ((linear & 1u << kind) == 0u) continue;
        const InputKind parts[] = {linear_base((InputKind)kind), INPUT_NUM_WORKGROUPS};
        for (uint32_t i = 0u; i < 2u; ++i)
            if (entry_input(c, entry, parts[i]) == NO_ID && !add_input(source, index, parts[i], offset)) return false;
    }
    return true;
}
bool sema_compute_inputs(Source *source, uint32_t index) {
    const CompilerWorkspace *c = source->compiler;
    const EntryRecord *entry = &c->entries[index];
    const StageEntry *stage = &source->stages->entries[index];
    const uint32_t named = entry->input_count;
    uint32_t linear = 0u;
    for (uint32_t p = 0u; p < stage->formal_count; ++p) {
        const uint32_t formal = stage->formal_first + p;
        const NameSpan name = c->formals[formal].name;
        for (uint32_t i = 0u; i < named; ++i)
            if (source_spans_equal(source, name, c->entry_inputs[entry->input_first + i].name))
                return source_error_cause(source, DOE_COMPILER_SEMANTIC_ERROR, SOURCE_CAUSE_DUPLICATE_SYMBOL,
                    name.offset, "duplicate compute input name or builtin");
        const TypeRecord *type = structure(c, c->formals[formal].type.resolved.type);
        if (type == NULL) {
            if (!insert_input(source, index, STAGE_ATTRIBUTE_PARAMETER, formal, name, &linear)) return false;
            continue;
        }
        const InterfaceAttribute *attribute = stage_attribute(source, STAGE_ATTRIBUTE_PARAMETER, formal, name.offset, false);
        if (attribute != NULL)
            return source_error(source, DOE_COMPILER_SEMANTIC_ERROR, attribute->offset,
                "structure interface cannot carry a leaf attribute");
        for (uint32_t i = 0u; i < type->count; ++i)
            if (!insert_input(source, index, STAGE_ATTRIBUTE_MEMBER, type->element + i,
                    c->members[type->element + i].name, &linear)) return false;
    }
    return linear_inputs(source, index, linear);
}
static uint32_t leaf_mask(Source *source, uint32_t owner, uint32_t leaf) {
    InputKind kind;
    const InterfaceAttribute *attribute = stage_attribute(source, owner, leaf, 0u, false);
    return attribute != NULL && compute_kind(attribute->builtin, &kind) ? 1u << kind : 0u;
}
uint32_t sema_compute_input_mask(Source *source, uint32_t formal) {
    const CompilerWorkspace *c = source->compiler;
    const TypeRecord *type = structure(c, c->formals[formal].type.resolved.type);
    if (type == NULL) return leaf_mask(source, STAGE_ATTRIBUTE_PARAMETER, formal);
    uint32_t mask = 0u;
    for (uint32_t i = 0u; i < type->count; ++i)
        mask |= leaf_mask(source, STAGE_ATTRIBUTE_MEMBER, type->element + i);
    return mask;
}
typedef struct { Source *source; EntryRecord *entry; uint32_t offset; bool emit; } LinearIndex;
static bool linear_part(const LinearIndex *l, InputKind kind, uint32_t lane, ExpressionValue *out) {
    l->entry->source_input_mask |= 1u << kind;
    *out = (ExpressionValue){.runtime = true, .constant.type = IR_U32, .value = {.type = IR_U32, .source_offset = l->offset}};
    return sema_emit(l->source, l->emit, (IrInstruction){.opcode = IR_INPUT, .type = IR_U32, .source_offset = l->offset,
        .operands.scalar = {.binding = entry_input(l->source->compiler, l->entry, kind), .literal = lane}}, &out->value);
}
/* *value = *value * factor + term; an empty factor stands for one. */
static bool linear_step(const LinearIndex *l, ExpressionValue *value, const ExpressionValue *factor, const ExpressionValue *term) {
    const IrOpcode opcodes[] = {IR_MULTIPLY, IR_ADD};
    const ExpressionValue *const right[] = {factor, term};
    for (uint32_t i = 0u; i < 2u; ++i)
        if (right[i] != NULL && !sema_emit(l->source, l->emit, (IrInstruction){.opcode = opcodes[i], .type = IR_U32,
                .source_offset = l->offset, .operands.scalar = {value->value.id, right[i]->value.id, IR_U32, IR_U32}},
                &value->value)) return false;
    return true;
}
/* x + width * (y + height * z), where width and height count over the whole dispatch. */
static bool linear_value(const LinearIndex *l, InputKind kind, IrValue *out) {
    ExpressionValue value, extent[2], id[2];
    l->entry->source_input_mask |= 1u << kind;
    if (!linear_part(l, linear_base(kind), 2u, &value)) return false;
    for (uint32_t i = 0u; i < 2u; ++i) {
        const uint32_t size = l->entry->state.resolved.workgroup_size[i];
        ExpressionValue scale = {.known = true, .constant = {.type = IR_U32, .bits = size},
            .value = {.type = IR_U32, .source_offset = l->offset}};
        if (!linear_part(l, linear_base(kind), i, &id[i]) || !linear_part(l, INPUT_NUM_WORKGROUPS, i, &extent[i])) return false;
        if (kind == INPUT_GLOBAL_INDEX && size != 1u && (!sema_ensure_value(l->source, &scale, l->emit) ||
                !linear_step(l, &extent[i], &scale, NULL))) return false;
    }
    if (!linear_step(l, &value, &extent[1], &id[1]) || !linear_step(l, &value, &extent[0], &id[0])) return false;
    *out = value.value;
    return true;
}
static bool leaf_value(Source *source, uint32_t owner, uint32_t leaf, TypeId type, uint32_t offset, bool emit,
                       IrValue *out) {
    CompilerWorkspace *c = source->compiler;
    EntryRecord *entry = &c->entries[c->functions[c->current_function].entry_index];
    const uint32_t mask = leaf_mask(source, owner, leaf);
    const LinearIndex linear = {source, entry, offset, emit};
    if (mask == 1u << INPUT_GLOBAL_INDEX) return linear_value(&linear, INPUT_GLOBAL_INDEX, out);
    if (mask == 1u << INPUT_WORKGROUP_INDEX) return linear_value(&linear, INPUT_WORKGROUP_INDEX, out);
    for (uint32_t i = entry->input_first; i < entry->input_first + entry->input_count; ++i) {
        if (1u << c->entry_inputs[i].kind != mask) continue;
        entry->source_input_mask |= mask;
        return sema_emit(source, emit, (IrInstruction){.opcode = IR_INPUT, .type = type, .source_offset = offset,
            .operands.scalar = {.binding = i, .literal = type == IR_U32 ? 0u : NO_ID}}, out);
    }
    return source_error(source, DOE_COMPILER_INPUT_ERROR, offset, "compute input has no entry record");
}
bool sema_compute_input_value(Source *source, uint32_t formal, uint32_t offset, bool emit, ExpressionValue *out) {
    CompilerWorkspace *c = source->compiler;
    const TypeId type = c->formals[formal].type.resolved.type;
    const TypeRecord *record = structure(c, type);
    *out = (ExpressionValue){.runtime = true, .constant.type = type, .value = {.type = type, .source_offset = offset}};
    if (record == NULL)
        return leaf_value(source, STAGE_ATTRIBUTE_PARAMETER, formal, type, offset, emit, &out->value);
    uint32_t first = 0u;
    if (emit && !sema_reserve_operands(source, record->count, offset, &first)) return false;
    for (uint32_t i = 0u; i < record->count; ++i) {
        const uint32_t member = record->element + i;
        IrValue value = {0};
        if (!leaf_value(source, STAGE_ATTRIBUTE_MEMBER, member, c->members[member].type, offset, emit, &value)) return false;
        if (emit) c->typed_operands[first + i] = value.id;
    }
    return sema_emit(source, emit, (IrInstruction){.opcode = IR_COMPOSITE, .type = type, .source_offset = offset,
        .operands.composite = {first, record->count, 0u, 0u}}, &out->value);
}
/* parameter.member reads that one builtin instead of building the structure. */
bool sema_compute_input_member(Source *source, const Expression *node, bool emit, ExpressionValue *out, bool *found) {
    const CompilerWorkspace *c = source->compiler;
    *found = false;
    if (c->current_function >= c->function_count || stage_graphics(&c->functions[c->current_function])) return true;
    const uint32_t formal = stage_parameter(source, node->value.member.object);
    const TypeRecord *type = formal == NO_ID ? NULL : structure(c, c->formals[formal].type.resolved.type);
    if (type == NULL) return true;
    for (uint32_t i = 0u; i < type->count; ++i) {
        const MemberRecord *member = &c->members[type->element + i];
        if (!source_spans_equal(source, node->value.member.member, member->name)) continue;
        *found = true;
        *out = (ExpressionValue){.runtime = true, .constant.type = member->type,
            .value = {.type = member->type, .source_offset = node->source_offset}};
        return leaf_value(source, STAGE_ATTRIBUTE_MEMBER, type->element + i, member->type, node->source_offset,
            emit, &out->value);
    }
    return true;
}
