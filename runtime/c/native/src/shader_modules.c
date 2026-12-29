/* SPDX-License-Identifier: MIT */
#include "internal.h"
#include "program_journal.h"
#include <stdlib.h>
#include <string.h>

static void *shader_allocate(void *userdata, size_t size, size_t alignment)
{
    return native_allocate(userdata, NULL, size, alignment);
}
static void shader_deallocate(void *userdata, void *memory, size_t size, size_t alignment)
{
    native_deallocate(userdata, NULL, memory, size, alignment);
}
static void release_shader(void *userdata, void *handle)
{
    (void)userdata;
    native_shader *payload = handle;
    free(payload->messages);
    doe_shader_diagnostics_release(&payload->failure_notices);
    doe_shader_release(payload->module);
    native_shader_import_dispose(&payload->imported);
    free(payload);
}

uint32_t native_shader_semantic_flags(void)
{
    /* Raw uniform lowering supplies natural WGSL layout on every composed
     * target without requiring a backend layout extension. This exact policy
     * also owns language-feature reporting; standalone defaults stay conservative. */
    return DOE_COMPILER_CORE_BINDING_NUMBERS | DOE_COMPILER_UNIFORM_BUFFER_STANDARD_LAYOUT | DOE_COMPILER_DISABLE_F16 | DOE_COMPILER_DISABLE_SUBGROUPS |
        DOE_COMPILER_DISABLE_CLIP_DISTANCES | DOE_COMPILER_DISABLE_PRIMITIVE_INDEX |
        DOE_COMPILER_DISABLE_DUAL_SOURCE_BLENDING;
}

/* What the driver's FragCoord has at the center of the pixel in a shader that runs
 * per sample. Measured with Mesa 24.2 on Intel and in software and with NVIDIA's own
 * driver 540. RADV on AMD has depth and 1/w at the sample, and so has every driver
 * that is not listed, as far as we know. */
static uint32_t position_flags(uint32_t driver)
{
    enum { DRIVER_NVIDIA = 4, DRIVER_INTEL_MESA = 6, DRIVER_LLVMPIPE = 13 }; /* VkDriverId */
    if (driver == DRIVER_NVIDIA || driver == DRIVER_INTEL_MESA)
        return DOE_COMPILER_DEPTH_AT_CENTER | DOE_COMPILER_W_AT_CENTER;
    return driver == DRIVER_LLVMPIPE ? DOE_COMPILER_W_AT_CENTER : 0;
}

static doe_shader_options shader_options(doe_shader_target target, size_t source_size)
{
    /* Source storage follows the supplied span within the compiler's uint32
     * representation. Semantic pools are initial workspace sizes, not language
     * limits: only explicit compiler pool reports authorize checked growth. */
    static const char identity[] = "doe-c-native-immutable-shader-v1";
    doe_shader_options options = {
        .target=target,.semantic_flags=native_shader_semantic_flags(),.grow_pools=true,
        .allocator = {NULL, shader_allocate, shader_deallocate},
        .capacities = {
            .typed = {.source_bytes=source_size > 65536 ? source_size : 65536, .tokens=8192, .statements=2048, .expressions=8192,
                .types=512, .members=1024, .resources=128, .access_steps=8192,
                .constants=1024, .constant_edges=4096, .ir_instructions=32768,
                .ir_operands=32768, .target_declarations=4096, .traversal_items=193,
                .words=131072, .expression_depth=64, .control_depth=32, .type_syntax_depth=64},
            .entries=64, .entry_inputs=256, .entry_references=8192},
        .selection = {.mode=DOE_COMPILER_SELECT_NONE},
        .interface_attributes=4096, .stage_interfaces=1024, .sampling_pairs=32768,
        .compiler_identity=identity, .compiler_identity_size=sizeof(identity)-1
    };
    return options;
}

doe_shader_status native_compile_shader_target(doe_shader_target target, const char *source, size_t size,
    doe_shader **out, doe_shader_error *error)
{
    const doe_shader_options options = shader_options(target, size);
    return doe_shader_create(&options, source, size, out, error);
}

doe_shader_status native_compile_shader(const char *source, size_t size, doe_shader **out, doe_shader_error *error)
{
    return native_compile_shader_target(DOE_SHADER_SPIRV,source,size,out,error);
}

doe_shader_status native_check_shader_module(doe_shader_target target, const char *source, size_t size,
    doe_shader_error *error)
{
    /* The same whole-module validation and emission createShaderModule runs. */
    const doe_shader_options options = shader_options(target, size);
    doe_shader *module = NULL;
    doe_shader_status status = doe_shader_create_module(&options,options.capacities.typed.expressions,
        source,size,&module,error);
    if (module) doe_shader_release(module);
    return status;
}

/* The native ABI projection borrows message text from the immutable module or
 * retained pre-fatal notices; the shader resource lease pins both through callbacks. */
static bool prepare_compilation_messages(native_shader *payload, doe_shader_status status)
{
    size_t count = 0;
    const DoeCompilerNoticeV18 *notices = status == DOE_SHADER_OK ?
        doe_shader_get_diagnostics(payload->module, &count) : payload->failure_notices.notices;
    if (status != DOE_SHADER_OK) count = payload->failure_notices.count;
    if (!count) return true;
    const size_t total = status == DOE_SHADER_OK ? count : count + 1u;
    if (!notices || total < count || total > SIZE_MAX / sizeof(*payload->messages)) return false;
    payload->messages = calloc(total, sizeof(*payload->messages));
    if (!payload->messages) return false;
    for (size_t i = 0; i < count; i++) {
        const DoeCompilerNoticeV18 *notice = &notices[i];
        WGPUCompilationMessageType type = notice->severity == DOE_COMPILER_DIAGNOSTIC_INFO ?
            WGPUCompilationMessageType_Info : WGPUCompilationMessageType_Warning;
        payload->messages[i] = (WGPUCompilationMessage){.message=native_string(notice->message),
            .type=type, .lineNum=notice->line, .linePos=notice->column,
            .offset=notice->offset, .length=notice->length};
    }
    if (status != DOE_SHADER_OK) {
        if (!payload->error.diagnostic.message[0])
            memcpy(payload->error.diagnostic.message, "C shader validation failed", sizeof("C shader validation failed"));
        const DoeCompilerDiagnostic *diagnostic = &payload->error.diagnostic;
        payload->messages[count] = (WGPUCompilationMessage){.message=native_string(diagnostic->message),
            .type=WGPUCompilationMessageType_Error, .lineNum=diagnostic->line,
            .linePos=diagnostic->column, .offset=diagnostic->offset};
    }
    payload->message_count = total;
    return true;
}

static WGPUShaderModule publish_shader(native_device *device,const WGPUShaderModuleDescriptor *descriptor,
    native_shader *payload,doe_shader_status status)
{
    if (status != DOE_SHADER_OK && !payload->error.diagnostic.message[0])
        memcpy(payload->error.diagnostic.message, "C shader validation failed", sizeof("C shader validation failed"));
    doe_resource_shader *shader = NULL;
    native_lock(device);
    doe_resource_status created = doe_resource_shader_create(&device->resources,
        (doe_resource_native){payload, NULL, release_shader}, &shader);
    native_unlock(device);
    if (created != DOE_RESOURCE_OK) {
        release_shader(NULL, payload);
        native_error(device, native_resource_error(created), "shader resource creation failed");
    } else {
        native_label(device, shader, descriptor->label);
        if (status != DOE_SHADER_OK)
            native_error(device, status == DOE_SHADER_OUT_OF_MEMORY ? WGPUErrorType_OutOfMemory : WGPUErrorType_Validation,
                payload->error.diagnostic.message);
    }
    return (WGPUShaderModule)shader;
}
static WGPUShaderModule create_shader_module(native_device *device, const WGPUShaderModuleDescriptor *descriptor)
{
    if (!descriptor || !descriptor->nextInChain || descriptor->nextInChain->next) {
        native_error(device,WGPUErrorType_Validation,"shader module requires one source chain");
        return NULL;
    }
    const WGPUSType kind=descriptor->nextInChain->sType;
    if (kind != WGPUSType_ShaderSourceWGSL) {
        if (kind != WGPUSType_ShaderSourceSPIRV && kind != DOE_NATIVE_STYPE_SHADER_SOURCE_MSL &&
            kind != DOE_NATIVE_STYPE_SHADER_SOURCE_HLSL) {
            native_error(device,WGPUErrorType_Validation,"unsupported shader source chain");
            return NULL;
        }
        native_shader *payload=calloc(1,sizeof(*payload));
        if (!payload) {
            native_error(device,WGPUErrorType_OutOfMemory,"shader payload allocation failed");
            return NULL;
        }
        doe_shader_status status=native_shader_import_create(device,descriptor->nextInChain,&payload->imported,&payload->error);
        return publish_shader(device,descriptor,payload,status);
    }
    const WGPUShaderSourceWGSL *source = (const WGPUShaderSourceWGSL *)descriptor->nextInChain;
    size_t size;
    if (!native_string_size(source->code, &size) || size >= UINT32_MAX) {
        native_error(device, WGPUErrorType_Validation, "WGSL source exceeds compiler address representation");
        return NULL;
    }
    native_shader *payload = calloc(1, sizeof(*payload));
    if (!payload) {
        native_error(device, WGPUErrorType_OutOfMemory, "shader payload allocation failed");
        return NULL;
    }
    if (device->backend.kind == WGPUBackendType_Vulkan && native_journal_enabled())
        native_journal_source(payload, source->code.data, size);
    doe_shader_target target = device->backend.kind == WGPUBackendType_Metal ? DOE_SHADER_METAL :
        device->backend.kind == WGPUBackendType_D3D12 ? DOE_SHADER_HLSL : DOE_SHADER_SPIRV;
    doe_shader_options options = shader_options(target, size);
    if (native_feature_enabled(device, WGPUFeatureName_ShaderF16))
        options.semantic_flags &= ~DOE_COMPILER_DISABLE_F16;
    if (native_feature_enabled(device, WGPUFeatureName_Subgroups))
        options.semantic_flags &= ~DOE_COMPILER_DISABLE_SUBGROUPS;
    if (native_feature_enabled(device, WGPUFeatureName_ClipDistances))
        options.semantic_flags &= ~DOE_COMPILER_DISABLE_CLIP_DISTANCES;
    if (native_feature_enabled(device, WGPUFeatureName_PrimitiveIndex))
        options.semantic_flags &= ~DOE_COMPILER_DISABLE_PRIMITIVE_INDEX;
    if (native_feature_enabled(device, WGPUFeatureName_DualSourceBlending))
        options.semantic_flags &= ~DOE_COMPILER_DISABLE_DUAL_SOURCE_BLENDING;
    /* An enabled robustBufferAccess2 bounds every buffer access by its binding,
     * so SPIR-V runtime-tail indices need no OpArrayLength clamp (doe_vk.h). */
    if (target == DOE_SHADER_SPIRV && device->backend.kind == WGPUBackendType_Vulkan &&
        device->backend.value.vulkan.caps.robust_buffer_access2)
        options.semantic_flags |= DOE_COMPILER_BOUNDED_BUFFER_ACCESS;
    if (target == DOE_SHADER_SPIRV && device->backend.kind == WGPUBackendType_Vulkan)
        options.semantic_flags |= position_flags(device->backend.value.vulkan.caps.driver_id);
    native_lock(device);
    /* Write marks are fixed before the first module (snapshot.c). */
    device->shader_created = true;
    if (device->write_marks && (target == DOE_SHADER_SPIRV || target == DOE_SHADER_HLSL))
        options.semantic_flags |= DOE_COMPILER_WRITE_MARKS;
    payload->module = native_shader_cache_module(&device->shaders,&options,source->code.data,size);
    native_unlock(device);
    doe_shader_status status = payload->module ? DOE_SHADER_OK :
        doe_shader_create_module_diagnostics(&options,options.capacities.typed.expressions,
            source->code.data,size,&payload->module,&payload->error,&payload->failure_notices);
    if (status == DOE_SHADER_OK) {
        native_lock(device);
        doe_shader *displaced = native_shader_cache_insert(&device->shaders,payload->module);
        native_unlock(device);
        doe_shader_release(displaced);
    }
    if (!prepare_compilation_messages(payload, status)) {
        release_shader(NULL, payload);
        native_error(device, WGPUErrorType_OutOfMemory, "shader compilation messages allocation failed");
        return NULL;
    }
    return publish_shader(device,descriptor,payload,status);
}

WGPUShaderModule wgpuDeviceCreateShaderModule(WGPUDevice handle, const WGPUShaderModuleDescriptor *descriptor)
{
    native_device *device = (native_device *)handle;
    if (!device) return NULL;
    if (native_device_dead(device)) return native_lost_shader(device, (descriptor ? descriptor->label : (WGPUStringView){NULL, 0}));
    native_device_retain(device);
    WGPUShaderModule shader = create_shader_module(device,descriptor);
    native_device_release(device);
    return shader;
}
void wgpuShaderModuleAddRef(WGPUShaderModule shader) { doe_resource_shader_retain((doe_resource_shader *)shader); }
void wgpuShaderModuleRelease(WGPUShaderModule shader) { doe_resource_shader_release((doe_resource_shader *)shader); }
