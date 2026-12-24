/* SPDX-License-Identifier: MIT */
#include <stdlib.h>
static size_t live, denied;
static void *count_calloc(size_t count, size_t size)
{
    if (denied) return NULL;
    void *out = calloc(count, size);
    live += out != NULL;
    return out;
}
static void count_free(void *pointer)
{
    live -= pointer != NULL;
    free(pointer);
}
#define calloc count_calloc
#define free count_free
#include "doe_pass_rows.h"
#undef calloc
#undef free
#include <assert.h>
#include <stdio.h>

/* Rows of every size up to a few blocks: aligned, apart, and unchanged by later ones. */
static void rows_stay(doe_pass_rows *rows)
{
    enum { ROWS = 900 };
    static unsigned char *taken[ROWS];
    static size_t sizes[ROWS];
    for (size_t i = 0; i < ROWS; ++i) {
        sizes[i] = i % 97 == 96 ? DOE_PASS_ROW_BLOCK * (1 + i % 3) + i : 1 + i * 37 % 4000;
        taken[i] = doe_pass_rows_take(rows, sizes[i]);
        assert(taken[i] && (uintptr_t)taken[i] % DOE_PASS_ROW_ALIGNMENT == 0);
        memset(taken[i], (int)(i % 251), sizes[i]);
    }
    for (size_t i = 0; i < ROWS; ++i)
        for (size_t j = 0; j < sizes[i]; ++j) assert(taken[i][j] == i % 251);
    assert(!rows->failed);
}

int main(void)
{
    doe_pass_rows rows = {0};
    rows_stay(&rows);
    const size_t blocks = live;
    for (int pass = 0; pass < 3; ++pass) { /* The same rows again take no new memory. */
        doe_pass_rows_start_over(&rows);
        rows_stay(&rows);
        assert(live == blocks);
    }
    const unsigned values[3] = {4, 5, 6};
    const unsigned *copy = doe_pass_rows_copy(&rows, values, sizeof(values));
    assert(copy != values && !memcmp(copy, values, sizeof(values)));
    assert(!doe_pass_rows_copy(&rows, NULL, 0) && !rows.failed);
    /* A very large pass keeps a bounded number of blocks. */
    doe_pass_rows_start_over(&rows);
    for (int i = 0; i < 3 * DOE_PASS_ROW_KEPT; ++i) assert(doe_pass_rows_take(&rows, DOE_PASS_ROW_BLOCK));
    doe_pass_rows_start_over(&rows);
    assert(live == DOE_PASS_ROW_KEPT);
    doe_pass_rows_free(&rows);
    assert(!live && !rows.first);
    /* No memory: the failure stays until the next start, and nothing is lost. */
    denied = 1;
    assert(!doe_pass_rows_take(&rows, 8) && rows.failed);
    denied = 0;
    assert(doe_pass_rows_take(&rows, 8) && rows.failed);
    assert(!doe_pass_rows_take(&rows, SIZE_MAX) && rows.failed);
    doe_pass_rows_start_over(&rows);
    assert(!rows.failed && doe_pass_rows_take(&rows, 8));
    doe_pass_rows_free(&rows);
    assert(!live);
    puts("PASS rows of one pass: aligned, stable, reused without new memory, bounded, failure kept until the next pass");
    return 0;
}
