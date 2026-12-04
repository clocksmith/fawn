/* SPDX-License-Identifier: MIT */
/* A host measures Doe's manifest against its own webgpu.h (here the same one)
 * and must find every exported entry equal, in order and by name. */
#include "webgpu.h"
#include "doe_native_webgpu_abi_measure.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int failures;
static void expect(int ok, const char *what)
{
    if (!ok) { fprintf(stderr, "webgpu-abi: %s\n", what); ++failures; }
}
static int same(const DoeNativeWebGPUAbiEntry *a, const DoeNativeWebGPUAbiEntry *b)
{
    return !strcmp(a->name, b->name) && a->first == b->first && a->second == b->second;
}

int main(void)
{
    const size_t entry = sizeof(DoeNativeWebGPUAbiEntry);
    size_t count = 0, written = 0;
    expect(doeNativeWebGPUAbiManifest(DOE_NATIVE_WEBGPU_ABI_VERSION, NULL, entry, 0, &count) == 0, "count query");
    expect(count == DOE_WEBGPU_ABI_ENTRY_COUNT, "exported count equals the generated manifest");
    DoeNativeWebGPUAbiEntry *exported = calloc(count, entry), *local = calloc(count, entry);
    if (!exported || !local) return 2;
    expect(doeNativeWebGPUAbiManifest(DOE_NATIVE_WEBGPU_ABI_VERSION, exported, entry, count, &written) == 0
        && written == count, "full read");
    expect(doe_webgpu_abi_measure(local, count) == count, "host measures as many entries");
    for (size_t i = 0; i < count; ++i) {
        if (!same(&local[i], &exported[i])) fprintf(stderr, "webgpu-abi: %s differs\n", local[i].name);
        expect(same(&local[i], &exported[i]), "host and Doe measurements agree");
        for (size_t j = 0; j < i; ++j) expect(strcmp(exported[i].name, exported[j].name) != 0, "names are unique");
    }
    /* Rejections leave the count untouched. */
    size_t untouched = 7;
    DoeNativeWebGPUAbiEntry one = {0};
    expect(doeNativeWebGPUAbiManifest(DOE_NATIVE_WEBGPU_ABI_VERSION + 1, &one, entry, 1, &untouched) == 1, "other version");
    expect(doeNativeWebGPUAbiManifest(DOE_NATIVE_WEBGPU_ABI_VERSION, &one, entry - 1, 1, &untouched) == 1, "other entry size");
    expect(doeNativeWebGPUAbiManifest(DOE_NATIVE_WEBGPU_ABI_VERSION, NULL, entry, 1, &untouched) == 1, "NULL entries with capacity");
    expect(doeNativeWebGPUAbiManifest(DOE_NATIVE_WEBGPU_ABI_VERSION, &one, entry, 1, NULL) == 1, "NULL count");
    expect(untouched == 7, "rejections do not write the count");
    /* A short buffer receives a prefix and the full count. */
    expect(doeNativeWebGPUAbiManifest(DOE_NATIVE_WEBGPU_ABI_VERSION, &one, entry, 1, &written) == 0
        && written == count && same(&one, &exported[0]), "short buffer gets a prefix");
    free(exported); free(local);
    if (!failures) printf("webgpu-abi: %zu entries agree\n", count);
    return failures ? 1 : 0;
}
