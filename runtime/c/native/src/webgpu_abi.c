/* SPDX-License-Identifier: MIT */
#include "webgpu.h"
#include "doe_native_webgpu_abi_measure.h"

uint32_t doeNativeWebGPUAbiManifest(uint32_t abi_version, DoeNativeWebGPUAbiEntry *entries,
    size_t entry_size, size_t capacity, size_t *count)
{
    if (abi_version != DOE_NATIVE_WEBGPU_ABI_VERSION || !count || entry_size != sizeof(*entries)
        || (!entries && capacity))
        return 1;
    *count = doe_webgpu_abi_measure(entries, capacity);
    return 0;
}
