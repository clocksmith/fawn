/* SPDX-License-Identifier: MIT
 * Copyright (c) 2026 Doe contributors */
#include "sema.h"
#include "override.h"
#include <string.h>
bool sema_append(Source *s, IrInstruction instruction, IrValue *out) {
    CompilerWorkspace *c = s->compiler;
    if (c->instruction_count == c->limits.instructions)
        return source_pool_error(s, DOE_COMPILER_POOL_IR, (size_t)c->instruction_count+1u, instruction.source_offset, "typed instruction capacity exceeded");
    if (out != NULL) {
        instruction.result = c->instruction_count+1u;
        *out = (IrValue){instruction.result, instruction.type, instruction.source_offset};
    }
    c->instructions[c->instruction_count++] = instruction;
    return true;
}
bool sema_emit(Source *s, bool emit, IrInstruction instruction, IrValue *out) {
    if (emit) return sema_append(s, instruction, out);
    if (out != NULL) *out = (IrValue){.type = instruction.type, .source_offset = instruction.source_offset};
    return true;
}
bool sema_ensure_value(Source *s, ExpressionValue *v, bool emit) {
    if (!emit || v->value.id != 0u) return true;
    if (!v->known && v->overridable)
        return sema_append(s, (IrInstruction){.opcode=IR_DEFERRED_OVERRIDE, .type=v->constant.type,
            .source_offset=v->value.source_offset}, &v->value);
    if (!v->known || type_abstract(s->compiler, v->constant.type))
        return source_error(s, DOE_COMPILER_INPUT_ERROR, v->value.source_offset, "unmaterialized value reached target lowering");
    const IrInstruction i = {.opcode = IR_CONSTANT, .type = v->constant.type, .source_offset = v->value.source_offset, .operands.scalar = {.left = (v->constant.flags&CONSTANT_AGGREGATE) != 0u?1u:0u, .binding = (v->constant.flags&CONSTANT_AGGREGATE) != 0u?(uint32_t)v->constant.bits:0u, .literal = (uint32_t)v->constant.bits}
    };
    return sema_append(s, i, &v->value);
}
bool sema_materialize(Source *s, ExpressionValue *v, TypeId type) {
    if (v->constant.type == type) return true;
    TypeId common;
    if (!type_abstract(s->compiler, v->constant.type) || !sema_common_type(s, v->constant.type, type, v->value.source_offset, &common) || common != type)
        return source_error_cause(s, DOE_COMPILER_SEMANTIC_ERROR, SOURCE_CAUSE_TYPE_MISMATCH, v->value.source_offset, "value has no implicit conversion to destination type");
    if (v->known && !constant_materialize(s, v->value.source_offset, v->constant, type, &v->constant)) return false;
    v->constant.type = type;
    v->value.type = type;
    return true;
}
static bool is_integer(TypeId t) {
    return t == IR_U32 || t == IR_I32 || t == IR_ABSTRACT_INT;
}
static bool shaped_type(Source *s, TypeId leaf, uint32_t n, TypeId *out) {
    if (n == 1u) {
        *out = leaf;
        return true;
    }
    return type_intern(s, TYPE_VECTOR, leaf, n, out);
}
bool sema_constant_lane(Source *s, ConstantValue value, uint32_t index, NumericValue *out) {
    ConstantValue v = value;
    if (value.type >= IR_PRIMITIVE_COUNT && !constant_project(s, value, index, &v)) return false;
    *out = (NumericValue){v.bits, (IrType)v.type};
    return true;
}
bool sema_finish_lanes(Source *s, TypeId type, ConstantValue lanes[4], uint32_t count, ConstantValue *out) {
    if (count == 1u) {
        *out = lanes[0];
        return true;
    }
    return constant_composite(s, type, lanes, count, false, out);
}
static bool identity_value(Source *s,NameSpan name,const LocalScope *scope,ValueIdentity identity,bool emit,ExpressionValue *out) {
    CompilerWorkspace *c=s->compiler;
    *out=(ExpressionValue){.value.source_offset=name.offset};
    switch (identity.kind) {
        case IDENTITY_LOCAL: {
            const LocalBinding *local=&scope->values[identity.index];
            if (!sema_local_use(s,scope,local,name.offset)) return false;
            if (type_pointer(c, local->type)) out->pointer = local->pointer_value;
            else out->constant=local->constant_value;
            out->constant.type=local->type;
            out->value=(IrValue){local->value,local->type,name.offset};
            out->runtime=(local->flags&LOCAL_CONSTANT)==0u; out->known=!out->runtime;
            if ((local->flags&LOCAL_MUTABLE)!=0u)
                return sema_emit(s,emit,(IrInstruction){.opcode=IR_LOCAL_LOAD,.type=local->type,.source_offset=name.offset,
                    .operands.scalar.binding=local->local_id},&out->value);
            return true;
        }
        case IDENTITY_STAGE_INPUT:
            if (!stage_graphics(&c->functions[c->current_function]))
                return sema_compute_input_value(s, identity.index, name.offset, emit, out);
            out->runtime = true;
            out->constant.type = c->formals[identity.index].type.resolved.type;
            return sema_emit(s, emit, (IrInstruction){.opcode = IR_STAGE_INPUT, .type = out->constant.type,
                .source_offset = name.offset, .operands.scalar.binding = identity.index}, &out->value);
        case IDENTITY_FORMAL:
            out->runtime=true; out->constant.type=c->formals[identity.index].type.resolved.type;
            if (type_pointer(c, out->constant.type))
                out->pointer = (PointerValue){out->constant.type, ROOT_POINTER, identity.index, NO_ID};
            out->value=(IrValue){c->limits.instructions+1u+identity.index,out->constant.type,name.offset}; return true;
        case IDENTITY_ALIAS:
            out->runtime=true; out->constant.type=IR_U32;
            out->value=(IrValue){c->functions[c->current_function].value_base,IR_U32,name.offset}; return true;
        case IDENTITY_INPUT: {
            TypeId type=IR_U32;
            if (!input_scalar(c->entry_inputs[identity.index].kind) && !type_intern(s,TYPE_VECTOR,IR_U32,3u,&type)) return false;
            out->runtime=true; out->constant.type=type;
            return sema_emit(s,emit,(IrInstruction){.opcode=IR_INPUT,.type=type,.source_offset=name.offset,
                .operands.scalar={.binding=identity.index,.literal=type==IR_U32?0u:NO_ID}},&out->value);
        }
        case IDENTITY_CONSTANT: {
            const ConstantSyntax *d=&c->constant_decls[identity.index];
            if ((d->state&3u)!=2u) break;
            out->overridable=(d->state&DECLARATION_OVERRIDE)!=0u;
            out->known=!out->overridable || (d->state&DECLARATION_KNOWN)!=0u; out->constant=(ConstantValue){d->type,(d->state&16u)!=0u?CONSTANT_AGGREGATE:0u,d->value.bits};
            out->value.type=d->type; return true;
        }
        case IDENTITY_RESOURCE:
        case IDENTITY_WORKGROUP: {
            const TypeId type=identity.kind==IDENTITY_RESOURCE?c->resources[identity.index].type:c->workgroups[identity.index].type;
            if (identity.kind == IDENTITY_RESOURCE && type_handle(c, type)) {
                out->runtime = true; out->constant.type = type;
                return sema_emit(s, emit, (IrInstruction){.opcode = IR_HANDLE, .type = type,
                    .source_offset = name.offset, .operands.scalar.binding = identity.index}, &out->value);
            }
            if (!type_constructible(c,type)) return source_error(s,DOE_COMPILER_SEMANTIC_ERROR,name.offset,"runtime-sized resource or other non-constructible type is not a value");
            out->runtime=true; out->constant.type=type;
            return sema_emit(s,emit,(IrInstruction){.opcode=IR_ACCESS_LOAD,.type=type,.source_offset=name.offset,
                .operands.access={.root=identity.index,.path=NO_ID,.category=identity.kind==IDENTITY_RESOURCE?ROOT_RESOURCE:ROOT_WORKGROUP}},&out->value);
        }
        case IDENTITY_NONE: break;
    }
    return source_error_cause(s, DOE_COMPILER_SEMANTIC_ERROR, SOURCE_CAUSE_UNKNOWN_IDENTIFIER,name.offset,"name does not resolve to an available value");
}
static bool capture_identity(Source *s, const LocalScope *scope, SourceReference *slot, ValueIdentity identity, uint32_t offset) {
    SourceReferenceKind kind=SOURCE_NONE;
    if (identity.kind == IDENTITY_FORMAL && type_pointer(s->compiler, s->compiler->formals[identity.index].type.resolved.type))
        kind = SOURCE_POINTER_FORMAL;
    else if (identity.kind == IDENTITY_LOCAL && type_pointer(s->compiler, scope->values[identity.index].type)) {
        const PointerValue pointer = scope->values[identity.index].pointer_value;
        kind = pointer.category == ROOT_POINTER ? SOURCE_POINTER_FORMAL :
            pointer.category == ROOT_RESOURCE ? SOURCE_RESOURCE : pointer.category == ROOT_WORKGROUP ? SOURCE_WORKGROUP : SOURCE_POINTER_LOCAL;
        identity.index = pointer.root;
    }
    else if (identity.kind==IDENTITY_RESOURCE) kind=SOURCE_RESOURCE;
    else if (identity.kind==IDENTITY_WORKGROUP) kind=SOURCE_WORKGROUP;
    else if (identity.kind==IDENTITY_CONSTANT &&
             (s->compiler->constant_decls[identity.index].state&DECLARATION_OVERRIDE)!=0u)
        kind=SOURCE_OVERRIDE;
    else if (identity.kind==IDENTITY_INPUT) kind=SOURCE_INPUT;
    else if (identity.kind==IDENTITY_ALIAS) {
        kind=SOURCE_INPUT;
        identity.index=sema_find_parameter(s,s->compiler->alias_source);
    }
    return source_reference_record(s,slot,kind,kind==SOURCE_NONE?0u:identity.index,offset);
}
static bool name_value(Source *s,NameSpan name,const LocalScope *scope,bool emit,ExpressionValue *out,SourceReference *slot) {
    ValueIdentity identity;
    return sema_value_identity(s,scope,name,NULL,&identity) && capture_identity(s,scope,slot,identity,name.offset) && identity_value(s,name,scope,identity,emit,out);
}
static bool root_reference(Source *s,NameSpan name,const LocalScope *scope,bool emit,ValueReference *ref,ExpressionValue *value,bool *reference,SourceReference *slot, bool pointer_origin) {
    CompilerWorkspace *c=s->compiler; ValueIdentity identity;
    *reference=false;
    if (!sema_value_identity(s,scope,name,NULL,&identity)) return false;
    const bool pointer = (identity.kind == IDENTITY_LOCAL && type_pointer(c,scope->values[identity.index].type)) ||
        (identity.kind == IDENTITY_FORMAL && type_pointer(c,c->formals[identity.index].type.resolved.type));
    if ((pointer_origin || !pointer) && !capture_identity(s,scope,slot,identity,name.offset)) return false;
    if (identity.kind==IDENTITY_LOCAL) {
        const LocalBinding *local=&scope->values[identity.index];
        if ((local->flags&LOCAL_MUTABLE)!=0u) {
            if (!sema_local_use(s,scope,local,name.offset)) return false;
            *ref=(ValueReference){local->local_id,NO_ID,ROOT_LOCAL,local->type,true,true,0u}; *reference=true; return true;
        }
    } else if (identity.kind==IDENTITY_RESOURCE) {
        const ResourceRecord *r=&c->resources[identity.index];
        *ref=(ValueReference){identity.index,NO_ID,ROOT_RESOURCE,r->type,r->access==DOE_COMPILER_READ_WRITE && !type_handle(c, r->type),true,0u}; *reference=true; return true;
    } else if (identity.kind==IDENTITY_WORKGROUP) {
        *ref=(ValueReference){identity.index,NO_ID,ROOT_WORKGROUP,c->workgroups[identity.index].type,
            c->workgroups[identity.index].state.resolved.address_space != MODULE_IMMEDIATE,true,0u}; *reference=true; return true;
    }
    return identity_value(s,name,scope,identity,emit,value);
}
bool sema_view_type(Source *s, ValueReference ref, TypeId *out) {
    *out = ref.type;
    return view_count(ref.view) == 0u || type_intern(s, TYPE_VECTOR, type_leaf(s->compiler, ref.type), view_count(ref.view), out);
}
/* The components `view` picks from what `base` already picks. */
static uint32_t view_of(uint32_t base, uint32_t view) {
    if (view_count(base) == 0u) return view;
    uint32_t mask = 0u;
    for (uint32_t i = 0u; i < view_count(view); ++i) mask |= (base >> (2u * ((view >> (2u * i)) & 3u)) & 3u) << (2u * i);
    return (view & ~255u) | mask;
}
static bool access_step(Source *s, ValueReference *ref, uint32_t offset, TypeId input, TypeId output, uint32_t kind, uint32_t index) {
    CompilerWorkspace *c = s->compiler;
    if (c->access_count == c->limits.accesses) return source_pool_error(s, DOE_COMPILER_POOL_ACCESS_STEPS, (size_t)c->access_count+1u, offset, "access step capacity exceeded");
    c->accesses[c->access_count] = (AccessStep){ref->path, offset, input, output, kind, index};
    ref->path = c->access_count++;
    return true;
}
/* A view is written one component at a time, in the order of its letters. */
bool sema_reference_store(Source *s, ValueReference ref, TypeId type, uint32_t value, uint32_t offset) {
    if (view_count(ref.view) == 0u) {
        if (ref.category==ROOT_LOCAL && ref.path==NO_ID)
            return sema_append(s,(IrInstruction){.opcode=IR_LOCAL_STORE,.type=type,.source_offset=offset,
                .operands.scalar={.right=value,.binding=ref.root}},NULL);
        return sema_append(s,(IrInstruction){.opcode=IR_ACCESS_STORE,.type=type,.source_offset=offset,
            .operands.access={ref.root,ref.path,value,ref.category}},NULL);
    }
    const TypeId scalar = type_leaf(s->compiler, type);
    for (uint32_t i = 0u; i < view_count(ref.view); ++i) {
        ValueReference from = {value, NO_ID, ROOT_VALUE, scalar, false, false, 0u}, to = ref;
        ExpressionValue component;
        to.view = 0u;
        if (!access_step(s, &from, offset, type, scalar, ACCESS_COMPONENT, i) ||
            !sema_reference_load(s, from, offset, true, &component) ||
            !access_step(s, &to, offset, ref.type, scalar, ACCESS_COMPONENT, ref.view >> (2u * i) & 3u) ||
            !sema_reference_store(s, to, scalar, component.value.id, offset)) return false;
    }
    return true;
}
bool sema_reference_load(Source *s, ValueReference ref, uint32_t offset, bool emit, ExpressionValue *out) {
    CompilerWorkspace *c = s->compiler;
    if (view_count(ref.view) != 0u) {
        const uint32_t view = ref.view;
        ExpressionValue whole;
        TypeId type;
        if (!sema_view_type(s, ref, &type)) return false;
        ref.view = 0u;
        return sema_reference_load(s, ref, offset, emit, &whole) && sema_swizzle_value(s, offset, &whole, type, view, false, emit, out);
    }
    if (!type_constructible(c, ref.type)) return source_error(s, DOE_COMPILER_SEMANTIC_ERROR, offset, "non-constructible reference cannot be loaded by value");
    *out = (ExpressionValue){
        .runtime = true, .constant.type = ref.type, .value = {.type = ref.type, .source_offset = offset}
    };
    IrInstruction instruction = {.opcode = ref.category == ROOT_VALUE?IR_VALUE_ACCESS:IR_ACCESS_LOAD, .type = ref.type, .source_offset = offset, .operands.access = {ref.root, ref.path, 0u, ref.category}
    };
    if (ref.category == ROOT_LOCAL && ref.path == NO_ID) {
        instruction.opcode = IR_LOCAL_LOAD;
        instruction.operands.scalar.left = 0u;
        instruction.operands.scalar.right = 0u;
        instruction.operands.scalar.binding = ref.root;
        instruction.operands.scalar.literal = 0u;
    }
    if (ref.category == ROOT_VALUE) {
        instruction.operands.access.value = NO_ID;
        if (emit && ref.path != NO_ID) {
            uint32_t first = ref.path;
            while (c->accesses[first].parent != NO_ID) first = c->accesses[first].parent;
            const TypeId root_type = c->accesses[first].input_type;
            if (root_type >= IR_PRIMITIVE_COUNT && c->types[root_type-IR_PRIMITIVE_COUNT].kind != TYPE_VECTOR) {
                if ((uint64_t)c->local_count >= (uint64_t)c->limits.statements+1u+c->limits.accesses)
                    return source_pool_error(s, DOE_COMPILER_POOL_ACCESS_STEPS, (size_t)c->access_count+1u, offset, "generated local capacity exceeded");
                instruction.operands.access.value = c->local_count;
                c->locals[c->local_count++] = (IrLocal){root_type, 0u};
            }
        }
    }
    return sema_emit(s, emit, instruction, &out->value);
}
static bool postfix_value(Source *, const Expression *, const LocalScope *, bool, bool, ValueReference *, ExpressionValue *, bool *, SourceReference *);
static inline bool dereference(Source *s, const Expression *node, const LocalScope *scope,
                               bool evaluate, bool emit, ValueReference *out) {
    ExpressionValue pointer;
    if (!sema_expression(s, node->left, scope, evaluate, emit, &pointer)) return false;
    if (!type_pointer(s->compiler, pointer.constant.type))
        return source_error(s, DOE_COMPILER_SEMANTIC_ERROR, node->source_offset, "dereference requires a pointer value");
    *out = (ValueReference){pointer.pointer.root, pointer.pointer.path, pointer.pointer.category,
        s->compiler->types[pointer.pointer.type - IR_PRIMITIVE_COUNT].element,
        type_pointer_writable(s->compiler, pointer.pointer.type), true, 0u};
    return true;
}
static bool access_base(Source *s, const Expression *node, const LocalScope *scope, bool evaluate, bool emit, ValueReference *ref, ExpressionValue *value, bool *reference, SourceReference *slot) {
    CompilerWorkspace *c = s->compiler;
    if (node->left == NO_ID) return root_reference(s, node->kind == EXPRESSION_MEMBER?node->value.member.object:node->value.reference.storage, scope, emit, ref, value, reference, slot, false);
    const Expression *base = &c->expressions[node->left];
    if (base->kind == EXPRESSION_MEMBER || base->kind == EXPRESSION_LOAD) return postfix_value(s, base, scope, evaluate, emit, ref, value, reference, &c->expression_references[node->left]);
    if (base->kind == EXPRESSION_NAME) return root_reference(s, base->value.name, scope, emit, ref, value, reference, &c->expression_references[node->left], true);
    if (base->kind == EXPRESSION_DEREFERENCE) {
        *reference = true;
        return dereference(s, base, scope, evaluate, emit, ref);
    }
    *reference = false;
    return sema_expression(s, node->left, scope, evaluate, emit, value);
}
static bool swizzle(Source *s, NameSpan name, uint32_t n, uint32_t *mask) {
    if (name.length == 0u || name.length>4u) return source_error(s, DOE_COMPILER_SEMANTIC_ERROR, name.offset, "swizzle must have one through four components");
    const char *const xyzw = "xyzw", *const rgba = "rgba";
    const char *alphabet = NULL;
    *mask = 0u;
    for (uint32_t i = 0u;i<name.length;++i) {
        const char c = s->source[name.offset+i];
        const char *found = strchr(xyzw, c);
        const char *current = xyzw;
        if (found == NULL) {
            found = strchr(rgba, c);
            current = rgba;
        }
        if (found == NULL || (alphabet != NULL && alphabet != current) || (uint32_t)(found-current) >= n)
            return source_error(s, DOE_COMPILER_SEMANTIC_ERROR, name.offset, "swizzle alphabet or component is invalid");
        alphabet = current;
        *mask|=(uint32_t)(found-current)<<(2u*i);
    }
    return true;
}
/* Turn an index into a view, known only at run time, into one into the vector. */
static bool view_index(Source *s, uint32_t view, uint32_t offset, bool emit, ExpressionValue *index) {
    ConstantValue lanes[4];
    for (uint32_t i = 0u; i < view_count(view); ++i) lanes[i] = (ConstantValue){.type = IR_U32, .bits = view >> (2u * i) & 3u};
    ExpressionValue table = {.known = true, .value.source_offset = offset};
    if (!type_intern(s, TYPE_VECTOR, IR_U32, view_count(view), &table.constant.type) ||
        !constant_composite(s, table.constant.type, lanes, view_count(view), false, &table.constant) ||
        !sema_ensure_value(s, &table, emit) || !sema_ensure_value(s, index, emit)) return false;
    ValueReference from = {table.value.id, NO_ID, ROOT_VALUE, IR_U32, false, false, 0u};
    return (!emit || access_step(s, &from, offset, table.constant.type, IR_U32,
            index->constant.type == IR_I32 ? ACCESS_INDEX_I32 : ACCESS_INDEX_U32, index->value.id)) &&
        sema_reference_load(s, from, offset, emit, index);
}
static bool postfix_value(Source *s, const Expression *node, const LocalScope *scope, bool evaluate, bool emit, ValueReference *ref, ExpressionValue *out, bool *reference, SourceReference *slot) {
    CompilerWorkspace *c = s->compiler;
    ExpressionValue base = {0};
    *ref = (ValueReference){0};
    bool is_ref = false;
/* Preserve the old one-node/one-IR builtin component route through the
 * general typed input owner, without materializing an unused vector. */
    if (node->kind == EXPRESSION_MEMBER && node->left == NO_ID && node->value.member.member.length == 1u && sema_find_local(s, scope, node->value.member.object) == NULL && sema_find_formal(s, node->value.member.object) == NO_ID) {
        const uint32_t p = sema_find_parameter(s, node->value.member.object);
        if (p != NO_ID && !input_scalar(c->entry_inputs[p].kind)) {
            uint32_t mask;
            if (!source_reference_record(s,slot,SOURCE_INPUT,p,node->source_offset)) return false;
            if (!swizzle(s, node->value.member.member, 3u, &mask)) return false;
            *reference = false;
            *out = (ExpressionValue){.runtime = true, .constant.type = IR_U32};
            return sema_emit(s, emit, (IrInstruction){.opcode = IR_INPUT, .type = IR_U32, .source_offset = node->source_offset, .operands.scalar = {.binding = p, .literal = mask}}, &out->value);
        }
    }
    if (node->kind == EXPRESSION_MEMBER && node->left == NO_ID && sema_find_local(s, scope, node->value.member.object) == NULL) {
        bool found;
        if (!sema_compute_input_member(s, node, emit, out, &found)) return false;
        if (found) {
            *reference = false;
            return source_reference_record(s, slot, SOURCE_NONE, 0u, node->source_offset);
        }
    }
    if (!access_base(s, node, scope, evaluate, emit, ref, &base, &is_ref, slot)) return false;
    /* Pointer-composite access is the same reference path as an explicit
     * dereference; retain root identity, once-only indices and robust guards. */
    if (!is_ref && type_pointer(c,base.constant.type)) {
        const PointerValue pointer = base.pointer;
        *ref = (ValueReference){pointer.root,pointer.path,pointer.category,
            c->types[pointer.type-IR_PRIMITIVE_COUNT].element,type_pointer_writable(c,pointer.type),true,0u};
        is_ref = true;
    }
    TypeId input = is_ref?ref->type:base.constant.type, output = IR_VOID;
    uint32_t kind = ACCESS_MEMBER, index = 0u;
    const uint32_t view = is_ref ? ref->view : 0u, width = view_count(view);
    ref->view = view & VIEW_PASSED;
    if (node->kind == EXPRESSION_MEMBER) {
        const NameSpan member = node->value.member.member;
        if (input<IR_PRIMITIVE_COUNT) return source_error(s, DOE_COMPILER_SEMANTIC_ERROR, member.offset, "scalar value has no member");
        const TypeRecord *type = &c->types[input-IR_PRIMITIVE_COUNT];
        if (type->kind == TYPE_FREXP_RESULT || type->kind == TYPE_MODF_RESULT) {
            if (source_span_is(s, member, "fract")) index = 0u;
            else if (source_span_is(s, member, type->kind == TYPE_FREXP_RESULT ? "exp" : "whole")) index = 1u;
            else return source_error_cause(s, DOE_COMPILER_SEMANTIC_ERROR, SOURCE_CAUSE_UNKNOWN_IDENTIFIER, member.offset, "unknown floating decomposition result member");
            output = type_child(c, input, index);
        }
        else if (type->kind == TYPE_ATOMIC_RESULT) {
            if (source_span_is(s, member, "old_value")) index = 0u;
            else if (source_span_is(s, member, "exchanged")) index = 1u;
            else return source_error_cause(s, DOE_COMPILER_SEMANTIC_ERROR, SOURCE_CAUSE_UNKNOWN_IDENTIFIER, member.offset, "unknown atomic compare-exchange result member");
            output = type_child(c, input, index);
        }
        else if (type->kind == TYPE_STRUCT) {
            for (;index<type->count;++index) if (source_spans_equal(s, member, c->members[type->element+index].name)) break;
            if (index == type->count) return source_error_cause(s, DOE_COMPILER_SEMANTIC_ERROR, SOURCE_CAUSE_UNKNOWN_IDENTIFIER, member.offset, "unknown struct member");
            output = c->members[type->element+index].type;
        }
        else if (type->kind == TYPE_VECTOR) {
            uint32_t mask;
            if (!swizzle(s, member, width != 0u ? width : type->count, &mask)) return false;
            output = type->element;
            mask = view_of(view, member.length << 8u | mask);
            index = mask & 3u;
            kind = ACCESS_COMPONENT;
            if (member.length>1u) {
                if (!type_intern(s, TYPE_VECTOR, output, member.length, &output)) return false;
                if (is_ref && ref->writable) {
                    ref->view = mask | VIEW_PASSED;
                    ref->addressable = false;
                    *reference = true;
                    return true;
                }
                if (is_ref && !sema_reference_load(s, *ref, node->source_offset, emit, &base)) return false;
                *reference = false;
                return sema_swizzle_value(s, node->source_offset, &base, output, mask, evaluate, emit, out);
            }
        }
        else return source_error(s, DOE_COMPILER_SEMANTIC_ERROR, member.offset, "array value has no named member");
    }
    else {
        if (input<IR_PRIMITIVE_COUNT || (c->types[input-IR_PRIMITIVE_COUNT].kind != TYPE_ARRAY && c->types[input-IR_PRIMITIVE_COUNT].kind != TYPE_RUNTIME_ARRAY && c->types[input-IR_PRIMITIVE_COUNT].kind != TYPE_VECTOR && c->types[input-IR_PRIMITIVE_COUNT].kind != TYPE_MATRIX))
            return source_error(s, DOE_COMPILER_SEMANTIC_ERROR, node->source_offset, "index requires vector, matrix or array");
        ExpressionValue ix;
        if (!sema_expression(s, node->value.reference.index, scope, evaluate, emit, &ix) || (ix.constant.type == IR_ABSTRACT_INT && !sema_materialize(s, &ix, IR_I32))) return false;
        if (ix.constant.type != IR_I32 && ix.constant.type != IR_U32) return source_error(s, DOE_COMPILER_SEMANTIC_ERROR, ix.value.source_offset, "index requires i32 or u32");
        if (!ix.runtime && !ix.known) {
            if (!sema_expression(s, node->value.reference.index, scope, true, false, &ix) || (ix.constant.type == IR_ABSTRACT_INT && !sema_materialize(s, &ix, IR_I32))) return false;
        }
        const TypeRecord *t = &c->types[input-IR_PRIMITIVE_COUNT];
        output = t->element;
        if (!is_ref && !base.runtime && !ix.runtime && !ix.known) {
            *reference = false;
            *out = (ExpressionValue){.overridable = base.overridable || ix.overridable,
                .constant.type = output, .value = {.type = output, .source_offset = node->source_offset}};
            return true;
        }
        if (!ix.runtime && ix.known) {
            if ((ix.constant.type == IR_I32 && (ix.constant.bits&UINT64_C(0x80000000)) != 0u) || (t->kind != TYPE_RUNTIME_ARRAY && ix.constant.bits >= (width != 0u ? width : t->count)))
                return source_error(s, DOE_COMPILER_SEMANTIC_ERROR, ix.value.source_offset, "constant index is out of bounds");
            if (!is_ref && !base.runtime) {
                *reference = false;
                *out = (ExpressionValue){
                    .overridable = base.overridable, .known = evaluate && base.known, .constant.type = output, .value = {.type = output, .source_offset = node->source_offset}
                };
                return !out->known || constant_project(s, base.constant, (uint32_t)ix.constant.bits, &out->constant);
            }
            ix.constant.type = IR_U32;
            ix.value.type = IR_U32;
            if (width != 0u) ix.constant.bits = view >> (2u * ix.constant.bits) & 3u;
        } else if (width != 0u && !view_index(s, view, node->source_offset, emit, &ix)) return false;
        if (!is_ref && type_abstract(c, input)) {
            TypeId concrete;
            if (!sema_default_type(s, input, node->source_offset, &concrete) || !sema_materialize(s, &base, concrete)) return false;
            input = concrete;
            output = c->types[input-IR_PRIMITIVE_COUNT].element;
        }
        if (!sema_ensure_value(s, &ix, emit)) return false;
        kind = ix.constant.type == IR_I32?ACCESS_INDEX_I32:ACCESS_INDEX_U32;
        index = ix.value.id;
    }
    if (!is_ref && !base.runtime && node->kind == EXPRESSION_MEMBER) {
        *reference = false;
        *out = (ExpressionValue){
            .overridable = base.overridable, .known = evaluate && base.known, .constant.type = output, .value = {.type = output, .source_offset = node->source_offset}
        };
        return !out->known || constant_project(s, base.constant, index, &out->constant);
    }
    if (!is_ref) {
        if (!sema_ensure_value(s, &base, emit)) return false;
        *ref = (ValueReference){base.value.id, NO_ID, ROOT_VALUE, input, false,false,0u};
    }
    if (emit && !access_step(s, ref, node->source_offset, input, output, kind, index)) return false;
    if (input >= IR_PRIMITIVE_COUNT && c->types[input - IR_PRIMITIVE_COUNT].kind == TYPE_VECTOR) ref->addressable = false;
    ref->type = output;
    *reference = true;
    return true;
}
static inline bool reference_expression(Source *s, uint32_t id, const LocalScope *scope,
                                        bool evaluate, bool emit, ValueReference *out) {
    CompilerWorkspace *c = s->compiler;
    const Expression *node = &c->expressions[id];
    ExpressionValue ignored;
    bool reference = false;
    if (node->kind == EXPRESSION_NAME) {
        if (!root_reference(s, node->value.name, scope, emit, out, &ignored, &reference,
                            &c->expression_references[id], true)) return false;
    } else if (node->kind == EXPRESSION_MEMBER || node->kind == EXPRESSION_LOAD) {
        if (!postfix_value(s, node, scope, evaluate, emit, out, &ignored, &reference,
                           &c->expression_references[id])) return false;
    } else if (node->kind == EXPRESSION_DEREFERENCE) {
        return dereference(s, node, scope, evaluate, emit, out);
    }
    if (!reference || out->category == ROOT_VALUE || out->category == ROOT_INPUT)
        return source_error(s, DOE_COMPILER_SEMANTIC_ERROR, node->source_offset, "expression does not identify an addressable variable");
    return true;
}
static bool reference_effect(Source *s, SourceReference *slot, ValueReference ref, bool write, uint32_t offset) {
    if (ref.category != ROOT_POINTER) return true;
    return source_reference_record(s, slot, write ? SOURCE_POINTER_WRITE : SOURCE_POINTER_READ, ref.root, offset);
}
static bool target_reference(Source *s, const Assignment *a, const LocalScope *scope, ValueReference *out, SourceReference *slot) {
    if (a->kind == TARGET_REFERENCE) {
        if (!reference_expression(s, a->path, scope, true, true, out)) return false;
        if (!out->writable) return source_error(s, DOE_COMPILER_SEMANTIC_ERROR, a->root.offset, "assignment target is not writable");
        return reference_effect(s, slot, *out, true, a->root.offset);
    }
    if (a->kind == TARGET_ROOT) {
        ExpressionValue ignored;
        bool reference;
        if (!root_reference(s, a->root, scope, true, out, &ignored, &reference, slot, true)) return false;
        if (!reference || !out->writable) return source_error(s, DOE_COMPILER_SEMANTIC_ERROR, a->root.offset, "assignment target is not writable");
        return true;
    }
    Expression e = {.source_offset = a->root.offset, .left = a->path};
    if (a->kind == TARGET_INDEX) {
        e.kind = EXPRESSION_LOAD;
        e.value.reference.storage = a->root;
        e.value.reference.index = a->index;
    }
    else {
        e.kind = EXPRESSION_MEMBER;
        e.value.member.object = a->root;
        e.value.member.member = source_name_at(s, a->index);
    }
    ExpressionValue ignored;
    bool reference;
    if (!postfix_value(s, &e, scope, true, true, out, &ignored, &reference, slot)) return false;
    if (!reference || !out->writable) return source_error(s, DOE_COMPILER_SEMANTIC_ERROR, a->root.offset, "assignment target is not writable");
    if (out->category == ROOT_POINTER) return reference_effect(s,slot,*out,true,a->root.offset);
    const SourceReferenceKind kind=out->category==ROOT_RESOURCE?SOURCE_RESOURCE:
        out->category==ROOT_WORKGROUP?SOURCE_WORKGROUP:SOURCE_NONE;
    return source_reference_record(s,slot,kind,kind==SOURCE_NONE?0u:out->root,a->root.offset);
}
bool sema_assignment_reference(Source *s, const Assignment *a, const LocalScope *scope, ValueReference *out, SourceReference *slot) {
    if (!target_reference(s, a, scope, out, slot)) return false;
    if (out->view != 0u) s->compiler->module_flags |= MODULE_VIEW_STORE;
    for (uint32_t i = 1u; i < view_count(out->view); ++i) for (uint32_t j = 0u; j < i; ++j)
        if ((out->view >> (2u * i) & 3u) == (out->view >> (2u * j) & 3u))
            return source_error(s, DOE_COMPILER_SEMANTIC_ERROR, a->root.offset, "an assigned swizzle must not repeat a component");
    return true;
}
uint32_t sema_reference_space(const CompilerWorkspace *c, ValueReference ref) {
    if (ref.category == ROOT_POINTER) return c->types[c->formals[ref.root].type.resolved.type-IR_PRIMITIVE_COUNT].count;
    if (ref.category == ROOT_RESOURCE) return c->resources[ref.root].kind == DOE_COMPILER_UNIFORM_BUFFER ? POINTER_UNIFORM :
        c->resources[ref.root].access == DOE_COMPILER_READ_WRITE ? POINTER_STORAGE_WRITE : POINTER_STORAGE_READ;
    if (ref.category == ROOT_WORKGROUP) return c->workgroups[ref.root].state.resolved.address_space == MODULE_PRIVATE ? POINTER_PRIVATE :
        c->workgroups[ref.root].state.resolved.address_space == MODULE_IMMEDIATE ? POINTER_IMMEDIATE : POINTER_WORKGROUP;
    return POINTER_FUNCTION;
}
bool sema_address_reference(Source *s, uint32_t id, const LocalScope *scope,
                             bool evaluate, bool emit, ValueReference *out) {
    CompilerWorkspace *c = s->compiler;
    const Expression *address = &c->expressions[id];
    if (address->kind != EXPRESSION_ADDRESS) {
        ExpressionValue pointer;
        if (!sema_expression(s,id,scope,evaluate,emit,&pointer)) return false;
        if (!type_pointer(c,pointer.constant.type))
            return source_error(s,DOE_COMPILER_SEMANTIC_ERROR,address->source_offset,"builtin requires a pointer value");
        *out = (ValueReference){pointer.pointer.root,pointer.pointer.path,pointer.pointer.category,
            c->types[pointer.constant.type-IR_PRIMITIVE_COUNT].element,type_pointer_writable(c,pointer.constant.type),true,0u};
        return true;
    }
    if (!reference_expression(s, address->left, scope, evaluate, emit, out)) return false;
    if (!out->addressable)
        return source_error(s, DOE_COMPILER_SEMANTIC_ERROR, address->source_offset, "vector components are not addressable");
    return true;
}
static inline bool address_value(Source *s, uint32_t id, const LocalScope *scope,
                                 bool evaluate, bool emit, ExpressionValue *out) {
    ValueReference ref;
    if (!sema_address_reference(s, id, scope, evaluate, emit, &ref)) return false;
    const uint32_t offset = s->compiler->expressions[id].source_offset;
    const uint32_t space = sema_reference_space(s->compiler,ref);
    TypeId type;
    if (!type_intern(s, TYPE_POINTER, ref.type, space, &type)) return false;
    const SourceReferenceKind kind = ref.category == ROOT_POINTER ? SOURCE_POINTER_FORMAL :
        ref.category == ROOT_RESOURCE ? SOURCE_RESOURCE : ref.category == ROOT_WORKGROUP ? SOURCE_WORKGROUP : SOURCE_POINTER_LOCAL;
    if (!source_reference_record(s, &s->compiler->expression_references[id], kind, ref.root, offset)) return false;
    *out = (ExpressionValue){.runtime = true, .pointer = {type, ref.category, ref.root, ref.path},
        .value = {.type = type, .source_offset = offset}};
    return sema_emit(s, emit, (IrInstruction){.opcode = IR_ADDRESS, .type = type, .source_offset = offset,
        .operands.access = {.root = ref.root, .path = ref.path, .category = ref.category}}, &out->value);
}

static IrOpcode binary_opcode(ExpressionKind op) {
    switch (op) {
        case EXPRESSION_ADD:return IR_ADD;
        case EXPRESSION_SUBTRACT:return IR_SUBTRACT;
        case EXPRESSION_MULTIPLY:return IR_MULTIPLY;
        case EXPRESSION_DIVIDE:return IR_DIVIDE;
        case EXPRESSION_REMAINDER:return IR_REMAINDER;
        case EXPRESSION_COMPARE:return IR_COMPARE;
        case EXPRESSION_BIT_AND:return IR_BIT_AND;
        case EXPRESSION_BIT_OR:return IR_BIT_OR;
        case EXPRESSION_BIT_XOR:return IR_BIT_XOR;
        case EXPRESSION_SHIFT_LEFT:return IR_SHIFT_LEFT;
        case EXPRESSION_SHIFT_RIGHT:return IR_SHIFT_RIGHT;
        case EXPRESSION_LOAD: case EXPRESSION_INTEGER: case EXPRESSION_DECIMAL:
        case EXPRESSION_NAME: case EXPRESSION_MEMBER: case EXPRESSION_MAX:
        case EXPRESSION_ABSTRACT_INTEGER: case EXPRESSION_BOOLEAN: case EXPRESSION_NOT:
        case EXPRESSION_AND: case EXPRESSION_OR: case EXPRESSION_LITERAL:
        case EXPRESSION_NEGATE: case EXPRESSION_COMPLEMENT: case EXPRESSION_CONSTRUCT:
        case EXPRESSION_BITCAST: case EXPRESSION_CALL: case EXPRESSION_ADDRESS: case EXPRESSION_DEREFERENCE: return IR_CONSTANT;
    }
    return IR_CONSTANT;
}
static bool binary_types(Source *s, ExpressionKind op, Comparison cmp, ExpressionValue *a, ExpressionValue *b, uint32_t offset, TypeId *result) {
    CompilerWorkspace *c = s->compiler;
    TypeId la = type_leaf(c, a->constant.type), lb = type_leaf(c, b->constant.type), leaf;
    const uint32_t wa = type_vector_width(c, a->constant.type), wb = type_vector_width(c, b->constant.type), n = wa>wb?wa:wb;
    const bool arithmetic = op == EXPRESSION_ADD || op == EXPRESSION_SUBTRACT || op == EXPRESSION_MULTIPLY || op == EXPRESSION_DIVIDE || op == EXPRESSION_REMAINDER;
    const bool shift = op == EXPRESSION_SHIFT_LEFT || op == EXPRESSION_SHIFT_RIGHT;
    if (la == IR_VOID || lb == IR_VOID || (wa != wb && (!arithmetic || (wa != 1u && wb != 1u))))
        return source_error_cause(s, DOE_COMPILER_SEMANTIC_ERROR, SOURCE_CAUSE_TYPE_MISMATCH, offset, "operator operand shapes do not match an admitted overload");
    if (shift) {
        if (wa != wb || !is_integer(la)) return source_error_cause(s, DOE_COMPILER_SEMANTIC_ERROR, SOURCE_CAUSE_TYPE_MISMATCH, offset, "shift operands require matching integer shapes");
        if (b->runtime && la == IR_ABSTRACT_INT) la = IR_I32;
        TypeId at, bt;
        if (!shaped_type(s, la, wa, &at) || !shaped_type(s, IR_U32, wb, &bt) || !sema_materialize(s, a, at) || !sema_materialize(s, b, bt)) return false;
        *result = at;
        return true;
    }
    if (!sema_common_type(s, la, lb, offset, &leaf)) return false;
    const bool bit = op == EXPRESSION_BIT_AND || op == EXPRESSION_BIT_OR || op == EXPRESSION_BIT_XOR;
    if ((bit && !is_integer(leaf) && !(leaf == IR_BOOL && op != EXPRESSION_BIT_XOR)) || (leaf == IR_BOOL && !bit && !(op == EXPRESSION_COMPARE && (cmp == COMPARE_EQUAL || cmp == COMPARE_NOT_EQUAL))))
        return source_error(s, DOE_COMPILER_SEMANTIC_ERROR, offset, "operator is not defined for these element types");
    TypeId at, bt;
    if (!shaped_type(s, leaf, wa, &at) || !shaped_type(s, leaf, wb, &bt) || !sema_materialize(s, a, at) || !sema_materialize(s, b, bt)) return false;
    return shaped_type(s, op == EXPRESSION_COMPARE?IR_BOOL:leaf, n, result);
}
bool sema_binary(Source *s, ExpressionKind op, Comparison cmp, ExpressionValue *a, ExpressionValue *b, uint32_t offset, bool evaluate, bool emit, ExpressionValue *out) {
    if (type_matrix(s->compiler, a->constant.type) || type_matrix(s->compiler, b->constant.type))
        return sema_matrix_binary(s, op, a, b, offset, evaluate, emit, out);
    TypeId type;
    if (!binary_types(s, op, cmp, a, b, offset, &type)) return false;
    const TypeId leaf = type_leaf(s->compiler, a->constant.type);
    const uint32_t n = type_vector_width(s->compiler, type), wa = type_vector_width(s->compiler, a->constant.type), wb = type_vector_width(s->compiler, b->constant.type);
    const bool shift = op == EXPRESSION_SHIFT_LEFT || op == EXPRESSION_SHIFT_RIGHT;
    if (evaluate && !b->runtime && b->known && (shift || ((op == EXPRESSION_DIVIDE || op == EXPRESSION_REMAINDER) && is_integer(leaf)))) {
        for (uint32_t i = 0u;i<wb;++i) {
            NumericValue rhs;
            if (!sema_constant_lane(s, b->constant, i, &rhs)) return false;
            if ((!shift && rhs.bits == 0u) || (shift && leaf != IR_ABSTRACT_INT && rhs.bits >= 32u))
                return source_error(s, DOE_COMPILER_SEMANTIC_ERROR, offset, shift?"concrete shift count const expression must be below 32":"integer divisor is a zero const expression");
        }
    }
    *out = (ExpressionValue){
        .runtime = a->runtime || b->runtime, .overridable = a->overridable || b->overridable, .known = evaluate && a->known && b->known, .constant.type = type, .value = {.type = type, .source_offset = offset}
    };
    if (!out->runtime) {
        if (!out->known) return true;
        ConstantValue values[4];
        for (uint32_t i = 0u;i<n;++i) {
            NumericValue x, y, r;
            if (!sema_constant_lane(s, a->constant, wa == 1u?0u:i, &x) || !sema_constant_lane(s, b->constant, wb == 1u?0u:i, &y) || !numeric_binary(s, offset, op, cmp, x, y, &r)) return false;
            values[i] = (ConstantValue){.type = (TypeId)r.type, .bits = r.bits};
        }
        return sema_finish_lanes(s, type, values, n, &out->constant);
    }
    out->known = false;
    if (!sema_ensure_value(s, a, emit) || !sema_ensure_value(s, b, emit)) return false;
    return sema_emit(s, emit, (IrInstruction){.opcode = binary_opcode(op), .type = type, .source_offset = offset, .operands.scalar = {a->value.id, b->value.id, a->constant.type, op == EXPRESSION_COMPARE?(uint32_t)cmp:b->constant.type}}, &out->value);
}

bool sema_call_statement(Source *s, uint32_t id, const LocalScope *scope) {
    ExpressionValue ignored;
    return sema_call_value(s, id, scope, true, true, true, &ignored);
}
bool sema_expression(Source *s, uint32_t id, const LocalScope *scope, bool evaluate, bool emit, ExpressionValue *out) {
    CompilerWorkspace *c = s->compiler;
    if (id >= c->expression_count) return source_error(s, DOE_COMPILER_INPUT_ERROR, s->length, "invalid expression identity");
    Expression *e = &c->expressions[id];
    *out = (ExpressionValue){.value.source_offset = e->source_offset};
    if (e->kind == EXPRESSION_ADDRESS) {
        if (!address_value(s, id, scope, evaluate, emit, out)) return false;
        goto resolved;
    }
    if (e->kind == EXPRESSION_DEREFERENCE) {
        ValueReference ref;
        if (!dereference(s, e, scope, evaluate, emit, &ref) ||
            !reference_effect(s, &c->expression_references[id], ref, false, e->source_offset) ||
            !sema_reference_load(s, ref, e->source_offset, emit, out)) return false;
        goto resolved;
    }
    if (e->kind == EXPRESSION_CALL) {
        if (!sema_call_value(s, id, scope, evaluate, emit, false, out)) return false;
        goto resolved;
    }
    if (e->kind == EXPRESSION_LITERAL || e->kind == EXPRESSION_BOOLEAN) {
        NumericValue n;
        if (e->kind == EXPRESSION_BOOLEAN) n = (NumericValue){e->value.integer, IR_BOOL};
        else if (!numeric_parse_literal(s, e->value.name, &n)) return false;
        out->known = true;
        out->constant = (ConstantValue){.type = (TypeId)n.type, .bits = n.bits};
        out->value.type = (TypeId)n.type;
        goto resolved;
    }
    if (e->kind == EXPRESSION_NAME) {
        if (!name_value(s, e->value.name, scope, emit, out, &c->expression_references[id])) return false;
        goto resolved;
    }
    if (e->kind == EXPRESSION_MEMBER || e->kind == EXPRESSION_LOAD) {
        ValueReference ref;
        bool reference;
        if (!postfix_value(s, e, scope, evaluate, emit, &ref, out, &reference, &c->expression_references[id])) return false;
        if (reference && (!reference_effect(s, &c->expression_references[id], ref, false, e->source_offset) ||
            !sema_reference_load(s, ref, e->source_offset, emit, out))) return false;
        goto resolved;
    }
    ExpressionValue a, b;
    if (!sema_expression(s, e->left, scope, evaluate, emit, &a)) return false;
    const bool unary = e->kind == EXPRESSION_NOT || e->kind == EXPRESSION_NEGATE || e->kind == EXPRESSION_COMPLEMENT;
    if (unary) {
        if (!sema_unary_value(s, e, &a, evaluate, emit, out)) return false;
        goto resolved;
    }
    const bool logical = e->kind == EXPRESSION_AND || e->kind == EXPRESSION_OR;
    bool skip = false;
    if (logical) {
        if (a.constant.type != IR_BOOL) return source_error_cause(s, DOE_COMPILER_SEMANTIC_ERROR, SOURCE_CAUSE_TYPE_MISMATCH, e->source_offset, "logical operands require scalar bool");
        skip = !a.runtime && a.known && (a.constant.bits != 0u) == (e->kind == EXPRESSION_OR);
        if (a.runtime && emit && (!sema_ensure_value(s, &a, true) || !sema_append(s, (IrInstruction){.opcode = IR_SHORT_BEGIN, .source_offset = e->source_offset, .operands.scalar = {.left = a.value.id, .literal = e->kind == EXPRESSION_OR}}, NULL))) return false;
    }
/* Mutable LHS reads have already emitted their snapshot before RHS calls. */
    if (!sema_expression(s, e->right, scope, evaluate && !skip, emit && !skip, &b)) return false;
    if (logical) {
        if (b.constant.type != IR_BOOL) return source_error_cause(s, DOE_COMPILER_SEMANTIC_ERROR, SOURCE_CAUSE_TYPE_MISMATCH, e->source_offset, "logical operands require scalar bool");
        *out = (ExpressionValue){
            .runtime = a.runtime || b.runtime, .overridable = a.overridable || b.overridable, .constant.type = IR_BOOL, .value = {.type = IR_BOOL, .source_offset = e->source_offset}
        };
        if (skip) {
            out->known = true;
            out->constant.bits = a.constant.bits;
            goto resolved;
        }
        if (!out->runtime && !a.known) goto resolved;
        if (!a.runtime) {
            const bool overridable = out->overridable;
            *out = b;
            out->overridable = overridable;
            out->value.source_offset = e->source_offset;
            goto resolved;
        }
        if (!sema_ensure_value(s, &b, emit)) return false;
        if (!sema_emit(s, emit, (IrInstruction){.opcode = IR_SHORT_END, .type = IR_BOOL, .source_offset = e->source_offset, .operands.scalar = {.left = a.value.id, .right = b.value.id, .literal = e->kind == EXPRESSION_OR}}, &out->value)) return false;
        goto resolved;
    }
    /* An operand that a short-circuiting operator skips is never evaluated. */
    const bool mandatory = evaluate && (e->kind == EXPRESSION_SHIFT_LEFT || e->kind == EXPRESSION_SHIFT_RIGHT || ((e->kind == EXPRESSION_DIVIDE || e->kind == EXPRESSION_REMAINDER) && is_integer(type_leaf(c, a.constant.type))));
    if (mandatory && !b.runtime && !b.known && !sema_expression(s, e->right, scope, true, false, &b)) return false;
    if (!sema_binary(s, e->kind, e->value.comparison, &a, &b, e->source_offset, evaluate, emit, out)) return false;
resolved:
    /* Parser depth is dead; retain type for source targets, including dead code. */
    e->resolved_type = out->runtime ? out->value.type : out->constant.type;
    return true;
}
