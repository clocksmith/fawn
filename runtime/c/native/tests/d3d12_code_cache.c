/* SPDX-License-Identifier: MIT
 * Which compiled stages stay and which go, with counters in place of DXC's results. */
#include "../src/d3d12_code_cache.h"
#include <assert.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>

enum { CODES = 600, ENTRIES = 512, MEBIBYTE = 1024 * 1024 };
static int references[CODES];
static void retain(void *code) { ++*(int *)code; }
static void release(void *code) { assert(*(int *)code > 0); --*(int *)code; }

static const uint8_t *key_of(unsigned number)
{
    static uint8_t key[NATIVE_CODE_KEY_BYTES];
    memset(key, 7, sizeof(key));
    memcpy(key + sizeof(key) - sizeof(number), &number, sizeof(number)); /* Only the end tells keys apart. */
    return key;
}
static bool holds(native_code_cache *cache, unsigned number)
{
    int *code = native_code_cache_find(cache, key_of(number));
    if (!code) return false;
    assert(code == &references[number]);
    release(code);
    return true;
}
static native_code_cache *create(void)
{
    native_code_cache *cache = native_code_cache_create((native_code_owner){retain, release});
    assert(cache);
    return cache;
}
static void all_released(void)
{
    for (unsigned i = 0; i < CODES; ++i) assert(references[i] == 0);
}
static void test_entries(void)
{
    native_code_cache *cache = create();
    assert(!holds(cache, 0));
    for (unsigned i = 0; i < ENTRIES; ++i) native_code_cache_add(cache, key_of(i), &references[i], 10);
    native_code_cache_add(cache, key_of(3), &references[599], 10); /* The first result for a key stays. */
    assert(references[599] == 0 && references[3] == 1);
    assert(holds(cache, 0)); /* Now 1 is the oldest. */
    native_code_cache_add(cache, key_of(ENTRIES), &references[ENTRIES], 10);
    assert(holds(cache, 0) && !holds(cache, 1) && holds(cache, 2) && holds(cache, ENTRIES));
    assert(references[1] == 0);
    native_code_cache_destroy(cache);
    all_released();
}
static void test_bytes(void)
{
    native_code_cache *cache = create();
    for (unsigned i = 0; i < 4; ++i) native_code_cache_add(cache, key_of(i), &references[i], 8 * MEBIBYTE);
    assert(holds(cache, 0) && holds(cache, 3));
    native_code_cache_add(cache, key_of(4), &references[4], 9 * MEBIBYTE); /* Two have to go: 1 and 2. */
    assert(holds(cache, 0) && !holds(cache, 1) && !holds(cache, 2) && holds(cache, 3) && holds(cache, 4));
    native_code_cache_add(cache, key_of(5), &references[5], 33 * MEBIBYTE);
    assert(!holds(cache, 5) && holds(cache, 4));
    native_code_cache_destroy(cache);
    all_released();
}
int main(void)
{
    test_entries();
    test_bytes();
    native_code_cache_add(NULL, key_of(0), &references[0], 1);
    assert(!native_code_cache_find(NULL, key_of(0)));
    native_code_cache_destroy(NULL);
    all_released();
    puts("PASS compiled stage cache: exact keys, reuse, the oldest entries go at 512 entries or 32 MiB, every reference returned");
    return 0;
}
