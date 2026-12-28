/* SPDX-License-Identifier: MIT */
/* The DXC compiler, root and command signatures, and pipelines. */
#include "d3d12-internal-abi.h"
#include "d3d12-dxc-abi.h"
#include <d3dcommon.h>

typedef struct DoeCompilation {
    void *create_proc;
    uint8_t *source;
    uint32_t source_length;
    wchar_t **options;
    uint32_t option_count;
    DoeDxcOutput output;
} DoeCompilation;

static wchar_t *doe_widen(const uint8_t *text, uint32_t length)
{
    if (!length) return NULL;
    const int count = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, (const char *)text, (int)length, NULL, 0);
    if (count <= 0) return NULL;
    wchar_t *out = (wchar_t *)malloc(((size_t)count + 1u) * sizeof(wchar_t));
    if (!out) return NULL;
    if (MultiByteToWideChar(CP_UTF8, 0, (const char *)text, (int)length, out, count) != count) {
        free(out);
        return NULL;
    }
    out[count] = L'\0';
    return out;
}

static void doe_compilation_free(void *arg)
{
    DoeCompilation *c = (DoeCompilation *)arg;
    if (!c) return;
    free(c->source);
    if (c->options) {
        for (uint32_t i = 0; i < c->option_count; i++) free(c->options[i]);
        free(c->options);
    }
    free(c->output.bytes);
    free(c->output.messages);
    free(c);
}

static void doe_compilation_run(void *arg)
{
    DoeCompilation *c = (DoeCompilation *)arg;
    doe_js_d3d12_dxc_compile(c->create_proc, c->source, c->source_length,
        (const wchar_t **)c->options, c->option_count, &c->output);
}

static DoeCompilation *doe_prepare_compilation(DoeD3D12 *dx,
    const uint8_t *source, uint32_t length,
    const uint8_t *options, uint32_t options_length)
{
    if (!dx->create_compiler) {
        doe_d3d12_fail(dx, "compile without DXC", E_NOT_VALID_STATE);
        return NULL;
    }
    DoeCompilation *c = (DoeCompilation *)calloc(1, sizeof(*c));
    if (!c) {
        doe_d3d12_fail(dx, "shader compilation", E_OUTOFMEMORY);
        return NULL;
    }
    c->create_proc = (void *)dx->create_compiler;
    c->output.hresult = (uint32_t)E_FAIL;

    uint32_t option_cap = 0;
    for (uint32_t i = 0, start = 0; i < options_length; i++) {
        if (options[i]) continue;
        wchar_t *option = doe_widen(options + start, i - start);
        if (!option) {
            doe_compilation_free(c);
            doe_d3d12_fail(dx, "DXC options", E_INVALIDARG);
            return NULL;
        }
        if (c->option_count == option_cap) {
            const uint32_t next_cap = option_cap ? option_cap * 2u : 8u;
            wchar_t **grown = (wchar_t **)realloc(c->options, next_cap * sizeof(*grown));
            if (!grown) {
                free(option);
                doe_compilation_free(c);
                doe_d3d12_fail(dx, "DXC options", E_OUTOFMEMORY);
                return NULL;
            }
            c->options = grown;
            option_cap = next_cap;
        }
        c->options[c->option_count++] = option;
        start = i + 1u;
    }

    if (length) {
        c->source = (uint8_t *)malloc(length);
        if (!c->source) {
            doe_compilation_free(c);
            doe_d3d12_fail(dx, "shader compilation", E_OUTOFMEMORY);
            return NULL;
        }
        memcpy(c->source, source, length);
        c->source_length = length;
    }
    return c;
}

static uint32_t doe_save_compiled(DoeD3D12 *dx, DoeCompilation *c)
{
    if (c->output.bytes) {
        uint8_t *bytes = c->output.bytes;
        const size_t size = c->output.size;
        c->output.bytes = NULL;
        c->output.size = 0;
        return doe_d3d12_save_shader_bytes(dx, bytes, size);
    }
    doe_d3d12_fail(dx, "shader compilation", (HRESULT)c->output.hresult);
    if (c->output.messages && c->output.messages[0]) {
        const size_t used = strlen(dx->error);
        snprintf(dx->error + used, sizeof(dx->error) - used, ": %s", c->output.messages);
    }
    return 0;
}

/* compare last, as in the native structure: fail, depth fail, pass, compare. */
static D3D12_DEPTH_STENCILOP_DESC doe_stencil_face(DoeD3D12Reader *r)
{
    D3D12_DEPTH_STENCILOP_DESC face = {0};
    face.StencilFailOp = (D3D12_STENCIL_OP)doe_read_word(r);
    face.StencilDepthFailOp = (D3D12_STENCIL_OP)doe_read_word(r);
    face.StencilPassOp = (D3D12_STENCIL_OP)doe_read_word(r);
    face.StencilFunc = (D3D12_COMPARISON_FUNC)doe_read_word(r);
    return face;
}

int32_t doe_js_d3d12_dxc(DoeD3D12 *dx, const uint8_t *path, uint32_t length)
{
    if (dx->create_compiler) return doe_d3d12_fail(dx, "DXC path", E_INVALIDARG);
    wchar_t *name = doe_widen(path, length);
    if (!name) return doe_d3d12_fail(dx, "DXC path", E_INVALIDARG);
    HMODULE library = LoadLibraryExW(name, NULL, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
    free(name);
    if (!library) return doe_d3d12_fail(dx, "DXC library", HRESULT_FROM_WIN32(GetLastError()));
    dx->create_compiler = GetProcAddress(library, "DxcCreateInstance");
    if (!dx->create_compiler) {
        const HRESULT hr = HRESULT_FROM_WIN32(GetLastError());
        FreeLibrary(library);
        return doe_d3d12_fail(dx, "DXC compiler", hr);
    }
    dx->compiler_library = library;
    return 0;
}

int32_t doe_js_d3d12_dxc_build(DoeD3D12 *dx, uint32_t *words)
{
    if (!dx->compiler_library) return doe_d3d12_fail(dx, "DXC build", E_NOT_VALID_STATE);
    const uint8_t *image = (const uint8_t *)dx->compiler_library;
    const IMAGE_DOS_HEADER *dos = (const IMAGE_DOS_HEADER *)image;
    const IMAGE_NT_HEADERS *header = (const IMAGE_NT_HEADERS *)(image + dos->e_lfanew);
    words[0] = header->FileHeader.TimeDateStamp;
    words[1] = header->OptionalHeader.SizeOfImage;
    words[2] = header->OptionalHeader.CheckSum;
    return 0;
}

uint32_t doe_js_d3d12_compile(DoeD3D12 *dx, const uint8_t *source, uint32_t length,
    const uint8_t *options, uint32_t options_length)
{
    DoeCompilation *c = doe_prepare_compilation(dx, source, length, options, options_length);
    if (!c) return 0;
    doe_compilation_run(c);
    const uint32_t result = doe_save_compiled(dx, c);
    doe_compilation_free(c);
    return result;
}

uint32_t doe_js_d3d12_compile_later(DoeD3D12 *dx, const uint8_t *source, uint32_t length,
    const uint8_t *options, uint32_t options_length)
{
    DoeCompilation *c = doe_prepare_compilation(dx, source, length, options, options_length);
    if (!c) return 0;
    return doe_workers_add(&dx->workers, c, doe_compilation_run, doe_compilation_free);
}

int32_t doe_js_d3d12_job_ended(DoeD3D12 *dx, uint32_t job)
{
    return doe_workers_has_ended(&dx->workers, job) ? 1 : 0;
}

uint32_t doe_js_d3d12_compiled(DoeD3D12 *dx, uint32_t job)
{
    DoeCompilation *c = (DoeCompilation *)doe_workers_take(&dx->workers, job);
    if (!c) {
        doe_d3d12_fail(dx, "job lookup", E_HANDLE);
        return 0;
    }
    const uint32_t result = doe_save_compiled(dx, c);
    doe_compilation_free(c);
    return result;
}

uint32_t doe_js_d3d12_shader_size(DoeD3D12 *dx, uint32_t shader)
{
    const DoeD3D12Slot *slot = doe_d3d12_find(dx, shader, DOE_KIND_SHADER);
    if (!slot) {
        doe_d3d12_fail(dx, "handle lookup", E_HANDLE);
        return 0;
    }
    return (uint32_t)slot->size;
}

int32_t doe_js_d3d12_shader_bytes(DoeD3D12 *dx, uint32_t shader, uint8_t *bytes, uint32_t count)
{
    const DoeD3D12Slot *slot = doe_d3d12_find(dx, shader, DOE_KIND_SHADER);
    if (!slot) return doe_d3d12_fail(dx, "handle lookup", E_HANDLE);
    if (count != slot->size) return doe_d3d12_fail(dx, "shader bytes", E_INVALIDARG);
    if (count) memcpy(bytes, slot->shader_bytes, count);
    return 0;
}

uint32_t doe_js_d3d12_shader(DoeD3D12 *dx, const uint8_t *bytes, uint32_t count)
{
    if (!count) {
        doe_d3d12_fail(dx, "stored shader", E_INVALIDARG);
        return 0;
    }
    uint8_t *copy = (uint8_t *)malloc(count);
    if (!copy) {
        doe_d3d12_fail(dx, "stored shader", E_OUTOFMEMORY);
        return 0;
    }
    memcpy(copy, bytes, count);
    return doe_d3d12_save_shader_bytes(dx, copy, count);
}

/* flags, parameters, then per parameter 0 (a table), visibility, ranges, and per range type, count, register, space, offset;
 * or 1 (constants), visibility, register, space, count. */
uint32_t doe_js_d3d12_root_signature(DoeD3D12 *dx, uint32_t handle, const uint32_t *words, uint32_t count)
{
    ID3D12Device *device = doe_d3d12_device_of(dx, handle);
    if (!device) return 0;
    DoeD3D12Reader r = {dx, words, count, 0, false};
    D3D12_ROOT_SIGNATURE_DESC desc = {0};
    desc.Flags = (D3D12_ROOT_SIGNATURE_FLAGS)doe_read_word(&r);
    const uint32_t parameter_count = doe_read_word(&r);

    D3D12_ROOT_PARAMETER *parameters = NULL;
    D3D12_DESCRIPTOR_RANGE **tables = NULL;
    uint32_t table_count = 0;
    bool oom = false;
    if (parameter_count && !r.bad) {
        if (parameter_count > count) {
            r.bad = true;
        } else {
            parameters = (D3D12_ROOT_PARAMETER *)calloc(parameter_count, sizeof(*parameters));
            tables = (D3D12_DESCRIPTOR_RANGE **)calloc(parameter_count, sizeof(*tables));
            if (!parameters || !tables) oom = true;
        }
    }
    for (uint32_t i = 0; i < parameter_count && !r.bad && !oom; i++) {
        D3D12_ROOT_PARAMETER *param = &parameters[i];
        const bool is_table = doe_read_word(&r) == 0;
        param->ShaderVisibility = (D3D12_SHADER_VISIBILITY)doe_read_word(&r);
        if (is_table) {
            const uint32_t range_count = doe_read_word(&r);
            D3D12_DESCRIPTOR_RANGE *ranges = NULL;
            if (range_count) {
                if (range_count > (count - r.at) / 5u) {
                    r.bad = true;
                    break;
                }
                ranges = (D3D12_DESCRIPTOR_RANGE *)calloc(range_count, sizeof(*ranges));
                if (!ranges) {
                    oom = true;
                    break;
                }
                tables[table_count++] = ranges;
                for (uint32_t j = 0; j < range_count && !r.bad; j++) {
                    ranges[j].RangeType = (D3D12_DESCRIPTOR_RANGE_TYPE)doe_read_word(&r);
                    ranges[j].NumDescriptors = doe_read_word(&r);
                    ranges[j].BaseShaderRegister = doe_read_word(&r);
                    ranges[j].RegisterSpace = doe_read_word(&r);
                    ranges[j].OffsetInDescriptorsFromTableStart = doe_read_word(&r);
                }
            }
            param->ParameterType = D3D12_ROOT_PARAMETER_TYPE_DESCRIPTOR_TABLE;
            param->DescriptorTable.NumDescriptorRanges = range_count;
            param->DescriptorTable.pDescriptorRanges = ranges;
        } else {
            param->ParameterType = D3D12_ROOT_PARAMETER_TYPE_32BIT_CONSTANTS;
            param->Constants.ShaderRegister = doe_read_word(&r);
            param->Constants.RegisterSpace = doe_read_word(&r);
            param->Constants.Num32BitValues = doe_read_word(&r);
        }
    }

    uint32_t result = 0;
    if (oom) {
        doe_d3d12_fail(dx, "root signature", E_OUTOFMEMORY);
    } else if (r.bad || r.at != count) {
        doe_d3d12_fail(dx, "root signature record", E_INVALIDARG);
    } else {
        desc.NumParameters = parameter_count;
        desc.pParameters = parameters;
        ID3DBlob *blob = NULL;
        ID3DBlob *messages = NULL;
        HRESULT hr = D3D12SerializeRootSignature(&desc, D3D_ROOT_SIGNATURE_VERSION_1, &blob, &messages);
        ID3D12RootSignature *root = NULL;
        if (SUCCEEDED(hr)) {
            hr = ID3D12Device_CreateRootSignature(device, 0,
                ID3D10Blob_GetBufferPointer(blob), ID3D10Blob_GetBufferSize(blob),
                &IID_ID3D12RootSignature, (void **)&root);
        }
        if (messages) ID3D10Blob_Release(messages);
        if (blob) ID3D10Blob_Release(blob);
        if (FAILED(hr)) {
            if (root) ID3D12RootSignature_Release(root);
            doe_d3d12_fail(dx, "root signature", hr);
        } else {
            result = doe_d3d12_save(dx, DOE_KIND_ROOT_SIGNATURE, (IUnknown *)root);
        }
    }
    if (tables) {
        for (uint32_t i = 0; i < table_count; i++) free(tables[i]);
        free(tables);
    }
    free(parameters);
    return result;
}

/* stride, root signature or 0, then per argument its type, and for constants also parameter, first and count. */
uint32_t doe_js_d3d12_command_signature(DoeD3D12 *dx, uint32_t handle, const uint32_t *words, uint32_t count)
{
    ID3D12Device *device = doe_d3d12_device_of(dx, handle);
    if (!device) return 0;
    DoeD3D12Reader r = {dx, words, count, 0, false};
    D3D12_COMMAND_SIGNATURE_DESC desc = {0};
    desc.ByteStride = doe_read_word(&r);
    ID3D12RootSignature *root = (ID3D12RootSignature *)doe_read_optional(&r, DOE_KIND_ROOT_SIGNATURE);

    D3D12_INDIRECT_ARGUMENT_DESC *arguments = NULL;
    uint32_t arg_count = 0;
    uint32_t arg_cap = 0;
    bool oom = false;
    while (r.at < count && !r.bad && !oom) {
        if (arg_count == arg_cap) {
            const uint32_t next_cap = arg_cap ? arg_cap * 2u : 8u;
            D3D12_INDIRECT_ARGUMENT_DESC *grown = (D3D12_INDIRECT_ARGUMENT_DESC *)realloc(
                arguments, next_cap * sizeof(*grown));
            if (!grown) {
                oom = true;
                break;
            }
            arguments = grown;
            arg_cap = next_cap;
        }
        D3D12_INDIRECT_ARGUMENT_DESC arg = {0};
        arg.Type = (D3D12_INDIRECT_ARGUMENT_TYPE)doe_read_word(&r);
        if (arg.Type == D3D12_INDIRECT_ARGUMENT_TYPE_CONSTANT) {
            arg.Constant.RootParameterIndex = doe_read_word(&r);
            arg.Constant.DestOffsetIn32BitValues = doe_read_word(&r);
            arg.Constant.Num32BitValuesToSet = doe_read_word(&r);
        }
        arguments[arg_count++] = arg;
    }

    uint32_t result = 0;
    if (oom) {
        doe_d3d12_fail(dx, "command signature", E_OUTOFMEMORY);
    } else if (r.bad) {
        doe_d3d12_fail(dx, "command signature record", E_INVALIDARG);
    } else {
        desc.NumArgumentDescs = arg_count;
        desc.pArgumentDescs = arguments;
        ID3D12CommandSignature *signature = NULL;
        const HRESULT hr = ID3D12Device_CreateCommandSignature(device, &desc, root,
            &IID_ID3D12CommandSignature, (void **)&signature);
        if (FAILED(hr)) {
            doe_d3d12_fail(dx, "command signature", hr);
        } else {
            result = doe_d3d12_save(dx, DOE_KIND_COMMAND_SIGNATURE, (IUnknown *)signature);
        }
    }
    free(arguments);
    return result;
}

uint32_t doe_js_d3d12_compute_pipeline(DoeD3D12 *dx, uint32_t handle, uint32_t root, uint32_t shader)
{
    ID3D12Device *device = doe_d3d12_device_of(dx, handle);
    ID3D12RootSignature *signature = (ID3D12RootSignature *)doe_d3d12_get(dx, root, DOE_KIND_ROOT_SIGNATURE);
    const DoeD3D12Slot *code = doe_d3d12_find(dx, shader, DOE_KIND_SHADER);
    if (!code) doe_d3d12_fail(dx, "handle lookup", E_HANDLE);
    if (!device || !signature || !code) return 0;
    D3D12_COMPUTE_PIPELINE_STATE_DESC desc = {0};
    desc.pRootSignature = signature;
    desc.CS.pShaderBytecode = code->shader_bytes;
    desc.CS.BytecodeLength = (SIZE_T)code->size;
    ID3D12PipelineState *pipeline = NULL;
    const HRESULT hr = ID3D12Device_CreateComputePipelineState(device, &desc,
        &IID_ID3D12PipelineState, (void **)&pipeline);
    if (FAILED(hr)) {
        doe_d3d12_fail(dx, "compute pipeline", hr);
        return 0;
    }
    return doe_d3d12_save(dx, DOE_KIND_PIPELINE, (IUnknown *)pipeline);
}

/* root signature, vertex shader, pixel shader or 0, topology type, samples, sample mask, alpha to coverage,
 * cull mode, front is counter-clockwise, depth bias, bias clamp, slope bias, depth clip,
 * depth format, depth test, depth write, depth compare, stencil test, read mask, write mask, front face (4), back face (4),
 * strip cut, colors, then per color format, write mask, blend, source, target and operation for color and for alpha,
 * attributes, then per attribute location, format, buffer, offset, per instance. */
uint32_t doe_js_d3d12_render_pipeline(DoeD3D12 *dx, uint32_t handle, const uint32_t *words, uint32_t count)
{
    ID3D12Device *device = doe_d3d12_device_of(dx, handle);
    if (!device) return 0;
    DoeD3D12Reader r = {dx, words, count, 0, false};
    D3D12_GRAPHICS_PIPELINE_STATE_DESC desc = {0};
    desc.pRootSignature = (ID3D12RootSignature *)doe_read_object(&r, DOE_KIND_ROOT_SIGNATURE);
    const DoeD3D12Slot *vs = doe_read_slot(&r, DOE_KIND_SHADER);
    if (vs) {
        desc.VS.pShaderBytecode = vs->shader_bytes;
        desc.VS.BytecodeLength = (SIZE_T)vs->size;
    }
    const DoeD3D12Slot *ps = doe_read_optional_slot(&r, DOE_KIND_SHADER);
    if (ps) {
        desc.PS.pShaderBytecode = ps->shader_bytes;
        desc.PS.BytecodeLength = (SIZE_T)ps->size;
    }
    desc.PrimitiveTopologyType = (D3D12_PRIMITIVE_TOPOLOGY_TYPE)doe_read_word(&r);
    desc.SampleDesc.Count = doe_read_word(&r);
    desc.SampleMask = doe_read_word(&r);
    desc.BlendState.AlphaToCoverageEnable = (BOOL)doe_read_word(&r);
    desc.BlendState.IndependentBlendEnable = TRUE;
    desc.RasterizerState.FillMode = D3D12_FILL_MODE_SOLID;
    desc.RasterizerState.CullMode = (D3D12_CULL_MODE)doe_read_word(&r);
    desc.RasterizerState.FrontCounterClockwise = (BOOL)doe_read_word(&r);
    desc.RasterizerState.DepthBias = (INT)doe_read_word(&r);
    desc.RasterizerState.DepthBiasClamp = doe_read_real(&r);
    desc.RasterizerState.SlopeScaledDepthBias = doe_read_real(&r);
    desc.RasterizerState.DepthClipEnable = (BOOL)doe_read_word(&r);
    desc.DSVFormat = (DXGI_FORMAT)doe_read_word(&r);
    desc.DepthStencilState.DepthEnable = (BOOL)doe_read_word(&r);
    desc.DepthStencilState.DepthWriteMask = doe_read_word(&r) ? D3D12_DEPTH_WRITE_MASK_ALL : D3D12_DEPTH_WRITE_MASK_ZERO;
    desc.DepthStencilState.DepthFunc = (D3D12_COMPARISON_FUNC)doe_read_word(&r);
    desc.DepthStencilState.StencilEnable = (BOOL)doe_read_word(&r);
    desc.DepthStencilState.StencilReadMask = (UINT8)doe_read_word(&r);
    desc.DepthStencilState.StencilWriteMask = (UINT8)doe_read_word(&r);
    desc.DepthStencilState.FrontFace = doe_stencil_face(&r);
    desc.DepthStencilState.BackFace = doe_stencil_face(&r);
    desc.IBStripCutValue = (D3D12_INDEX_BUFFER_STRIP_CUT_VALUE)doe_read_word(&r);
    desc.NumRenderTargets = doe_read_word(&r);
    if (desc.NumRenderTargets > DOE_COLOR_SLOTS) r.bad = true;
    for (UINT i = 0; i < desc.NumRenderTargets && !r.bad; i++) {
        D3D12_RENDER_TARGET_BLEND_DESC *blend = &desc.BlendState.RenderTarget[i];
        desc.RTVFormats[i] = (DXGI_FORMAT)doe_read_word(&r);
        blend->RenderTargetWriteMask = (UINT8)doe_read_word(&r);
        blend->BlendEnable = (BOOL)doe_read_word(&r);
        blend->SrcBlend = (D3D12_BLEND)doe_read_word(&r);
        blend->DestBlend = (D3D12_BLEND)doe_read_word(&r);
        blend->BlendOp = (D3D12_BLEND_OP)doe_read_word(&r);
        blend->SrcBlendAlpha = (D3D12_BLEND)doe_read_word(&r);
        blend->DestBlendAlpha = (D3D12_BLEND)doe_read_word(&r);
        blend->BlendOpAlpha = (D3D12_BLEND_OP)doe_read_word(&r);
        blend->LogicOp = D3D12_LOGIC_OP_NOOP;
    }
    D3D12_INPUT_ELEMENT_DESC inputs[D3D12_IA_VERTEX_INPUT_STRUCTURE_ELEMENT_COUNT] = {0};
    const uint32_t attributes = doe_read_word(&r);
    if (attributes > (uint32_t)(sizeof(inputs) / sizeof(inputs[0]))) r.bad = true;
    for (uint32_t i = 0; i < attributes && !r.bad; i++) {
        const UINT location = doe_read_word(&r);
        const DXGI_FORMAT format = (DXGI_FORMAT)doe_read_word(&r);
        const UINT slot = doe_read_word(&r);
        const UINT offset = doe_read_word(&r);
        const bool is_instance = doe_read_word(&r) != 0;
        inputs[i].SemanticName = "TEXCOORD";
        inputs[i].SemanticIndex = location;
        inputs[i].Format = format;
        inputs[i].InputSlot = slot;
        inputs[i].AlignedByteOffset = offset;
        inputs[i].InputSlotClass = is_instance ? D3D12_INPUT_CLASSIFICATION_PER_INSTANCE_DATA
                                               : D3D12_INPUT_CLASSIFICATION_PER_VERTEX_DATA;
        inputs[i].InstanceDataStepRate = is_instance ? 1u : 0u;
    }
    desc.InputLayout.pInputElementDescs = attributes ? inputs : NULL;
    desc.InputLayout.NumElements = attributes;
    if (r.bad || r.at != count) {
        doe_d3d12_fail(dx, "render pipeline record", E_INVALIDARG);
        return 0;
    }
    ID3D12PipelineState *pipeline = NULL;
    const HRESULT hr = ID3D12Device_CreateGraphicsPipelineState(device, &desc,
        &IID_ID3D12PipelineState, (void **)&pipeline);
    if (FAILED(hr)) {
        doe_d3d12_fail(dx, "render pipeline", hr);
        return 0;
    }
    return doe_d3d12_save(dx, DOE_KIND_PIPELINE, (IUnknown *)pipeline);
}
