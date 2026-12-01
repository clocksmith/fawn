/* SPDX-License-Identifier: MIT */
#ifndef FAWN_COMMAND_LAYOUT_H
#define FAWN_COMMAND_LAYOUT_H

#include <stddef.h>
#include <stdint.h>

enum { word_bytes = 4, max_offsets = 64 };

typedef struct byte_span {
    const uint8_t *data;
    size_t length;
} byte_span;

static inline uint32_t word(byte_span bytes, size_t index)
{
    const uint8_t *p = bytes.data + index * word_bytes;
    return (uint32_t)p[0] | (uint32_t)p[1] << 8 | (uint32_t)p[2] << 16 | (uint32_t)p[3] << 24;
}

static inline uint64_t wide_word(byte_span bytes, size_t index)
{
    return word(bytes, index) | (uint64_t)word(bytes, index + 1) << 32;
}

#endif
