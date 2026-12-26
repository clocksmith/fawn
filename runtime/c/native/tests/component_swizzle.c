/* SPDX-License-Identifier: MIT
 * Public texture-component-swizzle: sampled views with (b,a,0,r) and (1,g,r,g)
 * swizzles read through textureLoad and a nearest textureSampleLevel return the
 * identity view's components rearranged exactly, with constant 0/1 sources. A
 * device without the feature accepts only identity swizzles; with it, an
 * unknown source value rejects. A swizzled view may carry RenderAttachment or
 * StorageBinding usage; using it as a color attachment or a storage binding is
 * the validation error (WebGPU checks the swizzle where the view is used).
 * The same reads on a texture nothing has written return zero-initialized
 * contents through the swizzle. A depth or stencil aspect reads as (V,0,0,1)
 * before its swizzle (WebGPU "Reading and Sampling Depth/Stencil Textures"). */
#include "consumer.h"
#include <stdlib.h>

static WGPUTextureView swizzled_view(WGPUTexture texture, WGPUTextureUsage usage, WGPUComponentSwizzle r,
    WGPUComponentSwizzle g, WGPUComponentSwizzle b, WGPUComponentSwizzle a)
{
    WGPUTextureComponentSwizzleDescriptor chain = {.chain={.sType=WGPUSType_TextureComponentSwizzleDescriptor},
        .swizzle={r,g,b,a}};
    WGPUTextureViewDescriptor descriptor = WGPU_TEXTURE_VIEW_DESCRIPTOR_INIT;
    descriptor.nextInChain = &chain.chain;
    descriptor.usage = usage;
    return wgpuTextureCreateView(texture,&descriptor);
}
static WGPUTexture source(state *s, WGPUTextureUsage usage)
{
    WGPUTextureDescriptor descriptor = WGPU_TEXTURE_DESCRIPTOR_INIT;
    descriptor.format = WGPUTextureFormat_RGBA8Unorm;
    descriptor.usage = usage;
    descriptor.size = (WGPUExtent3D){2,1,1};
    WGPUTexture texture = wgpuDeviceCreateTexture(s->device,&descriptor);
    assert(texture);
    return texture;
}
static void rejected(state *s, WGPUTexture texture, WGPUTextureUsage usage, WGPUComponentSwizzle r)
{
    wgpuDevicePushErrorScope(s->device,WGPUErrorFilter_Validation);
    assert(!swizzled_view(texture,usage,r,WGPUComponentSwizzle_A,WGPUComponentSwizzle_Zero,WGPUComponentSwizzle_R));
    expect_validation(s);
}
/* A swizzled view with RenderAttachment in its (default) usage is created; a
 * render pass that names it as a color attachment fails at finish(). */
static void attachment_rejected(state *s, WGPUTexture texture)
{
    WGPUTextureView view = swizzled_view(texture,0,WGPUComponentSwizzle_B,WGPUComponentSwizzle_A,
        WGPUComponentSwizzle_Zero,WGPUComponentSwizzle_R);
    assert(view);
    WGPURenderPassColorAttachment color = {.view=view,.depthSlice=WGPU_DEPTH_SLICE_UNDEFINED,
        .loadOp=WGPULoadOp_Clear,.storeOp=WGPUStoreOp_Store};
    WGPURenderPassDescriptor descriptor = {.colorAttachmentCount=1,.colorAttachments=&color};
    wgpuDevicePushErrorScope(s->device,WGPUErrorFilter_Validation);
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device,NULL);
    WGPURenderPassEncoder pass = wgpuCommandEncoderBeginRenderPass(encoder,&descriptor);
    if (pass) {
        wgpuRenderPassEncoderEnd(pass);
        wgpuRenderPassEncoderRelease(pass);
    }
    WGPUCommandBuffer commands = wgpuCommandEncoderFinish(encoder,NULL);
    if (commands) wgpuCommandBufferRelease(commands);
    wgpuCommandEncoderRelease(encoder);
    expect_validation(s);
    wgpuTextureViewRelease(view);
}
/* A swizzled view of a storage texture is created; binding it as a storage
 * texture is the validation error. */
static void storage_rejected(state *s, WGPUTexture texture)
{
    WGPUTextureView view = swizzled_view(texture,0,WGPUComponentSwizzle_B,WGPUComponentSwizzle_A,
        WGPUComponentSwizzle_Zero,WGPUComponentSwizzle_R);
    assert(view);
    WGPUBindGroupLayoutEntry entry = {.binding=0,.visibility=WGPUShaderStage_Compute,
        .storageTexture={.access=WGPUStorageTextureAccess_WriteOnly,.format=WGPUTextureFormat_RGBA8Unorm,
            .viewDimension=WGPUTextureViewDimension_2D}};
    WGPUBindGroupLayoutDescriptor layout_descriptor = {.entryCount=1,.entries=&entry};
    WGPUBindGroupLayout layout = wgpuDeviceCreateBindGroupLayout(s->device,&layout_descriptor);
    assert(layout);
    WGPUBindGroupEntry bound = {.binding=0,.textureView=view};
    WGPUBindGroupDescriptor descriptor = {.layout=layout,.entryCount=1,.entries=&bound};
    wgpuDevicePushErrorScope(s->device,WGPUErrorFilter_Validation);
    WGPUBindGroup group = wgpuDeviceCreateBindGroup(s->device,&descriptor);
    expect_validation(s);
    if (group) wgpuBindGroupRelease(group);
    wgpuBindGroupLayoutRelease(layout);
    wgpuTextureViewRelease(view);
}
static const WGPUTextureUsage sampled_usage = WGPUTextureUsage_TextureBinding | WGPUTextureUsage_CopyDst |
    WGPUTextureUsage_RenderAttachment;

/* Without the feature only identity swizzles (Undefined or each channel's own) pass. */
static void disabled(state *s)
{
    WGPUTexture texture = source(s,sampled_usage);
    WGPUTextureView identity = swizzled_view(texture,0,WGPUComponentSwizzle_R,WGPUComponentSwizzle_G,
        WGPUComponentSwizzle_B,WGPUComponentSwizzle_A);
    WGPUTextureView undefined = swizzled_view(texture,0,WGPUComponentSwizzle_Undefined,WGPUComponentSwizzle_Undefined,
        WGPUComponentSwizzle_Undefined,WGPUComponentSwizzle_Undefined);
    assert(identity && undefined);
    rejected(s,texture,WGPUTextureUsage_TextureBinding,WGPUComponentSwizzle_B);
    wgpuTextureViewRelease(identity);
    wgpuTextureViewRelease(undefined);
    wgpuTextureRelease(texture);
}

static void swizzled(state *s)
{
    WGPUTexture texture = source(s,sampled_usage);
    const uint8_t texels[8] = {0x00,0x33,0x66,0xFF, 0x11,0x22,0x44,0x88};
    WGPUTexelCopyTextureInfo destination = {.texture=texture,.aspect=WGPUTextureAspect_All};
    WGPUTexelCopyBufferLayout layout = {.bytesPerRow=8,.rowsPerImage=1};
    wgpuQueueWriteTexture(s->queue,&destination,texels,sizeof(texels),&layout,&(WGPUExtent3D){2,1,1});
    /* An unknown source rejects; RenderAttachment or StorageBinding in the view
     * usage does not, but the swizzled view is rejected where it is used. */
    rejected(s,texture,WGPUTextureUsage_TextureBinding,(WGPUComponentSwizzle)7);
    attachment_rejected(s,texture);
    WGPUTexture storage = source(s,WGPUTextureUsage_StorageBinding | WGPUTextureUsage_TextureBinding);
    storage_rejected(s,storage);
    wgpuTextureRelease(storage);

    WGPUTextureView identity = wgpuTextureCreateView(texture,NULL);
    WGPUTextureView first = swizzled_view(texture,WGPUTextureUsage_TextureBinding,WGPUComponentSwizzle_B,
        WGPUComponentSwizzle_A,WGPUComponentSwizzle_Zero,WGPUComponentSwizzle_R);
    WGPUTextureView second = swizzled_view(texture,WGPUTextureUsage_TextureBinding,WGPUComponentSwizzle_One,
        WGPUComponentSwizzle_Undefined,WGPUComponentSwizzle_R,WGPUComponentSwizzle_G);
    assert(identity && first && second);
    WGPUSamplerDescriptor nearest = WGPU_SAMPLER_DESCRIPTOR_INIT;
    WGPUSampler sampler = wgpuDeviceCreateSampler(s->device,&nearest);
    WGPUComputePipeline reader = pipeline(s,
        "@group(0) @binding(0) var i:texture_2d<f32>;"
        "@group(0) @binding(1) var f:texture_2d<f32>;"
        "@group(0) @binding(2) var t:texture_2d<f32>;"
        "@group(0) @binding(3) var p:sampler;"
        "@group(0) @binding(4) var<storage,read_write> o:array<vec4f,8>;"
        "@compute @workgroup_size(1) fn main(){for(var x=0;x<2;x++){"
        "o[x]=textureLoad(i,vec2i(x,0),0);o[2+x]=textureLoad(f,vec2i(x,0),0);o[4+x]=textureLoad(t,vec2i(x,0),0);"
        "o[6+x]=textureSampleLevel(f,p,vec2f(0.25+0.5*f32(x),0.5),0.0);}}");
    WGPUBuffer output = buffer(s,128,WGPUBufferUsage_Storage | WGPUBufferUsage_CopySrc | WGPUBufferUsage_CopyDst);
    float sentinel[32];
    for (size_t i = 0; i < 32; ++i) sentinel[i] = -1.0f;
    wgpuQueueWriteBuffer(s->queue,output,0,sentinel,sizeof(sentinel));
    WGPUBuffer readback = buffer(s,128,WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst);
    WGPUBindGroupEntry entries[5] = {{.binding=0,.textureView=identity},{.binding=1,.textureView=first},
        {.binding=2,.textureView=second},{.binding=3,.sampler=sampler},{.binding=4,.buffer=output,.size=128}};
    WGPUBindGroup bound = group(s,reader,entries,5);
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device,NULL);
    WGPUComputePassEncoder pass = wgpuCommandEncoderBeginComputePass(encoder,NULL);
    wgpuComputePassEncoderSetPipeline(pass,reader);
    wgpuComputePassEncoderSetBindGroup(pass,0,bound,0,NULL);
    wgpuComputePassEncoderDispatchWorkgroups(pass,1,1,1);
    wgpuComputePassEncoderEnd(pass);
    wgpuComputePassEncoderRelease(pass);
    wgpuCommandEncoderCopyBufferToBuffer(encoder,output,0,readback,0,128);
    submit(s,encoder);
    const float *v = map(s,readback,128);
    for (size_t x = 0; x < 2; ++x) {
        const float *id = v + x * 4;
        assert(id[0] >= 0.0f && (x == 1 || id[3] == 1.0f)); /* the identity read really ran */
        const float first_expected[4] = {id[2],id[3],0.0f,id[0]};
        const float second_expected[4] = {1.0f,id[1],id[0],id[1]};
        assert(!memcmp(v + 8 + x * 4,first_expected,16));
        assert(!memcmp(v + 16 + x * 4,second_expected,16));
        assert(!memcmp(v + 24 + x * 4,first_expected,16)); /* sampled path */
    }
    wgpuBufferUnmap(readback);
    wgpuBindGroupRelease(bound);
    wgpuBufferRelease(readback);
    wgpuBufferRelease(output);
    wgpuComputePipelineRelease(reader);
    wgpuSamplerRelease(sampler);
    wgpuTextureViewRelease(second);
    wgpuTextureViewRelease(first);
    wgpuTextureViewRelease(identity);
    wgpuTextureRelease(texture);
}

/* One dispatch of `code` over entries plus the vec4f results at binding 9. */
static void read_vectors(state *s, const char *code, WGPUBindGroupEntry *entries, size_t count, float *out,
    size_t floats)
{
    const uint64_t bytes = floats * sizeof(float);
    WGPUComputePipeline reader = pipeline(s,code);
    WGPUBuffer output = buffer(s,bytes,WGPUBufferUsage_Storage | WGPUBufferUsage_CopySrc);
    WGPUBuffer readback = buffer(s,bytes,WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst);
    entries[count] = (WGPUBindGroupEntry){.binding=9,.buffer=output,.size=bytes};
    WGPUBindGroup bound = group(s,reader,entries,count + 1);
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device,NULL);
    WGPUComputePassEncoder pass = wgpuCommandEncoderBeginComputePass(encoder,NULL);
    wgpuComputePassEncoderSetPipeline(pass,reader);
    wgpuComputePassEncoderSetBindGroup(pass,0,bound,0,NULL);
    wgpuComputePassEncoderDispatchWorkgroups(pass,1,1,1);
    wgpuComputePassEncoderEnd(pass);
    wgpuComputePassEncoderRelease(pass);
    wgpuCommandEncoderCopyBufferToBuffer(encoder,output,0,readback,0,bytes);
    submit(s,encoder);
    memcpy(out,map(s,readback,(size_t)bytes),(size_t)bytes);
    wgpuBufferUnmap(readback);
    wgpuBindGroupRelease(bound);
    wgpuBufferRelease(readback);
    wgpuBufferRelease(output);
    wgpuComputePipelineRelease(reader);
}
static void expect_vector(const char *what, const float *actual, float r, float g, float b, float a)
{
    /* Some of these are 24-bit depth; colors differ by far more than its step. */
    if (depth_near(actual[0],r) && depth_near(actual[1],g) && depth_near(actual[2],b) && depth_near(actual[3],a)) return;
    fprintf(stderr,"%s: read (%.9g,%.9g,%.9g,%.9g), expected (%g,%g,%g,%g)\n",what,(double)actual[0],(double)actual[1],
        (double)actual[2],(double)actual[3],(double)r,(double)g,(double)b,(double)a);
    abort();
}
/* A swizzle over a texture no command has written reads its zero contents. */
static void unwritten_color(state *s)
{
    WGPUTexture texture = source(s,WGPUTextureUsage_TextureBinding);
    WGPUTextureView view = swizzled_view(texture,0,WGPUComponentSwizzle_One,WGPUComponentSwizzle_R,
        WGPUComponentSwizzle_A,WGPUComponentSwizzle_One);
    WGPUSamplerDescriptor nearest = WGPU_SAMPLER_DESCRIPTOR_INIT;
    WGPUSampler sampler = wgpuDeviceCreateSampler(s->device,&nearest);
    assert(view && sampler);
    WGPUBindGroupEntry entries[3] = {{.binding=0,.textureView=view},{.binding=1,.sampler=sampler}};
    float v[8];
    read_vectors(s,"@group(0) @binding(0) var t:texture_2d<f32>;@group(0) @binding(1) var p:sampler;"
        "@group(0) @binding(9) var<storage,read_write> o:array<vec4f,2>;"
        "@compute @workgroup_size(1) fn main(){o[0]=textureLoad(t,vec2i(1,0),0);"
        "o[1]=textureSampleLevel(t,p,vec2f(0.75,0.5),0.0);}",entries,2,v,8);
    expect_vector("unwritten color textureLoad",v,1,0,0,1);
    expect_vector("unwritten color textureSampleLevel",v + 4,1,0,0,1);
    wgpuSamplerRelease(sampler);
    wgpuTextureViewRelease(view);
    wgpuTextureRelease(texture);
}
static WGPUTextureView aspect_view(WGPUTexture texture, WGPUTextureAspect aspect, WGPUComponentSwizzle r,
    WGPUComponentSwizzle g, WGPUComponentSwizzle b, WGPUComponentSwizzle a)
{
    WGPUTextureComponentSwizzleDescriptor chain = {.chain={.sType=WGPUSType_TextureComponentSwizzleDescriptor},
        .swizzle={r,g,b,a}};
    WGPUTextureViewDescriptor descriptor = WGPU_TEXTURE_VIEW_DESCRIPTOR_INIT;
    descriptor.nextInChain = &chain.chain;
    descriptor.aspect = aspect;
    WGPUTextureView view = wgpuTextureCreateView(texture,&descriptor);
    assert(view);
    return view;
}
static void clear_depth_stencil(state *s, WGPUTexture texture, bool depth, bool stencil)
{
    WGPUTextureView view = wgpuTextureCreateView(texture,NULL);
    WGPURenderPassDepthStencilAttachment attachment = WGPU_RENDER_PASS_DEPTH_STENCIL_ATTACHMENT_INIT;
    attachment.view = view;
    if (depth) {
        attachment.depthLoadOp = WGPULoadOp_Clear;
        attachment.depthStoreOp = WGPUStoreOp_Store;
        attachment.depthClearValue = 0.25f;
    }
    if (stencil) {
        attachment.stencilLoadOp = WGPULoadOp_Clear;
        attachment.stencilStoreOp = WGPUStoreOp_Store;
        attachment.stencilClearValue = 7;
    }
    WGPURenderPassDescriptor descriptor = {.depthStencilAttachment=&attachment};
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device,NULL);
    WGPURenderPassEncoder pass = wgpuCommandEncoderBeginRenderPass(encoder,&descriptor);
    wgpuRenderPassEncoderEnd(pass);
    wgpuRenderPassEncoderRelease(pass);
    submit(s,encoder);
    wgpuTextureViewRelease(view);
}
static void depth_stencil_aspects(state *s, WGPUTextureFormat format, bool depth, bool stencil, bool written)
{
    WGPUTexture target = texture(s,format,WGPUTextureUsage_RenderAttachment | WGPUTextureUsage_TextureBinding,1);
    if (written) clear_depth_stencil(s,target,depth,stencil);
    if (depth) {
        const float value = written ? 0.25f : 0.0f;
        WGPUTextureView plain = aspect_view(target,WGPUTextureAspect_DepthOnly,WGPUComponentSwizzle_R,
            WGPUComponentSwizzle_G,WGPUComponentSwizzle_B,WGPUComponentSwizzle_A);
        WGPUTextureView reversed = aspect_view(target,WGPUTextureAspect_DepthOnly,WGPUComponentSwizzle_A,
            WGPUComponentSwizzle_B,WGPUComponentSwizzle_G,WGPUComponentSwizzle_R);
        WGPUTextureView green = aspect_view(target,WGPUTextureAspect_DepthOnly,WGPUComponentSwizzle_G,
            WGPUComponentSwizzle_R,WGPUComponentSwizzle_R,WGPUComponentSwizzle_R);
        WGPUSamplerDescriptor nearest = WGPU_SAMPLER_DESCRIPTOR_INIT;
        WGPUSampler sampler = wgpuDeviceCreateSampler(s->device,&nearest);
        WGPUBindGroupEntry entries[7] = {{.binding=0,.textureView=plain},{.binding=1,.textureView=reversed},
            {.binding=2,.textureView=plain},{.binding=3,.textureView=reversed},{.binding=4,.textureView=green},
            {.binding=5,.sampler=sampler}};
        float v[16];
        read_vectors(s,"@group(0) @binding(0) var plain:texture_2d<f32>;@group(0) @binding(1) var reversed:texture_2d<f32>;"
            "@group(0) @binding(2) var d:texture_depth_2d;@group(0) @binding(3) var one:texture_depth_2d;"
            "@group(0) @binding(4) var zero:texture_depth_2d;@group(0) @binding(5) var p:sampler;"
            "@group(0) @binding(9) var<storage,read_write> o:array<vec4f,4>;"
            "@compute @workgroup_size(1) fn main(){let at=vec2i(1,1);let uv=vec2f(0.75);"
            "o[0]=textureLoad(plain,at,0);o[1]=textureLoad(reversed,at,0);"
            "o[2]=vec4f(textureLoad(d,at,0),textureLoad(one,at,0),textureLoad(zero,at,0),1.0);"
            "o[3]=vec4f(textureSampleLevel(d,p,uv,0),textureSampleLevel(one,p,uv,0),"
            "textureSampleLevel(zero,p,uv,0),1.0);}",entries,6,v,16);
        expect_vector("depth through rgba",v,value,0,0,1);
        expect_vector("depth through abgr",v + 4,1,0,0,value);
        expect_vector("texture_depth_2d textureLoad through r, a and g",v + 8,value,1,0,1);
        expect_vector("texture_depth_2d textureSampleLevel through r, a and g",v + 12,value,1,0,1);
        wgpuSamplerRelease(sampler);
        wgpuTextureViewRelease(green);
        wgpuTextureViewRelease(reversed);
        wgpuTextureViewRelease(plain);
    }
    if (stencil) {
        const float value = written ? 7.0f : 0.0f;
        WGPUTextureView plain = aspect_view(target,WGPUTextureAspect_StencilOnly,WGPUComponentSwizzle_R,
            WGPUComponentSwizzle_G,WGPUComponentSwizzle_B,WGPUComponentSwizzle_A);
        WGPUTextureView reversed = aspect_view(target,WGPUTextureAspect_StencilOnly,WGPUComponentSwizzle_A,
            WGPUComponentSwizzle_B,WGPUComponentSwizzle_G,WGPUComponentSwizzle_R);
        WGPUBindGroupEntry entries[3] = {{.binding=0,.textureView=plain},{.binding=1,.textureView=reversed}};
        float v[8];
        read_vectors(s,"@group(0) @binding(0) var plain:texture_2d<u32>;@group(0) @binding(1) var reversed:texture_2d<u32>;"
            "@group(0) @binding(9) var<storage,read_write> o:array<vec4f,2>;"
            "@compute @workgroup_size(1) fn main(){o[0]=vec4f(textureLoad(plain,vec2i(1,1),0));"
            "o[1]=vec4f(textureLoad(reversed,vec2i(1,1),0));}",entries,2,v,8);
        expect_vector("stencil through rgba",v,value,0,0,1);
        expect_vector("stencil through abgr",v + 4,1,0,0,value);
        wgpuTextureViewRelease(reversed);
        wgpuTextureViewRelease(plain);
    }
    wgpuTextureRelease(target);
}

int main(void)
{
    state s = {0};
    consumer_init(&s);
    bool offered = wgpuAdapterHasFeature(s.adapter,WGPUFeatureName_TextureComponentSwizzle);
    assert(!wgpuDeviceHasFeature(s.device,WGPUFeatureName_TextureComponentSwizzle));
    disabled(&s);
    consumer_finish(&s);
    if (!offered) {
        printf("SKIP texture-component-swizzle: not offered by this adapter %s\n",adapter_class_scope());
        return 0;
    }
    state enabled = {0};
    const WGPUFeatureName feature = WGPUFeatureName_TextureComponentSwizzle;
    consumer_init_features(&enabled,&feature,1);
    assert(wgpuDeviceHasFeature(enabled.device,feature));
    swizzled(&enabled);
    unwritten_color(&enabled);
    for (unsigned written = 0; written < 2; ++written) {
        depth_stencil_aspects(&enabled,WGPUTextureFormat_Depth32Float,true,false,written != 0);
        depth_stencil_aspects(&enabled,WGPUTextureFormat_Depth24PlusStencil8,true,true,written != 0);
        depth_stencil_aspects(&enabled,WGPUTextureFormat_Stencil8,false,true,written != 0);
    }
    consumer_finish(&enabled);
    printf("PASS public component swizzle: (b,a,0,r) and (1,g,r,g) sampled views return the identity view's "
        "rgba8unorm components rearranged exactly through textureLoad and nearest textureSampleLevel; identity "
        "swizzles need no feature, a non-identity swizzle without the feature or with an unknown source "
        "rejects, and a swizzled view used as a color attachment or storage binding rejects; an unwritten texture "
        "reads zeros through its swizzle, and depth and stencil aspects read (V,0,0,1) before theirs, written and "
        "unwritten %s\n", adapter_class_scope());
    return 0;
}
