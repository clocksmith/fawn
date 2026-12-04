/* SPDX-License-Identifier: MIT */
#ifndef FAWN_COMMAND_LAYOUT_H
#define FAWN_COMMAND_LAYOUT_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>

enum { word_bytes = 4, max_offsets = 64, max_high_word = 0x1fffff };

typedef struct byte_span {
    const uint8_t *data;
    size_t length;
} byte_span;

/* Parsers check every length before reading, so a read past the span is a
 * receiver bug. Stop the (GPU) process there instead of reading past the packet. */
static inline void span_check(byte_span bytes, size_t index, size_t words)
{
    const size_t available = bytes.length / word_bytes;
    if (index > available || words > available - index) {
#if defined(__GNUC__) || defined(__clang__)
        __builtin_trap();
#else
        abort();
#endif
    }
}

static inline uint32_t word(byte_span bytes, size_t index)
{
    span_check(bytes, index, 1);
    const uint8_t *p = bytes.data + index * word_bytes;
    return (uint32_t)p[0] | (uint32_t)p[1] << 8 | (uint32_t)p[2] << 16 | (uint32_t)p[3] << 24;
}

static inline uint64_t wide_word(byte_span bytes, size_t index)
{
    span_check(bytes, index, 2);
    return word(bytes, index) | (uint64_t)word(bytes, index + 1) << 32;
}

static inline bool valid_size(byte_span bytes, size_t index)
{
    const uint32_t present = word(bytes, index);
    if (present == 0) return wide_word(bytes, index + 1) == 0;
    return present == 1 && word(bytes, index + 2) <= max_high_word;
}

#endif
