/* SPDX-License-Identifier: MIT */
#include "d3d12_frontend.h"
#include "d3d12_code_cache.h"
#include "disk_entry.h"
#include "../../common/include/doe_sha256.h"
#include "../../shader/include/doe_shader_hlsl_profile.h"
#include <stdlib.h>
#include <string.h>
#if defined(_WIN32)
#include <wchar.h>

static native_failure loader_failure(DWORD code, const char *operation)
{
    doe_dx_error error = {.status = DOE_DX_UNAVAILABLE, .operation = operation};
    _Static_assert(sizeof(code) == sizeof(error.native_code), "Win32 native error width");
    memcpy(&error.native_code, &code, sizeof(code));
    return native_failure_d3d12(error.status, &error);
}

static native_failure compiler_path(bool fxc,char **out)
{
    /* Dependency lookup is relative to this provider image, never ambient
     * current-directory/PATH search or a fallback compiler selection. The
     * borrowed module is protected by the ordinary executing provider call. */
    static const WCHAR provider_address;
    HMODULE image = NULL;
    if (!GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS |
        GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT, &provider_address, &image))
        return loader_failure(GetLastError(), "GetModuleHandleExW.DXC");
    WCHAR path[32768];
    DWORD length = GetModuleFileNameW(image, path, (DWORD)(sizeof(path) / sizeof(*path)));
    if (!length || length >= sizeof(path) / sizeof(*path))
        return loader_failure(length ? ERROR_INSUFFICIENT_BUFFER : GetLastError(), "GetModuleFileNameW.DXC");
    WCHAR *slash = wcsrchr(path, L'\\');
    WCHAR *forward = wcsrchr(path, L'/');
    if (forward && (!slash || forward > slash)) slash = forward;
    const WCHAR *filename = fxc ? L"d3dcompiler_47.dll" : L"dxcompiler.dll";
    const size_t filename_units = wcslen(filename)+1u;
    size_t prefix = slash ? (size_t)(slash - path) + 1 : 0;
    if (!prefix || prefix > sizeof(path) / sizeof(*path) - filename_units)
        return loader_failure(ERROR_BAD_PATHNAME, "provider.DXC.path");
    memcpy(path + prefix, filename, filename_units*sizeof(*filename));
    int size = WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, path, -1, NULL, 0, NULL, NULL);
    if (size <= 0) return loader_failure(GetLastError(), "WideCharToMultiByte.DXC.size");
    char *utf8 = malloc((size_t)size);
    if (!utf8) return native_failure_status(NATIVE_OUT_OF_MEMORY);
    if (WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, path, -1, utf8, size, NULL, NULL) != size) {
        native_failure failure = loader_failure(GetLastError(), "WideCharToMultiByte.DXC.path");
        free(utf8);
        return failure;
    }
    *out = utf8;
    return native_failure_status(NATIVE_OK);
}
#endif

#if defined(_WIN32)
/* The backend keeps one module reference per selected compiler for its whole
 * lifetime, so pipeline creation stops unloading and reloading it. Concurrent
 * first callers race only to publish; the loser drops its own reference. */
static native_failure retain_compiler(native_backend *backend,bool fxc,const char *path)
{
    struct doe_dx_shader_compiler *_Atomic *slot = &backend->value.d3d12.compilers[fxc ? 0 : 1];
    if (atomic_load(slot)) return native_failure_status(NATIVE_OK);
    doe_dx_shader_compiler *retained = NULL;
    doe_dx_shader_error error = {0};
    doe_dx_status status = doe_dx_shader_compiler_retain(path,fxc,&retained,&error);
    doe_dx_error native = {status, error.native_code, error.operation};
    if (status != DOE_DX_OK) return native_failure_d3d12(status,&native);
    doe_dx_shader_compiler *expected = NULL;
    if (!atomic_compare_exchange_strong(slot,&expected,retained)) doe_dx_shader_compiler_release(retained);
    return native_failure_status(NATIVE_OK);
}
/* FXC [0] and DXC [1]. Every stored stage names both, because DXC also gets what FXC refuses. */
struct native_d3d12_compiler_files {
    uint8_t identity[2][DOE_DX_COMPILER_IDENTITY_BYTES];
};
static const struct native_d3d12_compiler_files *compiler_files(native_backend *backend)
{
    struct native_d3d12_compiler_files *_Atomic *slot = &backend->value.d3d12.compiler_files;
    struct native_d3d12_compiler_files *files = atomic_load(slot), *expected = NULL;
    if (files) return files;
    files = calloc(1,sizeof(*files));
    bool known = files != NULL;
    for (size_t i = 0; known && i < 2; ++i) {
        char *path = NULL;
        known = compiler_path(i == 0,&path).status == NATIVE_OK && doe_dx_shader_module_identity(path,files->identity[i]);
        free(path);
    }
    if (known && atomic_compare_exchange_strong(slot,&expected,files)) return files;
    free(files);
    return expected; /* Another thread's, or NULL: nothing is stored then. */
}
/* False if a file was replaced between its first look and its loading. */
static bool compiled_by(native_backend *backend,const struct native_d3d12_compiler_files *files)
{
    for (size_t i = 0; i < 2; ++i) {
        const doe_dx_shader_compiler *loaded = atomic_load(&backend->value.d3d12.compilers[i]);
        uint8_t identity[DOE_DX_COMPILER_IDENTITY_BYTES];
        if (loaded && (!doe_dx_shader_compiler_identity(loaded,identity) ||
            memcmp(identity,files->identity[i],sizeof(identity)))) return false;
    }
    return true;
}
static void stored_key(const native_stage *stage,const struct native_d3d12_compiler_files *files,
    const uint8_t code[NATIVE_CODE_KEY_BYTES],uint8_t key[NATIVE_DISK_KEY_BYTES])
{
    uint8_t all[sizeof(stage->image_identity) + sizeof(files->identity) + NATIVE_CODE_KEY_BYTES];
    memcpy(all,stage->image_identity,sizeof(stage->image_identity));
    memcpy(all + sizeof(stage->image_identity),files->identity,sizeof(files->identity));
    memcpy(all + sizeof(stage->image_identity) + sizeof(files->identity),code,NATIVE_CODE_KEY_BYTES);
    doe_common_sha256(all,sizeof(all),key);
}
static doe_dx_shader *stored_code(const uint8_t key[NATIVE_DISK_KEY_BYTES])
{
    const uint8_t *content = NULL;
    size_t size = 0;
    uint8_t *entry = native_disk_entry_read(key,&content,&size);
    doe_dx_shader *shader = entry ? doe_dx_shader_from_bytes(content,size) : NULL;
    free(entry);
    return shader;
}
/* The key of one compiled stage in the embedder's store, and the build in that key. */
typedef struct native_code_blob {
    uint8_t build[32], key[NATIVE_DISK_KEY_BYTES];
} native_code_blob;
static bool code_blobs(native_device *device,native_code_blob *blob)
{
    native_lock(device);
    memcpy(blob->build,device->build_identity,sizeof(blob->build));
    const bool usable = !device->destroyed && device->pipeline_blobs.load != NULL;
    native_unlock(device);
    return usable;
}
static void code_blob_key(native_code_blob *blob,const struct native_d3d12_compiler_files *files,
    const uint8_t code[NATIVE_CODE_KEY_BYTES])
{
    static const char domain[] = "doe.c.d3d12.shader-code-blob.v1";
    uint8_t all[sizeof(domain) + sizeof(blob->build) + sizeof(files->identity) + NATIVE_CODE_KEY_BYTES], *next = all;
    memcpy(next,domain,sizeof(domain)); next += sizeof(domain);
    memcpy(next,blob->build,sizeof(blob->build)); next += sizeof(blob->build);
    memcpy(next,files->identity,sizeof(files->identity)); next += sizeof(files->identity);
    memcpy(next,code,NATIVE_CODE_KEY_BYTES);
    doe_common_sha256(all,sizeof(all),blob->key);
}
static doe_dx_shader *code_blob_load(native_device *device,const native_code_blob *blob)
{
    native_blob loaded = {0};
    native_blob_load(device,blob->key,sizeof(blob->key),native_receive_blob,&loaded);
    size_t size = 0;
    const uint8_t *content = loaded.bytes ? native_disk_entry_content(loaded.bytes,loaded.size,blob->key,&size) : NULL;
    doe_dx_shader *shader = content ? doe_dx_shader_from_bytes(content,size) : NULL;
    free(loaded.bytes);
    return shader;
}
/* Everything that decides what a compiler makes of a stage. */
static bool code_key(const doe_dx_shader_options *options,const doe_dx_shader_projection *projection,
    const doe_dx_shader_requirements *requirements,uint8_t key[NATIVE_CODE_KEY_BYTES])
{
    const uint32_t words[] = {(uint32_t)options->stage,options->has_entry_index,options->entry_index,
        projection != NULL,projection ? projection->interstage_mask : 0,projection ? projection->snorm10_mask : 0,
        requirements->shader_model,requirements->flags};
    const size_t name = strlen(options->entry) + 1;
    if (options->source_size > SIZE_MAX - sizeof(words) - name) return false;
    uint8_t *bytes = malloc(sizeof(words) + name + options->source_size);
    if (!bytes) return false;
    memcpy(bytes,words,sizeof(words));
    memcpy(bytes + sizeof(words),options->entry,name);
    memcpy(bytes + sizeof(words) + name,options->source,options->source_size);
    doe_common_sha256(bytes,sizeof(words) + name + options->source_size,key);
    free(bytes);
    return true;
}
/* Shader model 5.1 selects FXC, any other DXC. *status tells a refused text from every other failure. */
static native_failure compile_model(native_backend *backend,doe_dx_shader_options options,
    const doe_dx_shader_projection *projection,doe_dx_shader_requirements requirements,
    doe_dx_status *status,doe_dx_shader **out)
{
    const bool fxc = requirements.shader_model == 501u;
    char *path = NULL;
    *status = DOE_DX_UNAVAILABLE;
    native_failure failure = compiler_path(fxc,&path);
    if (failure.status != NATIVE_OK) return failure;
    failure = retain_compiler(backend,fxc,path);
    if (failure.status == NATIVE_OK) {
        doe_dx_shader_error error = {0};
        options.compiler_module_path = path;
        *status = doe_dx_shader_compile_required(&options,projection,&requirements,out,&error);
        doe_dx_error native = {*status, error.native_code, error.operation};
        failure = native_failure_d3d12(*status, &native);
        if (*status != DOE_DX_OK) {
            size_t size = error.message_size < sizeof(failure.message) - 1 ?
                error.message_size : sizeof(failure.message) - 1;
            memcpy(failure.message, error.message, size);
            failure.message[size] = 0;
        }
    }
    free(path);
    return failure;
}
#endif

static native_failure compile_stage(native_device *device,const native_stage *stage,
    const doe_dx_shader_projection *projection,doe_dx_shader **out)
{
    if (!device) return native_failure_status(NATIVE_INVALID_ARGUMENT);
    if (!stage || !stage->entry || !out) return native_failure_status(NATIVE_INVALID_ARGUMENT);
    if (projection && stage->entry->stage!=DOE_COMPILER_STAGE_VERTEX)
        return native_failure_status(NATIVE_INVALID_ARGUMENT);
#if defined(_WIN32)
    native_backend *backend = &device->backend;
    const doe_shader_view *view = &stage->view;
    if (view->target != DOE_SHADER_HLSL || view->target_language_version != 600 ||
        !view->text || !view->text_size || !view->entries || (!stage->imported && !view->hlsl_entries)) return native_failure_status(NATIVE_INVALID_ARGUMENT);
    size_t selected=SIZE_MAX;
    for (size_t i=0;i<view->counts.entries;++i) if (&view->entries[i]==stage->entry) selected=i;
    if (selected==SIZE_MAX) return native_failure_status(NATIVE_INVALID_ARGUMENT);
    const DoeCompilerHlslEntryV11 *entry = NULL;
    for (size_t i = 0; i < view->hlsl_entry_count; ++i) {
        if (view->hlsl_entries[i].entry_index != selected) continue;
        if (entry) return native_failure_status(NATIVE_INVALID_ARGUMENT);
        entry = &view->hlsl_entries[i];
    }
    if (!stage->imported && (!entry || entry->stage != stage->entry->stage ||
        (entry->flags & ~(DOE_COMPILER_HLSL_ENTRY_NATIVE16 | DOE_COMPILER_HLSL_ENTRY_RAW_STORAGE | DOE_COMPILER_HLSL_ENTRY_WAVES | DOE_COMPILER_HLSL_ENTRY_WAVE_COUNTER | DOE_COMPILER_HLSL_ENTRY_ARRAY_VIEWS | DOE_COMPILER_HLSL_ENTRY_DRAW_OFFSETS | DOE_COMPILER_HLSL_ENTRY_STORAGE_SIZES | DOE_COMPILER_HLSL_ENTRY_WRITE_MARKS)) ||
        !memchr(entry->name, 0, sizeof(entry->name)))) return native_failure_status(NATIVE_UNSUPPORTED);
    doe_dx_shader_stage target;
    switch (stage->entry->stage) {
    case DOE_COMPILER_STAGE_COMPUTE: target=DOE_DX_SHADER_COMPUTE; break;
    case DOE_COMPILER_STAGE_VERTEX: target=DOE_DX_SHADER_VERTEX; break;
    case DOE_COMPILER_STAGE_FRAGMENT: target=DOE_DX_SHADER_FRAGMENT; break;
    default: return native_failure_status(NATIVE_UNSUPPORTED);
    }
    const bool native16 = !stage->imported && (entry->flags & DOE_COMPILER_HLSL_ENTRY_NATIVE16) != 0;
    uint32_t model = native16 ? 620u : 600u;
    DoeCompilerHlslProfileV19 profile;
    if (!stage->imported && doe_shader_hlsl_profile(stage->compiled,&profile)) {
        if (profile.entry_index != selected || profile.stage != stage->entry->stage)
            return native_failure_status(NATIVE_UNSUPPORTED);
        model = profile.shader_model;
    }
    const doe_dx_shader_options options = {
        .source = view->text, .source_size = view->text_size, .entry = stage->imported ? stage->name : entry->name,
        .stage = target, .has_entry_index = !stage->imported, .entry_index = entry ? entry->entry_index : 0};
    const doe_dx_shader_requirements requirements = {.shader_model = model,
        .flags = native16 ? DOE_DX_SHADER_NATIVE16 : 0u};
    /* An imported shader has no branch that decodes the bits of a snorm10-10-10-2 input. */
    if (stage->imported && projection && projection->snorm10_mask) return native_failure_status(NATIVE_UNSUPPORTED);
    const doe_dx_shader_projection *selected_projection = stage->imported ? NULL : projection;
    uint8_t key[NATIVE_CODE_KEY_BYTES];
    const bool keyed = code_key(&options,selected_projection,&requirements,key);
    native_code_cache *cache = keyed ? backend->value.d3d12.code : NULL;
    doe_dx_shader *known = native_code_cache_find(cache,key);
    if (known) {
        *out = known;
        return native_failure_status(NATIVE_OK);
    }
    native_code_blob blob;
    const bool blobs = keyed && code_blobs(device,&blob);
    const struct native_d3d12_compiler_files *files = blobs || (keyed && stage->persistent) ? compiler_files(backend) : NULL;
    uint8_t disk_key[NATIVE_DISK_KEY_BYTES];
    size_t bytes = 0;
    if (files && stage->persistent) {
        stored_key(stage,files,key,disk_key);
        known = stored_code(disk_key);
    }
    if (files && blobs && !known) {
        code_blob_key(&blob,files,key);
        known = code_blob_load(device,&blob);
    }
    if (known) {
        (void)doe_dx_shader_bytes(known,&bytes);
        native_code_cache_add(cache,key,known,bytes);
        *out = known;
        return native_failure_status(NATIVE_OK);
    }
    doe_dx_status status = DOE_DX_OK;
    native_failure failure = compile_model(backend,options,selected_projection,requirements,&status,out);
    /* The profile cannot foresee every FXC warning, and FXC's warnings are errors
     * here. DXC takes the same text, so what FXC refuses is compiled with DXC. */
    if (model == 501u && status == DOE_DX_INVALID_ARGUMENT)
        failure = compile_model(backend,options,selected_projection,
            (doe_dx_shader_requirements){.shader_model = 600u},&status,out);
    /* These exact target bytes/options were produced by the provider after
     * WGSL validation. Rejected compiler input is a provider/compiler failure,
     * not a second diagnosis of invalid application WGSL. Keep its first detail. */
    if (status == DOE_DX_INVALID_ARGUMENT && !stage->imported) failure.status = NATIVE_FAILURE;
    if (failure.status == NATIVE_OK) {
        const uint8_t *code = doe_dx_shader_bytes(*out,&bytes);
        native_code_cache_add(cache,key,*out,bytes);
        if (files && doe_dx_shader_container(code,bytes) && compiled_by(backend,files)) {
            if (stage->persistent) native_disk_entry_write(disk_key,code,bytes);
            size_t length = 0;
            uint8_t *made = blobs ? native_disk_entry_make(blob.key,code,bytes,&length) : NULL;
            if (made) native_blob_publisher_submit_bytes(device,made,length,blob.key);
        }
    }
    return failure;
#else
    (void)stage;
    (void)projection;
    (void)out;
    return native_failure_status(NATIVE_UNAVAILABLE);
#endif
}

native_failure native_d3d12_retain_compute_compiler(native_backend *backend)
{
    if (!backend) return native_failure_status(NATIVE_INVALID_ARGUMENT);
#if defined(_WIN32)
    char *path = NULL;
    native_failure failure = compiler_path(true,&path);
    if (failure.status == NATIVE_OK) failure = retain_compiler(backend,true,path);
    free(path);
    return failure;
#else
    return native_failure_status(NATIVE_UNAVAILABLE);
#endif
}

native_failure native_d3d12_compile_stage(native_device *device,const native_stage *stage,doe_dx_shader **out)
{
    return compile_stage(device,stage,NULL,out);
}

native_failure native_d3d12_compile_vertex(native_device *device,const native_stage *stage,
    const doe_dx_shader_projection *projection,doe_dx_shader **out)
{
    if (!projection || !stage || !stage->entry || stage->entry->stage!=DOE_COMPILER_STAGE_VERTEX)
        return native_failure_status(NATIVE_INVALID_ARGUMENT);
    return compile_stage(device,stage,projection,out);
}

native_failure native_d3d12_compile_compute(native_device *device,const native_stage *stage,doe_dx_shader **out)
{
    if (!stage || !stage->entry || stage->entry->stage!=DOE_COMPILER_STAGE_COMPUTE)
        return native_failure_status(NATIVE_INVALID_ARGUMENT);
    return native_d3d12_compile_stage(device,stage,out);
}

void native_d3d12_compiler_release(doe_dx_shader *shader)
{
#if defined(_WIN32)
    doe_dx_shader_release(shader);
#else
    (void)shader;
#endif
}
