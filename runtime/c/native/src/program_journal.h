/* SPDX-License-Identifier: MIT
 * Opt-in Vulkan program journal: one JSON line per dispatch, direct draw,
 * submission and GPU-recorded program this provider handled, naming the exact
 * WGSL and SPIR-V bytes by SHA-256. The row format is
 * config/native-program-identity-trace-row.schema.json. The journal never
 * changes a WebGPU result. */
#ifndef DOE_NATIVE_PROGRAM_JOURNAL_H
#define DOE_NATIVE_PROGRAM_JOURNAL_H
#include "pending.h"

/* An existing file that receives the lines; each SPIR-V module is written next
 * to it. Read once, at the first question below, and fixed for the process. */
#define NATIVE_JOURNAL_ENVIRONMENT "DOE_PROGRAM_IDENTITY_TRACE_PATH"

/* Every caller asks this first or tests native_pipeline.journal for NULL, so an
 * unset variable adds no hashing, allocation, lock or file access. A file that
 * cannot be written is reported on stderr and leaves a gap in the sequence. */
bool native_journal_enabled(void);

void native_journal_source(native_shader *shader, const char *source, size_t size);
/* Attaches the stages' identity to a pipeline no other thread has yet. Stages
 * imported as SPIR-V have no WGSL and leave the pipeline out of the journal. */
void native_journal_pipeline(native_pipeline *pipeline, const native_stage *stages,
    const WGPUShaderModule *modules, size_t count);
/* bindings has pipeline->binding_count resolved entries. */
void native_journal_dispatch(const native_pipeline *pipeline, const doe_vk_binding_resource *bindings,
    uint32_t x, uint32_t y, uint32_t z);
/* Direct, non-indexed draws of a submission whose completion was observed. */
void native_journal_draws(const native_pending *pending);
/* True when the submission has work other than render passes. */
bool native_journal_has_work(const native_pending *pending);
void native_journal_submission(void);
/* submission is 0 when the program was prepared, then counts its runs from 1. */
void native_journal_program(const void *program, const doe_resource_commands *commands, uint64_t submission);
#endif
