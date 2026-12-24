/* SPDX-License-Identifier: MIT
 * Times WGSL translation in process, one JSON row per run. File reading and
 * process start stay outside the clock, so short shaders can be compared. */
#define _GNU_SOURCE
#include "doe_shader.h"
#include <inttypes.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

enum { MAX_ITERATIONS = 5000, MAX_WARMUP = 1000000, TIMER_SAMPLES = 1000, MIN_SOURCE_BYTES = 65536,
    MAX_SOURCE_BYTES = 16 << 20 };
static const char *const target_names[] = {"spirv", "msl", "hlsl"}; /* doe_shader_target order */
typedef struct bench_options {
    const char *path, *name, *tier, *out;
    size_t target, iterations, warmup;
} bench_options;

static void *allocate(void *userdata, size_t size, size_t alignment)
{
    (void)userdata; (void)alignment;
    return malloc(size);
}
static void deallocate(void *userdata, void *memory, size_t size, size_t alignment)
{
    (void)userdata; (void)size; (void)alignment;
    free(memory);
}
static int fail(const char *what, const char *detail)
{
    fprintf(stderr, "doe-compile-bench: %s: %s\n", what, detail);
    return 1;
}
static uint64_t now_ns(void)
{
    struct timespec t;
    /* CLOCK_MONOTONIC only counts whole microseconds on macOS. */
    if (clock_gettime(CLOCK_MONOTONIC_RAW, &t)) { perror("clock_gettime"); exit(1); }
    return (uint64_t)t.tv_sec * 1000000000u + (uint64_t)t.tv_nsec;
}
static int by_value(const void *a, const void *b)
{
    const uint64_t x = *(const uint64_t *)a, y = *(const uint64_t *)b;
    return (x > y) - (x < y);
}
static bool parse_count(const char *text, size_t low, size_t high, size_t *out)
{
    char *end;
    const unsigned long long value = strtoull(text, &end, 10);
    if (*text < '0' || *text > '9' || *end || value < low || value > high) return false;
    *out = (size_t)value;
    return true;
}
static bool parse(int argc, char **argv, bench_options *o)
{
    for (int i = 1; i < argc; i += 2) {
        const char *flag = argv[i], *value = i + 1 < argc ? argv[i + 1] : NULL;
        if (!value) return false;
        if (!strcmp(flag, "--shader-path")) o->path = value;
        else if (!strcmp(flag, "--shader-name")) o->name = value;
        else if (!strcmp(flag, "--shader-tier")) o->tier = value;
        else if (!strcmp(flag, "--out")) o->out = value;
        else if (!strcmp(flag, "--iterations")) { if (!parse_count(value, 1, MAX_ITERATIONS, &o->iterations)) return false; }
        else if (!strcmp(flag, "--warmup")) { if (!parse_count(value, 0, MAX_WARMUP, &o->warmup)) return false; }
        else if (!strcmp(flag, "--target")) {
            for (o->target = 0; o->target < 3 && strcmp(value, target_names[o->target]);) ++o->target;
            if (o->target == 3) return false;
        } else return false;
    }
    return o->path && o->name;
}
static char *read_source(const char *path, size_t *size)
{
    FILE *file = fopen(path, "rb");
    char *source = file ? malloc(MAX_SOURCE_BYTES) : NULL;
    *size = source ? fread(source, 1, MAX_SOURCE_BYTES, file) : 0;
    const bool complete = source && !ferror(file) && *size && *size < MAX_SOURCE_BYTES;
    if (file) fclose(file);
    if (complete) return source;
    free(source);
    return NULL;
}
static void write_string(FILE *out, const char *text)
{
    fputc('"', out);
    for (const unsigned char *c = (const unsigned char *)text; *c; ++c) {
        if (*c < 0x20) fprintf(out, "\\u%04x", *c);
        else { if (*c == '"' || *c == '\\') fputc('\\', out); fputc(*c, out); }
    }
    fputc('"', out);
}

int main(int argc, char **argv)
{
    static uint64_t samples[MAX_ITERATIONS];
    static const char identity[] = "doe-compile-bench";
    bench_options o = {.tier = "external", .target = DOE_SHADER_METAL, .iterations = 100, .warmup = 10};
    size_t size, bytes = 0, lines = 0;
    if (!parse(argc, argv, &o)) return fail("usage", "--shader-path FILE --shader-name NAME [--shader-tier TIER]"
        " [--target msl|hlsl|spirv] [--iterations 1..5000] [--warmup N] [--out FILE]");
    char *source = read_source(o.path, &size);
    if (!source) return fail("cannot read shader", o.path);
    /* The starting pools the runtime uses for createShaderModule (native/src/shader_modules.c). */
    const doe_shader_options options = {.target = (doe_shader_target)o.target, .grow_pools = true,
        .semantic_flags = DOE_COMPILER_CORE_BINDING_NUMBERS | DOE_COMPILER_UNIFORM_BUFFER_STANDARD_LAYOUT,
        .allocator = {NULL, allocate, deallocate},
        .capacities = {.typed = {.source_bytes = size > MIN_SOURCE_BYTES ? size : MIN_SOURCE_BYTES,
            .tokens = 8192, .statements = 2048, .expressions = 8192, .types = 512, .members = 1024,
            .resources = 128, .access_steps = 8192, .constants = 1024, .constant_edges = 4096,
            .ir_instructions = 32768, .ir_operands = 32768, .target_declarations = 4096,
            .traversal_items = 193, .words = 131072, .expression_depth = 64, .control_depth = 32,
            .type_syntax_depth = 64}, .entries = 64, .entry_inputs = 256, .entry_references = 8192},
        .selection = {.mode = DOE_COMPILER_SELECT_NONE}, .interface_attributes = 4096,
        .stage_interfaces = 1024, .sampling_pairs = 32768,
        .compiler_identity = identity, .compiler_identity_size = sizeof(identity) - 1};
    for (size_t i = 0; i < TIMER_SAMPLES; ++i) { const uint64_t start = now_ns(); samples[i] = now_ns() - start; }
    qsort(samples, TIMER_SAMPLES, sizeof *samples, by_value);
    const uint64_t timer_ns = samples[TIMER_SAMPLES / 2];
    for (size_t i = 0; i < o.warmup + o.iterations; ++i) {
        doe_shader *shader = NULL;
        doe_shader_error error = {0};
        doe_shader_view view = {0};
        const uint64_t start = now_ns();
        const doe_shader_status status = doe_shader_create(&options, source, size, &shader, &error);
        if (status != DOE_SHADER_OK) return fail("compilation failed", error.diagnostic.message);
        if (doe_shader_borrow(shader, &view) != DOE_SHADER_OK) return fail("no output", o.path);
        bytes = o.target == DOE_SHADER_SPIRV ? view.counts.words * sizeof(uint32_t) : view.text_size;
        doe_shader_release(shader);
        if (i >= o.warmup) samples[i - o.warmup] = now_ns() - start;
    }
    const size_t n = o.iterations;
    double sum = 0, squares = 0;
    qsort(samples, n, sizeof *samples, by_value);
    for (size_t i = 0; i < n; ++i) sum += (double)samples[i];
    for (size_t i = 0; i < n; ++i) squares += pow((double)samples[i] - sum / (double)n, 2);
    for (size_t i = 0; i < size; ++i) lines += source[i] == '\n' || i + 1 == size;
    free(source);
    FILE *out = o.out ? fopen(o.out, "wb") : stdout;
    if (!out) return fail("cannot write", o.out);
    fprintf(out, "{\"kind\":\"compilation_bench_calibration\",\"version\":2,\"timerOverheadP50Ns\":%" PRIu64
        ",\"timerOverheadIterations\":%d,\"timerSource\":\"CLOCK_MONOTONIC_RAW\","
        "\"timerScope\":\"per-translation in-process\"}\n{\"kind\":\"compilation_bench\",\"version\":2,\"shader\":",
        timer_ns, TIMER_SAMPLES);
    write_string(out, o.name);
    fputs(",\"tier\":", out);
    write_string(out, o.tier);
    fprintf(out, ",\"target\":\"%s\",\"sourceLines\":%zu,\"iterations\":%zu,\"warmup\":%zu,\"p50_ns\":%" PRIu64
        ",\"p95_ns\":%" PRIu64 ",\"p99_ns\":%" PRIu64 ",\"min_ns\":%" PRIu64 ",\"max_ns\":%" PRIu64
        ",\"mean_ns\":%.0f,\"stddev_ns\":%.0f,\"bytesOut\":%zu,\"p50_us\":%.3f,\"compiler\":\"doe_wgsl\"}\n",
        target_names[o.target], lines, n, o.warmup, samples[n / 2], samples[n * 95 / 100], samples[n * 99 / 100],
        samples[0], samples[n - 1], sum / (double)n, sqrt(squares / (double)n), bytes, (double)samples[n / 2] / 1000.0);
    const bool written = !ferror(out);
    if ((o.out ? fclose(out) : fflush(out)) || !written) return fail("cannot write", o.out ? o.out : "stdout");
    return 0;
}
