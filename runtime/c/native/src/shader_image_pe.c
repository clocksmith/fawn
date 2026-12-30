/* SPDX-License-Identifier: MIT */
#if defined(_WIN32)
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include "shader_image.h"
#include <limits.h>
#include <string.h>

bool native_image_load(uintptr_t anchor, const image_hash *prior, size_t count, image_hash *hash)
{
    HMODULE module = NULL;
    if (!GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS,
            (LPCWSTR)anchor, &module)) return false;
    if (native_image_reuse((uintptr_t)module, prior, count, hash)) {
        (void)FreeLibrary(module);
        return true;
    }
    hash->owner = (uintptr_t)module;
    const uint8_t *image = (const uint8_t *)module;
    const IMAGE_DOS_HEADER *dos = (const IMAGE_DOS_HEADER *)image;
    bool valid = false;
    if (dos->e_magic != IMAGE_DOS_SIGNATURE || dos->e_lfanew < 0 ||
        dos->e_lfanew > 1024 * 1024) goto done;
    const IMAGE_NT_HEADERS *nt = (const IMAGE_NT_HEADERS *)(image + dos->e_lfanew);
    if (nt->Signature != IMAGE_NT_SIGNATURE || !nt->OptionalHeader.SizeOfImage ||
        nt->OptionalHeader.SizeOfImage > IMAGE_LIMIT) goto done;
    const uintptr_t base = (uintptr_t)module;
    const uintptr_t end = base + nt->OptionalHeader.SizeOfImage;
    if (end < base) goto done;
    /* The loader writes addresses into the read-only data, others after each
     * start of the system. As the ELF build ID and LC_UUID do, the linker's
     * stamp binds that data; what is hashed then is the code, which holds no
     * addresses on x64. The stamp is the time of the link or a hash of the image. */
    const uint32_t stamp[3] = {nt->FileHeader.TimeDateStamp, nt->OptionalHeader.CheckSum, nt->OptionalHeader.SizeOfImage};
    const bool stamped = stamp[0] != 0;
    if (stamped && !native_image_span_bytes(hash, base, (uintptr_t)nt, stamp, sizeof(stamp))) goto done;
    for (uintptr_t address = base; address < end;) {
        MEMORY_BASIC_INFORMATION region;
        if (VirtualQuery((const void *)address, &region, sizeof(region)) != sizeof(region) ||
            region.AllocationBase != module || region.RegionSize == 0 ||
            region.RegionSize > UINTPTR_MAX - (uintptr_t)region.BaseAddress) goto done;
        uintptr_t next = (uintptr_t)region.BaseAddress + region.RegionSize;
        if (next > end) next = end;
        if (next <= address) goto done;
        DWORD access = region.Protect & 0xffu;
        bool readonly = access == PAGE_EXECUTE_READ || (access == PAGE_READONLY && !stamped);
        if (region.State == MEM_COMMIT && readonly && !(region.Protect & PAGE_GUARD) &&
            !native_image_span(hash, base, address, (size_t)(next - address))) goto done;
        address = next;
    }
    valid = hash->spans != 0;
done:
    (void)FreeLibrary(module);
    return valid;
}

static bool win_pe_readable(HMODULE module, uintptr_t address, size_t size)
{
    if (!address || !size || size > UINTPTR_MAX - address) return false;
    const uintptr_t end = address + size;
    for (uintptr_t cursor = address; cursor < end;) {
        MEMORY_BASIC_INFORMATION region;
        if (VirtualQuery((const void *)cursor, &region, sizeof(region)) != sizeof(region) ||
            region.AllocationBase != module || region.State != MEM_COMMIT ||
            (region.Protect & (PAGE_GUARD | PAGE_NOACCESS)) || !region.RegionSize ||
            region.RegionSize > UINTPTR_MAX - (uintptr_t)region.BaseAddress) return false;
        DWORD access = region.Protect & 0xffu;
        bool readable = access == PAGE_READONLY || access == PAGE_READWRITE ||
            access == PAGE_WRITECOPY || access == PAGE_EXECUTE_READ ||
            access == PAGE_EXECUTE_READWRITE || access == PAGE_EXECUTE_WRITECOPY;
        if (!readable) return false;
        uintptr_t next = (uintptr_t)region.BaseAddress + region.RegionSize;
        if (next <= cursor) return false;
        cursor = next;
    }
    return true;
}

/* Prefer the PE linker CodeView RSDS GUID+Age and NT header stamp from the
 * mapped image, with strict RVA and VirtualQuery bounds validation on every
 * read. Never reads from disk and never hashes PDB path bytes. */
static bool win_pe_build_id(HMODULE module, image_hash *hash)
{
    const uintptr_t base = (uintptr_t)module;
    if (!win_pe_readable(module, base, sizeof(IMAGE_DOS_HEADER))) return false;
    IMAGE_DOS_HEADER dos;
    memcpy(&dos, (const void *)base, sizeof(dos));
    if (dos.e_magic != IMAGE_DOS_SIGNATURE || dos.e_lfanew < (LONG)sizeof(IMAGE_DOS_HEADER) ||
        dos.e_lfanew > 1024 * 1024) return false;
    const uintptr_t nt_addr = base + (uintptr_t)dos.e_lfanew;
    if (nt_addr < base || !win_pe_readable(module, nt_addr, sizeof(IMAGE_NT_HEADERS))) return false;
    IMAGE_NT_HEADERS nt;
    memcpy(&nt, (const void *)nt_addr, sizeof(nt));
    if (nt.Signature != IMAGE_NT_SIGNATURE ||
        nt.OptionalHeader.SizeOfImage <= (DWORD)dos.e_lfanew ||
        nt.OptionalHeader.SizeOfImage > IMAGE_LIMIT ||
        nt.OptionalHeader.SizeOfImage > UINTPTR_MAX - base ||
        nt.OptionalHeader.NumberOfRvaAndSizes <= IMAGE_DIRECTORY_ENTRY_DEBUG) return false;
    const size_t image_size = nt.OptionalHeader.SizeOfImage;
    const IMAGE_DATA_DIRECTORY dir = nt.OptionalHeader.DataDirectory[IMAGE_DIRECTORY_ENTRY_DEBUG];
    if (!dir.VirtualAddress || dir.Size < sizeof(IMAGE_DEBUG_DIRECTORY) ||
        dir.VirtualAddress > image_size || dir.Size > image_size - dir.VirtualAddress) return false;
    const uintptr_t dir_addr = base + dir.VirtualAddress;
    if (!win_pe_readable(module, dir_addr, dir.Size)) return false;
    size_t entries = dir.Size / sizeof(IMAGE_DEBUG_DIRECTORY);
    if (entries > 256) entries = 256;
    const uint8_t empty[16] = {0};
    for (size_t i = 0; i < entries; ++i) {
        IMAGE_DEBUG_DIRECTORY entry;
        memcpy(&entry, (const void *)(dir_addr + i * sizeof(entry)), sizeof(entry));
        if (entry.Type != IMAGE_DEBUG_TYPE_CODEVIEW || !entry.AddressOfRawData ||
            entry.SizeOfData < 24 || entry.AddressOfRawData > image_size ||
            entry.SizeOfData > image_size - entry.AddressOfRawData) continue;
        const uintptr_t cv_addr = base + entry.AddressOfRawData;
        if (!win_pe_readable(module, cv_addr, 24)) continue;
        uint8_t cv[24];
        memcpy(cv, (const void *)cv_addr, sizeof(cv));
        if (memcmp(cv, "RSDS", 4) != 0 || memcmp(cv + 4, empty, sizeof(empty)) == 0) continue;
        const uint32_t stamp[4] = {
            nt.FileHeader.TimeDateStamp, nt.OptionalHeader.CheckSum,
            nt.OptionalHeader.SizeOfImage, nt.OptionalHeader.SizeOfCode
        };
        return native_image_span_bytes(hash, base, nt_addr, stamp, sizeof(stamp)) &&
            native_image_span_bytes(hash, base, cv_addr, cv, sizeof(cv));
    }
    return false;
}

bool native_image_build_id(uintptr_t anchor, const image_hash *prior, size_t count, image_hash *hash)
{
    HMODULE module = NULL;
    if (!GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS,
            (LPCWSTR)anchor, &module)) return false;
    if (native_image_reuse((uintptr_t)module, prior, count, hash)) {
        (void)FreeLibrary(module);
        return true;
    }
    hash->owner = (uintptr_t)module;
    bool valid = win_pe_build_id(module, hash);
    (void)FreeLibrary(module);
    if (valid) return true;
    *hash = (image_hash){0};
    return native_image_load(anchor, prior, count, hash);
}
#else
#include "shader_image.h"
#endif
