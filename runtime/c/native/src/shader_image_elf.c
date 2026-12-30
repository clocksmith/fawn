/* SPDX-License-Identifier: MIT */
#if defined(__linux__)
#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif
#include <link.h>
#include "shader_image.h"
#include <limits.h>
#include <string.h>

static bool elf_readonly_extent(const struct dl_phdr_info *info, uintptr_t address, size_t size)
{
    if (!address || size > UINTPTR_MAX - address) return false;
    const uintptr_t base = (uintptr_t)info->dlpi_addr;
    for (size_t i = 0; i < info->dlpi_phnum; ++i) {
        const ElfW(Phdr) *p = &info->dlpi_phdr[i];
        if (p->p_type != PT_LOAD || !(p->p_flags & PF_R) || (p->p_flags & PF_W) ||
            p->p_vaddr > UINTPTR_MAX - base) continue;
        uintptr_t start = base + p->p_vaddr;
        if (p->p_memsz > UINTPTR_MAX - start) continue;
        if (address >= start && address - start <= p->p_memsz && size <= p->p_memsz - (address - start))
            return true;
    }
    return false;
}

/* A linker build ID binds relocation-bearing tables/configuration without
 * hashing loader addresses. Require it: code/rodata alone is not the whole
 * artifact identity. These notes are read from the loaded image, never disk. */
static bool elf_build_id(const struct dl_phdr_info *info, image_hash *hash)
{
    const uintptr_t base = (uintptr_t)info->dlpi_addr;
    for (size_t i = 0; i < info->dlpi_phnum; ++i) {
        const ElfW(Phdr) *p = &info->dlpi_phdr[i];
        if (p->p_type != PT_NOTE) continue;
        if (p->p_vaddr > UINTPTR_MAX - base || p->p_memsz > IMAGE_LIMIT) return false;
        uintptr_t address = base + p->p_vaddr;
        if (p->p_memsz > UINTPTR_MAX - address || !elf_readonly_extent(info, address, (size_t)p->p_memsz))
            return false;
        size_t offset = 0;
        while (offset < p->p_memsz) {
            if (p->p_memsz - offset < sizeof(ElfW(Nhdr))) return false;
            ElfW(Nhdr) note;
            memcpy(&note, (const void *)(address + offset), sizeof(note));
            offset += sizeof(note);
            size_t name = (size_t)note.n_namesz;
            size_t data = (size_t)note.n_descsz;
            if (name > SIZE_MAX - 3 || data > SIZE_MAX - 3) return false;
            name = (name + 3) & ~(size_t)3;
            data = (data + 3) & ~(size_t)3;
            if (name > p->p_memsz - offset || data > p->p_memsz - offset - name) return false;
            if (note.n_type == NT_GNU_BUILD_ID && note.n_namesz == 4 &&
                memcmp((const void *)(address + offset), "GNU", 4) == 0 &&
                note.n_descsz >= 16 && note.n_descsz <= 64)
                return native_image_span(hash, base, address + offset + name, note.n_descsz);
            offset += name + data;
        }
    }
    return false;
}

typedef struct elf_search {
    uintptr_t anchor;
    image_hash hash;
    const image_hash *prior;
    size_t count;
    bool found;
    bool valid;
    bool build_id_only;
} elf_search;

static int elf_image(struct dl_phdr_info *info, size_t size, void *opaque)
{
    elf_search *search = opaque;
    (void)size;
    const uintptr_t base = (uintptr_t)info->dlpi_addr;
    for (size_t i = 0; i < info->dlpi_phnum; ++i) {
        const ElfW(Phdr) *p = &info->dlpi_phdr[i];
        if (p->p_type != PT_LOAD || p->p_vaddr > UINTPTR_MAX - base) continue;
        uintptr_t start = base + p->p_vaddr;
        if (p->p_memsz > UINTPTR_MAX - start) continue;
        if (search->anchor >= start && search->anchor - start < p->p_memsz)
            search->found = true;
    }
    if (!search->found) return 0;
    if (native_image_reuse(base, search->prior, search->count, &search->hash)) {
        search->valid = true;
        return 1;
    }
    search->hash.owner = base;
    if (!elf_build_id(info, &search->hash)) return 1;
    search->valid = true;
    if (search->build_id_only) return 1;
    for (size_t i = 0; i < info->dlpi_phnum; ++i) {
        const ElfW(Phdr) *p = &info->dlpi_phdr[i];
        bool readonly = p->p_type == PT_LOAD && (p->p_flags & PF_R) && !(p->p_flags & PF_W);
        if (!readonly) continue;
        if (p->p_vaddr > UINTPTR_MAX - base || p->p_memsz > SIZE_MAX) {
            search->valid = false;
            return 1;
        }
        uintptr_t start = base + p->p_vaddr;
        size_t length = (size_t)p->p_memsz;
        if (length > UINTPTR_MAX - start) {
            search->valid = false;
            return 1;
        }
        if (!native_image_span(&search->hash, base, start, length)) {
            search->valid = false;
            return 1;
        }
    }
    return 1;
}

bool native_image_load(uintptr_t anchor, const image_hash *prior, size_t count, image_hash *hash)
{
    elf_search search = {.anchor=anchor,.prior=prior,.count=count};
    (void)dl_iterate_phdr(elf_image, &search);
    if (!search.found || !search.valid || !search.hash.spans) return false;
    *hash = search.hash;
    return true;
}

bool native_image_build_id(uintptr_t anchor, const image_hash *prior, size_t count, image_hash *hash)
{
    (void)prior;
    (void)count;
    elf_search search = {.anchor=anchor,.build_id_only=true};
    (void)dl_iterate_phdr(elf_image, &search);
    if (!search.found || !search.valid || !search.hash.spans) return false;
    *hash = search.hash;
    return true;
}
#else
#include "shader_image.h"
#endif
