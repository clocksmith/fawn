/* SPDX-License-Identifier: MIT
 * In place of src/disk_writer.c, for tests that read an entry right after they stored it. */
#ifndef DOE_NATIVE_TEST_DISK_WRITE_NOW_H
#define DOE_NATIVE_TEST_DISK_WRITE_NOW_H
#include "../src/disk_writer.h"
#include "../../backends/vulkan/src/cache_file.h"
#include <stdlib.h>
static unsigned limits_due;
void native_disk_write(char *path, uint8_t *bytes, size_t size, bool limit_due)
{
    limits_due += doe_vk_cache_replace(path, bytes, size, false) && limit_due;
    free(path);
    free(bytes);
}
#endif
