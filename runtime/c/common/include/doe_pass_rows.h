/* SPDX-License-Identifier: MIT */
#ifndef DOE_PASS_ROWS_H
#define DOE_PASS_ROWS_H
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

/* Memory for the rows that the recorder of one render pass makes and nothing
 * needs after it. Rows never move. The owner starts over after each pass and
 * keeps the blocks, so a large pass does not fault in fresh pages every frame.
 * One caller at a time; a zeroed value is empty. */
enum { DOE_PASS_ROW_ALIGNMENT = 16, DOE_PASS_ROW_BLOCK = 65536, DOE_PASS_ROW_KEPT = 128 };
typedef struct doe_pass_row_block {
    struct doe_pass_row_block *next;
    size_t capacity;
} doe_pass_row_block;
typedef struct doe_pass_rows {
    doe_pass_row_block *first, *current;
    size_t used; /* Bytes taken from current. */
    bool failed; /* A row since the last start did not fit in memory. */
} doe_pass_rows;

static inline unsigned char *doe_pass_row_bytes(doe_pass_row_block *block)
{
    _Static_assert(sizeof(doe_pass_row_block) <= DOE_PASS_ROW_ALIGNMENT, "Rows start at the alignment");
    return (unsigned char *)block + DOE_PASS_ROW_ALIGNMENT;
}

/* NULL for no bytes, and for no memory; only the latter also sets failed. */
static inline void *doe_pass_rows_take(doe_pass_rows *rows, size_t bytes)
{
    if (!bytes) return NULL;
    if (bytes > SIZE_MAX - 2u * DOE_PASS_ROW_ALIGNMENT) { rows->failed = true; return NULL; }
    bytes = (bytes + DOE_PASS_ROW_ALIGNMENT - 1u) & ~(size_t)(DOE_PASS_ROW_ALIGNMENT - 1u);
    while (!rows->current || bytes > rows->current->capacity - rows->used) {
        doe_pass_row_block **next = rows->current ? &rows->current->next : &rows->first;
        if (!*next) {
            const size_t capacity = bytes > DOE_PASS_ROW_BLOCK ? bytes : DOE_PASS_ROW_BLOCK;
            doe_pass_row_block *block = calloc(1, capacity + DOE_PASS_ROW_ALIGNMENT);
            if (!block) { rows->failed = true; return NULL; }
            block->capacity = capacity;
            *next = block;
        }
        rows->current = *next;
        rows->used = 0;
    }
    void *out = doe_pass_row_bytes(rows->current) + rows->used;
    rows->used += bytes;
    return out;
}

static inline void *doe_pass_rows_copy(doe_pass_rows *rows, const void *from, size_t bytes)
{
    void *out = doe_pass_rows_take(rows, bytes);
    if (out) memcpy(out, from, bytes);
    return out;
}

static inline void doe_pass_rows_free(doe_pass_rows *rows)
{
    for (doe_pass_row_block *block = rows->first, *next; block; block = next) {
        next = block->next;
        free(block);
    }
    *rows = (doe_pass_rows){0};
}

/* Ends the life of every row and keeps the first blocks for the next pass. */
static inline void doe_pass_rows_start_over(doe_pass_rows *rows)
{
    doe_pass_row_block *last = rows->first;
    for (size_t kept = 1; last && kept < DOE_PASS_ROW_KEPT; ++kept) last = last->next;
    if (last) {
        doe_pass_rows rest = {.first = last->next};
        last->next = NULL;
        doe_pass_rows_free(&rest);
    }
    rows->current = rows->first;
    rows->used = 0;
    rows->failed = false;
}
#endif
