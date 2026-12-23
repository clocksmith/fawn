/* SPDX-License-Identifier: MIT */
#ifndef DOE_NATIVE_APPEND_FILE_H
#define DOE_NATIVE_APPEND_FILE_H
#include <stdbool.h>
#include <stddef.h>

/* Appends the bytes with one write(2) on an O_APPEND descriptor opened and
 * closed for them. create makes a missing file, readable by its owner only.
 * Returns 0, or the errno of the failed step, which *step then names. */
int native_append_file(const char *path, bool create, const char *bytes, size_t size, const char **step);
#endif
