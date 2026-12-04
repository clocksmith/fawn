/* SPDX-License-Identifier: MIT */
#ifndef DOE_NATIVE_WEBGPU_ABI_MEASURE_H
#define DOE_NATIVE_WEBGPU_ABI_MEASURE_H
/* Measures the manifest compiled into this C translation unit against the
 * webgpu.h it included first. Doe and its host each compile this in one C file
 * against their own header; the results are compared by name. */
#ifdef __cplusplus
#error "Measure the WebGPU ABI from a C translation unit."
#endif
#include "doe_native_webgpu_abi.h"
#include "doe_native_webgpu_abi_manifest.h"

/* Writes the first min(capacity, total) entries and returns the total. */
static inline size_t doe_webgpu_abi_measure(DoeNativeWebGPUAbiEntry *out, size_t capacity)
{
    size_t n = 0;
#define DOE_WEBGPU_ABI_PUT(NAME, A, B) \
    if (n < capacity) out[n] = (DoeNativeWebGPUAbiEntry){(NAME), (uint64_t)(A), (uint64_t)(B)}; \
    ++n;
#define DOE_WEBGPU_ABI_S(T) DOE_WEBGPU_ABI_PUT(#T, sizeof(T), _Alignof(T))
#define DOE_WEBGPU_ABI_F(T, f) DOE_WEBGPU_ABI_PUT(#T "." #f, offsetof(T, f), sizeof(((T *)0)->f))
#define DOE_WEBGPU_ABI_E(T) DOE_WEBGPU_ABI_PUT(#T, sizeof(T), 0)
#define DOE_WEBGPU_ABI_V(v) DOE_WEBGPU_ABI_PUT(#v, (v), 0)
    DOE_WEBGPU_ABI_MANIFEST(DOE_WEBGPU_ABI_S, DOE_WEBGPU_ABI_F, DOE_WEBGPU_ABI_E, DOE_WEBGPU_ABI_V, DOE_WEBGPU_ABI_V)
#undef DOE_WEBGPU_ABI_V
#undef DOE_WEBGPU_ABI_E
#undef DOE_WEBGPU_ABI_F
#undef DOE_WEBGPU_ABI_S
#undef DOE_WEBGPU_ABI_PUT
    return n;
}

#endif
