/* SPDX-License-Identifier: MIT */
#include "consumer.h"
#include "doe_native_snapshot.h"

enum { BUFFER_COUNT = 3, WORD_COUNT = 4, BIND_OFFSET = 256,
    BUFFER_BYTES = WORD_COUNT * sizeof(uint32_t) };

static void verify(state *s, WGPUComputePipeline reader, WGPUBindGroup bindings, WGPUBuffer output,
    uint32_t expected[BUFFER_COUNT][WORD_COUNT])
{
    WGPUBuffer readback = buffer(s, wgpuBufferGetSize(output), WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead);
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    dispatch(encoder, reader, bindings);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, output, 0, readback, 0, wgpuBufferGetSize(output));
    submit(s, encoder);
    const size_t size = BUFFER_COUNT * sizeof(expected[0]);
    assert(!memcmp(map(s, readback, size), expected, size));
    wgpuBufferUnmap(readback);
    wgpuBufferRelease(readback);
    work_done(s);
}

static void refuse(state *s, WGPUBuffer live, WGPUBuffer bad)
{
    WGPUBuffer sources[] = {live, bad};
    WGPUBuffer out[] = {live, live};
    assert(!doeNativeSnapshotCloneMetalBuffers(s->device, 2, sources, out));
    assert(out[0] == live && out[1] == live);
}

static void refuse_texture(state *s, WGPUBuffer source)
{
    WGPUTexture image = texture(s, WGPUTextureFormat_RGBA8Unorm, WGPUTextureUsage_TextureBinding, 1);
    WGPUTextureView view = wgpuTextureCreateView(image, NULL);
    assert(view);
    WGPUComputePipeline sampler = pipeline(s,
        "@group(0) @binding(0) var image: texture_2d<f32>;"
        "@group(0) @binding(1) var<storage,read_write> out: array<u32>;"
        "@compute @workgroup_size(1) fn main() { out[0] = bitcast<u32>(textureLoad(image, vec2i(0,0), 0).x); }");
    const WGPUBindGroupEntry entries[] = {
        {.binding=0,.textureView=view},
        {.binding=1,.buffer=source,.size=WGPU_WHOLE_SIZE}
    };
    WGPUBindGroup parent = group(s, sampler, entries, 2);
    const DoeNativeMetalBufferGraph graph = {.bufferCount=1,.buffers=&source,.groupCount=1,.groups=&parent};
    WGPUBuffer cloned = source;
    WGPUBindGroup branch = parent;
    assert(!doeNativeSnapshotCloneMetalBufferGraph(s->device, &graph, &cloned, &branch));
    assert(cloned == source && branch == parent);
    wgpuBindGroupRelease(parent);
    wgpuComputePipelineRelease(sampler);
    wgpuTextureViewRelease(view);
    wgpuTextureRelease(image);
}

static void write_texel(state *s, WGPUTexture texture, uint8_t red)
{
    const uint8_t pixels[] = {red, 0, 0, 255};
    const WGPUTexelCopyTextureInfo to = {.texture=texture,.mipLevel=1,.origin={0,0,1},
        .aspect=WGPUTextureAspect_All};
    const WGPUTexelCopyBufferLayout layout = {.bytesPerRow=4,.rowsPerImage=1};
    const WGPUExtent3D extent = {1,1,1};
    wgpuQueueWriteTexture(s->queue, &to, pixels, sizeof(pixels), &layout, &extent);
    work_done(s);
}

static void verify_texels(state *s, WGPUComputePipeline reader, WGPUBindGroup bindings,
    WGPUBuffer output, uint32_t red)
{
    WGPUBuffer readback = buffer(s, 8, WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead);
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    dispatch(encoder, reader, bindings);
    wgpuCommandEncoderCopyBufferToBuffer(encoder, output, 0, readback, 0, 8);
    submit(s, encoder);
    const uint32_t *words = map(s, readback, 8);
    assert(words[0] == red && words[1] == 0);
    wgpuBufferUnmap(readback);
    wgpuBufferRelease(readback);
    work_done(s);
}

static void refuse_staged_zero_format(state *s)
{
    WGPUTexture image = texture(s, WGPUTextureFormat_RGB9E5Ufloat, WGPUTextureUsage_TextureBinding, 1);
    work_done(s);
    WGPUTexture child_texture = image;
    const DoeNativeMetalGraph graph = {.textureCount=1,.textures=&image};
    const DoeNativeMetalGraphOutput child = {.textures=&child_texture};
    assert(!doeNativeSnapshotCloneMetalGraph(s->device, &graph, &child));
    assert(child_texture == image);
    wgpuTextureRelease(image);
}

static void texture_graph(state *s)
{
    const WGPUTextureDescriptor descriptor = {.dimension=WGPUTextureDimension_2D,.size={2,2,2},
        .format=WGPUTextureFormat_RGBA8Unorm,.mipLevelCount=2,.sampleCount=1,
        .usage=WGPUTextureUsage_CopyDst | WGPUTextureUsage_TextureBinding | WGPUTextureUsage_StorageBinding};
    WGPUTexture image = wgpuDeviceCreateTexture(s->device, &descriptor);
    assert(image);
    WGPUTextureViewDescriptor slice = {.dimension=WGPUTextureViewDimension_2D,
        .baseMipLevel=1,.mipLevelCount=1,.baseArrayLayer=1,.arrayLayerCount=1};
    WGPUTextureView active = wgpuTextureCreateView(image, &slice);
    slice.baseArrayLayer = 0;
    WGPUTextureView untouched = wgpuTextureCreateView(image, &slice);
    assert(active && untouched);
    WGPUTexture sources[] = {image, image};
    WGPUTextureView views[] = {active, untouched, active};
    WGPUTexture clones[2] = {0};
    WGPUTextureView cloned_views[3] = {0};

    WGPUComputePipeline reader = pipeline(s,
        "@group(0) @binding(0) var source_tex: texture_2d<f32>;"
        "@group(0) @binding(1) var zero_tex: texture_2d<f32>;"
        "@group(0) @binding(2) var<storage,read_write> out: array<u32>;"
        "@compute @workgroup_size(1) fn main() {"
        "out[0] = u32(round(textureLoad(source_tex,vec2i(0),0).r*255.0));"
        "out[1] = u32(round(textureLoad(zero_tex,vec2i(0),0).r*255.0)); }");
    WGPUBuffer out = buffer(s, 8, WGPUBufferUsage_Storage | WGPUBufferUsage_CopySrc);
    WGPUBindGroup parent = group(s, reader, (WGPUBindGroupEntry[]){
        {.binding=0,.textureView=active},{.binding=1,.textureView=untouched},
        {.binding=2,.buffer=out,.size=WGPU_WHOLE_SIZE}}, 3);
    WGPUComputePipeline paint = pipeline(s,
        "@group(0) @binding(0) var target_tex: texture_storage_2d<rgba8unorm,write>;"
        "@compute @workgroup_size(1) fn main() { textureStore(target_tex,vec2i(0),vec4f(0.2,0.0,0.0,1.0)); }");
    WGPUBindGroup paint_parent = group(s, paint, (WGPUBindGroupEntry[]){
        {.binding=0,.textureView=active}}, 1);
    WGPUBindGroup sources_groups[] = {parent, paint_parent};
    write_texel(s, image, 23);

    WGPUBuffer child_buffer = out;
    WGPUBindGroup child_groups[] = {parent, paint_parent};
    DoeNativeMetalGraph graph = {
        .bufferGraph={.bufferCount=1,.buffers=&out,.groupCount=2,.groups=sources_groups},
        .textureCount=2,.textures=sources,.viewCount=1,.views=views};
    const DoeNativeMetalGraphOutput child = {.buffers=&child_buffer,.groups=child_groups,
        .textures=clones,.views=cloned_views};
    assert(!doeNativeSnapshotCloneMetalGraph(s->device, &graph, &child));
    assert(child_buffer == out && child_groups[0] == parent && child_groups[1] == paint_parent);
    assert(!clones[0] && !cloned_views[0]);
    graph.viewCount = 3;
    assert(doeNativeSnapshotCloneMetalGraph(s->device, &graph, &child));
    work_done(s);
    assert(wgpuTextureGetUsage(clones[0]) == descriptor.usage);
    assert(clones[0] && clones[0] != image && clones[0] == clones[1]);
    assert(cloned_views[0] && cloned_views[0] != active && cloned_views[0] == cloned_views[2]);

    verify_texels(s, reader, child_groups[0], child_buffer, 23);
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    dispatch(encoder, paint, child_groups[1]);
    submit(s, encoder);
    verify_texels(s, reader, parent, out, 23);
    verify_texels(s, reader, child_groups[0], child_buffer, 51);
    write_texel(s, image, 88);
    verify_texels(s, reader, parent, out, 88);
    verify_texels(s, reader, child_groups[0], child_buffer, 51);

    wgpuBindGroupRelease(child_groups[1]);
    wgpuBindGroupRelease(child_groups[0]);
    wgpuBindGroupRelease(paint_parent);
    wgpuComputePipelineRelease(paint);
    wgpuBindGroupRelease(parent);
    for (size_t i = 0; i < 3; i++) wgpuTextureViewRelease(cloned_views[i]);
    for (size_t i = 0; i < 2; i++) wgpuTextureRelease(clones[i]);
    wgpuBufferRelease(child_buffer);
    wgpuBufferRelease(out);
    wgpuComputePipelineRelease(reader);
    wgpuTextureViewRelease(untouched);
    wgpuTextureViewRelease(active);
    wgpuTextureRelease(image);
}

static void clear_depth(state *s, WGPUTextureView view, float value)
{
    const WGPURenderPassDepthStencilAttachment attachment = {.view=view,
        .depthClearValue=value,.depthLoadOp=WGPULoadOp_Clear,.depthStoreOp=WGPUStoreOp_Store};
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    WGPURenderPassEncoder pass = wgpuCommandEncoderBeginRenderPass(encoder,
        &(WGPURenderPassDescriptor){.depthStencilAttachment=&attachment});
    assert(pass);
    wgpuRenderPassEncoderEnd(pass);
    wgpuRenderPassEncoderRelease(pass);
    submit(s, encoder);
    work_done(s);
}

static void depth_graph(state *s)
{
    WGPUTexture image = texture(s, WGPUTextureFormat_Depth32Float,
        WGPUTextureUsage_RenderAttachment | WGPUTextureUsage_TextureBinding, 1);
    WGPUTextureView view = wgpuTextureCreateView(image, NULL);
    assert(view);
    WGPUComputePipeline reader = pipeline(s,
        "@group(0) @binding(0) var z_tex: texture_depth_2d;"
        "@group(0) @binding(1) var<storage,read_write> out: array<u32>;"
        "@compute @workgroup_size(1) fn main() { out[0] = u32(textureLoad(z_tex,vec2i(0),0)*4.0); out[1]=0u; }");
    WGPUBuffer out = buffer(s, 8, WGPUBufferUsage_Storage | WGPUBufferUsage_CopySrc);
    WGPUBindGroup parent = group(s, reader, (WGPUBindGroupEntry[]){
        {.binding=0,.textureView=view},{.binding=1,.buffer=out,.size=WGPU_WHOLE_SIZE}}, 2);
    clear_depth(s, view, 0.25f);

    WGPUTexture copy = NULL;
    WGPUTextureView child_view = NULL;
    WGPUBuffer child_buffer = NULL;
    WGPUBindGroup child_group = NULL;
    const DoeNativeMetalGraph graph = {
        .bufferGraph={.bufferCount=1,.buffers=&out,.groupCount=1,.groups=&parent},
        .textureCount=1,.textures=&image,.viewCount=1,.views=&view};
    const DoeNativeMetalGraphOutput child = {.buffers=&child_buffer,.groups=&child_group,
        .textures=&copy,.views=&child_view};
    assert(doeNativeSnapshotCloneMetalGraph(s->device, &graph, &child));
    work_done(s);
    verify_texels(s, reader, child_group, child_buffer, 1);
    clear_depth(s, child_view, 0.5f);
    verify_texels(s, reader, parent, out, 1);
    verify_texels(s, reader, child_group, child_buffer, 2);
    clear_depth(s, view, 0.75f);
    verify_texels(s, reader, parent, out, 3);
    verify_texels(s, reader, child_group, child_buffer, 2);

    wgpuBindGroupRelease(child_group);
    wgpuBindGroupRelease(parent);
    wgpuBufferRelease(child_buffer);
    wgpuBufferRelease(out);
    wgpuComputePipelineRelease(reader);
    wgpuTextureViewRelease(child_view);
    wgpuTextureViewRelease(view);
    wgpuTextureRelease(copy);
    wgpuTextureRelease(image);
}

enum { FLUID_FIELD_COUNT = 8, FLUID_READBACK_STRIDE = 256 };

static void write_fluid_texel(state *s, WGPUTexture field, float value)
{
    const float texel[] = {value, 0.0f, 0.0f, 1.0f};
    const uint32_t texel_bytes = wgpuTextureGetFormat(field) == WGPUTextureFormat_R32Float
        ? sizeof(texel[0]) : sizeof(texel);
    const WGPUTexelCopyTextureInfo target = {.texture = field, .aspect = WGPUTextureAspect_All};
    const WGPUTexelCopyBufferLayout layout = {.bytesPerRow = texel_bytes, .rowsPerImage = 1};
    const WGPUExtent3D size = {1, 1, 1};
    wgpuQueueWriteTexture(s->queue, &target, texel, texel_bytes, &layout, &size);
}

static void check_fluid_texels(state *s, WGPUTexture fields[FLUID_FIELD_COUNT], float first)
{
    const size_t bytes = FLUID_FIELD_COUNT * FLUID_READBACK_STRIDE;
    WGPUBuffer readback = buffer(s, bytes, WGPUBufferUsage_CopyDst | WGPUBufferUsage_MapRead);
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    for (size_t i = 0; i < FLUID_FIELD_COUNT; i++) {
        const WGPUTexelCopyTextureInfo source = {.texture = fields[i], .aspect = WGPUTextureAspect_All};
        const WGPUTexelCopyBufferInfo target = {.buffer = readback,
            .layout = {.offset = i * FLUID_READBACK_STRIDE,
                       .bytesPerRow = FLUID_READBACK_STRIDE, .rowsPerImage = 1}};
        const WGPUExtent3D size = {1, 1, 1};
        wgpuCommandEncoderCopyTextureToBuffer(encoder, &source, &target, &size);
    }
    submit(s, encoder);
    const unsigned char *data = map(s, readback, bytes);
    for (size_t i = 0; i < FLUID_FIELD_COUNT; i++) {
        const float expected = first + (float)i;
        assert(memcmp(data + i * FLUID_READBACK_STRIDE, &expected, sizeof(expected)) == 0);
    }
    wgpuBufferUnmap(readback);
    wgpuBufferRelease(readback);
    work_done(s);
}

static void restore_fluid_fields(state *s, WGPUTexture candidates[FLUID_FIELD_COUNT],
    const WGPUTexture snapshot[FLUID_FIELD_COUNT])
{
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    for (size_t i = 0; i < FLUID_FIELD_COUNT; i++) {
        const WGPUTexelCopyTextureInfo source = {.texture = snapshot[i],
            .aspect = WGPUTextureAspect_All};
        const WGPUTexelCopyTextureInfo destination = {.texture = candidates[i],
            .aspect = WGPUTextureAspect_All};
        const WGPUExtent3D extent = {wgpuTextureGetWidth(snapshot[i]),
            wgpuTextureGetHeight(snapshot[i]), 1};
        wgpuCommandEncoderCopyTextureToTexture(encoder, &source, &destination, &extent);
    }
    submit(s, encoder);
    work_done(s);
}

/* Both faces of velocity, dye and pressure, plus divergence and curl. Test the
 * native full-copy primitive with Dreamvision's field shapes and usages, then
 * edit one child and the parent independently. */
static void fluid_texture_graph(state *s)
{
    const WGPUExtent3D sim = {128, 72, 1}, dye = {320, 180, 1};
    const WGPUExtent3D sizes[FLUID_FIELD_COUNT] = {sim, sim, dye, dye, sim, sim, sim, sim};
    const WGPUTextureUsage usage = WGPUTextureUsage_StorageBinding | WGPUTextureUsage_TextureBinding |
        WGPUTextureUsage_CopySrc | WGPUTextureUsage_CopyDst;
    WGPUTexture parent[FLUID_FIELD_COUNT];
    WGPUTexture first[FLUID_FIELD_COUNT] = {0};
    WGPUTexture second[FLUID_FIELD_COUNT] = {0};
    for (size_t i = 0; i < FLUID_FIELD_COUNT; i++) {
        WGPUTextureDescriptor descriptor = WGPU_TEXTURE_DESCRIPTOR_INIT;
        descriptor.size = sizes[i];
        descriptor.format = i < 4 ? WGPUTextureFormat_RGBA32Float : WGPUTextureFormat_R32Float;
        descriptor.usage = usage;
        parent[i] = wgpuDeviceCreateTexture(s->device, &descriptor);
        assert(parent[i]);
        write_fluid_texel(s, parent[i], 1.0f + (float)i);
    }
    work_done(s);
    const DoeNativeMetalGraph graph = {.textureCount = FLUID_FIELD_COUNT, .textures = parent};
    const DoeNativeMetalGraphOutput first_output = {.textures = first};
    const DoeNativeMetalGraphOutput second_output = {.textures = second};
    assert(doeNativeSnapshotCloneMetalGraph(s->device, &graph, &first_output));
    work_done(s);
    assert(doeNativeSnapshotCloneMetalGraph(s->device, &graph, &second_output));
    work_done(s);
    check_fluid_texels(s, first, 1.0f);
    check_fluid_texels(s, second, 1.0f);
    for (size_t i = 0; i < FLUID_FIELD_COUNT; i++) {
        assert(first[i] != parent[i] && second[i] != parent[i] && first[i] != second[i]);
        assert(wgpuTextureGetUsage(first[i]) == usage && wgpuTextureGetUsage(second[i]) == usage);
        write_fluid_texel(s, first[i], 20.0f + (float)i);
        write_fluid_texel(s, parent[i], 40.0f + (float)i);
    }
    check_fluid_texels(s, first, 20.0f);
    check_fluid_texels(s, second, 1.0f);
    check_fluid_texels(s, parent, 40.0f);
    /* Use the second child as an immutable checkpoint. Restore over the first
     * child's live texture handles twice, with different intervening writes. */
    for (unsigned trial = 0; trial < 2; ++trial) {
        restore_fluid_fields(s, first, second);
        check_fluid_texels(s, first, 1.0f);
        const float edit = 60.0f + 10.0f * (float)trial;
        for (size_t i = 0; i < FLUID_FIELD_COUNT; i++) {
            write_fluid_texel(s, first[i], edit + (float)i);
        }
        check_fluid_texels(s, first, edit);
        check_fluid_texels(s, parent, 40.0f);
        check_fluid_texels(s, second, 1.0f);
    }
    for (size_t i = 0; i < FLUID_FIELD_COUNT; i++) {
        wgpuTextureRelease(second[i]);
        wgpuTextureRelease(first[i]);
        wgpuTextureRelease(parent[i]);
    }
    puts("PASS Metal fluid texture graphs: eight full-copy fields, isolation and repeated restore");
}

static WGPUComputePipeline writer(state *s, WGPUBindGroupLayout layout)
{
    WGPUPipelineLayout pipeline_layout = wgpuDeviceCreatePipelineLayout(s->device,
        &(WGPUPipelineLayoutDescriptor){.bindGroupLayoutCount=1,.bindGroupLayouts=&layout});
    assert(pipeline_layout);
    WGPUShaderSourceWGSL wgsl = {
        .chain={.sType=WGPUSType_ShaderSourceWGSL},
        .code={"@group(0) @binding(0) var<storage,read_write> values: array<u32>;"
            "@compute @workgroup_size(4) fn main(@builtin(local_invocation_index) i:u32) { values[i] += 10u; }",WGPU_STRLEN}
    };
    WGPUShaderModule module = wgpuDeviceCreateShaderModule(s->device,
        &(WGPUShaderModuleDescriptor){.nextInChain=&wgsl.chain});
    assert(module);
    WGPUComputePipeline result = wgpuDeviceCreateComputePipeline(s->device,
        &(WGPUComputePipelineDescriptor){.layout=pipeline_layout,.compute={.module=module,.entryPoint={"main",WGPU_STRLEN}}});
    assert(result);
    wgpuShaderModuleRelease(module);
    wgpuPipelineLayoutRelease(pipeline_layout);
    return result;
}

static void advance(state *s, WGPUComputePipeline pipeline, WGPUBindGroup bindings)
{
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    WGPUComputePassEncoder pass = wgpuCommandEncoderBeginComputePass(encoder, NULL);
    const uint32_t dynamic = BIND_OFFSET;
    wgpuComputePassEncoderSetPipeline(pass, pipeline);
    wgpuComputePassEncoderSetBindGroup(pass, 0, bindings, 1, &dynamic);
    wgpuComputePassEncoderDispatchWorkgroups(pass, 1, 1, 1);
    wgpuComputePassEncoderEnd(pass);
    wgpuComputePassEncoderRelease(pass);
    submit(s, encoder);
}

int main(void)
{
    consumer_line_output();
    state s = {0};
    consumer_init(&s);
    refuse_staged_zero_format(&s);
    texture_graph(&s);
    depth_graph(&s);
    fluid_texture_graph(&s);
    const WGPUBufferUsage usage = WGPUBufferUsage_CopyDst | WGPUBufferUsage_Storage;
    uint32_t original[BUFFER_COUNT][WORD_COUNT] = {{1, 2, 3, 4}, {5, 6, 7, 8}, {9, 10, 11, 12}};
    uint32_t child[BUFFER_COUNT][WORD_COUNT];
    memcpy(child, original, sizeof(child));
    WGPUBuffer sources[BUFFER_COUNT + 2];
    WGPUBuffer clones[BUFFER_COUNT + 2] = {0};
    for (size_t i = 0; i < BUFFER_COUNT; ++i) {
        sources[i] = buffer(&s, BIND_OFFSET + BUFFER_BYTES, usage);
        wgpuQueueWriteBuffer(s.queue, sources[i], BIND_OFFSET, original[i], BUFFER_BYTES);
    }
    WGPUBufferDescriptor mapped_descriptor = {.size=16,.usage=usage,.mappedAtCreation=WGPU_TRUE};
    WGPUBuffer mapped_source = wgpuDeviceCreateBuffer(s.device, &mapped_descriptor);
    assert(mapped_source);
    refuse(&s, sources[0], mapped_source);
    wgpuBufferUnmap(mapped_source);
    wgpuBufferRelease(mapped_source);
    WGPUBuffer destroyed = buffer(&s, 16, usage);
    wgpuBufferDestroy(destroyed);
    refuse(&s, sources[0], destroyed);
    wgpuBufferRelease(destroyed);
    refuse(&s, sources[0], NULL);
    work_done(&s);
    refuse_texture(&s, sources[0]);

    WGPUBuffer duplicate[] = {sources[0], sources[0]};
    WGPUBuffer legacy_clones[2] = {0};
    assert(doeNativeSnapshotCloneMetalBuffers(s.device, 2, duplicate, legacy_clones));
    assert(legacy_clones[0] != legacy_clones[1]);
    work_done(&s);
    wgpuBufferRelease(legacy_clones[0]);
    wgpuBufferRelease(legacy_clones[1]);

    WGPUComputePipeline reader = pipeline(&s,
        "@group(0) @binding(0) var<storage,read> a: array<u32>;"
        "@group(0) @binding(1) var<storage,read> b: array<u32>;"
        "@group(0) @binding(2) var<storage,read> c: array<u32>;"
        "@group(0) @binding(3) var<storage,read_write> out: array<u32>;"
        "@compute @workgroup_size(4) fn main(@builtin(local_invocation_index) i:u32) {"
        "out[i] = a[i]; out[4u+i] = b[i]; out[8u+i] = c[i]; }");
    const size_t count = sizeof(sources) / sizeof(sources[0]);
    const size_t output = BUFFER_COUNT;
    sources[output] = buffer(&s, BUFFER_COUNT * BUFFER_BYTES, WGPUBufferUsage_Storage | WGPUBufferUsage_CopySrc);
    sources[count - 1] = sources[0];
    wgpuBufferAddRef(sources[count - 1]);
    WGPUBindGroupEntry read_entries[] = {
        {.binding=0,.buffer=sources[0],.offset=BIND_OFFSET,.size=BUFFER_BYTES},
        {.binding=1,.buffer=sources[1],.offset=BIND_OFFSET,.size=BUFFER_BYTES},
        {.binding=2,.buffer=sources[2],.offset=BIND_OFFSET,.size=BUFFER_BYTES},
        {.binding=3,.buffer=sources[output],.size=WGPU_WHOLE_SIZE}
    };
    WGPUBindGroupLayoutEntry storage = {.binding=0,.visibility=WGPUShaderStage_Compute,
        .buffer={.type=WGPUBufferBindingType_Storage,.hasDynamicOffset=WGPU_TRUE,.minBindingSize=BUFFER_BYTES}};
    WGPUBindGroupLayout write_layout = wgpuDeviceCreateBindGroupLayout(s.device,
        &(WGPUBindGroupLayoutDescriptor){.entryCount=1,.entries=&storage});
    assert(write_layout);
    WGPUComputePipeline update = writer(&s, write_layout);
    const WGPUBindGroupEntry write_entry = {.binding=0,.buffer=sources[0],.size=BUFFER_BYTES};
    WGPUBindGroup parent[] = {
        wgpuDeviceCreateBindGroup(s.device,
            &(WGPUBindGroupDescriptor){.layout=write_layout,.entryCount=1,.entries=&write_entry}),
        group(&s, reader, read_entries, sizeof(read_entries) / sizeof(read_entries[0]))
    };
    assert(parent[0] && parent[1]);
    wgpuBindGroupLayoutRelease(write_layout);
    WGPUBindGroup branch[] = {parent[0], parent[1]};
    verify(&s, reader, parent[1], sources[output], original);

    // Let the first group rebuild, then make the second group refuse a missing
    // dependency. The caller must not see a partially rebuilt graph.
    DoeNativeMetalBufferGraph graph = {.bufferCount=1,.buffers=sources,.groupCount=2,.groups=parent};
    clones[0] = sources[0];
    assert(!doeNativeSnapshotCloneMetalBufferGraph(s.device, &graph, clones, branch));
    assert(clones[0] == sources[0] && !clones[1] && branch[0] == parent[0] && branch[1] == parent[1]);
    graph.bufferCount = count;
    assert(doeNativeSnapshotCloneMetalBufferGraph(s.device, &graph, clones, branch));
    work_done(&s);
    for (size_t i = 0; i < count; ++i) {
        assert(clones[i] && clones[i] != sources[i]);
        assert(wgpuBufferGetSize(clones[i]) == wgpuBufferGetSize(sources[i]));
        assert(wgpuBufferGetUsage(clones[i]) == wgpuBufferGetUsage(sources[i]));
    }
    assert(clones[count - 1] == clones[0]);
    assert(branch[0] != parent[0] && branch[1] != parent[1]);
    wgpuBufferRelease(clones[count - 1]);
    clones[count - 1] = NULL;

    verify(&s, reader, branch[1], clones[output], child);
    advance(&s, update, branch[0]);
    for (size_t i = 0; i < WORD_COUNT; ++i) child[0][i] += 10;
    verify(&s, reader, parent[1], sources[output], original);
    verify(&s, reader, branch[1], clones[output], child);

    advance(&s, update, parent[0]);
    for (size_t i = 0; i < WORD_COUNT; ++i) original[0][i] += 10;
    original[1][0] = 42;
    wgpuQueueWriteBuffer(s.queue, sources[1], BIND_OFFSET, original[1], sizeof(original[1][0]));
    verify(&s, reader, parent[1], sources[output], original);
    verify(&s, reader, branch[1], clones[output], child);

    wgpuBindGroupRelease(parent[0]);
    wgpuBindGroupRelease(parent[1]);
    wgpuBindGroupRelease(branch[0]);
    wgpuBindGroupRelease(branch[1]);
    wgpuComputePipelineRelease(update);
    wgpuComputePipelineRelease(reader);
    for (size_t i = 0; i < count; ++i) {
        wgpuBufferRelease(sources[i]);
        wgpuBufferRelease(clones[i]);
    }
    consumer_finish(&s);
    printf("PASS Metal capture: rebuilt buffer and texture bindings, mip/layer and depth integrity, independent writes and atomic refusal %s\n",
        adapter_class_scope());
    return 0;
}
