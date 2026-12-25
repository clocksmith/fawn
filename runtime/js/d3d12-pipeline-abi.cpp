// The DXC compiler, root and command signatures, and pipelines.
#include "d3d12-internal-abi.h"
#include <dxcapi.h>
#include <cfenv>
#include <string>
#include <wrl/implements.h>
#include <xmmintrin.h>

namespace {
using namespace doe;

bool widen(const uint8_t *text, uint32_t length, std::wstring &out) {
    const auto *bytes = reinterpret_cast<const char *>(text);
    const int count = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, bytes, static_cast<int>(length), nullptr, 0);
    out.resize(static_cast<size_t>(count));
    return count > 0 && MultiByteToWideChar(CP_UTF8, 0, bytes, static_cast<int>(length), &out[0], count) == count;
}

/** The compiler changes the floating-point state of the calling thread. JavaScript runs on that thread. */
struct KeepFloatState {
    std::fenv_t state;
    unsigned vector = _mm_getcsr();
    KeepFloatState() { std::fegetenv(&state); }
    ~KeepFloatState() { std::fesetenv(&state); _mm_setcsr(vector); }
};

/** One stage from HLSL to DXIL. */
struct Compilation final : Job {
    DxcCreateInstanceProc create = nullptr;
    std::string source, messages;
    std::vector<std::wstring> options;
    ComPtr<IDxcBlob> shader;
    HRESULT code = E_FAIL;

    void run() override {
        std::vector<LPCWSTR> pointers;
        for (const auto &option : options) pointers.push_back(option.c_str());
        const DxcBuffer text = {source.data(), source.size(), DXC_CP_UTF8};
        ComPtr<IDxcCompiler3> compiler; // one instance serves one thread at a time
        ComPtr<IDxcResult> result;
        HRESULT status = E_FAIL;
        code = create(CLSID_DxcCompiler, IID_PPV_ARGS(&compiler));
        if (SUCCEEDED(code)) code = compiler->Compile(&text, pointers.data(), static_cast<UINT32>(pointers.size()), nullptr, IID_PPV_ARGS(&result));
        if (SUCCEEDED(code)) code = result->GetStatus(&status);
        if (SUCCEEDED(code)) code = status;
        if (SUCCEEDED(code)) code = result->GetResult(&shader);
        ComPtr<IDxcBlobEncoding> found;
        if (!shader && result && SUCCEEDED(result->GetErrorBuffer(&found)) && found)
            messages.assign(static_cast<const char *>(found->GetBufferPointer()), found->GetBufferSize());
    }
};

bool prepare(DoeD3D12 *dx, Compilation &out, const uint8_t *source, uint32_t length, const uint8_t *options, uint32_t options_length) {
    if (!dx->create_compiler) { fail(dx, "compile without DXC", E_NOT_VALID_STATE); return false; }
    for (uint32_t i = 0, start = 0; i < options_length; i++) {
        if (options[i]) continue;
        std::wstring option;
        if (!widen(options + start, i - start, option)) { fail(dx, "DXC options", E_INVALIDARG); return false; }
        out.options.push_back(std::move(option));
        start = i + 1;
    }
    out.create = reinterpret_cast<DxcCreateInstanceProc>(dx->create_compiler);
    out.source.assign(reinterpret_cast<const char *>(source), length);
    return true;
}

uint32_t save_shader(DoeD3D12 *dx, Compilation &compilation) {
    if (compilation.shader) return save(dx, Kind::Shader, compilation.shader.Detach());
    fail(dx, "shader compilation", compilation.code);
    const size_t used = strlen(dx->error);
    if (!compilation.messages.empty()) snprintf(dx->error + used, sizeof(dx->error) - used, ": %s", compilation.messages.c_str());
    return 0;
}

/** Code that DXC made for an earlier process. */
struct StoredShader final : Microsoft::WRL::RuntimeClass<Microsoft::WRL::RuntimeClassFlags<Microsoft::WRL::ClassicCom>, IDxcBlob> {
    std::vector<uint8_t> bytes;
    LPVOID STDMETHODCALLTYPE GetBufferPointer() override { return bytes.data(); }
    SIZE_T STDMETHODCALLTYPE GetBufferSize() override { return bytes.size(); }
};

// compare last, as in the native structure: fail, depth fail, pass, compare.
D3D12_DEPTH_STENCILOP_DESC stencil_face(Reader &r) {
    D3D12_DEPTH_STENCILOP_DESC face;
    face.StencilFailOp = static_cast<D3D12_STENCIL_OP>(r.word());
    face.StencilDepthFailOp = static_cast<D3D12_STENCIL_OP>(r.word());
    face.StencilPassOp = static_cast<D3D12_STENCIL_OP>(r.word());
    face.StencilFunc = static_cast<D3D12_COMPARISON_FUNC>(r.word());
    return face;
}
} // namespace

int32_t doe_js_d3d12_dxc(DoeD3D12 *dx, const uint8_t *path, uint32_t length) {
    std::wstring name;
    if (dx->create_compiler || !widen(path, length, name)) return fail(dx, "DXC path", E_INVALIDARG);
    HMODULE library = LoadLibraryExW(name.c_str(), nullptr, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (!library) return fail(dx, "DXC library", HRESULT_FROM_WIN32(GetLastError()));
    dx->create_compiler = GetProcAddress(library, "DxcCreateInstance");
    if (!dx->create_compiler) {
        const HRESULT hr = HRESULT_FROM_WIN32(GetLastError());
        FreeLibrary(library);
        return fail(dx, "DXC compiler", hr);
    }
    dx->compiler_library = library;
    return 0;
}

int32_t doe_js_d3d12_dxc_build(DoeD3D12 *dx, uint32_t *words) {
    if (!dx->compiler_library) return fail(dx, "DXC build", E_NOT_VALID_STATE);
    const auto *image = reinterpret_cast<const uint8_t *>(dx->compiler_library);
    const auto *header = reinterpret_cast<const IMAGE_NT_HEADERS *>(image + reinterpret_cast<const IMAGE_DOS_HEADER *>(image)->e_lfanew);
    words[0] = header->FileHeader.TimeDateStamp;
    words[1] = header->OptionalHeader.SizeOfImage;
    words[2] = header->OptionalHeader.CheckSum;
    return 0;
}

uint32_t doe_js_d3d12_compile(DoeD3D12 *dx, const uint8_t *source, uint32_t length, const uint8_t *options, uint32_t options_length) {
    Compilation compilation;
    if (!prepare(dx, compilation, source, length, options, options_length)) return 0;
    {
        const KeepFloatState keep;
        compilation.run();
    }
    return save_shader(dx, compilation);
}

uint32_t doe_js_d3d12_compile_later(DoeD3D12 *dx, const uint8_t *source, uint32_t length, const uint8_t *options, uint32_t options_length) {
    const auto compilation = std::make_shared<Compilation>();
    return prepare(dx, *compilation, source, length, options, options_length) ? dx->workers.add(compilation) : 0;
}

int32_t doe_js_d3d12_job_ended(DoeD3D12 *dx, uint32_t job) { return dx->workers.has_ended(job) ? 1 : 0; }

uint32_t doe_js_d3d12_compiled(DoeD3D12 *dx, uint32_t job) {
    std::shared_ptr<Job> ended;
    {
        const KeepFloatState keep;
        ended = dx->workers.take(job);
    }
    if (!ended) { fail(dx, "job lookup", E_HANDLE); return 0; }
    return save_shader(dx, static_cast<Compilation &>(*ended));
}

uint32_t doe_js_d3d12_shader_size(DoeD3D12 *dx, uint32_t shader) {
    auto *code = get<IDxcBlob>(dx, shader, Kind::Shader);
    return code ? static_cast<uint32_t>(code->GetBufferSize()) : 0;
}

int32_t doe_js_d3d12_shader_bytes(DoeD3D12 *dx, uint32_t shader, uint8_t *bytes, uint32_t count) {
    auto *code = get<IDxcBlob>(dx, shader, Kind::Shader);
    if (!code) return -1;
    if (count != code->GetBufferSize()) return fail(dx, "shader bytes", E_INVALIDARG);
    memcpy(bytes, code->GetBufferPointer(), count);
    return 0;
}

uint32_t doe_js_d3d12_shader(DoeD3D12 *dx, const uint8_t *bytes, uint32_t count) {
    auto shader = Microsoft::WRL::Make<StoredShader>();
    if (!shader || !count) { fail(dx, "stored shader", count ? E_OUTOFMEMORY : E_INVALIDARG); return 0; }
    shader->bytes.assign(bytes, bytes + count);
    return save(dx, Kind::Shader, static_cast<IDxcBlob *>(shader.Detach()));
}

// flags, parameters, then per parameter 0 (a table), visibility, ranges, and per range type, count, register, space, offset;
// or 1 (constants), visibility, register, space, count.
uint32_t doe_js_d3d12_root_signature(DoeD3D12 *dx, uint32_t handle, const uint32_t *words, uint32_t count) {
    ID3D12Device *device = device_of(dx, handle);
    if (!device) return 0;
    Reader r{dx, words, count};
    D3D12_ROOT_SIGNATURE_DESC desc = {};
    desc.Flags = static_cast<D3D12_ROOT_SIGNATURE_FLAGS>(r.word());
    const uint32_t parameter_count = r.word();
    std::vector<D3D12_ROOT_PARAMETER> parameters;
    std::vector<std::vector<D3D12_DESCRIPTOR_RANGE>> tables; // moving the outer vector keeps the inner storage
    for (uint32_t i = 0; i < parameter_count && !r.bad; i++) {
        D3D12_ROOT_PARAMETER parameter = {};
        const bool is_table = r.word() == 0;
        parameter.ShaderVisibility = static_cast<D3D12_SHADER_VISIBILITY>(r.word());
        if (is_table) {
            tables.emplace_back();
            for (uint32_t left = r.word(); left && !r.bad; left--) {
                D3D12_DESCRIPTOR_RANGE range;
                range.RangeType = static_cast<D3D12_DESCRIPTOR_RANGE_TYPE>(r.word());
                range.NumDescriptors = r.word();
                range.BaseShaderRegister = r.word();
                range.RegisterSpace = r.word();
                range.OffsetInDescriptorsFromTableStart = r.word();
                tables.back().push_back(range);
            }
            parameter.ParameterType = D3D12_ROOT_PARAMETER_TYPE_DESCRIPTOR_TABLE;
            parameter.DescriptorTable = {static_cast<UINT>(tables.back().size()), tables.back().data()};
        } else {
            parameter.ParameterType = D3D12_ROOT_PARAMETER_TYPE_32BIT_CONSTANTS;
            parameter.Constants.ShaderRegister = r.word();
            parameter.Constants.RegisterSpace = r.word();
            parameter.Constants.Num32BitValues = r.word();
        }
        parameters.push_back(parameter);
    }
    if (r.bad || r.at != count) { fail(dx, "root signature record", E_INVALIDARG); return 0; }
    desc.NumParameters = static_cast<UINT>(parameters.size());
    desc.pParameters = parameters.empty() ? nullptr : parameters.data();
    ComPtr<ID3DBlob> blob, messages;
    HRESULT hr = D3D12SerializeRootSignature(&desc, D3D_ROOT_SIGNATURE_VERSION_1, &blob, &messages);
    ComPtr<ID3D12RootSignature> root;
    if (SUCCEEDED(hr)) hr = device->CreateRootSignature(0, blob->GetBufferPointer(), blob->GetBufferSize(), IID_PPV_ARGS(&root));
    if (FAILED(hr)) { fail(dx, "root signature", hr); return 0; }
    return save(dx, Kind::RootSignature, root.Detach());
}

// stride, root signature or 0, then per argument its type, and for constants also parameter, first and count.
uint32_t doe_js_d3d12_command_signature(DoeD3D12 *dx, uint32_t handle, const uint32_t *words, uint32_t count) {
    ID3D12Device *device = device_of(dx, handle);
    if (!device) return 0;
    Reader r{dx, words, count};
    D3D12_COMMAND_SIGNATURE_DESC desc = {};
    desc.ByteStride = r.word();
    auto *root = r.optional<ID3D12RootSignature>(Kind::RootSignature);
    std::vector<D3D12_INDIRECT_ARGUMENT_DESC> arguments;
    while (r.at < count && !r.bad) {
        D3D12_INDIRECT_ARGUMENT_DESC argument = {};
        argument.Type = static_cast<D3D12_INDIRECT_ARGUMENT_TYPE>(r.word());
        if (argument.Type == D3D12_INDIRECT_ARGUMENT_TYPE_CONSTANT) {
            argument.Constant.RootParameterIndex = r.word();
            argument.Constant.DestOffsetIn32BitValues = r.word();
            argument.Constant.Num32BitValuesToSet = r.word();
        }
        arguments.push_back(argument);
    }
    if (r.bad) { fail(dx, "command signature record", E_INVALIDARG); return 0; }
    desc.NumArgumentDescs = static_cast<UINT>(arguments.size());
    desc.pArgumentDescs = arguments.data();
    ComPtr<ID3D12CommandSignature> signature;
    const HRESULT hr = device->CreateCommandSignature(&desc, root, IID_PPV_ARGS(&signature));
    if (FAILED(hr)) { fail(dx, "command signature", hr); return 0; }
    return save(dx, Kind::CommandSignature, signature.Detach());
}

uint32_t doe_js_d3d12_compute_pipeline(DoeD3D12 *dx, uint32_t handle, uint32_t root, uint32_t shader) {
    ID3D12Device *device = device_of(dx, handle);
    auto *signature = get<ID3D12RootSignature>(dx, root, Kind::RootSignature);
    auto *code = get<IDxcBlob>(dx, shader, Kind::Shader);
    if (!device || !signature || !code) return 0;
    D3D12_COMPUTE_PIPELINE_STATE_DESC desc = {};
    desc.pRootSignature = signature;
    desc.CS = {code->GetBufferPointer(), code->GetBufferSize()};
    ComPtr<ID3D12PipelineState> pipeline;
    const HRESULT hr = device->CreateComputePipelineState(&desc, IID_PPV_ARGS(&pipeline));
    if (FAILED(hr)) { fail(dx, "compute pipeline", hr); return 0; }
    return save(dx, Kind::Pipeline, pipeline.Detach());
}

// root signature, vertex shader, pixel shader or 0, topology type, samples, sample mask, alpha to coverage,
// cull mode, front is counter-clockwise, depth bias, bias clamp, slope bias, depth clip,
// depth format, depth test, depth write, depth compare, stencil test, read mask, write mask, front face (4), back face (4),
// strip cut, colors, then per color format, write mask, blend, source, target and operation for color and for alpha,
// attributes, then per attribute location, format, buffer, offset, per instance.
uint32_t doe_js_d3d12_render_pipeline(DoeD3D12 *dx, uint32_t handle, const uint32_t *words, uint32_t count) {
    ID3D12Device *device = device_of(dx, handle);
    if (!device) return 0;
    Reader r{dx, words, count};
    D3D12_GRAPHICS_PIPELINE_STATE_DESC desc = {};
    desc.pRootSignature = r.object<ID3D12RootSignature>(Kind::RootSignature);
    if (auto *code = r.object<IDxcBlob>(Kind::Shader)) desc.VS = {code->GetBufferPointer(), code->GetBufferSize()};
    if (auto *code = r.optional<IDxcBlob>(Kind::Shader)) desc.PS = {code->GetBufferPointer(), code->GetBufferSize()};
    desc.PrimitiveTopologyType = static_cast<D3D12_PRIMITIVE_TOPOLOGY_TYPE>(r.word());
    desc.SampleDesc.Count = r.word();
    desc.SampleMask = r.word();
    desc.BlendState.AlphaToCoverageEnable = static_cast<BOOL>(r.word());
    desc.BlendState.IndependentBlendEnable = TRUE;
    desc.RasterizerState.FillMode = D3D12_FILL_MODE_SOLID;
    desc.RasterizerState.CullMode = static_cast<D3D12_CULL_MODE>(r.word());
    desc.RasterizerState.FrontCounterClockwise = static_cast<BOOL>(r.word());
    desc.RasterizerState.DepthBias = static_cast<INT>(r.word());
    desc.RasterizerState.DepthBiasClamp = r.real();
    desc.RasterizerState.SlopeScaledDepthBias = r.real();
    desc.RasterizerState.DepthClipEnable = static_cast<BOOL>(r.word());
    desc.DSVFormat = static_cast<DXGI_FORMAT>(r.word());
    desc.DepthStencilState.DepthEnable = static_cast<BOOL>(r.word());
    desc.DepthStencilState.DepthWriteMask = r.word() ? D3D12_DEPTH_WRITE_MASK_ALL : D3D12_DEPTH_WRITE_MASK_ZERO;
    desc.DepthStencilState.DepthFunc = static_cast<D3D12_COMPARISON_FUNC>(r.word());
    desc.DepthStencilState.StencilEnable = static_cast<BOOL>(r.word());
    desc.DepthStencilState.StencilReadMask = static_cast<UINT8>(r.word());
    desc.DepthStencilState.StencilWriteMask = static_cast<UINT8>(r.word());
    desc.DepthStencilState.FrontFace = stencil_face(r);
    desc.DepthStencilState.BackFace = stencil_face(r);
    desc.IBStripCutValue = static_cast<D3D12_INDEX_BUFFER_STRIP_CUT_VALUE>(r.word());
    desc.NumRenderTargets = r.word();
    if (desc.NumRenderTargets > ColorSlots) r.bad = true;
    for (UINT i = 0; i < desc.NumRenderTargets && !r.bad; i++) {
        D3D12_RENDER_TARGET_BLEND_DESC &blend = desc.BlendState.RenderTarget[i];
        desc.RTVFormats[i] = static_cast<DXGI_FORMAT>(r.word());
        blend.RenderTargetWriteMask = static_cast<UINT8>(r.word());
        blend.BlendEnable = static_cast<BOOL>(r.word());
        blend.SrcBlend = static_cast<D3D12_BLEND>(r.word());
        blend.DestBlend = static_cast<D3D12_BLEND>(r.word());
        blend.BlendOp = static_cast<D3D12_BLEND_OP>(r.word());
        blend.SrcBlendAlpha = static_cast<D3D12_BLEND>(r.word());
        blend.DestBlendAlpha = static_cast<D3D12_BLEND>(r.word());
        blend.BlendOpAlpha = static_cast<D3D12_BLEND_OP>(r.word());
        blend.LogicOp = D3D12_LOGIC_OP_NOOP;
    }
    D3D12_INPUT_ELEMENT_DESC inputs[D3D12_IA_VERTEX_INPUT_STRUCTURE_ELEMENT_COUNT];
    const uint32_t attributes = r.word();
    if (attributes > ARRAYSIZE(inputs)) r.bad = true;
    for (uint32_t i = 0; i < attributes && !r.bad; i++) {
        const UINT location = r.word();
        const auto format = static_cast<DXGI_FORMAT>(r.word());
        const UINT slot = r.word(), offset = r.word();
        const bool is_instance = r.word() != 0;
        inputs[i] = {"TEXCOORD", location, format, slot, offset, is_instance ? D3D12_INPUT_CLASSIFICATION_PER_INSTANCE_DATA
                     : D3D12_INPUT_CLASSIFICATION_PER_VERTEX_DATA, is_instance ? 1u : 0u};
    }
    desc.InputLayout = {attributes ? inputs : nullptr, attributes};
    if (r.bad || r.at != count) { fail(dx, "render pipeline record", E_INVALIDARG); return 0; }
    ComPtr<ID3D12PipelineState> pipeline;
    const HRESULT hr = device->CreateGraphicsPipelineState(&desc, IID_PPV_ARGS(&pipeline));
    if (FAILED(hr)) { fail(dx, "render pipeline", hr); return 0; }
    return save(dx, Kind::Pipeline, pipeline.Detach());
}
