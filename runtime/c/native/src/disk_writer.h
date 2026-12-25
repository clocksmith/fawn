/* SPDX-License-Identifier: MIT */
#ifndef DOE_NATIVE_DISK_WRITER_H
#define DOE_NATIVE_DISK_WRITER_H
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
/* Puts an entry of the shader cache in its place, on a thread of jobs.h: a new
 * file takes Windows about a millisecond, and a program often waits for a hundred
 * pipelines. They go first, also between two files. A program that ends waits until
 * the writing that has begun is done. `limit_due`: then native_shader_disk_limit.
 * Owns path and bytes, both from malloc. A file that is not written is only missing later. */
void native_disk_write(char *path, uint8_t *bytes, size_t size, bool limit_due);
#endif
