/* SPDX-License-Identifier: MIT */
#include "program_journal.h"
#include "append_file.h"
#include "../../backends/vulkan/src/cache_file.h"
#include "../../common/include/doe_sha256.h"
#include <errno.h>
#include <inttypes.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#if defined(_WIN32)
#include <process.h>
#else
#include <unistd.h>
#endif

#define JOURNAL_KIND "doe_native_program_identity_v1"
#define JOURNAL_BACKEND "doe_vulkan"
#define ARTIFACT_NAME "doe-native-vulkan-%s.spv"
enum { HEX_BYTES = 65, FIELD_BYTES = 4096, ROW_BYTES = FIELD_BYTES + 512 };

/* mutex orders the sequence numbers with their lines. */
static struct {
    doe_mutex mutex;
    atomic_bool ready;
    char *path;
    uint64_t sequence;
} journal = {.mutex = DOE_MUTEX_STATIC_INITIALIZER};

typedef struct journal_shader {
    char wgsl[HEX_BYTES], spirv[HEX_BYTES];
    char *entry; /* In the owning allocation. */
} journal_shader;
struct native_journal_stages {
    journal_shader shaders[2]; /* Compute, or vertex and fragment. */
};

static void journal_lock(void)
{
    if (doe_mutex_lock(&journal.mutex).status != DOE_HOST_OK) abort();
}

static void journal_unlock(void)
{
    if (doe_mutex_unlock(&journal.mutex).status != DOE_HOST_OK) abort();
}

static void report_failure(const char *step, int code)
{
    fprintf(stderr, "doe_program_journal_failed: %s %s: %s\n", step, journal.path, strerror(code));
}

bool native_journal_enabled(void)
{
    if (atomic_load_explicit(&journal.ready, memory_order_acquire)) return journal.path != NULL;
    journal_lock();
    if (!atomic_load_explicit(&journal.ready, memory_order_relaxed)) {
        const char *path = getenv(NATIVE_JOURNAL_ENVIRONMENT);
        if (path && *path) {
            const size_t size = strlen(path) + 1;
            journal.path = malloc(size);
            if (journal.path) memcpy(journal.path, path, size);
            else fprintf(stderr, "doe_program_journal_failed: out of memory\n");
        }
        atomic_store_explicit(&journal.ready, true, memory_order_release);
    }
    journal_unlock();
    return journal.path != NULL;
}

static uint64_t process_id(void)
{
#if defined(_WIN32)
    return (uint64_t)_getpid();
#else
    return (uint64_t)getpid();
#endif
}

/* fields starts with a comma or is empty; written is its snprintf result. */
static void append_row(const char *event, const char *fields, int written)
{
    char row[ROW_BYTES];
    journal_lock();
    const uint64_t sequence = ++journal.sequence;
    const int size = written < 0 || written >= FIELD_BYTES ? -1 : snprintf(row, sizeof(row),
        "{\"schemaVersion\":1,\"traceKind\":\"" JOURNAL_KIND "\",\"event\":\"%s\",\"processId\":%" PRIu64
        ",\"sequence\":%" PRIu64 ",\"backend\":\"" JOURNAL_BACKEND "\"%s}\n", event, process_id(), sequence, fields);
    if (size < 0 || (size_t)size >= sizeof(row)) report_failure("format", EOVERFLOW);
    else {
        const char *step = NULL;
        const int code = native_append_file(journal.path, false, row, (size_t)size, &step);
        if (code) report_failure(step, code);
    }
    journal_unlock();
}

void native_journal_source(native_shader *shader, const char *source, size_t size)
{
    doe_common_sha256(source, size, shader->journal_source);
}

static size_t directory_length(const char *path)
{
    size_t length = 0;
    for (size_t i = 0; path[i]; ++i) {
        if (path[i] == '/') length = i + 1;
#if defined(_WIN32)
        if (path[i] == '\\') length = i + 1;
#endif
    }
    return length;
}

/* The name is the content's hash, so writing it again leaves the same bytes. */
static bool store_artifact(const char *hash, const uint32_t *words, size_t count)
{
    const size_t directory = directory_length(journal.path), capacity = directory + sizeof(ARTIFACT_NAME) + HEX_BYTES;
    char *path = malloc(capacity);
    if (!path) {
        report_failure("allocate artifact path for", ENOMEM);
        return false;
    }
    memcpy(path, journal.path, directory);
    snprintf(path + directory, capacity - directory, ARTIFACT_NAME, hash);
    const bool stored = doe_vk_cache_replace(path, (const uint8_t *)words, count * sizeof(*words), true);
    if (!stored) report_failure("write artifact next to", EIO);
    free(path);
    return stored;
}

void native_journal_pipeline(native_pipeline *pipeline, const native_stage *stages,
    const WGPUShaderModule *modules, size_t count)
{
    size_t names = 0;
    for (size_t i = 0; i < count; ++i) {
        if (stages[i].imported) return;
        names += strlen(stages[i].name) + 1;
    }
    struct native_journal_stages *identity = calloc(1, sizeof(*identity) + names);
    if (!identity) {
        report_failure("allocate pipeline identity for", ENOMEM);
        return;
    }
    char *name = (char *)(identity + 1);
    for (size_t i = 0; i < count; ++i) {
        journal_shader *shader = &identity->shaders[i];
        const native_shader *module = doe_resource_shader_native((doe_resource_shader *)modules[i]);
        doe_common_sha256_hex(module->journal_source, shader->wgsl);
        const doe_shader_view *view = &stages[i].view;
        uint8_t digest[32];
        doe_common_sha256(view->words, view->counts.words * sizeof(*view->words), digest);
        doe_common_sha256_hex(digest, shader->spirv);
        if (!store_artifact(shader->spirv, view->words, view->counts.words)) {
            free(identity);
            return;
        }
        const size_t size = strlen(stages[i].name) + 1;
        shader->entry = memcpy(name, stages[i].name, size);
        name += size;
    }
    pipeline->journal = identity;
}

static uint64_t mix(uint64_t hash, uint64_t value)
{
    return (hash ^ value) * UINT64_C(1099511628211); /* FNV-1a over 64-bit words. */
}

void native_journal_dispatch(const native_pipeline *pipeline, const doe_vk_binding_resource *bindings,
    uint32_t x, uint32_t y, uint32_t z)
{
    const uint64_t seed = UINT64_C(14695981039346656037);
    uint64_t layout = seed, resources = seed;
    for (size_t i = 0; i < pipeline->binding_count; ++i) {
        const native_binding *declared = &pipeline->bindings[i];
        const doe_vk_binding_resource *bound = &bindings[i];
        /* Both storage access modes use the same Vulkan descriptor. */
        doe_vk_binding_kind descriptor = bound->kind == DOE_VK_BINDING_READ_ONLY_STORAGE ?
            DOE_VK_BINDING_STORAGE : bound->kind;
        layout = mix(mix(mix(layout, declared->group), declared->binding), descriptor);
        switch (bound->kind) {
        case DOE_VK_BINDING_UNIFORM:
        case DOE_VK_BINDING_READ_ONLY_STORAGE:
        case DOE_VK_BINDING_STORAGE:
            resources = mix(mix(mix(resources, (uintptr_t)bound->value.buffer.buffer),
                bound->value.buffer.offset), bound->value.buffer.size);
            break;
        case DOE_VK_BINDING_SAMPLED_TEXTURE:
        case DOE_VK_BINDING_STORAGE_TEXTURE:
            resources = mix(resources, (uintptr_t)bound->value.view);
            break;
        case DOE_VK_BINDING_SAMPLER:
            resources = mix(resources, (uintptr_t)bound->value.sampler);
            break;
        }
    }
    /* Entry names are WGSL identifiers, which hold nothing JSON must escape. */
    const journal_shader *shader = &pipeline->journal->shaders[0];
    char fields[FIELD_BYTES];
    const int written = snprintf(fields, sizeof(fields),
        ",\"wgslSha256\":\"%s\",\"backendArtifactSha256\":\"%s\",\"backendArtifactFile\":\"" ARTIFACT_NAME "\""
        ",\"entryPoint\":\"%s\",\"workgroups\":[%" PRIu32 ",%" PRIu32 ",%" PRIu32 "],\"repeatIndex\":0"
        ",\"descriptorHash\":%" PRIu64 ",\"bindingCount\":%zu,\"bindingResourceHash\":%" PRIu64,
        shader->wgsl, shader->spirv, shader->spirv, shader->entry, x, y, z, layout, pipeline->binding_count, resources);
    append_row("dispatch_encoded", fields, written);
}

static void append_draw(const struct native_journal_stages *identity, const doe_resource_render_draw_args *draw)
{
    const journal_shader *vertex = &identity->shaders[0], *fragment = &identity->shaders[1];
    char fields[FIELD_BYTES];
    const int written = snprintf(fields, sizeof(fields),
        ",\"completion\":\"internal_submit_and_wait_succeeded\""
        ",\"vertexWgslSha256\":\"%s\",\"fragmentWgslSha256\":\"%s\""
        ",\"vertexBackendArtifactSha256\":\"%s\",\"vertexBackendArtifactFile\":\"" ARTIFACT_NAME "\""
        ",\"fragmentBackendArtifactSha256\":\"%s\",\"fragmentBackendArtifactFile\":\"" ARTIFACT_NAME "\""
        ",\"vertexEntryPoint\":\"%s\",\"fragmentEntryPoint\":\"%s\",\"drawKind\":\"draw\""
        ",\"args\":[%" PRIu32 ",%" PRIu32 ",%" PRIu32 ",%" PRIu32 "]",
        vertex->wgsl, fragment->wgsl, vertex->spirv, vertex->spirv, fragment->spirv, fragment->spirv,
        vertex->entry, fragment->entry, draw->count, draw->instances, draw->first, draw->first_instance);
    append_row("render_draw_executed", fields, written);
}

void native_journal_draws(const native_pending *pending)
{
    for (size_t i = 0; i < pending->count; ++i) {
        size_t count = 0;
        const doe_resource_command *records = doe_resource_commands_borrow(pending->resources[i], &count);
        for (size_t j = 0; j < count; ++j) {
            if (records[j].kind != DOE_COMMAND_RENDER) continue;
            const doe_resource_render_record *render = records[j].value.render;
            const size_t draws = doe_resource_render_record_draw_count(render);
            for (size_t k = 0; k < draws; ++k) {
                const doe_resource_render_packet *bindings;
                doe_resource_render_draw_args draw;
                if (!doe_resource_render_record_draw_borrow(render, k, &bindings, &draw)) abort();
                const native_pipeline *pipeline = doe_resource_render_pipeline_native(bindings->pipeline);
                if (pipeline->journal && !draw.indexed && !draw.indirect) append_draw(pipeline->journal, &draw);
            }
        }
    }
}

bool native_journal_has_work(const native_pending *pending)
{
    for (size_t i = 0; i < pending->count; ++i) {
        size_t count = 0;
        const doe_resource_command *records = doe_resource_commands_borrow(pending->resources[i], &count);
        for (size_t j = 0; j < count; ++j)
            if (records[j].kind != DOE_COMMAND_RENDER) return true;
    }
    return false;
}

void native_journal_submission(void)
{
    append_row("submission_succeeded", "", 0);
}

void native_journal_program(const void *program, const doe_resource_commands *commands, uint64_t submission)
{
    size_t count = 0, dispatches = 0;
    const doe_resource_command *records = doe_resource_commands_borrow(commands, &count);
    for (size_t i = 0; i < count; ++i) dispatches += records[i].kind == DOE_COMMAND_DISPATCH;
    char fields[FIELD_BYTES];
    const int written = snprintf(fields, sizeof(fields),
        ",\"programId\":%" PRIuPTR ",\"dispatchCount\":%zu,\"submissionIndex\":%" PRIu64,
        (uintptr_t)program, dispatches, submission);
    append_row(submission ? "compute_program_submitted" : "compute_program_prepared", fields, written);
}
