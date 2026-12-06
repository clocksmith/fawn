/* SPDX-License-Identifier: MIT
 * Public pipeline admission. The pinned CTS clip_distances case varies the
 * first location independently of the number of user-defined vertex outputs. */
#include "consumer.h"

static WGPURenderPipeline create_pipeline(state *s, const char *source, bool points)
{
    WGPUShaderSourceWGSL wgsl=WGPU_SHADER_SOURCE_WGSL_INIT;
    wgsl.code=(WGPUStringView){source,WGPU_STRLEN};
    WGPUShaderModuleDescriptor module_desc={.nextInChain=&wgsl.chain};
    WGPUShaderModule module=wgpuDeviceCreateShaderModule(s->device,&module_desc);
    assert(module);
    WGPUColorTargetState target={.format=WGPUTextureFormat_RGBA8Unorm,.writeMask=WGPUColorWriteMask_All};
    WGPUFragmentState fragment={.module=module,.targetCount=1,.targets=&target};
    WGPURenderPipelineDescriptor desc=WGPU_RENDER_PIPELINE_DESCRIPTOR_INIT;
    desc.vertex.module=module;
    desc.fragment=&fragment;
    desc.primitive.topology=points?WGPUPrimitiveTopology_PointList:WGPUPrimitiveTopology_TriangleList;
    WGPURenderPipeline pipeline=wgpuDeviceCreateRenderPipeline(s->device,&desc);
    wgpuShaderModuleRelease(module);
    return pipeline;
}

static bool clip_pipeline(state *s, uint32_t distances, uint32_t first, uint32_t count,
    bool points, bool clip_first)
{
    char varyings[4096] = "";
    size_t used = 0;
    for (uint32_t i = 0; i < count; ++i) {
        int n = snprintf(varyings+used,sizeof(varyings)-used,"@location(%u) v%u:vec4f,",first+i,i);
        assert(n>0 && (size_t)n<sizeof(varyings)-used);
        used+=(size_t)n;
    }
    char clip[80];
    int n = snprintf(clip,sizeof(clip),"@builtin(clip_distances) clip:array<f32,%u>,",distances);
    assert(n>0 && (size_t)n<sizeof(clip));
    char source[8192];
    n = snprintf(source,sizeof(source),
        "enable clip_distances;struct V{@builtin(position) p:vec4f,%s%s}"
        "@vertex fn vs()->V{var result:V;result.p=vec4f(0,0,0,1);return result;}"
        "@fragment fn fs()->@location(0)vec4f{return vec4f(1);}",
        clip_first?clip:varyings,clip_first?varyings:clip);
    assert(n>0 && (size_t)n<sizeof(source));
    WGPURenderPipeline pipeline=create_pipeline(s,source,points);
    bool valid=pipeline!=NULL;
    wgpuRenderPipelineRelease(pipeline);
    return valid;
}

static void expect_clip_pipeline(state *s, uint32_t distances, uint32_t first, uint32_t count,
    bool points, bool clip_first, bool expected)
{
    if (!expected) wgpuDevicePushErrorScope(s->device,WGPUErrorFilter_Validation);
    bool actual=clip_pipeline(s,distances,first,count,points,clip_first);
    if (actual!=expected) fprintf(stderr,
        "clip size %u, first location %u, %u outputs, %s: expected %s, got %s\n",
        distances,first,count,points?"points":"triangles",expected?"success":"validation",
        actual?"success":"validation");
    assert(actual==expected);
    if (!expected) expect_validation(s);
}

static void clip_readback(state *s, uint32_t location)
{
    char code[1024];
    int n=snprintf(code,sizeof(code),
        "enable clip_distances;struct V{@builtin(position)p:vec4f,@location(%u)c:vec4f,"
        "@builtin(clip_distances)d:array<f32,8>}"
        "@vertex fn vs(@builtin(vertex_index)i:u32)->V{var v:V;"
        "v.p=vec4f(f32(i%%2u)-0.5,0.5-f32(i/2u),0,1);v.c=vec4f(0,1,0,1);"
        "v.d=array<f32,8>(1,1,1,1,1,1,1,1);"
        "v.d[0]=select(1.0,-1.0,i==0u);v.d[7]=select(1.0,-1.0,i==3u);"
        "return v;}@fragment fn fs(@location(%u)c:vec4f)->@location(0)vec4f{return c;}",
        location,location);
    assert(n>0 && (size_t)n<sizeof(code));
    WGPURenderPipeline pipeline=create_pipeline(s,code,true);
    assert(pipeline);
    WGPUTexture image=texture(s,WGPUTextureFormat_RGBA8Unorm,WGPUTextureUsage_RenderAttachment|WGPUTextureUsage_CopySrc,1);
    WGPUTextureView view=wgpuTextureCreateView(image,NULL);
    WGPURenderPassColorAttachment color=WGPU_RENDER_PASS_COLOR_ATTACHMENT_INIT;
    color.view=view;
    color.loadOp=WGPULoadOp_Clear;
    color.storeOp=WGPUStoreOp_Store;
    color.clearValue=(WGPUColor){0,0,0,1};
    WGPURenderPassDescriptor descriptor={.colorAttachmentCount=1,.colorAttachments=&color};
    WGPUCommandEncoder encoder=wgpuDeviceCreateCommandEncoder(s->device,NULL);
    WGPURenderPassEncoder pass=wgpuCommandEncoderBeginRenderPass(encoder,&descriptor);
    wgpuRenderPassEncoderSetPipeline(pass,pipeline);
    wgpuRenderPassEncoderDraw(pass,4,1,0,0);
    wgpuRenderPassEncoderEnd(pass);
    wgpuRenderPassEncoderRelease(pass);
    WGPUBuffer readback=buffer(s,512,WGPUBufferUsage_CopyDst|WGPUBufferUsage_MapRead);
    texture_to_buffer(encoder,image,readback,0,2,2);
    wgpuRenderPipelineRelease(pipeline);
    wgpuTextureViewRelease(view);
    wgpuTextureRelease(image);
    submit(s,encoder);
    const uint8_t *actual=map(s,readback,512);
    const uint8_t expected[2][8]={{0,0,0,255,0,255,0,255},{0,255,0,255,0,0,0,255}};
    assert(!memcmp(actual,expected[0],8) && !memcmp(actual+256,expected[1],8));
    wgpuBufferUnmap(readback);
    wgpuBufferRelease(readback);
}

int main(void)
{
    state probe={0};
    consumer_init(&probe);
    const WGPUFeatureName feature=WGPUFeatureName_ClipDistances;
    bool offered=wgpuAdapterHasFeature(probe.adapter,feature);
    consumer_finish(&probe);
    if (!offered) {
        printf("SKIP clip-distance varying locations: adapter does not offer clip-distances %s\n",adapter_class_scope());
        return 0;
    }
    state s={0};
    consumer_init_features(&s,&feature,1);
    WGPULimits limits=WGPU_LIMITS_INIT;
    assert(wgpuDeviceGetLimits(s.device,&limits)==WGPUStatus_Success);
    uint32_t cases=0;
    for (uint32_t distances=1;distances<=8;++distances) {
        const uint32_t location_limit=limits.maxInterStageShaderVariables-(distances+3)/4;
        for (unsigned points=0;points<=1;++points) {
            const uint32_t count=location_limit-points;
            /* A point costs one variable but leaves the highest location free. */
            for (uint32_t first=0;first<=2;++first) {
                bool expected=first+count<=location_limit;
                expect_clip_pipeline(&s,distances,first,count,points!=0,first==1,expected);
                ++cases;
            }
            /* One sparse varying tests each side of the high-location boundary,
             * including when the builtin is declared after the user output. */
            for (uint32_t location=location_limit-1;location<=location_limit;++location) {
                bool expected=location<location_limit;
                expect_clip_pipeline(&s,distances,location,1,points!=0,false,expected);
                ++cases;
            }
        }
    }
    clip_readback(&s,limits.maxInterStageShaderVariables-3);
    consumer_finish(&s);
    printf("PASS %u public clip-distance location and variable-count cases and four pixels with two points clipped by planes 0 and 7 %s\n",cases,adapter_class_scope());
}
