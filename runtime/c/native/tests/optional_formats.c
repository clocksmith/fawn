/* SPDX-License-Identifier: MIT
 * Public requested-format admission and real core-vocabulary read/write use. */
#include "consumer.h"

static WGPUTexture create_texture(state *s,WGPUTextureFormat format,WGPUTextureUsage usage)
{
    WGPUTextureDescriptor descriptor=WGPU_TEXTURE_DESCRIPTOR_INIT;
    descriptor.dimension=WGPUTextureDimension_2D;
    descriptor.size=(WGPUExtent3D){2,2,1};
    descriptor.format=format;
    descriptor.usage=usage;
    descriptor.mipLevelCount=1;
    descriptor.sampleCount=1;
    return wgpuDeviceCreateTexture(s->device,&descriptor);
}

static WGPUBindGroupLayout read_write_layout(state *s,WGPUTextureFormat format)
{
    WGPUBindGroupLayoutEntry entry=WGPU_BIND_GROUP_LAYOUT_ENTRY_INIT;
    entry.visibility=WGPUShaderStage_Compute;
    entry.storageTexture=(WGPUStorageTextureBindingLayout){.access=WGPUStorageTextureAccess_ReadWrite,
        .format=format,.viewDimension=WGPUTextureViewDimension_2D};
    WGPUBindGroupLayoutDescriptor descriptor={.entryCount=1,.entries=&entry};
    return wgpuDeviceCreateBindGroupLayout(s->device,&descriptor);
}

static void read_write_execution(state *s)
{
    WGPUTexture image=texture(s,WGPUTextureFormat_RGBA8Unorm,WGPUTextureUsage_StorageBinding,1);
    WGPUTextureView view=wgpuTextureCreateView(image,NULL);
    WGPUComputePipeline compute=pipeline(s,
        "@group(0) @binding(0) var image:texture_storage_2d<rgba8unorm,read_write>;"
        "@group(0) @binding(1) var<storage,read_write> output:vec4f;"
        "@compute @workgroup_size(1) fn main(){"
        "textureStore(image,vec2i(0),vec4f(1,0,1,1));output=textureLoad(image,vec2i(0));}");
    WGPUBuffer output=buffer(s,16,WGPUBufferUsage_Storage|WGPUBufferUsage_CopySrc);
    WGPUBuffer readback=buffer(s,16,WGPUBufferUsage_MapRead|WGPUBufferUsage_CopyDst);
    WGPUBindGroupEntry entries[]={{.binding=0,.textureView=view},{.binding=1,.buffer=output,.size=16}};
    WGPUBindGroup bindings=group(s,compute,entries,2);
    WGPUCommandEncoder encoder=wgpuDeviceCreateCommandEncoder(s->device,NULL);
    WGPUComputePassEncoder pass=wgpuCommandEncoderBeginComputePass(encoder,NULL);
    wgpuComputePassEncoderSetPipeline(pass,compute);
    wgpuComputePassEncoderSetBindGroup(pass,0,bindings,0,NULL);
    wgpuComputePassEncoderDispatchWorkgroups(pass,1,1,1);
    wgpuComputePassEncoderEnd(pass);
    wgpuComputePassEncoderRelease(pass);
    wgpuCommandEncoderCopyBufferToBuffer(encoder,output,0,readback,0,16);
    wgpuBindGroupRelease(bindings);
    wgpuTextureViewRelease(view);
    wgpuTextureRelease(image);
    wgpuComputePipelineRelease(compute);
    wgpuBufferRelease(output);
    submit(s,encoder);
    const float *actual=map(s,readback,16);
    assert(actual[0]==1 && actual[1]==0 && actual[2]==1 && actual[3]==1);
    wgpuBufferUnmap(readback);
    wgpuBufferRelease(readback);
}

typedef struct texel_case {
    WGPUTextureFormat format;
    const char *name;
    const char *stored; /* What the shader writes. */
    const char *loaded; /* What a read-only texture loads: absent channels are 0, 0, 1. */
    uint32_t bytes;
    unsigned char texel[8]; /* What the write leaves in memory. */
} texel_case;
static const texel_case bgra_texel={WGPUTextureFormat_BGRA8Unorm,"bgra8unorm","vec4f(0.2,0.4,1.0,0.6)",NULL,4,{255,102,51,153}};
static const texel_case tier1_texels[]={
    {WGPUTextureFormat_R8Unorm,"r8unorm","vec4f(0.2,0.4,1.0,0.6)","vec4f(0.2,0.0,0.0,1.0)",1,{51}},
    {WGPUTextureFormat_R8Snorm,"r8snorm","vec4f(-1.0,1.0,0.0,1.0)","vec4f(-1.0,0.0,0.0,1.0)",1,{0x81}},
    {WGPUTextureFormat_R8Uint,"r8uint","vec4u(200,3,4,5)","vec4f(200.0,0.0,0.0,1.0)",1,{200}},
    {WGPUTextureFormat_R8Sint,"r8sint","vec4i(-128,3,4,5)","vec4f(-128.0,0.0,0.0,1.0)",1,{0x80}},
    {WGPUTextureFormat_RG8Unorm,"rg8unorm","vec4f(0.2,0.4,1.0,0.6)","vec4f(0.2,0.4,0.0,1.0)",2,{51,102}},
    {WGPUTextureFormat_RG8Snorm,"rg8snorm","vec4f(-1.0,1.0,0.5,0.5)","vec4f(-1.0,1.0,0.0,1.0)",2,{0x81,0x7f}},
    {WGPUTextureFormat_RG8Uint,"rg8uint","vec4u(200,3,4,5)","vec4f(200.0,3.0,0.0,1.0)",2,{200,3}},
    {WGPUTextureFormat_RG8Sint,"rg8sint","vec4i(-128,3,4,5)","vec4f(-128.0,3.0,0.0,1.0)",2,{0x80,3}},
    {WGPUTextureFormat_R16Unorm,"r16unorm","vec4f(0.2,0.4,1.0,0.6)","vec4f(0.2,0.0,0.0,1.0)",2,{0x33,0x33}},
    {WGPUTextureFormat_R16Snorm,"r16snorm","vec4f(-1.0,1.0,0.0,1.0)","vec4f(-1.0,0.0,0.0,1.0)",2,{0x01,0x80}},
    {WGPUTextureFormat_R16Uint,"r16uint","vec4u(258,3,4,5)","vec4f(258.0,0.0,0.0,1.0)",2,{2,1}},
    {WGPUTextureFormat_R16Sint,"r16sint","vec4i(-32768,3,4,5)","vec4f(-32768.0,0.0,0.0,1.0)",2,{0,0x80}},
    {WGPUTextureFormat_R16Float,"r16float","vec4f(0.5,-2.0,3.0,4.0)","vec4f(0.5,0.0,0.0,1.0)",2,{0,0x38}},
    {WGPUTextureFormat_RG16Unorm,"rg16unorm","vec4f(0.2,0.4,1.0,0.6)","vec4f(0.2,0.4,0.0,1.0)",4,{0x33,0x33,0x66,0x66}},
    {WGPUTextureFormat_RG16Snorm,"rg16snorm","vec4f(-1.0,1.0,0.5,0.5)","vec4f(-1.0,1.0,0.0,1.0)",4,{0x01,0x80,0xff,0x7f}},
    {WGPUTextureFormat_RG16Uint,"rg16uint","vec4u(258,3,4,5)","vec4f(258.0,3.0,0.0,1.0)",4,{2,1,3,0}},
    {WGPUTextureFormat_RG16Sint,"rg16sint","vec4i(-32768,3,4,5)","vec4f(-32768.0,3.0,0.0,1.0)",4,{0,0x80,3,0}},
    {WGPUTextureFormat_RG16Float,"rg16float","vec4f(0.5,-2.0,3.0,4.0)","vec4f(0.5,-2.0,0.0,1.0)",4,{0,0x38,0,0xc0}},
    {WGPUTextureFormat_RGBA16Unorm,"rgba16unorm","vec4f(0.2,0.4,1.0,0.6)","vec4f(0.2,0.4,1.0,0.6)",8,
        {0x33,0x33,0x66,0x66,0xff,0xff,0x99,0x99}},
    {WGPUTextureFormat_RGBA16Snorm,"rgba16snorm","vec4f(-1.0,1.0,0.0,-1.0)","vec4f(-1.0,1.0,0.0,-1.0)",8,
        {0x01,0x80,0xff,0x7f,0,0,0x01,0x80}},
    /* Red is the lowest field: 1023 | 341<<10 | 0<<20 | 2<<30. */
    {WGPUTextureFormat_RGB10A2Unorm,"rgb10a2unorm","vec4f(1.0,1.0/3.0,0.0,2.0/3.0)","vec4f(1.0,1.0/3.0,0.0,2.0/3.0)",4,
        {0xff,0x57,0x05,0x80}},
    /* 1023 | 5<<10 | 700<<20 | 2<<30. */
    {WGPUTextureFormat_RGB10A2Uint,"rgb10a2uint","vec4u(1023,5,700,2)","vec4f(1023.0,5.0,700.0,2.0)",4,{0xff,0x17,0xc0,0xab}},
    /* (1.25,1,2.25) packs to 976 | 960<<11 | 516<<22. */
    {WGPUTextureFormat_RG11B10Ufloat,"rg11b10ufloat","vec4f(1.25,1.0,2.25,0.5)","vec4f(1.25,1.0,2.25,1.0)",4,{0xd0,0x03,0x1e,0x81}}};

static void compute(state *s,WGPUCommandEncoder encoder,const char *code,const WGPUBindGroupEntry *entries,size_t count)
{
    WGPUComputePipeline compute=pipeline(s,code);
    WGPUBindGroup bindings=group(s,compute,entries,count);
    WGPUComputePassEncoder pass=wgpuCommandEncoderBeginComputePass(encoder,NULL);
    wgpuComputePassEncoderSetPipeline(pass,compute);
    wgpuComputePassEncoderSetBindGroup(pass,0,bindings,0,NULL);
    wgpuComputePassEncoderDispatchWorkgroups(pass,1,1,1);
    wgpuComputePassEncoderEnd(pass);
    wgpuComputePassEncoderRelease(pass);
    wgpuBindGroupRelease(bindings);
    wgpuComputePipelineRelease(compute);
}

/* A shader writes one texel; its bytes are copied out, and a second shader
 * loads it back where the format allows read-only access. */
static void shader_write(state *s,const texel_case *format)
{
    enum { PITCH=256, LOADED=2*PITCH, BYTES=LOADED+4 };
    WGPUTexture image=texture(s,format->format,WGPUTextureUsage_StorageBinding|WGPUTextureUsage_CopySrc,1);
    WGPUTextureView view=wgpuTextureCreateView(image,NULL);
    WGPUBuffer output=buffer(s,4,WGPUBufferUsage_Storage|WGPUBufferUsage_CopySrc);
    WGPUBuffer readback=buffer(s,BYTES,WGPUBufferUsage_MapRead|WGPUBufferUsage_CopyDst);
    const WGPUBindGroupEntry entries[]={{.binding=0,.textureView=view},{.binding=1,.buffer=output,.size=4}};
    WGPUCommandEncoder encoder=wgpuDeviceCreateCommandEncoder(s->device,NULL);
    char code[512];
    snprintf(code,sizeof(code),"@group(0) @binding(0) var image:texture_storage_2d<%s,write>;"
        "@compute @workgroup_size(1) fn main(){textureStore(image,vec2i(1,1),%s);}",format->name,format->stored);
    compute(s,encoder,code,entries,1);
    if (format->loaded) {
        snprintf(code,sizeof(code),"@group(0) @binding(0) var image:texture_storage_2d<%s,read>;"
            "@group(0) @binding(1) var<storage,read_write> output:u32;"
            "@compute @workgroup_size(1) fn main(){let away=abs(vec4f(textureLoad(image,vec2i(1,1)))-%s);"
            "output=select(1u,2u,all(away<vec4f(0.0001)));}",format->name,format->loaded);
        compute(s,encoder,code,entries,2);
    }
    const WGPUTexelCopyTextureInfo source={.texture=image};
    const WGPUTexelCopyBufferInfo destination={.buffer=readback,.layout={.bytesPerRow=PITCH,.rowsPerImage=2}};
    const WGPUExtent3D size={2,2,1};
    wgpuCommandEncoderCopyTextureToBuffer(encoder,&source,&destination,&size);
    wgpuCommandEncoderCopyBufferToBuffer(encoder,output,0,readback,LOADED,4);
    submit(s,encoder);
    const unsigned char *bytes=map(s,readback,BYTES), zero[8]={0};
    const unsigned char *texel=bytes+PITCH+format->bytes;
    uint32_t loaded;
    memcpy(&loaded,bytes+LOADED,4);
    if (memcmp(texel,format->texel,format->bytes) || memcmp(bytes,zero,format->bytes) || loaded!=(format->loaded ? 2u : 0u)) {
        fprintf(stderr,"%s: stored %02x %02x %02x %02x, load result %u\n",format->name,texel[0],texel[1],texel[2],texel[3],loaded);
        abort();
    }
    wgpuBufferUnmap(readback);
    wgpuBufferRelease(readback);
    wgpuBufferRelease(output);
    wgpuTextureViewRelease(view);
    wgpuTextureRelease(image);
}

/* A module may name any storage format; the pipeline that uses one the device
 * does not enable, or loads a write-only one, is the error. */
static void pipeline_refused(state *s,const char *format,const char *access)
{
    char code[256];
    snprintf(code,sizeof(code),"@group(0) @binding(0) var image:texture_storage_2d<%s,%s>;"
        "@compute @workgroup_size(1) fn main(){_=textureDimensions(image);}",format,access);
    WGPUShaderSourceWGSL source=WGPU_SHADER_SOURCE_WGSL_INIT;
    source.code=(WGPUStringView){code,WGPU_STRLEN};
    const WGPUShaderModuleDescriptor module={.nextInChain=&source.chain};
    WGPUShaderModule shader=wgpuDeviceCreateShaderModule(s->device,&module);
    assert(shader);
    WGPUComputePipelineDescriptor descriptor=WGPU_COMPUTE_PIPELINE_DESCRIPTOR_INIT;
    descriptor.compute.module=shader;
    wgpuDevicePushErrorScope(s->device,WGPUErrorFilter_Validation);
    WGPUComputePipeline refused=wgpuDeviceCreateComputePipeline(s->device,&descriptor);
    expect_validation(s);
    if (refused) wgpuComputePipelineRelease(refused);
    wgpuShaderModuleRelease(shader);
}

static void normalized16_bindings(state *s)
{
    const WGPUTextureFormat formats[]={WGPUTextureFormat_R16Unorm,WGPUTextureFormat_R16Snorm,
        WGPUTextureFormat_RG16Unorm,WGPUTextureFormat_RG16Snorm,WGPUTextureFormat_RGBA16Unorm,WGPUTextureFormat_RGBA16Snorm};
    for (size_t i=0;i<sizeof(formats)/sizeof(*formats);++i) {
        WGPUTexture image=texture(s,formats[i],WGPUTextureUsage_TextureBinding,1);
        WGPUTextureView view=wgpuTextureCreateView(image,NULL);
        assert(view);
        WGPUBindGroupEntry binding={.textureView=view};
        for (unsigned filtering=0;filtering<2;++filtering) {
            WGPUBindGroupLayoutEntry entry=WGPU_BIND_GROUP_LAYOUT_ENTRY_INIT;
            entry.visibility=WGPUShaderStage_Fragment;
            entry.texture.sampleType=filtering ? WGPUTextureSampleType_Float : WGPUTextureSampleType_UnfilterableFloat;
            entry.texture.viewDimension=WGPUTextureViewDimension_2D;
            WGPUBindGroupLayoutDescriptor descriptor={.entryCount=1,.entries=&entry};
            WGPUBindGroupLayout layout=wgpuDeviceCreateBindGroupLayout(s->device,&descriptor);
            assert(layout);
            WGPUBindGroupDescriptor group_descriptor={.layout=layout,.entryCount=1,.entries=&binding};
            if (filtering) wgpuDevicePushErrorScope(s->device,WGPUErrorFilter_Validation);
            WGPUBindGroup group_handle=wgpuDeviceCreateBindGroup(s->device,&group_descriptor);
            if (filtering) {
                assert(!group_handle);
                expect_validation(s);
            } else {
                assert(group_handle);
                wgpuBindGroupRelease(group_handle);
            }
            wgpuBindGroupLayoutRelease(layout);
        }
        wgpuTextureViewRelease(view);
        wgpuTextureRelease(image);
    }
}

int main(void)
{
    state baseline={0};
    consumer_init(&baseline);
    wgpuDevicePushErrorScope(baseline.device,WGPUErrorFilter_Validation);
    assert(!create_texture(&baseline,WGPUTextureFormat_BGRA8Unorm,WGPUTextureUsage_StorageBinding));
    expect_validation(&baseline);
    wgpuDevicePushErrorScope(baseline.device,WGPUErrorFilter_Validation);
    assert(!create_texture(&baseline,WGPUTextureFormat_R16Unorm,WGPUTextureUsage_TextureBinding));
    expect_validation(&baseline);
    wgpuDevicePushErrorScope(baseline.device,WGPUErrorFilter_Validation);
    assert(!read_write_layout(&baseline,WGPUTextureFormat_RGBA8Unorm));
    expect_validation(&baseline);
    pipeline_refused(&baseline,"bgra8unorm","write");
    pipeline_refused(&baseline,"rg8unorm","write");
    WGPUBindGroupLayout ordinary=read_write_layout(&baseline,WGPUTextureFormat_R32Uint);
    assert(ordinary);
    wgpuBindGroupLayoutRelease(ordinary);
    const bool bgra=wgpuAdapterHasFeature(baseline.adapter,WGPUFeatureName_BGRA8UnormStorage);
    const bool tier1=wgpuAdapterHasFeature(baseline.adapter,WGPUFeatureName_TextureFormatsTier1);
    const bool float_filter=wgpuAdapterHasFeature(baseline.adapter,WGPUFeatureName_Float32Filterable);
    const bool tier2=wgpuAdapterHasFeature(baseline.adapter,WGPUFeatureName_TextureFormatsTier2);
    consumer_finish(&baseline);
    if (bgra) {
        state enabled={0};
        WGPUFeatureName feature=WGPUFeatureName_BGRA8UnormStorage;
        consumer_init_features(&enabled,&feature,1);
        shader_write(&enabled,&bgra_texel);
        pipeline_refused(&enabled,"bgra8unorm","read");
        pipeline_refused(&enabled,"bgra8unorm","read_write");
        consumer_finish(&enabled);
    }
    if (tier1) {
        state enabled={0};
        WGPUFeatureName requested[]={WGPUFeatureName_TextureFormatsTier1,WGPUFeatureName_Float32Filterable};
        consumer_init_features(&enabled,requested,float_filter ? 2 : 1);
        normalized16_bindings(&enabled);
        for (size_t i=0;i<sizeof(tier1_texels)/sizeof(*tier1_texels);++i) shader_write(&enabled,&tier1_texels[i]);
        consumer_finish(&enabled);
    }
    if (tier2) {
        state enabled={0};
        WGPUFeatureName feature=WGPUFeatureName_TextureFormatsTier2;
        consumer_init_features(&enabled,&feature,1);
        assert(wgpuDeviceHasFeature(enabled.device,WGPUFeatureName_TextureFormatsTier1));
        assert(wgpuDeviceHasFeature(enabled.device,WGPUFeatureName_RG11B10UfloatRenderable));
        WGPUTexture image=texture(&enabled,WGPUTextureFormat_R16Unorm,
            WGPUTextureUsage_StorageBinding|WGPUTextureUsage_RenderAttachment,1);
        assert(image);
        wgpuTextureRelease(image);
        wgpuDevicePushErrorScope(enabled.device,WGPUErrorFilter_Validation);
        assert(!read_write_layout(&enabled,WGPUTextureFormat_RG32Float));
        expect_validation(&enabled);
        read_write_execution(&enabled);
        consumer_finish(&enabled);
    }
    printf("PASS optional format admission; BGRA shader write=%s, Tier1 normalized16 binding and 23 written formats=%s, Tier2 rgba8 read/write=%s %s\n",
        bgra?"exercised":"unsupported",tier1?"exercised":"unsupported",tier2?"exercised":"unsupported",adapter_class_scope());
    return 0;
}
