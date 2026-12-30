/* SPDX-License-Identifier: MIT */
#if defined(__APPLE__)
#ifndef _DARWIN_C_SOURCE
#define _DARWIN_C_SOURCE
#endif
#include <dlfcn.h>
#include <mach/mach.h>
#include <mach/mach_vm.h>
#include <mach-o/dyld.h>
#include <mach-o/loader.h>
#include "shader_image.h"
#include <limits.h>
#include <string.h>

bool native_image_load(uintptr_t anchor, const image_hash *prior, size_t count, image_hash *hash)
{
    Dl_info owner;
    if (!dladdr((const void *)anchor, &owner) || !owner.dli_fbase) return false;
    const struct mach_header_64 *header = owner.dli_fbase;
    if (header->magic != MH_MAGIC_64 || header->sizeofcmds > 16u * 1024u * 1024u)
        return false;
    intptr_t slide = 0;
    bool found = false;
    for (uint32_t i = 0; i < _dyld_image_count(); ++i) {
        if (_dyld_get_image_header(i) == (const struct mach_header *)header) {
            slide = _dyld_get_image_vmaddr_slide(i);
            found = true;
            break;
        }
    }
    if (!found) return false;
    if (native_image_reuse((uintptr_t)header, prior, count, hash)) return true;
    hash->owner = (uintptr_t)header;
    const uint8_t *commands = (const uint8_t *)(header + 1);
    size_t offset = 0;
    bool uuid_found = false;
    for (uint32_t i = 0; i < header->ncmds; ++i) {
        if (offset > header->sizeofcmds || header->sizeofcmds - offset < sizeof(struct load_command))
            return false;
        const struct load_command *command = (const struct load_command *)(commands + offset);
        if (command->cmdsize < sizeof(*command) || command->cmdsize > header->sizeofcmds - offset)
            return false;
        if (command->cmd == LC_UUID) {
            if (uuid_found || command->cmdsize < sizeof(struct uuid_command)) return false;
            const struct uuid_command *uuid = (const struct uuid_command *)command;
            const uint8_t empty[16] = {0};
            if (!memcmp(uuid->uuid, empty, sizeof(empty)) ||
                !native_image_span(hash, (uintptr_t)header, (uintptr_t)uuid, sizeof(*uuid))) return false;
            uuid_found = true;
        }
        if (command->cmd == LC_SEGMENT_64) {
            if (command->cmdsize < sizeof(struct segment_command_64)) return false;
            const struct segment_command_64 *segment = (const struct segment_command_64 *)command;
            /* dyld makes relocated __DATA_CONST read-only after writing ASLR
             * pointers. Bind those original bytes by LC_UUID, like the ELF
             * build ID, and hash only originally immutable mapped payload. */
            if ((segment->initprot & VM_PROT_READ) && !(segment->initprot & VM_PROT_WRITE)) {
                uintptr_t address = (uintptr_t)segment->vmaddr + (uintptr_t)slide;
                if (segment->vmsize > UINTPTR_MAX - address) return false;
                uintptr_t end = address + (uintptr_t)segment->vmsize;
                while (address < end) {
                    mach_vm_address_t region_address = address;
                    mach_vm_size_t region_size = 0;
                    vm_region_basic_info_data_64_t info;
                    mach_msg_type_number_t count = VM_REGION_BASIC_INFO_COUNT_64;
                    mach_port_t object = MACH_PORT_NULL;
                    kern_return_t result = mach_vm_region(mach_task_self(), &region_address,
                        &region_size, VM_REGION_BASIC_INFO_64, (vm_region_info_t)&info, &count, &object);
                    if (object != MACH_PORT_NULL) (void)mach_port_deallocate(mach_task_self(), object);
                    if (result != KERN_SUCCESS || region_address > address ||
                        region_size > UINTPTR_MAX - region_address) return false;
                    uintptr_t next = (uintptr_t)(region_address + region_size);
                    if (next > end) next = end;
                    if (next <= address) return false;
                    if ((info.protection & VM_PROT_READ) && !(info.protection & VM_PROT_WRITE) &&
                        !native_image_span(hash, (uintptr_t)header, address, (size_t)(next - address))) return false;
                    address = next;
                }
            }
        }
        offset += command->cmdsize;
    }
    return uuid_found && hash->spans != 0;
}

bool native_image_build_id(uintptr_t anchor, const image_hash *prior, size_t count, image_hash *hash)
{
    Dl_info owner;
    if (!dladdr((const void *)anchor, &owner) || !owner.dli_fbase) return false;
    const struct mach_header_64 *header = owner.dli_fbase;
    if (header->magic != MH_MAGIC_64 || header->sizeofcmds > 16u * 1024u * 1024u)
        return false;
    bool found = false;
    for (uint32_t i = 0; i < _dyld_image_count(); ++i) {
        if (_dyld_get_image_header(i) == (const struct mach_header *)header) {
            found = true;
            break;
        }
    }
    if (!found) return false;
    if (native_image_reuse((uintptr_t)header, prior, count, hash)) return true;
    hash->owner = (uintptr_t)header;
    const uint8_t *commands = (const uint8_t *)(header + 1);
    size_t offset = 0;
    bool uuid_found = false;
    for (uint32_t i = 0; i < header->ncmds; ++i) {
        if (offset > header->sizeofcmds || header->sizeofcmds - offset < sizeof(struct load_command))
            return false;
        const struct load_command *command = (const struct load_command *)(commands + offset);
        if (command->cmdsize < sizeof(*command) || command->cmdsize > header->sizeofcmds - offset)
            return false;
        if (command->cmd == LC_UUID) {
            if (uuid_found || command->cmdsize < sizeof(struct uuid_command)) return false;
            const struct uuid_command *uuid = (const struct uuid_command *)command;
            const uint8_t empty[16] = {0};
            if (!memcmp(uuid->uuid, empty, sizeof(empty)) ||
                !native_image_span(hash, (uintptr_t)header, (uintptr_t)uuid, sizeof(*uuid))) return false;
            uuid_found = true;
        }
        offset += command->cmdsize;
    }
    return uuid_found && hash->spans != 0;
}
#else
#include "shader_image.h"
#endif
