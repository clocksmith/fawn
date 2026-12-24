/* SPDX-License-Identifier: MIT
 * Metal graphics attributes over the one shared typed stage interface. */
#include "private.h"
#include "../../src/override.h"
#include "../stage_view.h"

static const StageEntry *stage_entry(MetalEmitter *e, uint32_t index) {
    const char *error = NULL;
    const StageEntry *entry = target_stage_entry(e->source, e->module, index, &error);
    if (error != NULL) metal_error(e, error);
    return entry;
}
void metal_graphics_context(MetalEmitter *e) {
    for (uint32_t i = 0u; i < e->module->entry_count; ++i) {
        if (e->selected_entry != NO_ID && e->selected_entry != i) continue;
        const uint32_t function = e->module->entries[i].function;
        if (function >= e->module->function_count) {
            metal_error(e, "Metal graphics entry function is invalid");
            return;
        }
        const FunctionRecord *f = &e->module->functions[function];
        if ((f->flags & (FUNCTION_VERTEX | FUNCTION_FRAGMENT)) == 0u) continue;
        const StageEntry *entry = stage_entry(e, i);
        if (entry == NULL) return;
        for (uint32_t j = 0u; j < entry->formal_count; ++j) {
            const uint32_t formal = entry->formal_first + j;
            metal_text(e, "    ");
            metal_type(e, e->module->formals[formal].type.resolved.type);
            metal_format(e, " stage%u;\n", formal);
        }
    }
}
void metal_stage_input(MetalEmitter *e, const IrInstruction *ir) {
    for (uint32_t i = 0u; i < e->module->entry_count; ++i) {
        if (e->module->entries[i].function != e->current_function) continue;
        const StageEntry *entry = stage_entry(e, i);
        const uint32_t formal = ir->operands.scalar.binding;
        if (entry == NULL) return;
        if (formal < entry->formal_first || formal - entry->formal_first >= entry->formal_count ||
            ir->type != e->module->formals[formal].type.resolved.type) break;
        metal_format(e, "ctx.stage%u", formal);
        return;
    }
    metal_error(e, "Metal stage input has inconsistent function, formal or type identity");
}
static const char *builtin(uint32_t value) {
    switch (value) {
        case DOE_COMPILER_BUILTIN_CLIP_DISTANCES: return "clip_distance";
        case DOE_COMPILER_BUILTIN_PRIMITIVE_INDEX: return "primitive_id";
        case DOE_COMPILER_BUILTIN_POSITION: return "position";
        case DOE_COMPILER_BUILTIN_VERTEX_INDEX: return "vertex_id";
        case DOE_COMPILER_BUILTIN_INSTANCE_INDEX: return "instance_id";
        case DOE_COMPILER_BUILTIN_FRONT_FACING: return "front_facing";
        case DOE_COMPILER_BUILTIN_FRAG_DEPTH: return "depth(any)";
        case DOE_COMPILER_BUILTIN_SAMPLE_INDEX: return "sample_id";
        case DOE_COMPILER_BUILTIN_SAMPLE_MASK: return "sample_mask";
        case DOE_COMPILER_BUILTIN_SUBGROUP_SIZE: return "threads_per_simdgroup";
        case DOE_COMPILER_BUILTIN_SUBGROUP_INVOCATION_ID: return "thread_index_in_simdgroup";
        default: return NULL;
    }
}
static void attributes(MetalEmitter *e, const StageInterface *leaf, bool vertex) {
    if (leaf->location == NO_ID) {
        const char *name = builtin(leaf->builtin);
        if (name == NULL) metal_error(e, "Metal stage builtin has no implemented attribute");
        else metal_format(e, " [[%s]]", name);
        return;
    }
    if (vertex && leaf->direction == DOE_COMPILER_INTERFACE_INPUT)
        metal_format(e, " [[attribute(%u)]]", leaf->location);
    else if (!vertex && leaf->direction == DOE_COMPILER_INTERFACE_OUTPUT) {
        if (leaf->flags & DOE_COMPILER_INTERFACE_BLEND_SRC)
            metal_format(e," [[color(%u), index(%u)]]",leaf->location,(leaf->flags & DOE_COMPILER_INTERFACE_BLEND_SRC_ONE) ? 1u : 0u);
        else metal_format(e," [[color(%u)]]",leaf->location);
    } else {
        metal_format(e, " [[user(locn%u)]]", leaf->location);
        if (leaf->interpolation == DOE_COMPILER_INTERPOLATION_FLAT) metal_text(e, " [[flat]]");
        else {
            const char *sampling = leaf->sampling == DOE_COMPILER_SAMPLING_CENTROID ? "centroid" :
                leaf->sampling == DOE_COMPILER_SAMPLING_SAMPLE ? "sample" : "center";
            metal_format(e, " [[%s_%sperspective]]", sampling,
                leaf->interpolation == DOE_COMPILER_INTERPOLATION_LINEAR ? "no_" : "");
        }
    }
}
/* Vertex builtins are individual parameters, not vertex attribute-buffer fields.
 * Using the same rule for fragments leaves stage_in solely for location inputs. */
static uint32_t sample_mask(const MetalEmitter *e) {
    return e->source->specialization != NULL ? e->source->specialization->metal_sample_mask : UINT32_MAX;
}
/* Metal leaves a point's size undefined unless the vertex function writes it.
 * WebGPU points cover one pixel, so a point-list pipeline asks for that size. */
static bool generated_point_size(const MetalEmitter *e, bool vertex) {
    return vertex && e->source->specialization != NULL && e->source->specialization->metal_point_size;
}
static bool generated_mask(MetalEmitter *e, const StageEntry *entry, bool vertex) {
    if (vertex || sample_mask(e) == UINT32_MAX) return false;
    for (uint32_t i = 0u; i < entry->interface_count; ++i) {
        const StageInterface *leaf = &e->source->stages->interfaces[entry->interface_first + i];
        if (leaf->direction == DOE_COMPILER_INTERFACE_OUTPUT && leaf->builtin == DOE_COMPILER_BUILTIN_SAMPLE_MASK)
            return false;
    }
    return true;
}
static bool writes_depth(const StageInterface *leaf) {
    return leaf->direction == DOE_COMPILER_INTERFACE_OUTPUT && leaf->builtin == DOE_COMPILER_BUILTIN_FRAG_DEPTH;
}
/* WebGPU clamps frag_depth to the viewport's depth range, while Metal clamps it
 * to 0 and 1 only. The current entry of a render pipeline does it itself. */
bool metal_clamps_depth(MetalEmitter *e) {
    if (e->source->specialization == NULL || !e->source->specialization->metal_pipeline) return false;
    const StageEntry *entry = stage_entry(e, e->current_entry);
    if (entry == NULL) return false;
    for (uint32_t i = 0u; i < entry->interface_count; ++i)
        if (writes_depth(&e->source->stages->interfaces[entry->interface_first + i])) return true;
    return false;
}
static uint32_t interface_type(MetalEmitter *e, uint32_t index, const StageEntry *entry,
        uint32_t direction, bool vertex) {
    uint32_t count = 0u;
    for (uint32_t i = 0u; i < entry->interface_count; ++i) {
        const StageInterface *leaf = &e->source->stages->interfaces[entry->interface_first + i];
        if (leaf->direction == direction && (direction == DOE_COMPILER_INTERFACE_OUTPUT || leaf->location != NO_ID)) ++count;
    }
    const bool coverage = direction == DOE_COMPILER_INTERFACE_OUTPUT && generated_mask(e, entry, vertex);
    const bool point = direction == DOE_COMPILER_INTERFACE_OUTPUT && generated_point_size(e, vertex);
    if (coverage || point) ++count;
    if (count == 0u) return 0u;
    metal_format(e, "struct DoeStage%u_%u {\n", index, direction);
    for (uint32_t i = 0u; i < entry->interface_count; ++i) {
        const StageInterface *leaf = &e->source->stages->interfaces[entry->interface_first + i];
        if (leaf->direction != direction || (direction == DOE_COMPILER_INTERFACE_INPUT && leaf->location == NO_ID)) continue;
        if (leaf->builtin==DOE_COMPILER_BUILTIN_CLIP_DISTANCES) {
            metal_format(e,"    float field%u [[clip_distance]] [%u];\n",i,e->module->types[leaf->type-IR_PRIMITIVE_COUNT].count);
            continue;
        }
        metal_text(e, "    ");
        metal_type(e, type_leaf(e->module,leaf->type) == IR_F16 ? leaf->target_type : leaf->type);
        metal_format(e, " field%u", i);
        attributes(e, leaf, vertex);
        metal_text(e, ";\n");
    }
    if (coverage) metal_text(e, "    uint fixed_sample_mask [[sample_mask]];\n");
    if (point) metal_text(e, "    float fixed_point_size [[point_size]];\n");
    metal_text(e, "};\n");
    return count;
}
void metal_graphics_wrapper(MetalEmitter *e, uint32_t index) {
    const StageEntry *entry = stage_entry(e, index);
    if (entry == NULL) return;
    const EntryRecord *root = &e->module->entries[index];
    const FunctionRecord *f = &e->module->functions[root->function];
    const bool vertex = (f->flags & FUNCTION_VERTEX) != 0u;
    for (uint32_t i = 0u; i < entry->interface_count; ++i) {
        const StageInterface *leaf = &e->source->stages->interfaces[entry->interface_first + i];
        if (leaf->entry != index || (leaf->direction != DOE_COMPILER_INTERFACE_INPUT &&
            leaf->direction != DOE_COMPILER_INTERFACE_OUTPUT)) {
            metal_error(e, "Metal graphics leaf has inconsistent entry identity");
            return;
        }
        if ((leaf->flags & DOE_COMPILER_INTERFACE_INVARIANT) != 0u) {
            metal_error(e, "Metal invariant output requires a qualified preserve-invariance compilation policy");
            return;
        }
    }
    const uint32_t inputs = interface_type(e, index, entry, DOE_COMPILER_INTERFACE_INPUT, vertex);
    const uint32_t outputs = interface_type(e, index, entry, DOE_COMPILER_INTERFACE_OUTPUT, vertex);
    metal_text(e, "[[host_name(\"");
    metal_entry_name(e, root->function);
    metal_format(e, "\")]] %s ", vertex ? "vertex" : "fragment");
    if (outputs != 0u) metal_format(e, "DoeStage%u_2 ", index);
    else metal_text(e, "void ");
    metal_format(e, "doe_entry%u(", index);
    bool comma = false;
    metal_resource_parameters(e, root, &comma);
    if (inputs != 0u) {
        if (comma) metal_text(e, ", ");
        metal_format(e, "DoeStage%u_1 input [[stage_in]]", index);
        comma = true;
    }
    for (uint32_t i = 0u; i < entry->interface_count; ++i) {
        const StageInterface *leaf = &e->source->stages->interfaces[entry->interface_first + i];
        if (leaf->direction != DOE_COMPILER_INTERFACE_INPUT || leaf->location != NO_ID) continue;
        if (comma) metal_text(e, ", ");
        metal_type(e, type_leaf(e->module,leaf->type) == IR_F16 ? leaf->target_type : leaf->type);
        metal_format(e, " builtin%u", i);
        attributes(e, leaf, vertex);
        comma = true;
    }
    metal_text(e, ") {\n");
    e->indent = 1u;
    metal_resource_context(e, root);
    metal_private_initialization(e, root);
    for (uint32_t i = 0u; i < entry->interface_count; ++i) {
        const StageInterface *leaf = &e->source->stages->interfaces[entry->interface_first + i];
        if (leaf->direction != DOE_COMPILER_INTERFACE_INPUT) continue;
        metal_format(e, "    ctx.stage%u", leaf->formal);
        if (leaf->member != NO_ID) metal_format(e, ".m%u", leaf->member);
        metal_text(e," = ");
        const bool half = type_leaf(e->module,leaf->type) == IR_F16;
        if (half) { metal_type(e,leaf->type); metal_text(e,"("); }
        metal_format(e,"%s%u",leaf->location == NO_ID ? "builtin" : "input.field",i);
        metal_text(e,half ? ");\n" : ";\n");
    }
    metal_text(e, "    ");
    if (f->result_type != IR_VOID) {
        metal_type(e, f->result_type);
        metal_text(e, " value = ");
    }
    metal_format(e, "doe_fn%u(ctx", root->function);
    metal_handle_arguments(e, root->function, false);
    metal_text(e, ");\n");
    if (outputs != 0u) {
        metal_format(e, "    DoeStage%u_2 output{};\n", index);
        for (uint32_t i = 0u; i < entry->interface_count; ++i) {
            const StageInterface *leaf = &e->source->stages->interfaces[entry->interface_first + i];
            if (leaf->direction != DOE_COMPILER_INTERFACE_OUTPUT) continue;
            if (leaf->builtin==DOE_COMPILER_BUILTIN_CLIP_DISTANCES) {
                uint32_t n=e->module->types[leaf->type-IR_PRIMITIVE_COUNT].count;
                for (uint32_t k=0;k<n;++k) {
                    metal_format(e,"    output.field%u[%u] = value",i,k);
                    if (leaf->member!=NO_ID) metal_format(e,".m%u",leaf->member);
                    metal_format(e,"[%u];\n",k);
                }
                continue;
            }
            const bool clamped = writes_depth(leaf) && metal_clamps_depth(e);
            const bool half = type_leaf(e->module, leaf->type) == IR_F16;
            metal_format(e, "    output.field%u = ", i);
            /* A vector of halves does not convert to the declared vector of floats by itself. */
            if (half) { metal_type(e, leaf->target_type); metal_text(e, "("); }
            metal_text(e, clamped ? "clamp(value" : "value");
            if (leaf->member != NO_ID) metal_format(e, ".m%u", leaf->member);
            if (half) metal_text(e, ")");
            if (clamped) metal_format(e, ", as_type<float>(sizes[%u]), as_type<float>(sizes[%u]))",
                DOE_COMPILER_METAL_DEPTH_RANGE_OFFSET / 4u, DOE_COMPILER_METAL_DEPTH_RANGE_OFFSET / 4u + 1u);
            if (!vertex && leaf->builtin == DOE_COMPILER_BUILTIN_SAMPLE_MASK && sample_mask(e) != UINT32_MAX)
                metal_format(e, " & 0x%08xu", sample_mask(e));
            metal_text(e, ";\n");
        }
        if (generated_mask(e, entry, vertex))
            metal_format(e, "    output.fixed_sample_mask = 0x%08xu;\n", sample_mask(e));
        if (generated_point_size(e, vertex)) metal_text(e, "    output.fixed_point_size = 1.0f;\n");
        metal_text(e, "    return output;\n");
    }
    e->indent = 0u;
    metal_text(e, "}\n");
}
