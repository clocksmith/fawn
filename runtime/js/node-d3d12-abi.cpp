// Typed Node-API transport for the same D3D12/DXC C++ helpers used by Bun.
// JavaScript receives opaque handle IDs and explicit copy/mapping operations.
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <node_api.h>
#include <uv.h>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <limits>
#include <stdexcept>
#include <string>
#include <unordered_map>
#include <vector>

#define ABI static
#include "d3d12-abi.cpp"

namespace {
using Id = uint64_t;

enum Kind {
    Factory,
    Adapter,
    Device,
    Queue,
    Fence,
    Resource,
    Allocator,
    List,
    Root,
    Pso,
    Heap,
};

struct Entry {
    Kind kind;
    IUnknown *ptr;
};

struct Context {
    std::unordered_map<Id, Entry> objects;
    HMODULE dxc_dll = nullptr;
    IDxcCompiler3 *dxc_compiler = nullptr;
    bool closed = false;
    bool retiring = false;
    unsigned owners = 2; // JS wrapper plus async cleanup hook.
    uv_loop_t *loop = nullptr;
    uv_work_t work{};
    napi_async_cleanup_hook_handle cleanup_hook{};
};

std::atomic<Id> next_id{1};

constexpr napi_type_tag transport_tag = {
    0x4433443132444f45ULL,
    0x4e4f44455452414eULL,
};

struct NativeError : public std::runtime_error {
    std::string code;
    NativeError(const std::string &msg, std::string err_code = "")
        : std::runtime_error(msg), code(std::move(err_code)) {}
};

void require(bool condition, const char *message) {
    if (!condition) throw std::invalid_argument(message);
}

std::string format_hresult(const char *op, HRESULT hr) {
    char buf[128];
    std::snprintf(buf, sizeof(buf), "D3D12 %s failed: HRESULT 0x%08x", op, static_cast<unsigned>(hr));
    return std::string(buf);
}

void throw_hresult(const char *op, HRESULT hr) {
    std::string code = static_cast<uint32_t>(hr) == 0x8007000eu ? "DOE_JS_OUT_OF_MEMORY" : "";
    throw NativeError(format_hresult(op, hr), std::move(code));
}

template <class T>
T *lookup(Context &ctx, Id id, Kind expected, const char *label) {
    auto it = ctx.objects.find(id);
    if (it == ctx.objects.end() || it->second.kind != expected || !it->second.ptr) {
        throw std::invalid_argument(label);
    }
    return static_cast<T *>(it->second.ptr);
}

Id insert(Context &ctx, Kind kind, IUnknown *ptr) {
    if (!ptr) return 0;
    Id id = next_id.fetch_add(1, std::memory_order_relaxed);
    ctx.objects.emplace(id, Entry{kind, ptr});
    return id;
}

uint32_t get_u32(napi_env env, napi_value v) {
    double n = 0;
    require(napi_get_value_double(env, v, &n) == napi_ok && std::isfinite(n) && n >= 0 &&
                n <= static_cast<double>(UINT32_MAX) && std::floor(n) == n,
            "expected uint32");
    return static_cast<uint32_t>(n);
}

uint64_t get_u64(napi_env env, napi_value v) {
    napi_valuetype t = napi_undefined;
    napi_typeof(env, v, &t);
    if (t == napi_bigint) {
        uint64_t out = 0;
        bool lossless = false;
        require(napi_get_value_bigint_uint64(env, v, &out, &lossless) == napi_ok && lossless,
                "expected uint64 BigInt");
        return out;
    }
    double n = 0;
    require(napi_get_value_double(env, v, &n) == napi_ok && std::isfinite(n) && n >= 0 &&
                std::floor(n) == n && n <= 9007199254740991.0,
            "expected non-negative safe integer or BigInt");
    return static_cast<uint64_t>(n);
}

std::string get_utf8(napi_env env, napi_value v) {
    size_t len = 0;
    require(napi_get_value_string_utf8(env, v, nullptr, 0, &len) == napi_ok, "expected string");
    std::string out(len, '\0');
    if (len > 0) {
        size_t copied = 0;
        require(napi_get_value_string_utf8(env, v, &out[0], len + 1, &copied) == napi_ok,
                "failed to read string");
    }
    return out;
}

std::wstring utf8_to_wide(const std::string &s) {
    if (s.empty()) return std::wstring();
    int wlen = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, s.data(), static_cast<int>(s.size()), nullptr, 0);
    require(wlen > 0, "invalid UTF-8 string");
    std::wstring w(static_cast<size_t>(wlen), L'\0');
    MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, s.data(), static_cast<int>(s.size()), &w[0], wlen);
    return w;
}

const uint8_t *get_bytes(napi_env env, napi_value v, size_t *length) {
    bool is_ta = false;
    require(napi_is_typedarray(env, v, &is_ta) == napi_ok && is_ta, "expected TypedArray");
    napi_typedarray_type type;
    void *data = nullptr;
    napi_value ab = nullptr;
    size_t offset = 0;
    require(napi_get_typedarray_info(env, v, &type, length, nullptr, &ab, &offset) == napi_ok,
            "invalid TypedArray");
    bool ordinary = false;
    require(ab && napi_is_arraybuffer(env, ab, &ordinary) == napi_ok && ordinary,
            "SharedArrayBuffer is unsupported");
    // Asking for the ArrayBuffer moves a small array's storage in Bun, so take the data pointer after it.
    require(napi_get_typedarray_info(env, v, nullptr, nullptr, &data, nullptr, nullptr) == napi_ok,
            "invalid TypedArray");
    if (type == napi_uint32_array) *length *= sizeof(uint32_t);
    else if (type == napi_uint8_array) {}
    else throw std::invalid_argument("expected Uint8Array or Uint32Array");
    return static_cast<const uint8_t *>(data);
}

void release_dxc(Context *ctx) {
    if (ctx->dxc_compiler) {
        ctx->dxc_compiler->Release();
        ctx->dxc_compiler = nullptr;
    }
    if (ctx->dxc_dll) {
        doe_js_dx_unload_dxc(ctx->dxc_dll);
        ctx->dxc_dll = nullptr;
    }
}

void retire_native(Context *ctx) {
    const Kind order[] = {List, Allocator, Heap, Pso, Root, Resource, Fence, Queue, Device, Adapter, Factory};
    for (Kind k : order) {
        for (auto it = ctx->objects.begin(); it != ctx->objects.end();) {
            if (it->second.kind == k) {
                if (it->second.ptr) doe_js_dx_release(it->second.ptr);
                it = ctx->objects.erase(it);
            } else {
                ++it;
            }
        }
    }
    ctx->objects.clear();
    release_dxc(ctx);
}

void release_owner(Context *ctx) {
    if (--ctx->owners == 0) delete ctx;
}

void retire_hook(Context *ctx) {
    napi_remove_async_cleanup_hook(ctx->cleanup_hook);
    release_owner(ctx);
}

void start_retirement(Context *ctx) {
    if (ctx->retiring) return;
    ctx->retiring = true;
    ctx->closed = true;
    if (ctx->objects.empty() && !ctx->dxc_compiler && !ctx->dxc_dll) {
        retire_hook(ctx);
        return;
    }
    ctx->work.data = ctx;
    const int queued = uv_queue_work(
        ctx->loop, &ctx->work, [](uv_work_t *w) { retire_native(static_cast<Context *>(w->data)); },
        [](uv_work_t *w, int) { retire_hook(static_cast<Context *>(w->data)); });
    if (queued != 0) {
        retire_native(ctx);
        retire_hook(ctx);
    }
}

void finalize_transport(napi_env, void *data, void *) {
    auto *ctx = static_cast<Context *>(data);
    start_retirement(ctx);
    release_owner(ctx);
}

struct Call {
    napi_env env;
    Context &ctx;
    napi_value *args;

    napi_value id_val(Id id) {
        napi_value v;
        napi_create_bigint_uint64(env, id, &v);
        return v;
    }
    napi_value i32_val(int32_t n) {
        napi_value v;
        napi_create_int32(env, n, &v);
        return v;
    }
    napi_value u32_val(uint32_t n) {
        napi_value v;
        napi_create_uint32(env, n, &v);
        return v;
    }
    napi_value u64_val(uint64_t n) {
        napi_value v;
        napi_create_bigint_uint64(env, n, &v);
        return v;
    }
    napi_value undef() {
        napi_value v;
        napi_get_undefined(env, &v);
        return v;
    }
};

napi_value fn_factory(Call &c) { return c.id_val(insert(c.ctx, Factory, doe_js_dx_factory())); }

napi_value fn_adapter(Call &c) {
    auto *f = lookup<IDXGIFactory4>(c.ctx, get_u64(c.env, c.args[0]), Factory, "invalid factory");
    return c.id_val(insert(c.ctx, Adapter, doe_js_dx_adapter(f, get_u32(c.env, c.args[1]))));
}

napi_value fn_warp(Call &c) {
    auto *f = lookup<IDXGIFactory4>(c.ctx, get_u64(c.env, c.args[0]), Factory, "invalid factory");
    return c.id_val(insert(c.ctx, Adapter, doe_js_dx_warp(f)));
}

napi_value fn_info(Call &c) {
    auto *a = lookup<IDXGIAdapter1>(c.ctx, get_u64(c.env, c.args[0]), Adapter, "invalid adapter");
    UINT values[5] = {};
    char name[512] = {};
    HRESULT hr = doe_js_dx_info(a, values, name, sizeof(name));
    if (FAILED(hr)) throw_hresult("info", hr);
    char luid_hex[17] = {};
    std::snprintf(luid_hex, sizeof(luid_hex), "%08x%08x", values[4], values[3]);
    napi_value obj, desc_v, vend_v, dev_v, luid_v, sw_v;
    napi_create_object(c.env, &obj);
    napi_create_string_utf8(c.env, name, NAPI_AUTO_LENGTH, &desc_v);
    napi_create_uint32(c.env, values[0], &vend_v);
    napi_create_uint32(c.env, values[1], &dev_v);
    napi_create_string_utf8(c.env, luid_hex, 16, &luid_v);
    napi_get_boolean(c.env, (values[2] & 2u) != 0, &sw_v);
    napi_set_named_property(c.env, obj, "description", desc_v);
    napi_set_named_property(c.env, obj, "vendorId", vend_v);
    napi_set_named_property(c.env, obj, "deviceId", dev_v);
    napi_set_named_property(c.env, obj, "luid", luid_v);
    napi_set_named_property(c.env, obj, "software", sw_v);
    return obj;
}

napi_value fn_device(Call &c) {
    auto *a = lookup<IDXGIAdapter1>(c.ctx, get_u64(c.env, c.args[0]), Adapter, "invalid adapter");
    return c.id_val(insert(c.ctx, Device, doe_js_dx_device(a)));
}

napi_value fn_removed(Call &c) {
    auto *d = lookup<ID3D12Device>(c.ctx, get_u64(c.env, c.args[0]), Device, "invalid device");
    return c.i32_val(doe_js_dx_removed(d));
}

napi_value fn_queue(Call &c) {
    auto *d = lookup<ID3D12Device>(c.ctx, get_u64(c.env, c.args[0]), Device, "invalid device");
    return c.id_val(insert(c.ctx, Queue, doe_js_dx_queue(d)));
}

napi_value fn_fence(Call &c) {
    auto *d = lookup<ID3D12Device>(c.ctx, get_u64(c.env, c.args[0]), Device, "invalid device");
    return c.id_val(insert(c.ctx, Fence, doe_js_dx_fence(d)));
}

napi_value fn_completed(Call &c) {
    auto *f = lookup<ID3D12Fence>(c.ctx, get_u64(c.env, c.args[0]), Fence, "invalid fence");
    return c.u64_val(doe_js_dx_completed(f));
}

napi_value fn_signal(Call &c) {
    auto *q = lookup<ID3D12CommandQueue>(c.ctx, get_u64(c.env, c.args[0]), Queue, "invalid queue");
    auto *f = lookup<ID3D12Fence>(c.ctx, get_u64(c.env, c.args[1]), Fence, "invalid fence");
    return c.i32_val(doe_js_dx_signal(q, f, get_u64(c.env, c.args[2])));
}

napi_value fn_buffer(Call &c) {
    auto *d = lookup<ID3D12Device>(c.ctx, get_u64(c.env, c.args[0]), Device, "invalid device");
    ID3D12Resource *res = nullptr;
    HRESULT hr = doe_js_dx_buffer(d, get_u64(c.env, c.args[1]), get_u32(c.env, c.args[2]),
                                  get_u32(c.env, c.args[3]), get_u32(c.env, c.args[4]), &res);
    if (FAILED(hr) || !res) throw_hresult("CreateCommittedResource", FAILED(hr) ? hr : E_FAIL);
    return c.id_val(insert(c.ctx, Resource, res));
}

napi_value fn_write_mapped(Call &c) {
    auto *r = lookup<ID3D12Resource>(c.ctx, get_u64(c.env, c.args[0]), Resource, "invalid resource");
    size_t len = 0;
    const uint8_t *bytes = get_bytes(c.env, c.args[1], &len);
    void *mapped = doe_js_dx_map(r, 0, 0);
    if (!mapped) throw std::runtime_error("D3D12 Map(upload) failed");
    if (len > 0) std::memcpy(mapped, bytes, len);
    doe_js_dx_unmap(r, 0, len);
    return c.undef();
}

napi_value fn_read_mapped(Call &c) {
    auto *r = lookup<ID3D12Resource>(c.ctx, get_u64(c.env, c.args[0]), Resource, "invalid resource");
    uint64_t len = get_u64(c.env, c.args[1]);
    require(len <= std::numeric_limits<size_t>::max(), "read size exceeds address space");
    size_t byte_len = static_cast<size_t>(len);
    void *mapped = doe_js_dx_map(r, 0, byte_len);
    if (!mapped) throw std::runtime_error("D3D12 Map(readback) failed");
    napi_value ab = nullptr, ta = nullptr;
    void *dst = nullptr;
    napi_status st = napi_create_arraybuffer(c.env, byte_len, &dst, &ab);
    if (st == napi_ok && byte_len > 0) std::memcpy(dst, mapped, byte_len);
    doe_js_dx_unmap(r, 0, 0);
    require(st == napi_ok, "failed to allocate readback buffer");
    napi_create_typedarray(c.env, napi_uint8_array, byte_len, ab, 0, &ta);
    return ta;
}

napi_value fn_allocator(Call &c) {
    auto *d = lookup<ID3D12Device>(c.ctx, get_u64(c.env, c.args[0]), Device, "invalid device");
    return c.id_val(insert(c.ctx, Allocator, doe_js_dx_allocator(d)));
}

napi_value fn_list(Call &c) {
    auto *d = lookup<ID3D12Device>(c.ctx, get_u64(c.env, c.args[0]), Device, "invalid device");
    auto *a = lookup<ID3D12CommandAllocator>(c.ctx, get_u64(c.env, c.args[1]), Allocator, "invalid allocator");
    return c.id_val(insert(c.ctx, List, doe_js_dx_list(d, a)));
}

napi_value fn_barrier(Call &c) {
    auto *l = lookup<ID3D12GraphicsCommandList>(c.ctx, get_u64(c.env, c.args[0]), List, "invalid command list");
    auto *r = lookup<ID3D12Resource>(c.ctx, get_u64(c.env, c.args[1]), Resource, "invalid resource");
    doe_js_dx_barrier(l, r, get_u32(c.env, c.args[2]), get_u32(c.env, c.args[3]));
    return c.undef();
}

napi_value fn_copy(Call &c) {
    auto *l = lookup<ID3D12GraphicsCommandList>(c.ctx, get_u64(c.env, c.args[0]), List, "invalid command list");
    auto *src = lookup<ID3D12Resource>(c.ctx, get_u64(c.env, c.args[1]), Resource, "invalid source");
    uint64_t src_off = get_u64(c.env, c.args[2]);
    auto *dst = lookup<ID3D12Resource>(c.ctx, get_u64(c.env, c.args[3]), Resource, "invalid destination");
    uint64_t dst_off = get_u64(c.env, c.args[4]);
    uint64_t size = get_u64(c.env, c.args[5]);
    doe_js_dx_copy(l, src, src_off, dst, dst_off, size);
    return c.undef();
}

napi_value fn_end(Call &c) {
    auto *l = lookup<ID3D12GraphicsCommandList>(c.ctx, get_u64(c.env, c.args[0]), List, "invalid command list");
    return c.i32_val(doe_js_dx_end(l));
}

napi_value fn_execute(Call &c) {
    auto *q = lookup<ID3D12CommandQueue>(c.ctx, get_u64(c.env, c.args[0]), Queue, "invalid queue");
    auto *l = lookup<ID3D12GraphicsCommandList>(c.ctx, get_u64(c.env, c.args[1]), List, "invalid command list");
    doe_js_dx_execute(q, l);
    return c.undef();
}

napi_value fn_release(Call &c) {
    Id id = get_u64(c.env, c.args[0]);
    auto it = c.ctx.objects.find(id);
    require(it != c.ctx.objects.end(), "invalid or released handle");
    if (it->second.ptr) doe_js_dx_release(it->second.ptr);
    c.ctx.objects.erase(it);
    return c.undef();
}

napi_value fn_open_dxc(Call &c) {
    std::wstring path = utf8_to_wide(get_utf8(c.env, c.args[0]));
    release_dxc(&c.ctx);
    HMODULE dll = doe_js_dx_load_dxc(path.c_str());
    if (!dll) throw std::runtime_error("Cannot load DXC module");
    IDxcCompiler3 *comp = nullptr;
    HRESULT hr = doe_js_dx_compiler(dll, &comp);
    if (FAILED(hr) || !comp) {
        doe_js_dx_unload_dxc(dll);
        throw_hresult("compiler", FAILED(hr) ? hr : E_FAIL);
    }
    c.ctx.dxc_dll = dll;
    c.ctx.dxc_compiler = comp;
    return c.undef();
}

napi_value fn_close_dxc(Call &c) {
    release_dxc(&c.ctx);
    return c.undef();
}

napi_value fn_finalize(Call &c) {
    require(c.ctx.dxc_compiler != nullptr, "DXC compiler is not open");
    std::string hlsl = get_utf8(c.env, c.args[0]);
    std::wstring entry = utf8_to_wide(get_utf8(c.env, c.args[1]));
    std::wstring profile = utf8_to_wide(get_utf8(c.env, c.args[2]));
    IDxcResult *res = nullptr;
    HRESULT hr = doe_js_dx_compile(c.ctx.dxc_compiler, hlsl.data(), hlsl.size(), entry.c_str(), profile.c_str(), &res);
    if (FAILED(hr) || !res) throw_hresult("compile", FAILED(hr) ? hr : E_FAIL);
    try {
        HRESULT status = doe_js_dx_compile_status(res);
        if (FAILED(status)) {
            IDxcBlobEncoding *err = doe_js_dx_compile_errors(res);
            std::string diag = "no diagnostic";
            if (err) {
                uint64_t sz = doe_js_dx_blob_size(err);
                void *ptr = doe_js_dx_blob_data(err);
                if (ptr && sz > 0) diag.assign(static_cast<const char *>(ptr), static_cast<size_t>(sz));
                err->Release();
            }
            throw std::runtime_error("DXC cs_6_0: " + diag);
        }
        IDxcBlob *code = nullptr;
        HRESULT out_hr = doe_js_dx_compile_output(res, &code);
        if (FAILED(out_hr) || !code) throw_hresult("compile_output", FAILED(out_hr) ? out_hr : E_FAIL);
        uint64_t sz = doe_js_dx_blob_size(code);
        void *ptr = doe_js_dx_blob_data(code);
        napi_value ab = nullptr, ta = nullptr;
        void *dst = nullptr;
        napi_status st = napi_create_arraybuffer(c.env, static_cast<size_t>(sz), &dst, &ab);
        if (st == napi_ok && sz > 0 && ptr) std::memcpy(dst, ptr, static_cast<size_t>(sz));
        code->Release();
        res->Release();
        require(st == napi_ok, "failed to allocate DXIL buffer");
        napi_create_typedarray(c.env, napi_uint8_array, static_cast<size_t>(sz), ab, 0, &ta);
        return ta;
    } catch (...) {
        res->Release();
        throw;
    }
}

napi_value fn_sm6(Call &c) {
    auto *d = lookup<ID3D12Device>(c.ctx, get_u64(c.env, c.args[0]), Device, "invalid device");
    if (doe_js_dx_sm6(d) < 0) throw std::runtime_error("D3D12 device requires shader model 6.0 for DXC compute");
    return c.undef();
}

napi_value fn_create_root(Call &c) {
    auto *d = lookup<ID3D12Device>(c.ctx, get_u64(c.env, c.args[0]), Device, "invalid device");
    size_t byte_len = 0;
    const uint8_t *raw = get_bytes(c.env, c.args[1], &byte_len);
    const UINT count = static_cast<UINT>(byte_len / (3u * sizeof(uint32_t)));
    ID3DBlob *blob = nullptr;
    HRESULT hr = doe_js_dx_serialize_root(count ? reinterpret_cast<const UINT *>(raw) : nullptr, count, &blob);
    if (FAILED(hr) || !blob) throw_hresult("serialize_root", FAILED(hr) ? hr : E_FAIL);
    ID3D12RootSignature *root = nullptr;
    hr = doe_js_dx_root(d, blob, &root);
    blob->Release();
    if (FAILED(hr) || !root) throw_hresult("root", FAILED(hr) ? hr : E_FAIL);
    return c.id_val(insert(c.ctx, Root, root));
}

napi_value fn_create_pso(Call &c) {
    auto *d = lookup<ID3D12Device>(c.ctx, get_u64(c.env, c.args[0]), Device, "invalid device");
    auto *r = lookup<ID3D12RootSignature>(c.ctx, get_u64(c.env, c.args[1]), Root, "invalid root signature");
    size_t byte_len = 0;
    const uint8_t *code = get_bytes(c.env, c.args[2], &byte_len);
    ID3D12PipelineState *pso = nullptr;
    HRESULT hr = doe_js_dx_compute_pso(d, r, code, byte_len, &pso);
    if (FAILED(hr) || !pso) throw_hresult("compute_pso", FAILED(hr) ? hr : E_FAIL);
    return c.id_val(insert(c.ctx, Pso, pso));
}

napi_value fn_view_heap(Call &c) {
    auto *d = lookup<ID3D12Device>(c.ctx, get_u64(c.env, c.args[0]), Device, "invalid device");
    ID3D12DescriptorHeap *heap = nullptr;
    HRESULT hr = doe_js_dx_view_heap(d, get_u32(c.env, c.args[1]), &heap);
    if (FAILED(hr) || !heap) throw_hresult("view_heap", FAILED(hr) ? hr : E_FAIL);
    return c.id_val(insert(c.ctx, Heap, heap));
}

napi_value fn_view_stride(Call &c) {
    auto *d = lookup<ID3D12Device>(c.ctx, get_u64(c.env, c.args[0]), Device, "invalid device");
    return c.u32_val(doe_js_dx_view_stride(d));
}

napi_value fn_cpu_base(Call &c) {
    auto *h = lookup<ID3D12DescriptorHeap>(c.ctx, get_u64(c.env, c.args[0]), Heap, "invalid descriptor heap");
    return c.u64_val(doe_js_dx_cpu_base(h));
}

napi_value fn_gpu_base(Call &c) {
    auto *h = lookup<ID3D12DescriptorHeap>(c.ctx, get_u64(c.env, c.args[0]), Heap, "invalid descriptor heap");
    return c.u64_val(doe_js_dx_gpu_base(h));
}

napi_value fn_buffer_view(Call &c) {
    auto *d = lookup<ID3D12Device>(c.ctx, get_u64(c.env, c.args[0]), Device, "invalid device");
    auto *r = lookup<ID3D12Resource>(c.ctx, get_u64(c.env, c.args[1]), Resource, "invalid buffer");
    auto *h = lookup<ID3D12DescriptorHeap>(c.ctx, get_u64(c.env, c.args[5]), Heap, "invalid descriptor heap");
    const HRESULT hr = doe_js_dx_buffer_view(d, r, get_u32(c.env, c.args[2]), get_u64(c.env, c.args[3]),
                                             get_u32(c.env, c.args[4]), h, get_u32(c.env, c.args[6]));
    if (FAILED(hr)) throw_hresult("buffer view", hr);
    return c.undef();
}

napi_value fn_cbv(Call &c) {
    auto *d = lookup<ID3D12Device>(c.ctx, get_u64(c.env, c.args[0]), Device, "invalid device");
    auto *r = lookup<ID3D12Resource>(c.ctx, get_u64(c.env, c.args[1]), Resource, "invalid buffer");
    const HRESULT hr = doe_js_dx_cbv(d, r, get_u32(c.env, c.args[2]), get_u64(c.env, c.args[3]));
    if (FAILED(hr)) throw_hresult("CreateConstantBufferView", hr);
    return c.undef();
}

napi_value fn_srv(Call &c) {
    auto *d = lookup<ID3D12Device>(c.ctx, get_u64(c.env, c.args[0]), Device, "invalid device");
    auto *r = lookup<ID3D12Resource>(c.ctx, get_u64(c.env, c.args[1]), Resource, "invalid buffer");
    doe_js_dx_srv(d, r, get_u32(c.env, c.args[2]), get_u64(c.env, c.args[3]));
    return c.undef();
}

napi_value fn_uav(Call &c) {
    auto *d = lookup<ID3D12Device>(c.ctx, get_u64(c.env, c.args[0]), Device, "invalid device");
    auto *r = lookup<ID3D12Resource>(c.ctx, get_u64(c.env, c.args[1]), Resource, "invalid buffer");
    doe_js_dx_uav(d, r, get_u32(c.env, c.args[2]), get_u64(c.env, c.args[3]));
    return c.undef();
}

napi_value fn_set_root(Call &c) {
    auto *l = lookup<ID3D12GraphicsCommandList>(c.ctx, get_u64(c.env, c.args[0]), List, "invalid list");
    auto *r = lookup<ID3D12RootSignature>(c.ctx, get_u64(c.env, c.args[1]), Root, "invalid root");
    doe_js_dx_set_root(l, r);
    return c.undef();
}

napi_value fn_set_pso(Call &c) {
    auto *l = lookup<ID3D12GraphicsCommandList>(c.ctx, get_u64(c.env, c.args[0]), List, "invalid list");
    auto *p = lookup<ID3D12PipelineState>(c.ctx, get_u64(c.env, c.args[1]), Pso, "invalid pso");
    doe_js_dx_set_pso(l, p);
    return c.undef();
}

napi_value fn_set_heap(Call &c) {
    auto *l = lookup<ID3D12GraphicsCommandList>(c.ctx, get_u64(c.env, c.args[0]), List, "invalid list");
    auto *h = lookup<ID3D12DescriptorHeap>(c.ctx, get_u64(c.env, c.args[1]), Heap, "invalid heap");
    doe_js_dx_set_heap(l, h);
    return c.undef();
}

napi_value fn_set_table(Call &c) {
    auto *l = lookup<ID3D12GraphicsCommandList>(c.ctx, get_u64(c.env, c.args[0]), List, "invalid list");
    doe_js_dx_set_table(l, get_u64(c.env, c.args[1]));
    return c.undef();
}

napi_value fn_dispatch(Call &c) {
    auto *l = lookup<ID3D12GraphicsCommandList>(c.ctx, get_u64(c.env, c.args[0]), List, "invalid list");
    doe_js_dx_dispatch(l, get_u32(c.env, c.args[1]), get_u32(c.env, c.args[2]), get_u32(c.env, c.args[3]));
    return c.undef();
}

napi_value fn_uav_barrier(Call &c) {
    auto *l = lookup<ID3D12GraphicsCommandList>(c.ctx, get_u64(c.env, c.args[0]), List, "invalid list");
    auto *r = lookup<ID3D12Resource>(c.ctx, get_u64(c.env, c.args[1]), Resource, "invalid buffer");
    doe_js_dx_uav_barrier(l, r);
    return c.undef();
}

napi_value fn_close(Call &c) {
    c.ctx.closed = true;
    retire_native(&c.ctx);
    return c.undef();
}

struct Method {
    const char *name;
    size_t argc;
    napi_value (*fn)(Call &);
};

constexpr Method methods[] = {
    {"factory", 0, fn_factory},
    {"adapter", 2, fn_adapter},
    {"warp", 1, fn_warp},
    {"info", 1, fn_info},
    {"device", 1, fn_device},
    {"removed", 1, fn_removed},
    {"queue", 1, fn_queue},
    {"fence", 1, fn_fence},
    {"completed", 1, fn_completed},
    {"signal", 3, fn_signal},
    {"buffer", 5, fn_buffer},
    {"writeMapped", 2, fn_write_mapped},
    {"readMapped", 2, fn_read_mapped},
    {"allocator", 1, fn_allocator},
    {"list", 2, fn_list},
    {"barrier", 4, fn_barrier},
    {"copy", 6, fn_copy},
    {"end", 1, fn_end},
    {"execute", 2, fn_execute},
    {"release", 1, fn_release},
    {"openDXC", 1, fn_open_dxc},
    {"closeDXC", 0, fn_close_dxc},
    {"finalize", 3, fn_finalize},
    {"requireShaderModel", 1, fn_sm6},
    {"createRoot", 2, fn_create_root},
    {"createPSO", 3, fn_create_pso},
    {"createViewHeap", 2, fn_view_heap},
    {"viewStride", 1, fn_view_stride},
    {"cpuBase", 1, fn_cpu_base},
    {"gpuBase", 1, fn_gpu_base},
    {"bufferView", 7, fn_buffer_view},
    {"cbv", 4, fn_cbv},
    {"srv", 4, fn_srv},
    {"uav", 4, fn_uav},
    {"setRoot", 2, fn_set_root},
    {"setPSO", 2, fn_set_pso},
    {"setHeap", 2, fn_set_heap},
    {"setTable", 2, fn_set_table},
    {"dispatch", 4, fn_dispatch},
    {"uavBarrier", 2, fn_uav_barrier},
    {"close", 0, fn_close},
};

napi_value invoke(napi_env env, napi_callback_info info) {
    napi_value this_arg = nullptr;
    void *data = nullptr;
    size_t argc = 7;
    napi_value argv[7] = {};
    napi_get_cb_info(env, info, &argc, argv, &this_arg, &data);
    const auto *m = static_cast<const Method *>(data);
    bool tagged = false;
    Context *ctx = nullptr;
    if (napi_check_object_type_tag(env, this_arg, &transport_tag, &tagged) != napi_ok || !tagged ||
        napi_unwrap(env, this_arg, reinterpret_cast<void **>(&ctx)) != napi_ok || !ctx) {
        napi_throw_error(env, nullptr, "invalid D3D12 transport receiver");
        return nullptr;
    }
    if (ctx->closed && m->fn != fn_close) {
        napi_throw_error(env, nullptr, "D3D12 transport is closed");
        return nullptr;
    }
    if (argc < m->argc) {
        napi_throw_type_error(env, nullptr, "missing D3D12 transport arguments");
        return nullptr;
    }
    try {
        Call c{env, *ctx, argv};
        return m->fn(c);
    } catch (const NativeError &err) {
        napi_throw_error(env, err.code.empty() ? nullptr : err.code.c_str(), err.what());
        return nullptr;
    } catch (const std::exception &err) {
        napi_throw_error(env, nullptr, err.what());
        return nullptr;
    }
}

napi_value open(napi_env env, napi_callback_info) {
    napi_value host = nullptr;
    napi_create_object(env, &host);
    auto *ctx = new Context;
    if (napi_get_uv_event_loop(env, &ctx->loop) != napi_ok ||
        napi_add_async_cleanup_hook(
            env,
            [](napi_async_cleanup_hook_handle, void *state) {
                start_retirement(static_cast<Context *>(state));
            },
            ctx, &ctx->cleanup_hook) != napi_ok) {
        delete ctx;
        napi_throw_error(env, nullptr, "cannot initialize D3D12 transport cleanup");
        return nullptr;
    }
    napi_wrap(env, host, ctx, finalize_transport, nullptr, nullptr);
    napi_type_tag_object(env, host, &transport_tag);
    for (const auto &m : methods) {
        napi_value fn = nullptr;
        napi_create_function(env, m.name, NAPI_AUTO_LENGTH, invoke, const_cast<Method *>(&m), &fn);
        napi_set_named_property(env, host, m.name, fn);
    }
    return host;
}
} // namespace

NAPI_MODULE_INIT() {
    napi_value factory = nullptr;
    napi_create_function(env, "openTransport", NAPI_AUTO_LENGTH, open, nullptr, &factory);
    napi_set_named_property(env, exports, "openTransport", factory);
    return exports;
}
