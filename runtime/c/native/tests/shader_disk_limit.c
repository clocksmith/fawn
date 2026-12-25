/* SPDX-License-Identifier: MIT
 * The shader cache on disk stays below its limit. Works in the folder that
 * DOE_SHADER_CACHE_DIR names, which must be empty, and leaves it empty. */
#include "doe_platform.h"
#include "disk_write_now.h"
#include "../src/disk_entry.h"
#include "../src/jobs.h"
#include "../src/shader_disk_cache.h"
#include "../../shader/src/artifact_internal.h"
#include "../../backends/vulkan/src/cache_file.h"
#include "../../backends/vulkan/src/cache_trim.h"
#include <assert.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#if defined(_WIN32)
#include <direct.h>
#include <sys/utime.h>
#define make_directory(path) _mkdir(path)
#define remove_directory(path) _rmdir(path)
#define utime _utime
#define utimbuf _utimbuf
#else
#include <unistd.h>
#include <utime.h>
#define make_directory(path) mkdir(path, 0700)
#define remove_directory(path) rmdir(path)
#endif

enum { KIB = 1024, MIB = 1024 * KIB, HOUR = 3600, DAY = 24 * HOUR };
static const char *directory;

static const char *in_folder(const char *name)
{
    static _Thread_local char path[4096];
    const int length = snprintf(path, sizeof(path), "%s/%s", directory, name);
    assert(length > 0 && (size_t)length < sizeof(path));
    return path;
}

static const char *entry(unsigned number)
{
    static _Thread_local char name[96];
    assert(snprintf(name, sizeof(name), NATIVE_SHADER_DISK_PREFIX "%064x.bin", number) > 68);
    return name;
}

/* As entries were named before the folder had a limit. */
static const char *old_entry(unsigned number) { return entry(number) + sizeof(NATIVE_SHADER_DISK_PREFIX) - 1; }

static bool exists(const char *name)
{
    struct stat state;
    return stat(in_folder(name), &state) == 0;
}

static int64_t age(const char *name)
{
    struct stat state;
    assert(stat(in_folder(name), &state) == 0);
    return (int64_t)(time(NULL) - state.st_mtime);
}

static void set_age(const char *name, int64_t seconds)
{
    const time_t then = time(NULL) - (time_t)seconds;
    struct utimbuf times = {.actime = then, .modtime = then};
    assert(utime(in_folder(name), &times) == 0);
}

enum { ARTIFACT, HLSL_ARTIFACT, ANY_CONTENT, FOREIGN };
static void write_file(const char *name, int kind, size_t size, int64_t seconds)
{
    uint8_t start[DOE_VK_CACHE_START_BYTES] = {0};
    const uint32_t magic = kind == HLSL_ARTIFACT ? SHADER_HLSL_ARTIFACT_MAGIC : SHADER_ARTIFACT_MAGIC;
    if (kind == ANY_CONTENT) memcpy(start + 32, "doe-cache-entry1", 16);
    else if (kind != FOREIGN) memcpy(start + (kind == HLSL_ARTIFACT ? 32 : 64), &magic, sizeof(magic));
    FILE *file = fopen(in_folder(name), "wb");
    assert(file && fwrite(start, 1, size < sizeof(start) ? size : sizeof(start), file) == (size < sizeof(start) ? size : sizeof(start)));
    if (size > sizeof(start)) assert(fseek(file, (long)size - 1, SEEK_SET) == 0 && fputc(0, file) == 0);
    assert(fclose(file) == 0);
    set_age(name, seconds);
}

static void remove_entries(unsigned count)
{
    for (unsigned i = 0; i < count; ++i) (void)remove(in_folder(entry(i)));
}

static atomic_int files_left; /* Until the clean-up is told to stop. */
static bool may_go_on(void) { return atomic_fetch_sub(&files_left, 1) > 0; }

static bool trim(uint64_t limit, uint64_t target, int files, doe_vk_cache_trim_result *result)
{
    atomic_store(&files_left, files);
    const doe_vk_cache_trim_options options = {.prefix = NATIVE_SHADER_DISK_PREFIX, .limit = limit, .target = target,
        .owns = doe_shader_artifact_starts, .may_go_on = may_go_on};
    return doe_vk_cache_trim(directory, &options, result);
}

static void oldest_go_first(void)
{
    doe_vk_cache_trim_result result;
    /* 40 entries of 3 KiB take 4 KiB each on the disk; every third is an HLSL one. */
    for (unsigned i = 0; i < 40; ++i) write_file(entry(i), i % 3 ? ARTIFACT : HLSL_ARTIFACT, 3 * KIB, (int64_t)(i + 1) * DAY);
    assert(trim(160 * KIB, 80 * KIB, INT_MAX, &result));
    assert(result.files == 40 && result.bytes == 160 * KIB && !result.removed_files);
    assert(trim(159 * KIB, 80 * KIB, INT_MAX, &result));
    assert(result.removed_files == 20 && result.removed_bytes == 80 * KIB);
    /* Ages in one group differ by an eighth at most. */
    for (unsigned i = 0; i < 17; ++i) assert(exists(entry(i)));
    for (unsigned i = 23; i < 40; ++i) assert(!exists(entry(i)));
    /* All as old as each other, and some from the future. */
    for (unsigned i = 0; i < 40; ++i) write_file(entry(i), ARTIFACT, 3 * KIB, i % 2 ? 0 : -DAY);
    assert(trim(100 * KIB, 80 * KIB, INT_MAX, &result) && result.removed_files == 20);
    remove_entries(40);
}

static void only_ours_go(void)
{
#define KEY "0000000000000000000000000000000000000000000000000000000000000001"
    const char *const foreign[] = {"notes.txt", NATIVE_SHADER_DISK_PREFIX "0123456789abcdef.bin", "other-" KEY ".bin",
        NATIVE_SHADER_DISK_PREFIX "000000000000000000000000000000000000000000000000000000000000000A.bin", NATIVE_SHADER_DISK_PREFIX KEY ".bin.old",
        NATIVE_SHADER_DISK_PREFIX KEY ".bin.tmp.x.1", NATIVE_SHADER_DISK_PREFIX KEY ".bin.tmp.1.",
        NATIVE_SHADER_DISK_PREFIX KEY ".bin.tmp.1.2x", NATIVE_SHADER_DISK_PREFIX KEY "0.bin"};
#undef KEY
    enum { NAMES = sizeof(foreign) / sizeof(*foreign) };
    doe_vk_cache_trim_result result;
    for (size_t i = 0; i < NAMES; ++i) write_file(foreign[i], ARTIFACT, 8 * KIB, 100 * DAY);
    write_file(entry(1), FOREIGN, 8 * KIB, 100 * DAY); /* A name of ours, another content. */
    write_file(entry(2), FOREIGN, 5, 100 * DAY);
    write_file(entry(3), FOREIGN, 0, 100 * DAY);
    assert(make_directory(in_folder(entry(4))) == 0);
    write_file(entry(5), ARTIFACT, 8 * KIB, 100 * DAY);
#if !defined(_WIN32)
    write_file("elsewhere", ARTIFACT, 8 * KIB, 100 * DAY);
    assert(symlink("elsewhere", in_folder(entry(6))) == 0);
#endif
    assert(trim(0, 0, INT_MAX, &result) && result.removed_files == 1 && !exists(entry(5)));
    for (unsigned i = 1; i < 5; ++i) assert(exists(entry(i)));
#if !defined(_WIN32)
    assert(exists("elsewhere") && exists(entry(6)));
    assert(remove(in_folder(entry(6))) == 0 && remove(in_folder("elsewhere")) == 0);
#endif
    for (size_t i = 0; i < NAMES; ++i) { assert(exists(foreign[i])); assert(remove(in_folder(foreign[i])) == 0); }
    assert(remove_directory(in_folder(entry(4))) == 0);
    remove_entries(4);
}

/* A process that ended while it wrote leaves a file with a name of its own. */
static void leftovers_go(void)
{
    char names[4][128];
    for (unsigned i = 0; i < 4; ++i) (void)snprintf(names[i], sizeof(names[i]), "%s.tmp.%u.0", entry(i), 100 + i);
    write_file(names[0], ARTIFACT, 2 * KIB, 2 * HOUR);
    write_file(names[1], ARTIFACT, 0, 2 * HOUR);
    write_file(names[2], ARTIFACT, 2 * KIB, HOUR / 2); /* Perhaps still being written. */
    write_file(names[3], FOREIGN, 2 * KIB, 2 * HOUR);
    doe_vk_cache_trim_result result;
    assert(trim(MIB, MIB, INT_MAX, &result) && result.removed_files == 2 && !result.files);
    assert(!exists(names[0]) && !exists(names[1]) && exists(names[2]) && exists(names[3]));
    assert(remove(in_folder(names[2])) == 0 && remove(in_folder(names[3])) == 0);
}

/* What was written before the folder had a limit stays, whatever its age and size. */
static void old_entries_stay(void)
{
    enum { COUNT = 40 };
    char leftover[2][96];
    for (unsigned i = 0; i < COUNT; ++i) write_file(old_entry(i), i % 3 ? ARTIFACT : HLSL_ARTIFACT, 4 * KIB, 100 * DAY);
    for (unsigned i = 0; i < 2; ++i) {
        (void)snprintf(leftover[i], sizeof(leftover[i]), "%s.tmp.%u.0", old_entry(i), 100 + i);
        write_file(leftover[i], ARTIFACT, i ? 2 * KIB : 0, 100 * DAY);
    }
    doe_vk_cache_trim_result result;
    assert(trim(0, 0, INT_MAX, &result) && !result.files && !result.bytes && !result.removed_files);
    write_file(entry(0), ARTIFACT, 4 * KIB, 0);
    assert(trim(0, 0, INT_MAX, &result) && result.files == 1 && result.removed_files == 1 && !exists(entry(0)));
    for (unsigned i = 0; i < COUNT; ++i) { assert(exists(old_entry(i))); assert(remove(in_folder(old_entry(i))) == 0); }
    for (unsigned i = 0; i < 2; ++i) { assert(exists(leftover[i])); assert(remove(in_folder(leftover[i])) == 0); }
}

/* What cannot be removed stays, and that is no error. */
static void busy_files_stay(void)
{
    doe_vk_cache_trim_result result;
    for (unsigned i = 0; i < 4; ++i) write_file(entry(i), ARTIFACT, 4 * KIB, DAY);
#if defined(_WIN32)
    FILE *reader = fopen(in_folder(entry(2)), "rb"); /* Shares reading and writing, not removing. */
    assert(reader && trim(0, 0, INT_MAX, &result) && result.removed_files == 3 && exists(entry(2)));
    assert(fclose(reader) == 0);
#else
    if (geteuid()) {
        assert(chmod(directory, 0500) == 0);
        assert(trim(0, 0, INT_MAX, &result) && !result.removed_files);
        assert(chmod(directory, 0700) == 0);
        for (unsigned i = 0; i < 4; ++i) assert(exists(entry(i)));
    }
#endif
    assert(trim(0, 0, INT_MAX, &result));
    for (unsigned i = 0; i < 4; ++i) assert(!exists(entry(i)));
}

static void stops_between_files(void)
{
    enum { COUNT = 50 };
    doe_vk_cache_trim_result result;
    for (unsigned i = 0; i < COUNT; ++i) write_file(entry(i), ARTIFACT, 4 * KIB, DAY);
    assert(!trim(0, 0, COUNT / 2, &result) && !result.removed_files); /* While it looks. */
    assert(!trim(0, 0, COUNT + COUNT / 2, &result) && result.removed_files); /* While it removes. */
    unsigned left = 0;
    for (unsigned i = 0; i < COUNT; ++i) {
        struct stat state;
        if (stat(in_folder(entry(i)), &state)) continue;
        assert(state.st_size == 4 * KIB); /* A file goes whole or not at all. */
        ++left;
    }
    assert(left && left < COUNT);
    assert(trim(0, 0, INT_MAX, &result) && result.removed_files == left);
}

/* What several processes do at once, by several threads. */
enum { SHARED = 64, ENTRY_BYTES = 6000 };
static atomic_bool ended;
static atomic_uint whole_reads, removed;
static bool until_end(void) { return !atomic_load(&ended); }

static void write_and_read(void *argument)
{
    unsigned number = (unsigned)(uintptr_t)argument;
    uint8_t bytes[ENTRY_BYTES] = {0};
    const uint32_t magic = SHADER_ARTIFACT_MAGIC;
    memcpy(bytes + 64, &magic, sizeof(magic));
    while (until_end()) {
        number = number * 1103515245u + 12345u;
        const unsigned chosen = (number >> 8) % SHARED;
        memset(bytes + 100, (int)chosen, sizeof(bytes) - 100);
        char path[4096];
        (void)snprintf(path, sizeof(path), "%s", in_folder(entry(chosen)));
        (void)doe_vk_cache_replace(path, bytes, sizeof(bytes), false);
        uint8_t *read = NULL;
        size_t size = 0;
        if (!doe_vk_cache_read(path, &read, &size)) continue; /* Removed by another. */
        assert(size == sizeof(bytes) && !memcmp(read, bytes, size));
        doe_vk_cache_used(path);
        free(read);
        atomic_fetch_add(&whole_reads, 1);
    }
}

static void trim_again(void *argument)
{
    (void)argument;
    const doe_vk_cache_trim_options options = {.prefix = NATIVE_SHADER_DISK_PREFIX, .limit = SHARED * 2 * KIB, .target = SHARED * KIB,
        .owns = doe_shader_artifact_starts, .may_go_on = until_end};
    while (until_end()) {
        doe_vk_cache_trim_result result;
        (void)doe_vk_cache_trim(directory, &options, &result);
        atomic_fetch_add(&removed, (unsigned)result.removed_files);
    }
}

static void several_at_once(void)
{
    doe_thread threads[5];
    for (uintptr_t i = 0; i < 5; ++i)
        assert(doe_thread_create(&threads[i], i < 3 ? write_and_read : trim_again, (void *)(i + 1)).status == DOE_HOST_OK);
    assert(doe_sleep_for(UINT64_C(700000000)).status == DOE_HOST_OK);
    atomic_store(&ended, true);
    for (unsigned i = 0; i < 5; ++i) assert(doe_thread_join(&threads[i]).status == DOE_HOST_OK);
    assert(atomic_load(&whole_reads) && atomic_load(&removed));
    remove_entries(SHARED);
}

static void *allocate(void *user, size_t bytes, size_t alignment) { (void)user; (void)alignment; return malloc(bytes); }
static void deallocate(void *user, void *memory, size_t bytes, size_t alignment) { (void)user; (void)bytes; (void)alignment; free(memory); }

/* A hit gives an entry a new date, once a day; one new entry in 64 asks for the limit. */
static void use_and_write(void)
{
    const char source[] = "@compute @workgroup_size(1) fn main(){}";
    const doe_shader_options options = {.target = DOE_SHADER_SPIRV, .allocator = {NULL, allocate, deallocate},
        .capacities = {.typed = {.source_bytes = 8192, .tokens = 1024, .statements = 256, .expressions = 1024, .types = 64,
            .members = 128, .resources = 16, .access_steps = 1024, .constants = 256, .constant_edges = 512, .ir_instructions = 4096,
            .ir_operands = 2048, .target_declarations = 4096, .traversal_items = 193, .words = 32768, .expression_depth = 32,
            .control_depth = 16, .type_syntax_depth = 32}, .entries = 8, .entry_inputs = 64, .entry_references = 128},
        .interface_attributes = 64, .stage_interfaces = 64, .sampling_pairs = 128,
        .compiler_identity = "limit-test", .compiler_identity_size = 10};
    const DoeCompilerEntrySelectionV5 selection = {.mode = DOE_COMPILER_SELECT_AUTO};
    doe_shader *module = NULL, *stage = NULL;
    doe_shader_error error;
    assert(doe_shader_create_module(&options, 8, source, sizeof(source) - 1, &module, &error) == DOE_SHADER_OK);
    assert(doe_shader_specialize(module, &selection, NULL, 0, &stage, &error) == DOE_SHADER_OK);
    limits_due = 0;
    for (unsigned i = 0; i < 2048; ++i) {
        uint8_t image[32] = {(uint8_t)i, (uint8_t)(i >> 8)}, combined[64], key[32];
        native_shader_disk_store(image, module, &selection, NULL, 0, NULL, stage);
        assert(doe_shader_artifact_key(module, &selection, NULL, 0, NULL, key));
        memcpy(combined, image, 32); memcpy(combined + 32, key, 32);
        doe_common_sha256(combined, sizeof(combined), key);
        char hex[65], name[96];
        doe_common_sha256_hex(key, hex);
        (void)snprintf(name, sizeof(name), NATIVE_SHADER_DISK_PREFIX "%s.bin", hex);
        if (i < 2) {
            set_age(name, i ? 2 * DAY : HOUR);
            doe_shader *hit = native_shader_disk_lookup(image, module, &selection, NULL, 0, NULL);
            assert(hit); doe_shader_release(hit);
            assert(i ? age(name) < HOUR / 2 : age(name) > HOUR / 2);
        }
        if (i == 2) { /* What the cache writes is what the clean-up knows. */
            doe_vk_cache_trim_result result;
            assert(trim(0, 0, INT_MAX, &result) && result.removed_files == 3);
        } else if (i > 2) assert(remove(in_folder(name)) == 0);
    }
    assert(limits_due > 10 && limits_due < 70); /* 32 expected. */
    doe_shader_release(stage); doe_shader_release(module);
}

/* An entry of any content comes back whole under its own key, or not at all. */
static void entries_of_any_content(void)
{
    uint8_t key[NATIVE_DISK_KEY_BYTES] = {4, 1}, other[NATIVE_DISK_KEY_BYTES] = {4, 2}, text[300];
    const uint8_t *content = NULL;
    size_t size = 0;
    for (size_t i = 0; i < sizeof(text); ++i) text[i] = (uint8_t)(i * 7);
    assert(!native_disk_entry_read(key, &content, &size));
    native_disk_entry_write(key, text, sizeof(text));
    uint8_t *entry_bytes = native_disk_entry_read(key, &content, &size);
    assert(entry_bytes && size == sizeof(text) && !memcmp(content, text, size));
    free(entry_bytes);
    char *path = native_shader_disk_path(key, false), *wrong = native_shader_disk_path(other, false);
    uint8_t *whole = NULL;
    size_t length = 0;
    assert(path && wrong && doe_vk_cache_read(path, &whole, &length) && length == NATIVE_DISK_ENTRY_HEADER_BYTES + sizeof(text));
    assert(native_disk_entry_starts(whole, length) && !native_disk_entry_starts(whole, NATIVE_DISK_ENTRY_HEADER_BYTES - 1));
    assert(!doe_shader_artifact_starts(whole, length));
    for (size_t i = 0; i < length; ++i) {
        whole[i] ^= 1;
        assert(doe_vk_cache_replace(path, whole, length, false) && !native_disk_entry_read(key, &content, &size));
        whole[i] ^= 1;
        assert(!i || (doe_vk_cache_replace(path, whole, i, false) && !native_disk_entry_read(key, &content, &size)));
    }
    assert(doe_vk_cache_replace(wrong, whole, length, false) && !native_disk_entry_read(other, &content, &size));
    native_disk_entry_write(key, text, sizeof(text)); /* Replaces the damaged one. */
    entry_bytes = native_disk_entry_read(key, &content, &size);
    assert(entry_bytes && size == sizeof(text));
    free(entry_bytes);
    assert(remove(path) == 0 && remove(wrong) == 0);
    free(path);
    free(wrong);
    free(whole);
}

static double milliseconds(void)
{
    struct timespec now;
    assert(doe_monotonic_now(&now).status == DOE_HOST_OK);
    return (double)now.tv_sec * 1e3 + (double)now.tv_nsec / 1e6;
}
static void wait_ms(unsigned ms) { assert(doe_sleep_for((uint64_t)ms * 1000000u).status == DOE_HOST_OK); }

static atomic_uint other_jobs;
static void other_job(native_job *job) { wait_ms(300); atomic_fetch_add(&other_jobs, 1); free(job); }

static unsigned count_entries(unsigned count)
{
    unsigned left = 0;
    for (unsigned i = 0; i < count; ++i) left += exists(entry(i));
    return left;
}

/* The job itself, with its real limit: 70 entries of 1 MiB, beside as many old ones. */
static void runs_when_nothing_else_does(void)
{
    enum { COUNT = 70 };
    for (unsigned i = 0; i < COUNT; ++i) write_file(entry(i), i % 2 ? ARTIFACT : ANY_CONTENT, MIB, (int64_t)(i + 1) * DAY);
    for (unsigned i = 0; i < COUNT; ++i) write_file(old_entry(i), ARTIFACT, MIB, 100 * DAY);
    native_shader_disk_limit();
    native_shader_disk_limit(); /* One waits already. */
    for (unsigned i = 0; i < 5; ++i) {
        native_job *job = malloc(sizeof(*job));
        assert(job);
        job->run = other_job;
        assert(native_job_start(job));
        wait_ms(250);
    }
    assert(exists(entry(COUNT - 1)));
    const double start = milliseconds();
    while (exists(entry(48)) && milliseconds() - start < 20000) wait_ms(20);
    wait_ms(100);
    assert(atomic_load(&other_jobs) == 5);
    assert(count_entries(COUNT) == 48 && exists(entry(0)) && !exists(entry(COUNT - 1)));
    for (unsigned i = 0; i < COUNT; ++i) { assert(exists(old_entry(i))); assert(remove(in_folder(old_entry(i))) == 0); }
    remove_entries(COUNT);
}

/* The program ends while the job works through a full folder. It stops at once;
 * and if the program goes on after all, it starts again. */
static void end_is_not_delayed(void)
{
    enum { COUNT = 20000, LIMITED = 48 * MIB / (4 * KIB) }; /* 80 MiB on the disk, though 68 bytes each. */
    for (unsigned i = 0; i < COUNT; ++i) write_file(entry(i), ARTIFACT, 68, DAY);
    native_shader_disk_limit();
    bool begun = false;
    for (const double start = milliseconds(); !begun && milliseconds() - start < 20000;)
        for (unsigned i = 0; i < COUNT; i += COUNT / 64) begun |= !exists(entry(i));
    const double end = milliseconds();
    while (native_jobs_pause() && milliseconds() - end < 5000) wait_ms(1);
    const double waited = milliseconds() - end;
    const unsigned left = count_entries(COUNT);
    printf("the program could end after %.1f ms; %u of %u files were left\n", waited, left, (unsigned)COUNT);
    assert(begun && waited < 100 && left > LIMITED && left < COUNT);
    wait_ms(200);
    assert(count_entries(COUNT) == left);
    native_job *job = malloc(sizeof(*job));
    assert(job);
    job->run = other_job;
    assert(native_job_start(job));
    for (const double start = milliseconds(); count_entries(COUNT) > LIMITED && milliseconds() - start < 20000;) wait_ms(100);
    assert(count_entries(COUNT) == LIMITED);
    remove_entries(COUNT);
}

int main(void)
{
    directory = getenv("DOE_SHADER_CACHE_DIR");
    assert(directory && *directory);
    oldest_go_first();
    only_ours_go();
    leftovers_go();
    old_entries_stay();
    busy_files_stay();
    stops_between_files();
    several_at_once();
    use_and_write();
    entries_of_any_content();
    runs_when_nothing_else_does();
    end_is_not_delayed();
    puts("shader cache limit: oldest first, only our files, old and busy files stay, several at once, later than other jobs, stops for the end");
    return 0;
}
