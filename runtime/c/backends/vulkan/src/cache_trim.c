/* SPDX-License-Identifier: MIT */
#ifndef _POSIX_C_SOURCE
#define _POSIX_C_SOURCE 200809L
#endif
#if defined(__APPLE__)
#define _DARWIN_C_SOURCE /* O_NOFOLLOW */
#endif
#include "cache_trim.h"
#include <stdlib.h>
#include <string.h>
#include <time.h>

/* A file takes whole blocks on the disk; 4 KiB is what file systems use most. */
enum { BLOCK_BYTES = 4096, KEY_DIGITS = 64, NAME_BYTES = 128, LEFTOVER_SECONDS = 3600 };

typedef struct found_file {
    char name[NAME_BYTES];
    uint64_t size;
    int64_t modified; /* Seconds, by the clock of time(). */
} found_file;

#if defined(_WIN32)
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
typedef struct trim_folder {
    HANDLE search;
    WIN32_FIND_DATAW data;
    bool has_data;
    wchar_t *path; /* The directory and a separator, with room for a name. */
    size_t length;
} trim_folder;

static int64_t seconds(FILETIME time)
{
    const uint64_t ticks = (uint64_t)time.dwHighDateTime << 32 | time.dwLowDateTime;
    return (int64_t)(ticks / 10000000u) - INT64_C(11644473600);
}

static bool folder_open(trim_folder *folder, const char *directory)
{
    const int count = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, directory, -1, NULL, 0);
    if (count <= 0) return false;
    folder->path = malloc(((size_t)count + NAME_BYTES + 1) * sizeof(*folder->path));
    if (!folder->path) return false;
    folder->length = (size_t)count;
    if (MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, directory, -1, folder->path, count)) {
        memcpy(folder->path + count - 1, L"\\*", 3 * sizeof(wchar_t));
        folder->search = FindFirstFileExW(folder->path, FindExInfoBasic, &folder->data,
            FindExSearchNameMatch, NULL, FIND_FIRST_EX_LARGE_FETCH);
        folder->has_data = folder->search != INVALID_HANDLE_VALUE;
    }
    if (!folder->has_data) free(folder->path);
    return folder->has_data;
}

static void folder_close(trim_folder *folder)
{
    (void)FindClose(folder->search);
    free(folder->path);
}

/* The next name, or false at the end. A name that no entry can have is empty. */
static bool folder_next(trim_folder *folder, found_file *file)
{
    if (!folder->has_data) return false;
    const WIN32_FIND_DATAW *data = &folder->data;
    const DWORD other = FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DEVICE;
    size_t length = 0;
    while (length < NAME_BYTES - 1 && data->cFileName[length] && data->cFileName[length] < 128) {
        file->name[length] = (char)data->cFileName[length];
        ++length;
    }
    file->name[data->cFileName[length] || (data->dwFileAttributes & other) ? 0 : length] = 0;
    file->size = (uint64_t)data->nFileSizeHigh << 32 | data->nFileSizeLow;
    file->modified = seconds(data->ftLastWriteTime);
    folder->has_data = FindNextFileW(folder->search, &folder->data) != 0;
    return true;
}

static bool folder_stat(trim_folder *folder, found_file *file)
{
    (void)folder; (void)file; /* The listing has it all. */
    return true;
}

static const wchar_t *file_path(trim_folder *folder, const char *name)
{
    size_t i = 0;
    do folder->path[folder->length + i] = (wchar_t)(unsigned char)name[i]; while (name[i++]);
    return folder->path;
}

/* Shares everything, so that no other process fails to read, replace or remove it. */
static bool folder_start(trim_folder *folder, const found_file *file, uint8_t *start, size_t *size)
{
    const HANDLE handle = CreateFileW(file_path(folder, file->name), GENERIC_READ,
        FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL, OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT, NULL);
    if (handle == INVALID_HANDLE_VALUE) return false;
    BY_HANDLE_FILE_INFORMATION now;
    DWORD count = 0;
    const bool same = GetFileInformationByHandle(handle, &now) &&
        ((uint64_t)now.nFileSizeHigh << 32 | now.nFileSizeLow) == file->size &&
        seconds(now.ftLastWriteTime) == file->modified &&
        ReadFile(handle, start, DOE_VK_CACHE_START_BYTES, &count, NULL);
    *size = count;
    (void)CloseHandle(handle);
    return same;
}

static bool folder_remove(trim_folder *folder, const found_file *file)
{
    return DeleteFileW(file_path(folder, file->name)) != 0;
}
#else
#include <dirent.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
typedef struct trim_folder {
    DIR *stream;
} trim_folder;

static bool folder_open(trim_folder *folder, const char *directory)
{
    folder->stream = opendir(directory);
    return folder->stream != NULL;
}

static void folder_close(trim_folder *folder)
{
    (void)closedir(folder->stream);
}

/* The next name, or false at the end. A name that no entry can have is empty. */
static bool folder_next(trim_folder *folder, found_file *file)
{
    const struct dirent *entry = readdir(folder->stream);
    if (!entry) return false;
    const size_t size = strlen(entry->d_name) + 1;
    file->name[0] = 0;
    if (size <= sizeof(file->name)) memcpy(file->name, entry->d_name, size);
    return true;
}

static bool folder_stat(trim_folder *folder, found_file *file)
{
    struct stat state;
    if (fstatat(dirfd(folder->stream), file->name, &state, AT_SYMLINK_NOFOLLOW) != 0 || !S_ISREG(state.st_mode)) return false;
    file->size = (uint64_t)state.st_size;
    file->modified = (int64_t)state.st_mtime;
    return true;
}

static bool folder_start(trim_folder *folder, const found_file *file, uint8_t *start, size_t *size)
{
    const int descriptor = openat(dirfd(folder->stream), file->name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC);
    if (descriptor < 0) return false;
    struct stat now;
    ssize_t count = -1;
    if (fstat(descriptor, &now) == 0 && S_ISREG(now.st_mode) && (uint64_t)now.st_size == file->size &&
        (int64_t)now.st_mtime == file->modified) count = read(descriptor, start, DOE_VK_CACHE_START_BYTES);
    (void)close(descriptor);
    if (count < 0) return false;
    *size = (size_t)count;
    return true;
}

static bool folder_remove(trim_folder *folder, const found_file *file)
{
    return unlinkat(dirfd(folder->stream), file->name, 0) == 0;
}
#endif

/* The prefix, 64 digits and `.bin`; doe_vk_cache_replace adds `.tmp.PROCESS.NUMBER` while it writes. */
static bool is_entry(const char *name, const char *prefix, bool *temporary)
{
    const size_t length = strlen(prefix);
    if (strncmp(name, prefix, length)) return false;
    name += length;
    if (strspn(name, "0123456789abcdef") != KEY_DIGITS || strncmp(name + KEY_DIGITS, ".bin", 4)) return false;
    name += KEY_DIGITS + 4;
    *temporary = *name != 0;
    if (!*temporary) return true;
    if (strncmp(name, ".tmp.", 5)) return false;
    name += 5;
    const size_t process = strspn(name, "0123456789");
    if (!process || name[process] != '.') return false;
    name += process + 1;
    const size_t number = strspn(name, "0123456789");
    return number && !name[number];
}

static uint64_t disk_bytes(const found_file *file)
{
    return file->size > UINT64_MAX - BLOCK_BYTES ? file->size :
        (file->size + BLOCK_BYTES - 1) / BLOCK_BYTES * BLOCK_BYTES;
}

/* Groups by age, eight for each doubling: the oldest go first without a list of
 * all files. A date in the future counts as now. */
enum { AGE_GROUPS = 512 };
static unsigned age_group(int64_t now, int64_t modified)
{
    uint64_t age = now > modified ? (uint64_t)now - (uint64_t)modified : 0;
    unsigned doubled = 0;
    while (age >= 16) { age >>= 1; ++doubled; }
    return doubled * 8 + (unsigned)age;
}

static bool remove_file(trim_folder *folder, const found_file *file, bool temporary, const doe_vk_cache_trim_options *options,
    doe_vk_cache_trim_result *result)
{
    uint8_t start[DOE_VK_CACHE_START_BYTES];
    size_t size = 0;
    /* A process that ended before its first write left an empty file. */
    if (!folder_start(folder, file, start, &size)) return false;
    const bool empty_leftover = temporary && !file->size;
    if ((!empty_leftover && !options->owns(start, size)) || !folder_remove(folder, file)) return false;
    ++result->removed_files;
    result->removed_bytes += disk_bytes(file);
    return true;
}

bool doe_vk_cache_trim(const char *directory, const doe_vk_cache_trim_options *options,
    doe_vk_cache_trim_result *result)
{
    *result = (doe_vk_cache_trim_result){0};
    const int64_t now = (int64_t)time(NULL);
    uint64_t groups[AGE_GROUPS] = {0};
    trim_folder folder = {0};
    found_file file;
    bool temporary, go_on = true;
    if (!folder_open(&folder, directory)) return false;
    while ((go_on = options->may_go_on()) && folder_next(&folder, &file)) {
        if (!is_entry(file.name, options->prefix, &temporary) || !folder_stat(&folder, &file)) continue;
        if (temporary) {
            if (now - file.modified > LEFTOVER_SECONDS) (void)remove_file(&folder, &file, true, options, result);
            continue;
        }
        ++result->files;
        result->bytes += disk_bytes(&file);
        groups[age_group(now, file.modified)] += disk_bytes(&file);
    }
    folder_close(&folder);
    if (!go_on || result->bytes <= options->limit) return go_on;

    /* All of the oldest groups, and of the last one as much as is still needed. */
    uint64_t excess = result->bytes - options->target;
    unsigned last = AGE_GROUPS - 1;
    while (last && groups[last] < excess) excess -= groups[last--];
    if (!folder_open(&folder, directory)) return false;
    while ((go_on = options->may_go_on()) && folder_next(&folder, &file)) {
        if (!is_entry(file.name, options->prefix, &temporary) || temporary || !folder_stat(&folder, &file)) continue;
        const unsigned group = age_group(now, file.modified);
        if (group < last || (group == last && !excess)) continue;
        if (!remove_file(&folder, &file, false, options, result) || group > last) continue;
        excess -= excess < disk_bytes(&file) ? excess : disk_bytes(&file);
    }
    folder_close(&folder);
    return go_on;
}
