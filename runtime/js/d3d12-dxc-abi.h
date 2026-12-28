/* SPDX-License-Identifier: MIT */
/* Narrow C ABI over official Windows SDK dxcapi.h (C++-only COM interfaces). */
#ifndef DOE_JS_D3D12_DXC_ABI_H
#define DOE_JS_D3D12_DXC_ABI_H
#include <stddef.h>
#include <stdint.h>
#include <wchar.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct DoeDxcOutput {
    uint8_t *bytes;    /* malloc'd DXIL container on success; NULL on failure */
    size_t size;
    char *messages;    /* malloc'd NUL-terminated diagnostics on failure; NULL if none */
    uint32_t hresult;
} DoeDxcOutput;

/* Compiles UTF-8 HLSL via DxcCreateInstance while preserving caller fenv/MXCSR. */
void doe_js_d3d12_dxc_compile(void *create_proc,
    const uint8_t *source, uint32_t source_length,
    const wchar_t **options, uint32_t option_count,
    DoeDxcOutput *out);

#ifdef __cplusplus
}
#endif

#endif
