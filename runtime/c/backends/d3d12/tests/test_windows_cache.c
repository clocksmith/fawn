/* SPDX-License-Identifier: MIT
 * Actual SDK descriptor-value, digest, DOEDXPB1 envelope and discard controls;
 * no device, PSO or driver cache. */
#include "../src/windows_cache.h"
#include "../../../common/include/doe_sha256.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>
#include <wchar.h>

static void check_envelope_controls(void)
{
    uint8_t identity[32], other_identity[32];
    for (size_t i = 0; i < 32; ++i) {
        identity[i] = (uint8_t)(0x10u + i);
        other_identity[i] = identity[i];
    }
    other_identity[0] ^= 0x01u;
    const uint8_t payload[24] = {
        1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
        13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24
    };
    uint8_t blob[96 + sizeof(payload)];
    doe_dx_blob_envelope_write(blob, identity, payload, sizeof(payload));
    memcpy(blob + 96, payload, sizeof(payload));
    assert(memcmp(blob, "DOEDXPB1", 8) == 0);
    assert(doe_dx_blob_envelope_valid(identity, blob, sizeof(blob)));

    /* Truncated or empty payload must be rejected. */
    assert(!doe_dx_blob_envelope_valid(identity, NULL, sizeof(blob)));
    assert(!doe_dx_blob_envelope_valid(identity, blob, 96));
    assert(!doe_dx_blob_envelope_valid(identity, blob, sizeof(blob) - 1));

    /* Adapter/driver identity mismatch must be rejected. */
    assert(!doe_dx_blob_envelope_valid(other_identity, blob, sizeof(blob)));

    /* Tampered payload byte must fail SHA-256 verification. */
    blob[sizeof(blob) - 1] ^= 0x5au;
    assert(!doe_dx_blob_envelope_valid(identity, blob, sizeof(blob)));
    blob[sizeof(blob) - 1] ^= 0x5au;
    assert(doe_dx_blob_envelope_valid(identity, blob, sizeof(blob)));

    /* Tampered magic or header field must fail validation. */
    blob[0] ^= 0x01u;
    assert(!doe_dx_blob_envelope_valid(identity, blob, sizeof(blob)));
    blob[0] ^= 0x01u;
    blob[48] ^= 0x01u;
    assert(!doe_dx_blob_envelope_valid(identity, blob, sizeof(blob)));

    /* Zero handle discard is a safe no-op. */
    doe_dx_native_blob_discard(0);
}

int main(void)
{
    uint8_t root[32], other_root[32], d1[32], d2[32];
    doe_dx_cache_root_key("root-one", 8, root);
    doe_dx_cache_root_key("root-two", 8, other_root);
    uint8_t code_a[] = {1, 2, 3, 4}, code_b[] = {1, 2, 3, 4};
    D3D12_COMPUTE_PIPELINE_STATE_DESC compute = {0};
    compute.pRootSignature = (ID3D12RootSignature *)(uintptr_t)1;
    compute.CS = (D3D12_SHADER_BYTECODE){code_a, sizeof(code_a)};
    WCHAR a[65], b[65];
    char hex[65];
    assert(doe_dx_cache_compute_key(&compute, root, a));
    assert(doe_dx_cache_compute_digest(&compute, root, d1));
    doe_common_sha256_hex(d1, hex);
    for (unsigned i = 0; i < 65; ++i) assert(a[i] == (WCHAR)(unsigned char)hex[i]);

    compute.pRootSignature = (ID3D12RootSignature *)(uintptr_t)2;
    compute.CS.pShaderBytecode = code_b;
    assert(doe_dx_cache_compute_key(&compute, root, b) && !wcscmp(a, b));
    assert(doe_dx_cache_compute_digest(&compute, root, d2) && !memcmp(d1, d2, 32));
    assert(doe_dx_cache_compute_key(&compute, other_root, b) && wcscmp(a, b));
    assert(doe_dx_cache_compute_digest(&compute, other_root, d2) && memcmp(d1, d2, 32));
    code_b[0] = 2;
    assert(doe_dx_cache_compute_key(&compute, root, b) && wcscmp(a, b));
    compute.CachedPSO.CachedBlobSizeInBytes = 1;
    assert(!doe_dx_cache_compute_key(&compute, root, b));
    assert(!doe_dx_cache_compute_digest(&compute, root, d2));

    D3D12_GRAPHICS_PIPELINE_STATE_DESC graphics = {0};
    graphics.VS = (D3D12_SHADER_BYTECODE){code_a, sizeof(code_a)};
    graphics.PS = (D3D12_SHADER_BYTECODE){code_b, sizeof(code_b)};
    graphics.NumRenderTargets = 1;
    graphics.RTVFormats[0] = DXGI_FORMAT_R8G8B8A8_UNORM;
    graphics.SampleDesc.Count = 1;
    char first[] = "TEXCOORD", second[] = "TEXCOORD";
    D3D12_INPUT_ELEMENT_DESC input = {first, 0, DXGI_FORMAT_R32_FLOAT, 0, 0, D3D12_INPUT_CLASSIFICATION_PER_VERTEX_DATA, 0};
    graphics.InputLayout = (D3D12_INPUT_LAYOUT_DESC){&input, 1};
    assert(doe_dx_cache_graphics_key(&graphics, root, a));
    assert(doe_dx_cache_graphics_digest(&graphics, root, d1));
    doe_common_sha256_hex(d1, hex);
    for (unsigned i = 0; i < 65; ++i) assert(a[i] == (WCHAR)(unsigned char)hex[i]);

    input.SemanticName = second;
    assert(doe_dx_cache_graphics_key(&graphics, root, b) && !wcscmp(a, b));
    assert(doe_dx_cache_graphics_digest(&graphics, root, d2) && !memcmp(d1, d2, 32));
    graphics.RTVFormats[0] = DXGI_FORMAT_B8G8R8A8_UNORM;
    assert(doe_dx_cache_graphics_digest(&graphics, root, d2) && memcmp(d1, d2, 32));
    graphics.RTVFormats[0] = DXGI_FORMAT_R8G8B8A8_UNORM;
    input.SemanticIndex = 1;
    assert(doe_dx_cache_graphics_key(&graphics, root, b) && wcscmp(a, b));
    input.SemanticIndex = 0;
    graphics.SampleMask = 3;
    assert(doe_dx_cache_graphics_key(&graphics, root, b) && wcscmp(a, b));
    graphics.SampleMask = 0;
    graphics.RTVFormats[1] = DXGI_FORMAT_R32_UINT;
    assert(doe_dx_cache_graphics_key(&graphics, root, b) && wcscmp(a, b));
    graphics.RTVFormats[1] = DXGI_FORMAT_UNKNOWN;
    graphics.DepthStencilState.StencilReadMask = 1;
    assert(doe_dx_cache_graphics_key(&graphics, root, b) && wcscmp(a, b));

    check_envelope_controls();
    puts("D3D12 cache key, digest, DOEDXPB1 envelope and discard SDK controls: PASS; no native cache execution");
    return 0;
}
