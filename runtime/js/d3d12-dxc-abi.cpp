/* SPDX-License-Identifier: MIT */
/* Minimal C++17 adapter for official dxcapi.h (exceptions and RTTI disabled, no WRL or STL). */
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include "d3d12-dxc-abi.h"
#include <windows.h>
#include <unknwn.h>
#include <dxcapi.h>
#include <cfenv>
#include <cstdlib>
#include <cstring>
#include <xmmintrin.h>

extern "C" void doe_js_d3d12_dxc_compile(void *create_proc,
    const uint8_t *source, uint32_t source_length,
    const wchar_t **options, uint32_t option_count,
    DoeDxcOutput *out)
{
    if (!out) return;
    out->bytes = nullptr;
    out->size = 0;
    out->messages = nullptr;
    out->hresult = static_cast<uint32_t>(E_FAIL);
    if (!create_proc) {
        out->hresult = static_cast<uint32_t>(E_NOT_VALID_STATE);
        return;
    }

    /* DXC changes the calling thread's floating-point state; restore it before returning. */
    std::fenv_t fp_state;
    std::fegetenv(&fp_state);
    const unsigned mxcsr = _mm_getcsr();

    const auto create = reinterpret_cast<DxcCreateInstanceProc>(create_proc);
    IDxcCompiler3 *compiler = nullptr;
    IDxcResult *result = nullptr;
    IDxcBlob *shader = nullptr;
    IDxcBlobEncoding *errors = nullptr;

    HRESULT hr = create(CLSID_DxcCompiler, IID_PPV_ARGS(&compiler));
    if (SUCCEEDED(hr)) {
        static const uint8_t empty = 0;
        const DxcBuffer text = {source ? source : &empty, source_length, DXC_CP_UTF8};
        hr = compiler->Compile(&text, options, option_count, nullptr, IID_PPV_ARGS(&result));
    }
    HRESULT status = E_FAIL;
    if (SUCCEEDED(hr)) hr = result->GetStatus(&status);
    if (SUCCEEDED(hr)) hr = status;
    if (SUCCEEDED(hr)) hr = result->GetResult(&shader);

    if (shader) {
        const size_t size = shader->GetBufferSize();
        uint8_t *copy = static_cast<uint8_t *>(std::malloc(size ? size : 1));
        if (copy) {
            if (size) std::memcpy(copy, shader->GetBufferPointer(), size);
            out->bytes = copy;
            out->size = size;
            out->hresult = static_cast<uint32_t>(S_OK);
        } else {
            out->hresult = static_cast<uint32_t>(E_OUTOFMEMORY);
        }
    } else {
        out->hresult = static_cast<uint32_t>(hr);
        if (result && SUCCEEDED(result->GetErrorBuffer(&errors)) && errors && errors->GetBufferSize()) {
            const size_t length = errors->GetBufferSize();
            char *text = static_cast<char *>(std::malloc(length + 1));
            if (text) {
                std::memcpy(text, errors->GetBufferPointer(), length);
                text[length] = '\0';
                out->messages = text;
            }
        }
    }

    if (errors) errors->Release();
    if (shader) shader->Release();
    if (result) result->Release();
    if (compiler) compiler->Release();

    std::fesetenv(&fp_state);
    _mm_setcsr(mxcsr);
}
