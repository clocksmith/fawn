/* SPDX-License-Identifier: MIT
 * WebGPU limits. Adapter limits are backend facts intersected with the bounds
 * this frontend enforces and executes; device limits resolve requiredLimits
 * against them and the WebGPU defaults. https://gpuweb.github.io/gpuweb/#limits */
#include "internal.h"
#include "../../backends/d3d12/include/doe_d3d12_dynamic.h"
#include "../../backends/d3d12/include/doe_d3d12_mesh.h"
#include "d3d12_frontend.h"
#include "../../backends/d3d12/include/doe_d3d12_render.h"
#include "../../backends/d3d12/include/doe_d3d12_texture.h"
#include <stddef.h>

typedef struct limit_field {
    size_t offset;
    bool wide;      /* uint64_t field, otherwise uint32_t. */
    bool alignment; /* Smaller is better; otherwise larger is better. */
    uint64_t fallback;
} limit_field;

#define LIMIT32(name, value) {offsetof(WGPULimits, name), false, false, value}
#define LIMIT64(name, value) {offsetof(WGPULimits, name), true, false, value}
#define ALIGNMENT(name, value) {offsetof(WGPULimits, name), false, true, value}

enum { GROUP_VERTEX_BUDGET = 24 };
enum { LARGEST_TEXEL_BYTES = 16 }; /* A color attachment of four 32-bit components. */

/* WebGPU core defaults (https://gpuweb.github.io/gpuweb/#limits), including
 * maxImmediateSize 64, backed by shared immediate validation and target lowering.
 * Adapters below this envelope must not infer core support from these defaults. */
static const limit_field fields[] = {
    LIMIT32(maxTextureDimension1D, 8192), LIMIT32(maxTextureDimension2D, 8192),
    LIMIT32(maxTextureDimension3D, 2048), LIMIT32(maxTextureArrayLayers, 256),
    LIMIT32(maxBindGroups, 4), LIMIT32(maxBindGroupsPlusVertexBuffers, GROUP_VERTEX_BUDGET),
    LIMIT32(maxBindingsPerBindGroup, 1000),
    LIMIT32(maxDynamicUniformBuffersPerPipelineLayout, 8), LIMIT32(maxDynamicStorageBuffersPerPipelineLayout, 4),
    LIMIT32(maxSampledTexturesPerShaderStage, 16), LIMIT32(maxSamplersPerShaderStage, 16),
    LIMIT32(maxStorageBuffersPerShaderStage, 8), LIMIT32(maxStorageTexturesPerShaderStage, 4),
    LIMIT32(maxUniformBuffersPerShaderStage, 12),
    LIMIT64(maxUniformBufferBindingSize, 65536), LIMIT64(maxStorageBufferBindingSize, 134217728),
    ALIGNMENT(minUniformBufferOffsetAlignment, 256), ALIGNMENT(minStorageBufferOffsetAlignment, 256),
    LIMIT32(maxVertexBuffers, 8), LIMIT64(maxBufferSize, 268435456), LIMIT32(maxVertexAttributes, 16),
    LIMIT32(maxVertexBufferArrayStride, 2048), LIMIT32(maxInterStageShaderVariables, 16),
    LIMIT32(maxColorAttachments, 8), LIMIT32(maxColorAttachmentBytesPerSample, 32),
    LIMIT32(maxComputeWorkgroupStorageSize, 16384), LIMIT32(maxComputeInvocationsPerWorkgroup, 256),
    LIMIT32(maxComputeWorkgroupSizeX, 256), LIMIT32(maxComputeWorkgroupSizeY, 256),
    LIMIT32(maxComputeWorkgroupSizeZ, 64), LIMIT32(maxComputeWorkgroupsPerDimension, 65535),
    LIMIT32(maxImmediateSize, 64),
};

static uint64_t field_get(const WGPULimits *limits, const limit_field *field)
{
    const unsigned char *base = (const unsigned char *)limits + field->offset;
    return field->wide ? *(const uint64_t *)(const void *)base : *(const uint32_t *)(const void *)base;
}

static void field_set(WGPULimits *limits, const limit_field *field, uint64_t value)
{
    unsigned char *base = (unsigned char *)limits + field->offset;
    if (field->wide) *(uint64_t *)(void *)base = value;
    else *(uint32_t *)(void *)base = (uint32_t)value;
}

static bool better(const limit_field *field, uint64_t a, uint64_t b)
{
    return field->alignment ? a < b : a > b;
}

static uint32_t min32(uint32_t a, uint32_t b) { return a < b ? a : b; }
static uint64_t min64(uint64_t a, uint64_t b) { return a < b ? a : b; }
static uint32_t max32(uint32_t a, uint32_t b) { return a > b ? a : b; }
/* WebGPU requires the buffer offset alignment limits to be at least 32. */
enum { MIN_OFFSET_ALIGNMENT = 32 };

/* Per-stage binding counts this frontend's pipeline storage holds for two
 * stages; Vulkan's own per-stage descriptor limits are larger on both
 * reference drivers and still bound the result. */
enum {
    SAMPLED_PER_STAGE = 16, SAMPLERS_PER_STAGE = 16, STORAGE_BUFFERS_PER_STAGE = 8,
    STORAGE_TEXTURES_PER_STAGE = 4, UNIFORM_BUFFERS_PER_STAGE = 12
};
_Static_assert(2 * (SAMPLED_PER_STAGE + SAMPLERS_PER_STAGE + STORAGE_BUFFERS_PER_STAGE +
    STORAGE_TEXTURES_PER_STAGE + UNIFORM_BUFFERS_PER_STAGE) <= NATIVE_MAX_PIPELINE_BINDINGS,
    "pipeline binding storage must hold the reported per-stage limits for two stages");
/* Vulkan raises the two smallest per-stage counts, which fills the two-stage
 * binding storage exactly (also the Vulkan backend's per-pipeline binding
 * capacity). Sampled textures, samplers and uniform buffers keep their
 * defaults: the storage has no room for more. */
enum { VK_STORAGE_BUFFERS_PER_STAGE = 16, VK_STORAGE_TEXTURES_PER_STAGE = 8 };
_Static_assert(2 * (SAMPLED_PER_STAGE + SAMPLERS_PER_STAGE + VK_STORAGE_BUFFERS_PER_STAGE +
    VK_STORAGE_TEXTURES_PER_STAGE + UNIFORM_BUFFERS_PER_STAGE) <= NATIVE_MAX_PIPELINE_BINDINGS,
    "pipeline binding storage must hold the Vulkan per-stage limits for two stages");
/* Metal gives each function one DOE_MTL_BUFFER_SLOTS-entry buffer argument
 * table. One stage's uniform and storage buffers occupy dense compiler slots
 * from 0 and the runtime-size table its slot 30, which also carries immediate
 * data at DOE_COMPILER_METAL_IMMEDIATE_OFFSET; a vertex stage also places every
 * vertex stream with attributes in a free slot. All of these can be live in one
 * vertex stage, so the storage buffers per stage are what remains:
 * 31 - 12 uniform - 8 vertex - 1 size table = 10. Fragment and compute stages
 * have more room; the limit is per stage. */
enum {
    METAL_VERTEX_BUFFERS = 8,
    METAL_STORAGE_BUFFERS_PER_STAGE = DOE_MTL_BUFFER_SLOTS - UNIFORM_BUFFERS_PER_STAGE - METAL_VERTEX_BUFFERS - 1
};
_Static_assert(DOE_COMPILER_METAL_SIZES_SLOT == DOE_MTL_BUFFER_SLOTS - 1,
    "the one reserved Metal buffer slot is the last table entry");
_Static_assert(DOE_COMPILER_METAL_IMMEDIATE_OFFSET == (unsigned)DOE_MTL_IMMEDIATE_OFFSET &&
    (int)DOE_RESOURCE_MAX_IMMEDIATE_BYTES <= (int)DOE_MTL_IMMEDIATE_BYTES,
    "compiler and backend agree where immediate data sits in the size table");
_Static_assert(DOE_COMPILER_METAL_DEPTH_RANGE_OFFSET == (unsigned)DOE_MTL_DEPTH_RANGE_OFFSET,
    "compiler and backend agree where the depth range sits in the size table");
enum { METAL_STORAGE_TEXTURES_PER_STAGE = 8, METAL_VERTEX_ATTRIBUTES = 30 };
_Static_assert((int)METAL_VERTEX_ATTRIBUTES <= (int)DOE_MTL_VERTEX_ATTRIBUTES, "Metal vertex attributes fit backend storage");
_Static_assert(2 * (SAMPLED_PER_STAGE + SAMPLERS_PER_STAGE + METAL_STORAGE_BUFFERS_PER_STAGE +
    METAL_STORAGE_TEXTURES_PER_STAGE + UNIFORM_BUFFERS_PER_STAGE) <= NATIVE_MAX_PIPELINE_BINDINGS,
    "pipeline binding storage must hold the Metal texture limits for two stages");
_Static_assert((int)METAL_VERTEX_BUFFERS <= (int)DOE_RESOURCE_MAX_VERTEX_BUFFERS, "Metal vertex buffers fit frontend storage");
_Static_assert(2 * (SAMPLED_PER_STAGE + SAMPLERS_PER_STAGE + METAL_STORAGE_BUFFERS_PER_STAGE +
    STORAGE_TEXTURES_PER_STAGE + UNIFORM_BUFFERS_PER_STAGE) <= NATIVE_MAX_PIPELINE_BINDINGS,
    "pipeline binding storage must hold the Metal per-stage limits for two stages");
/* WebGPU's largest render-target byte cost is 16 (rgba32 formats). Vulkan has
 * no per-sample color byte limit, so every combination of the admitted slots
 * fits: the slot count is the only bound. */
enum { MAX_COLOR_TARGET_BYTES = 16 };
/* D3D12 gives each stage one CBV/SRV/UAV descriptor table of
 * DOE_DX_MAX_BINDINGS rows. Sixteen storage buffers fit one stage's table with
 * every other per-stage binding and the hidden dispatch CBV. The queried
 * SRV/UAV binding tier still bounds the reported value (native_d3d12_limits). */
enum { D3D12_STORAGE_BUFFERS_PER_STAGE = 16, D3D12_HIDDEN_STAGE_ROWS = 1 };
_Static_assert(2 * (SAMPLED_PER_STAGE + SAMPLERS_PER_STAGE + D3D12_STORAGE_BUFFERS_PER_STAGE +
    STORAGE_TEXTURES_PER_STAGE + UNIFORM_BUFFERS_PER_STAGE) <= NATIVE_MAX_PIPELINE_BINDINGS,
    "pipeline binding storage must hold the D3D12 per-stage limits for two stages");
_Static_assert(SAMPLED_PER_STAGE + D3D12_STORAGE_BUFFERS_PER_STAGE + STORAGE_TEXTURES_PER_STAGE +
    UNIFORM_BUFFERS_PER_STAGE + D3D12_HIDDEN_STAGE_ROWS <= DOE_DX_MAX_BINDINGS,
    "one D3D12 stage descriptor table must hold every per-stage resource binding");
/* Dynamic offsets are applied by the resource owner; one bind group holds at
 * most DOE_RESOURCE_MAX_DYNAMIC_OFFSETS of them. */
enum { DYNAMIC_UNIFORM = 16, DYNAMIC_STORAGE = 16 };
_Static_assert(DYNAMIC_UNIFORM + DYNAMIC_STORAGE <= DOE_RESOURCE_MAX_DYNAMIC_OFFSETS,
    "one group may hold every dynamic buffer the limits admit");
/* A layout with every dynamic buffer that the limits admit, all visible to one
 * stage, must also fit that stage's own limits. */
static void set_dynamic_buffers(WGPULimits *limits)
{
    limits->maxDynamicUniformBuffersPerPipelineLayout = min32(DYNAMIC_UNIFORM, limits->maxUniformBuffersPerShaderStage);
    limits->maxDynamicStorageBuffersPerPipelineLayout = min32(DYNAMIC_STORAGE, limits->maxStorageBuffersPerShaderStage);
}

/* A render pipeline's layout declares every binding for both of its stages, so
 * the storage buffers of two full stages together must fit what the driver
 * allows one stage and one layout. The WebGPU default is kept either way. */
static uint32_t vulkan_storage_buffers(const doe_vk_caps *caps)
{
    uint32_t both_stages = min32(caps->max_storage_buffers_per_stage, caps->max_storage_buffers_per_layout);
    return min32(VK_STORAGE_BUFFERS_PER_STAGE,
        max32(both_stages / 2, min32(caps->max_storage_buffers_per_stage, STORAGE_BUFFERS_PER_STAGE)));
}

/* Vulkan counts the built-in outputs of a vertex stage against the same slots:
 * the position takes one, the point size may take another. */
static uint32_t vulkan_inter_stage_variables(const doe_vk_caps *caps)
{
    enum { BUILTIN_SLOTS = 2, WEBGPU_DEFAULT = 16 };
    uint32_t slots = min32(caps->max_vertex_output_components, caps->max_fragment_input_components) / 4;
    return max32(slots, WEBGPU_DEFAULT + BUILTIN_SLOTS) - BUILTIN_SLOTS;
}

/* A buffer with stride 0 allows attributes at every offset below the limit. */
static uint32_t vulkan_vertex_stride(const doe_vk_caps *caps)
{
    uint32_t last = caps->max_vertex_input_attribute_offset;
    return min32(caps->max_vertex_input_binding_stride, last == UINT32_MAX ? last : last + 1) & ~3u;
}

WGPUStatus native_vulkan_limits(const doe_vk_caps *caps, WGPULimits *out)
{
    if (!out || out->nextInChain) return WGPUStatus_Error;
    uint32_t dispatch = min32(min32(caps->max_workgroup_count[0], caps->max_workgroup_count[1]),
        caps->max_workgroup_count[2]);
    /* One Vulkan allocation backs one buffer; bindings never exceed the buffer. */
    uint64_t buffer_size = caps->max_memory_allocation_size ? caps->max_memory_allocation_size :
        caps->max_storage_buffer_range;
    uint32_t vertex_buffers = min32(caps->max_vertex_input_bindings, DOE_VK_MAX_VERTEX_BUFFERS);
    uint32_t bind_groups = min32(caps->max_bind_groups, DOE_RESOURCE_MAX_GROUPS);
    uint32_t color_bytes = min32(caps->max_color_attachments, DOE_VK_MAX_COLOR_ATTACHMENTS) * MAX_COLOR_TARGET_BYTES;
    *out = (WGPULimits){
        .maxTextureDimension1D = caps->max_texture_dimension_1d,
        .maxTextureDimension2D = caps->max_texture_dimension_2d,
        .maxTextureDimension3D = caps->max_texture_dimension_3d,
        .maxTextureArrayLayers = caps->max_texture_array_layers,
        .maxBindGroups = bind_groups,
        /* Every admitted group/vertex-buffer combination fits; never fewer than
         * the WebGPU default this frontend already satisfies structurally. */
        .maxBindGroupsPlusVertexBuffers = bind_groups + vertex_buffers > GROUP_VERTEX_BUDGET ? bind_groups + vertex_buffers : GROUP_VERTEX_BUDGET,
        .maxVertexBuffers = vertex_buffers,
        .maxVertexAttributes = min32(caps->max_vertex_input_attributes, DOE_VK_MAX_VERTEX_ATTRIBUTES),
        .maxVertexBufferArrayStride = vulkan_vertex_stride(caps),
        /* Real native slot count bounded by the frontend's eight-slot storage. */
        .maxColorAttachments = min32(caps->max_color_attachments, DOE_VK_MAX_COLOR_ATTACHMENTS),
        .maxColorAttachmentBytesPerSample = color_bytes > 32 ? color_bytes : 32,
        .maxInterStageShaderVariables = vulkan_inter_stage_variables(caps),
        .maxBindingsPerBindGroup = DOE_RESOURCE_MAX_BINDING_NUMBER,
        .maxStorageBuffersPerShaderStage = vulkan_storage_buffers(caps),
        .maxUniformBuffersPerShaderStage = min32(caps->max_uniform_buffers_per_stage, UNIFORM_BUFFERS_PER_STAGE),
        .maxSampledTexturesPerShaderStage = min32(caps->max_sampled_textures_per_stage, SAMPLED_PER_STAGE),
        .maxSamplersPerShaderStage = min32(caps->max_samplers_per_stage, SAMPLERS_PER_STAGE),
        .maxStorageTexturesPerShaderStage = min32(caps->max_storage_textures_per_stage, VK_STORAGE_TEXTURES_PER_STAGE),
        .maxComputeWorkgroupStorageSize = caps->max_workgroup_storage_size,
        /* Binding sizes are multiples of 4 (WebGPU requires it of the limit). */
        .maxUniformBufferBindingSize = min64(caps->max_uniform_buffer_range, buffer_size) & ~(uint64_t)3,
        .maxStorageBufferBindingSize = min64(caps->max_storage_buffer_range, buffer_size) & ~(uint64_t)3,
        /* At least 32, as WebGPU requires; any power of two at or above the
         * device's is valid (RADV reports 4, lavapipe 16). */
        .minUniformBufferOffsetAlignment = max32((uint32_t)caps->uniform_offset_alignment, MIN_OFFSET_ALIGNMENT),
        .minStorageBufferOffsetAlignment = max32((uint32_t)caps->storage_offset_alignment, MIN_OFFSET_ALIGNMENT),
        .maxBufferSize = buffer_size,
        .maxComputeInvocationsPerWorkgroup = caps->max_workgroup_invocations,
        .maxComputeWorkgroupSizeX = caps->max_workgroup_size[0],
        .maxComputeWorkgroupSizeY = caps->max_workgroup_size[1],
        .maxComputeWorkgroupSizeZ = caps->max_workgroup_size[2],
        .maxComputeWorkgroupsPerDimension = dispatch,
        .maxImmediateSize = 64
    };
    set_dynamic_buffers(out);
    return WGPUStatus_Success;
}

WGPUStatus native_metal_limits(const doe_mtl_caps *caps, WGPULimits *out)
{
    if (!caps || !out || out->nextInChain || !caps->max_threads_per_workgroup) return WGPUStatus_Error;
    /* Frontend admission envelope, not queried hardware guarantees. Real per-
     * pipeline maxTotalThreadsPerThreadgroup remains checked by the backend.
     * 256-byte uniform offsets are an explicit conservative subset across Metal
     * families: constant-address offsets have stricter rules than device ones. */
    uint64_t binding_size = (caps->max_buffer_length < UINT32_MAX ?
        caps->max_buffer_length : UINT32_MAX) & ~(uint64_t)3;
    uint32_t dimensions[3];
    for (size_t i = 0; i < 3; ++i)
        dimensions[i] = caps->max_threads_per_dimension[i] > UINT32_MAX ?
            UINT32_MAX : (uint32_t)caps->max_threads_per_dimension[i];
    *out = (WGPULimits){.maxBufferSize=caps->max_buffer_length,
        .maxBindGroups=4,.maxBindGroupsPlusVertexBuffers=GROUP_VERTEX_BUDGET,
        .maxBindingsPerBindGroup=DOE_RESOURCE_MAX_BINDING_NUMBER,
        /* One shared Metal buffer namespace per stage; see
         * METAL_STORAGE_BUFFERS_PER_STAGE. Group/vertex counts independently
         * bound every admitted combination. */
        .maxUniformBuffersPerShaderStage=UNIFORM_BUFFERS_PER_STAGE,.maxStorageBuffersPerShaderStage=METAL_STORAGE_BUFFERS_PER_STAGE,
        .maxSampledTexturesPerShaderStage=SAMPLED_PER_STAGE,.maxSamplersPerShaderStage=SAMPLERS_PER_STAGE,
        /* 16 sampled + 8 storage textures fit the 31-entry texture table of
         * every family and the compiler's dense texture namespace. */
        .maxStorageTexturesPerShaderStage=caps->max_texture_arguments >= SAMPLED_PER_STAGE + METAL_STORAGE_TEXTURES_PER_STAGE ?
            METAL_STORAGE_TEXTURES_PER_STAGE : STORAGE_TEXTURES_PER_STAGE,
        .maxTextureDimension1D=caps->max_texture_1d,.maxTextureDimension2D=caps->max_texture_2d,
        .maxTextureDimension3D=caps->max_texture_3d,.maxTextureArrayLayers=caps->max_texture_layers,
        /* Conservative frontend graphics envelope; native creation still owns
         * real format/sample/pipeline support. These are not queried maxima. */
        /* Metal admits 31 attributes per vertex descriptor; 30 matches Dawn. */
        .maxVertexBuffers=METAL_VERTEX_BUFFERS,.maxVertexAttributes=METAL_VERTEX_ATTRIBUTES,.maxVertexBufferArrayStride=2048,
        /* Inter-stage vec4 variables from the family's fragment-input component
         * budget (124 on Apple4+/Mac2: 31); the Apple1 floor 60 gives 15. */
        .maxInterStageShaderVariables=(caps->max_fragment_input_components ? caps->max_fragment_input_components : 60) / 4,
        .maxColorAttachments=8,
        .maxColorAttachmentBytesPerSample=caps->max_color_bytes_per_sample > 32 ? caps->max_color_bytes_per_sample : 32,
        /* MSL constant buffers have no documented binding-size limit. */
        .maxUniformBufferBindingSize=binding_size,
        .maxStorageBufferBindingSize=binding_size,
        .minUniformBufferOffsetAlignment=256,
        /* A device-address binding needs only the alignment of its data type,
         * at most 16 bytes; WebGPU's lowest value is above that. */
        .minStorageBufferOffsetAlignment=MIN_OFFSET_ALIGNMENT,
        .maxComputeWorkgroupStorageSize=caps->max_threadgroup_memory_length > UINT32_MAX ?
            UINT32_MAX : (uint32_t)caps->max_threadgroup_memory_length,
        .maxComputeInvocationsPerWorkgroup=caps->max_threads_per_workgroup,.maxComputeWorkgroupSizeX=dimensions[0],
        .maxComputeWorkgroupSizeY=dimensions[1],.maxComputeWorkgroupSizeZ=dimensions[2],
        .maxComputeWorkgroupsPerDimension=65535,.maxImmediateSize=64};
    set_dynamic_buffers(out);
    return WGPUStatus_Success;
}

WGPUStatus native_d3d12_limits(const doe_dx_caps *caps, WGPULimits *out)
{
    if (!caps || !out || out->nextInChain || !caps->limits.uniform_offset_alignment ||
        !caps->limits.max_buffer_size || !caps->limits.max_descriptors || caps->feature_level < 0xb000) return WGPUStatus_Error;
    const doe_dx_limits *native = &caps->limits;
    uint64_t buffer = native->max_buffer_size & ~UINT64_C(3);
    /* FL11+ dimensions share the backend allocation envelope. Each format,
     * footprint and sample count still passes actual native support queries. */
    *out = (WGPULimits){
        .maxTextureDimension1D = DOE_DX_MAX_TEXTURE_DIMENSION_1D,
        .maxTextureDimension2D = DOE_DX_MAX_TEXTURE_DIMENSION_2D,
        .maxTextureDimension3D = DOE_DX_MAX_TEXTURE_DIMENSION_3D,
        .maxTextureArrayLayers = DOE_DX_MAX_TEXTURE_ARRAY_LAYERS,
        /* Indexed/direct vertex/instance graphics envelope. These chosen
         * input bounds match the private8-slot/16-attribute owner and checked
         * 2048-byte strides; SDK input-format support is queried per pipeline.
         * Stage descriptors pack128/32; compute keeps its existing64/16. */
        /* Direct3D limits only the number of targets, so every one can have
         * the largest format. WebGPU's UNORM render-target cost is8,
         * independently of its4-byte texture storage. The canonical resource
         * owner enforces that cost. */
        .maxColorAttachments=DOE_DX_MAX_COLOR_TARGETS,
        .maxColorAttachmentBytesPerSample=DOE_DX_MAX_COLOR_TARGETS*LARGEST_TEXEL_BYTES,.maxInterStageShaderVariables=16,
        .maxBufferSize = buffer,
        .maxBindGroups = DOE_RESOURCE_MAX_GROUPS,
        .maxBindGroupsPlusVertexBuffers = GROUP_VERTEX_BUDGET,
        .maxVertexBuffers=DOE_DX_MAX_VERTEX_BUFFERS,.maxVertexAttributes=DOE_DX_MAX_VERTEX_ATTRIBUTES,
        .maxVertexBufferArrayStride=2048,
        .maxBindingsPerBindGroup = DOE_RESOURCE_MAX_BINDING_NUMBER,
        .maxUniformBuffersPerShaderStage = min32(UNIFORM_BUFFERS_PER_STAGE, native->max_cbvs),
        /* Reserve the real combined UAV budget for every admitted stage
         * combination, rather than advertising independently incompatible caps. */
        .maxStorageBuffersPerShaderStage = min32(D3D12_STORAGE_BUFFERS_PER_STAGE,
            min32(native->max_srvs, native->max_uavs > STORAGE_TEXTURES_PER_STAGE ?
                native->max_uavs - STORAGE_TEXTURES_PER_STAGE : 0)),
        .maxSampledTexturesPerShaderStage = min32(SAMPLED_PER_STAGE,native->max_srvs),
        .maxStorageTexturesPerShaderStage = min32(STORAGE_TEXTURES_PER_STAGE,native->max_uavs),
        .maxSamplersPerShaderStage = DOE_DX_MAX_DYNAMIC_SAMPLERS,
        .maxUniformBufferBindingSize = min64(buffer, native->max_uniform_bytes),
        /* The largest SRV/UAV buffer view the backend creates also bounds it. */
        .maxStorageBufferBindingSize = min64(buffer, DOE_DX_MAX_STORAGE_VIEW_BYTES),
        .minUniformBufferOffsetAlignment = native->uniform_offset_alignment,
        /* Raw views need 16 bytes (D3D12_RAW_UAV_SRV_BYTE_ALIGNMENT) and structured
         * views their 4-byte stride, so WebGPU's lowest value holds. */
        .minStorageBufferOffsetAlignment = MIN_OFFSET_ALIGNMENT,
        .maxComputeWorkgroupStorageSize = native->max_compute_shared_bytes,
        .maxComputeInvocationsPerWorkgroup = native->max_compute_threads,
        .maxComputeWorkgroupSizeX = native->max_compute_size[0],
        .maxComputeWorkgroupSizeY = native->max_compute_size[1],
        .maxComputeWorkgroupSizeZ = native->max_compute_size[2],
        .maxComputeWorkgroupsPerDimension = min32(native->max_dispatch_groups[0],
            min32(native->max_dispatch_groups[1], native->max_dispatch_groups[2])),
        .maxImmediateSize = DOE_RESOURCE_MAX_IMMEDIATE_BYTES
    };
    set_dynamic_buffers(out);
    return WGPUStatus_Success;
}

bool native_limits_support_core(const WGPULimits *limits)
{
    if (!limits || limits->nextInChain) return false;
    for (size_t i=0;i<sizeof(fields)/sizeof(fields[0]);++i) {
        const limit_field *field=&fields[i];
        uint64_t value=field_get(limits,field);
        if (value==(field->wide ? WGPU_LIMIT_U64_UNDEFINED : WGPU_LIMIT_U32_UNDEFINED) ||
            better(field,field->fallback,value)) return false;
        if (field->alignment && (!value || (value & (value-1)))) return false;
    }
    return true;
}

/* Browsers chain WGPUCompatibilityModeLimits on every required-limits request.
 * A core device has no separate compatibility budget: each vertex/fragment
 * storage limit is the adapter's per-stage storage limit, so a request above it
 * refuses and any other value is already satisfied. Other chains refuse. */
static bool compatibility_limits_supported(const WGPULimits *supported, const WGPUChainedStruct *chain)
{
    if (!chain) return true;
    if (chain->next || chain->sType != WGPUSType_CompatibilityModeLimits) return false;
    const WGPUCompatibilityModeLimits *compatibility = (const WGPUCompatibilityModeLimits *)chain;
    const uint32_t requested[] = {compatibility->maxStorageBuffersInVertexStage,
        compatibility->maxStorageTexturesInVertexStage, compatibility->maxStorageBuffersInFragmentStage,
        compatibility->maxStorageTexturesInFragmentStage};
    const uint32_t available[] = {supported->maxStorageBuffersPerShaderStage,
        supported->maxStorageTexturesPerShaderStage, supported->maxStorageBuffersPerShaderStage,
        supported->maxStorageTexturesPerShaderStage};
    for (size_t i = 0; i < sizeof(requested) / sizeof(requested[0]); ++i)
        if (requested[i] != WGPU_LIMIT_U32_UNDEFINED && requested[i] > available[i]) return false;
    return true;
}

/* https://gpuweb.github.io/gpuweb/#dom-gpuadapter-requestdevice: a required
 * value better than the adapter's rejects; each device limit is the better of
 * the required value and the default. An adapter below a default keeps its own
 * value: a device limit never exceeds what the adapter enforces. */
bool native_resolve_limits(const WGPULimits *supported, const WGPULimits *required, WGPULimits *out)
{
    if (required && !compatibility_limits_supported(supported, required->nextInChain)) return false;
    WGPULimits result = {0};
    for (size_t i = 0; i < sizeof(fields) / sizeof(fields[0]); ++i) {
        const limit_field *field = &fields[i];
        const uint64_t undefined = field->wide ? WGPU_LIMIT_U64_UNDEFINED : WGPU_LIMIT_U32_UNDEFINED;
        uint64_t adapter = field_get(supported, field);
        uint64_t value = field->fallback;
        uint64_t requested = required ? field_get(required, field) : undefined;
        if (requested != undefined) {
            if (field->alignment && (!requested || (requested & (requested - 1)))) return false;
            if (better(field, requested, adapter)) return false;
            if (better(field, requested, value)) value = requested;
        }
        if (better(field, value, adapter)) value = adapter;
        field_set(&result, field, value);
    }
    *out = result;
    return true;
}
