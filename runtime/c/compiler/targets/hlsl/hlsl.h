/* SPDX-License-Identifier: MIT
 * Copyright (c) 2026 Doe contributors */
#ifndef DOE_COMPILER_TARGET_HLSL_H
#define DOE_COMPILER_TARGET_HLSL_H
#include "../scratch.h"
#include "../../include/doe_compiler_hlsl.h"

/* Private, allocation-free adapter over borrowed validated module IR. The source,
 * module, scratch, result and output must not overlap or change during the call. Output is
 * Scratch is caller-owned and sized by doe_target_scratch_bytes. Output is
 * an exact byte span, not NUL terminated. NULL/zero measures; failure leaves output
 * bytes alone. selected_entry chooses one entry. NO_ID produces an entry bundle:
 * compile with DOE_HLSL_ENTRY set to the entry index, not all sections together.
 * Storage uses four-byte structured words or raw byte offsets. CBVs preserve WGSL byte offsets.
 * Dispatch metadata, when required, follows retained b0, space7 uint3 + padding.
 * Graphics requires the shared Source stage workspace and maps its typed leaves;
 * invariant output is unsupported without qualified target compilation policy.
 * LINKAGE.md owns canonical target carrier ordering and the optional compiler-
 * named VS output projection define; logical stage reflection is unchanged.
 * DOE_HLSL_MAX_OUTPUT bounds one module's text, as in Metal. It was 1 MiB until a
 * public WebLLM library had a shader of 180 KB that needs 1.1 MiB. */
enum { DOE_HLSL_MAX_OUTPUT = 16 * 1024 * 1024,
       /* Control flow nests with the expressions inside it, as in SPIR-V. */
       DOE_HLSL_MAX_DEPTH = DOE_COMPILER_TYPED_MAX_CONTROL_DEPTH + DOE_COMPILER_TYPED_MAX_EXPRESSION_DEPTH,
       DOE_HLSL_DISPATCH_SLOT = 0, DOE_HLSL_DISPATCH_SPACE = 7 };
typedef struct {
    size_t required_bytes, written_bytes;
    uint32_t entry_count;
    bool needs_dispatch_info, uses_subgroups;
    uint32_t shader_model; /* Private conservative producer requirement, not ABI11 metadata. */
} DoeHlslResult;
/* Optional private staging spans, at least resource_count/entry_count records.
 * These are filled during real target measurement, never directly published. */
typedef struct {
    DoeCompilerHlslBindingV11 *bindings;
    DoeCompilerHlslEntryV11 *entries;
    bool profile_requirements; /* Only the explicit V19 facade requests certification. */
    bool prepared_specialization; /* Selected ABI20 pipeline. Legacy serializers keep their binding layout. */
} DoeHlslMetadata;
DoeCompilerStatus doe_hlsl_emit_mode(Source *, const CompilerWorkspace *, uint32_t selected_entry,
    DoeTargetScratch scratch, bool prepared_specialization, char *output, size_t capacity, DoeHlslResult *result);
DoeCompilerStatus doe_hlsl_emit(Source *, const CompilerWorkspace *, uint32_t selected_entry, DoeTargetScratch scratch,
                                char *output, size_t capacity, DoeHlslResult *result);
DoeCompilerStatus doe_hlsl_emit_metadata(Source *, const CompilerWorkspace *, uint32_t selected_entry,
    DoeTargetScratch scratch, DoeHlslMetadata, DoeHlslResult *result);
#endif
