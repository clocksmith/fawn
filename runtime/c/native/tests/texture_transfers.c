/* SPDX-License-Identifier: MIT
 * Portable public color texture lifecycle/copy consumer; no sampling claim. */
#include "consumer.h"

static WGPUTexture image(state *s)
{
    WGPUTextureDescriptor desc = WGPU_TEXTURE_DESCRIPTOR_INIT;
    desc.size = (WGPUExtent3D){3,3,1};
    desc.format = WGPUTextureFormat_RGBA8Uint;
    desc.usage = WGPUTextureUsage_CopySrc|WGPUTextureUsage_CopyDst|WGPUTextureUsage_TextureBinding;
    WGPUTexture result = wgpuDeviceCreateTexture(s->device,&desc);
    assert(result);
    return result;
}
static void download(WGPUCommandEncoder encoder,WGPUTexture source,WGPUBuffer destination)
{
    WGPUTexelCopyTextureInfo from = {.texture=source};
    WGPUTexelCopyBufferInfo to = {.buffer=destination,.layout={.offset=4,.bytesPerRow=256,.rowsPerImage=3}};
    WGPUExtent3D size = {3,3,1};
    wgpuCommandEncoderCopyTextureToBuffer(encoder,&from,&to,&size);
}
static void verify(state *s,WGPUBuffer buffer,const unsigned char pixels[36],unsigned char padding)
{
    const unsigned char *bytes = map(s,buffer,532);
    for (size_t i = 0; i < 532; ++i) {
        unsigned char expected = padding;
        for (size_t row = 0; row < 3; ++row)
            if (i >= 4 + row * 256 && i < 16 + row * 256) expected = pixels[row * 12 + i - 4 - row * 256];
        assert(bytes[i] == expected);
    }
    wgpuBufferUnmap(buffer);
}
static void empty_copy_lifetimes(state *s)
{
    for (unsigned axis = 0; axis < 3; ++axis) for (unsigned destroyed = 0; destroyed < 3; ++destroyed) {
        WGPUTextureDescriptor descriptor = WGPU_TEXTURE_DESCRIPTOR_INIT;
        descriptor.dimension = WGPUTextureDimension_2D;
        descriptor.size = (WGPUExtent3D){3,3,1};
        descriptor.format = WGPUTextureFormat_RGBA8Unorm;
        descriptor.usage = WGPUTextureUsage_CopySrc | WGPUTextureUsage_CopyDst;
        WGPUTexture textures[2] = {wgpuDeviceCreateTexture(s->device, &descriptor),
            wgpuDeviceCreateTexture(s->device, &descriptor)};
        assert(textures[0] && textures[1]);
        WGPUTexelCopyTextureInfo from = {.texture=textures[0]}, to = {.texture=textures[1]};
        WGPUExtent3D size = {1,1,1};
        if (axis == 0) size.width = 0;
        else if (axis == 1) size.height = 0;
        else size.depthOrArrayLayers = 0;
        WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
        wgpuCommandEncoderCopyTextureToTexture(encoder, &from, &to, &size);
        WGPUCommandBuffer commands = wgpuCommandEncoderFinish(encoder, NULL);
        assert(commands);
        wgpuCommandEncoderRelease(encoder);
        if (destroyed) wgpuTextureDestroy(textures[destroyed - 1]);
        wgpuTextureRelease(textures[0]);
        wgpuTextureRelease(textures[1]);
        if (destroyed) wgpuDevicePushErrorScope(s->device, WGPUErrorFilter_Validation);
        wgpuQueueSubmit(s->queue, 1, &commands);
        if (destroyed) expect_validation(s);
        wgpuCommandBufferRelease(commands);
    }
}

static void empty_buffer_texture_lifetimes(state *s)
{
    for (unsigned direction = 0; direction < 2; ++direction)
        for (unsigned axis = 0; axis < 3; ++axis) for (unsigned changed = 0; changed < 4; ++changed) {
            WGPUTextureDescriptor descriptor = WGPU_TEXTURE_DESCRIPTOR_INIT;
            descriptor.dimension = WGPUTextureDimension_2D;
            descriptor.size = (WGPUExtent3D){1,1,1};
            descriptor.format = WGPUTextureFormat_RGBA8Unorm;
            descriptor.usage = WGPUTextureUsage_CopySrc | WGPUTextureUsage_CopyDst;
            WGPUTexture texture = wgpuDeviceCreateTexture(s->device, &descriptor);
            assert(texture);
            WGPUBuffer bytes = buffer(s, 256, direction ? WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst :
                WGPUBufferUsage_MapWrite | WGPUBufferUsage_CopySrc);
            WGPUTexelCopyTextureInfo image_copy = {.texture=texture};
            WGPUTexelCopyBufferInfo buffer_copy = {.buffer=bytes, .layout={.bytesPerRow=256, .rowsPerImage=1}};
            WGPUExtent3D size = {1,1,1};
            if (axis == 0) size.width = 0;
            else if (axis == 1) size.height = 0;
            else size.depthOrArrayLayers = 0;
            WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
            if (direction) wgpuCommandEncoderCopyTextureToBuffer(encoder, &image_copy, &buffer_copy, &size);
            else wgpuCommandEncoderCopyBufferToTexture(encoder, &buffer_copy, &image_copy, &size);
            WGPUCommandBuffer commands = wgpuCommandEncoderFinish(encoder, NULL);
            assert(commands);
            wgpuCommandEncoderRelease(encoder);
            if (changed == 1) wgpuBufferDestroy(bytes);
            if (changed == 2) wgpuTextureDestroy(texture);
            if (changed == 3) {
                unsigned before = s->mapped;
                WGPUBufferMapCallbackInfo callback = {.mode=WGPUCallbackMode_AllowSpontaneous,
                    .callback=mapped, .userdata1=s};
                wait_future(s, wgpuBufferMapAsync(bytes, direction ? WGPUMapMode_Read : WGPUMapMode_Write,
                    0, 256, callback));
                assert(s->mapped == before + 1);
            }
            wgpuBufferRelease(bytes);
            wgpuTextureRelease(texture);
            if (changed) wgpuDevicePushErrorScope(s->device, WGPUErrorFilter_Validation);
            wgpuQueueSubmit(s->queue, 1, &commands);
            if (changed) expect_validation(s);
            wgpuCommandBufferRelease(commands);
        }
}

/* 512-byte-aligned image offsets with a 256-byte pitch are native placed
 * footprints (D3D12 copies them directly, one region per layer); a 768-byte
 * image stride puts the second layer at 1280 and stages instead. Both must
 * move exactly the texels and leave every other byte as it was. */
enum { ALIGNED_SIZE = 2560, ALIGNED_OFFSET = 512 };
static unsigned char aligned_texel(uint32_t layer, uint32_t y, uint32_t x, uint32_t c)
{
    return (unsigned char)(1u + layer * 64u + y * 16u + x * 4u + c);
}
static size_t aligned_index(uint32_t rows_per_image, uint32_t layer, uint32_t y, uint32_t x, uint32_t c)
{
    return ALIGNED_OFFSET + ((size_t)layer * rows_per_image + y) * 256u + x * 4u + c;
}
static void aligned_download(state *s, WGPUTexture texture, uint32_t rows_per_image)
{
    WGPUBuffer readback = buffer(s, ALIGNED_SIZE, WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst);
    unsigned char fill[ALIGNED_SIZE];
    memset(fill, 0xa7, sizeof(fill));
    wgpuQueueWriteBuffer(s->queue, readback, 0, fill, sizeof(fill));
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    WGPUTexelCopyTextureInfo from = {.texture=texture};
    WGPUTexelCopyBufferInfo to = {.buffer=readback,
        .layout={.offset=ALIGNED_OFFSET,.bytesPerRow=256,.rowsPerImage=rows_per_image}};
    WGPUExtent3D size = {3,3,2};
    wgpuCommandEncoderCopyTextureToBuffer(encoder, &from, &to, &size);
    submit(s, encoder);
    unsigned char expected[ALIGNED_SIZE];
    memset(expected, 0xa7, sizeof(expected));
    for (uint32_t layer = 0; layer < 2; ++layer) for (uint32_t y = 0; y < 3; ++y)
        for (uint32_t x = 0; x < 3; ++x) for (uint32_t c = 0; c < 4; ++c)
            expected[aligned_index(rows_per_image, layer, y, x, c)] = aligned_texel(layer, y, x, c);
    const unsigned char *bytes = map(s, readback, ALIGNED_SIZE);
    for (size_t i = 0; i < ALIGNED_SIZE; ++i) assert(bytes[i] == expected[i]);
    wgpuBufferUnmap(readback);
    wgpuBufferRelease(readback);
}
static void aligned_transfers(state *s)
{
    WGPUTextureDescriptor descriptor = WGPU_TEXTURE_DESCRIPTOR_INIT;
    descriptor.size = (WGPUExtent3D){3,3,2};
    descriptor.format = WGPUTextureFormat_RGBA8Uint;
    descriptor.usage = WGPUTextureUsage_CopySrc | WGPUTextureUsage_CopyDst;
    WGPUTexture texture = wgpuDeviceCreateTexture(s->device, &descriptor);
    assert(texture);
    /* Upload from an aligned layout whose padding holds bytes that must not land. */
    unsigned char source[ALIGNED_SIZE];
    memset(source, 0xee, sizeof(source));
    for (uint32_t layer = 0; layer < 2; ++layer) for (uint32_t y = 0; y < 3; ++y)
        for (uint32_t x = 0; x < 3; ++x) for (uint32_t c = 0; c < 4; ++c)
            source[aligned_index(4, layer, y, x, c)] = aligned_texel(layer, y, x, c);
    WGPUBuffer upload = buffer(s, ALIGNED_SIZE, WGPUBufferUsage_CopySrc | WGPUBufferUsage_CopyDst);
    wgpuQueueWriteBuffer(s->queue, upload, 0, source, sizeof(source));
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
    WGPUTexelCopyBufferInfo from = {.buffer=upload,.layout={.offset=ALIGNED_OFFSET,.bytesPerRow=256,.rowsPerImage=4}};
    WGPUTexelCopyTextureInfo to = {.texture=texture};
    WGPUExtent3D size = {3,3,2};
    wgpuCommandEncoderCopyBufferToTexture(encoder, &from, &to, &size);
    submit(s, encoder);
    wgpuBufferRelease(upload);
    aligned_download(s, texture, 4); /* Layers at 512 and 1536: direct. */
    aligned_download(s, texture, 3); /* Second layer at 1280: staged. */
    wgpuTextureRelease(texture);
}

/* Copy between each pair of WebGPU dimensions. Array layers and volume Z
 * slices carry independent origins, including a copy spanning two planes. */
static void mixed_dimension_copies(state *s)
{
    const WGPUTextureDimension dims[] = {WGPUTextureDimension_1D, WGPUTextureDimension_2D, WGPUTextureDimension_3D};
    const WGPUExtent3D sizes[] = {{4, 1, 1}, {4, 3, 4}, {4, 3, 4}};
    for (size_t src = 0; src < 3; ++src) for (size_t dst = 0; dst < 3; ++dst) {
        if (src == dst) continue;
        WGPUTextureDescriptor desc = WGPU_TEXTURE_DESCRIPTOR_INIT;
        desc.format = WGPUTextureFormat_RGBA8Unorm;
        desc.usage = WGPUTextureUsage_CopySrc | WGPUTextureUsage_CopyDst;
        desc.dimension = dims[src];
        desc.size = sizes[src];
        WGPUTexture a = wgpuDeviceCreateTexture(s->device, &desc);
        desc.dimension = dims[dst];
        desc.size = sizes[dst];
        WGPUTexture b = wgpuDeviceCreateTexture(s->device, &desc);
        assert(a && b);
        uint32_t input[48];
        for (uint32_t i = 0; i < 48; ++i) input[i] = 0x12340000u + i + 1;
        WGPUTexelCopyTextureInfo from = {.texture = a}, to = {.texture = b};
        WGPUTexelCopyBufferLayout layout = {.bytesPerRow = 16, .rowsPerImage = sizes[src].height};
        wgpuQueueWriteTexture(s->queue, &from, input, sizeof(input), &layout, &sizes[src]);
        from.origin = (WGPUOrigin3D){1, src ? 1u : 0u, src ? 2u : 0u};
        to.origin = (WGPUOrigin3D){0, 0, dst ? 1u : 0u};
        WGPUExtent3D extent = {3, src && dst ? 2u : 1u, src && dst ? 2u : 1u};
        const uint32_t stride = 64, plane = stride * sizes[dst].height;
        size_t bytes = plane * sizeof(uint32_t) * sizes[dst].depthOrArrayLayers;
        WGPUBuffer readback = buffer(s, bytes, WGPUBufferUsage_MapRead | WGPUBufferUsage_CopyDst);
        WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s->device, NULL);
        /* A one-dimensional endpoint still has height and depth one. */
        if (src == 0 || dst == 0) {
            WGPUExtent3D too_tall = extent;
            too_tall.height = 2;
            WGPUCommandEncoder invalid = wgpuDeviceCreateCommandEncoder(s->device, NULL);
            wgpuDevicePushErrorScope(s->device, WGPUErrorFilter_Validation);
            wgpuCommandEncoderCopyTextureToTexture(invalid, &from, &to, &too_tall);
            finish_invalid(invalid);
            expect_validation(s);
            wgpuCommandEncoderRelease(invalid);
        }
        wgpuCommandEncoderCopyTextureToTexture(encoder, &from, &to, &extent);
        WGPUTexelCopyTextureInfo whole = {.texture = b};
        WGPUTexelCopyBufferInfo result = {.buffer = readback, .layout = {.bytesPerRow = 256, .rowsPerImage = sizes[dst].height}};
        wgpuCommandEncoderCopyTextureToBuffer(encoder, &whole, &result, &sizes[dst]);
        wgpuTextureRelease(a);
        wgpuTextureRelease(b);
        submit(s, encoder);
        const uint32_t *data = map(s, readback, bytes);
        for (uint32_t z = 0; z < sizes[dst].depthOrArrayLayers; ++z)
            for (uint32_t y = 0; y < sizes[dst].height; ++y)
                for (uint32_t x = 0; x < stride; ++x) {
                    uint32_t expected = 0;
                    if (z >= to.origin.z && z - to.origin.z < extent.depthOrArrayLayers &&
                        y < extent.height && x < extent.width) {
                        uint32_t source_z = z - to.origin.z + from.origin.z;
                        expected = input[(source_z * sizes[src].height + y + from.origin.y) * 4 + x + from.origin.x];
                    }
                    assert(data[z * plane + y * stride + x] == expected);
                }
        wgpuBufferUnmap(readback);
        wgpuBufferRelease(readback);
    }
}

int main(void)
{
    state s = {0};
    consumer_init(&s);
    empty_copy_lifetimes(&s);
    empty_buffer_texture_lifetimes(&s);
    mixed_dimension_copies(&s);
    aligned_transfers(&s);
    WGPUTexture source = image(&s), destination = image(&s);
    WGPUTextureView view = wgpuTextureCreateView(source,NULL);
    assert(view);
    WGPUSampler sampler = wgpuDeviceCreateSampler(s.device,NULL);
    assert(sampler);
    wgpuTextureViewRelease(view);
    wgpuSamplerRelease(sampler);
    WGPUBuffer first = buffer(&s,532,WGPUBufferUsage_MapRead|WGPUBufferUsage_CopyDst);
    WGPUBuffer second = buffer(&s,532,WGPUBufferUsage_MapRead|WGPUBufferUsage_CopyDst);
    unsigned char padding[532];
    memset(padding,0xa7,sizeof(padding));
    wgpuQueueWriteBuffer(s.queue,first,0,padding,sizeof(padding));
    WGPUCommandEncoder encoder = wgpuDeviceCreateCommandEncoder(s.device,NULL);
    download(encoder,source,first);
    submit(&s,encoder);
    unsigned char expected[36] = {0};
    verify(&s,first,expected,0xa7); /* Real allocation zeroing before publication. */
    unsigned char data[52];
    memset(data,0xde,sizeof(data));
    for (size_t row = 0; row < 3; ++row)
        for (size_t x = 0; x < 12; ++x) data[3 + row * 17 + x] = expected[row * 12 + x] = (unsigned char)(row * 12 + x + 1);
    WGPUTexelCopyTextureInfo target = {.texture=source};
    WGPUTexelCopyBufferLayout layout = {.offset=3,.bytesPerRow=17,.rowsPerImage=3};
    WGPUExtent3D extent = {3,3,1};
    wgpuQueueWriteTexture(s.queue,&target,data,sizeof(data),&layout,&extent);
    WGPUExtent3D zero = {3,3,0};
    WGPUTexelCopyBufferLayout empty_layout = {.bytesPerRow=17,.rowsPerImage=3};
    wgpuQueueWriteTexture(s.queue,&target,NULL,0,&empty_layout,&zero);
    unsigned char patch[5] = {0xff,91,92,93,94};
    target.origin = (WGPUOrigin3D){1,1,0};
    layout = (WGPUTexelCopyBufferLayout){.offset=1,.bytesPerRow=WGPU_COPY_STRIDE_UNDEFINED,
        .rowsPerImage=WGPU_COPY_STRIDE_UNDEFINED};
    extent = (WGPUExtent3D){1,1,1};
    wgpuQueueWriteTexture(s.queue,&target,patch,sizeof(patch),&layout,&extent);
    memcpy(expected+16,patch+1,4);
    unsigned char input[272] = {0};
    const unsigned char block[16] = {101,102,103,104,105,106,107,108,109,110,111,112,113,114,115,116};
    memcpy(input+4,block,8);
    memcpy(input+260,block+8,8);
    WGPUBuffer upload = buffer(&s,sizeof(input),WGPUBufferUsage_CopySrc|WGPUBufferUsage_CopyDst);
    wgpuQueueWriteBuffer(s.queue,upload,0,input,sizeof(input));
    wgpuQueueWriteBuffer(s.queue,first,0,padding,sizeof(padding));
    wgpuQueueWriteBuffer(s.queue,second,0,padding,sizeof(padding));
    encoder = wgpuDeviceCreateCommandEncoder(s.device,NULL);
    WGPUTexelCopyBufferInfo from = {.buffer=upload,.layout={.offset=4,.bytesPerRow=256,.rowsPerImage=2}};
    target.origin = (WGPUOrigin3D){0,0,0};
    extent = (WGPUExtent3D){2,2,1};
    wgpuCommandEncoderCopyBufferToTexture(encoder,&from,&target,&extent);
    memcpy(expected,block,8);
    memcpy(expected+12,block+8,8);
    WGPUTexelCopyTextureInfo src = {.texture=source,.origin={1,0,0}};
    WGPUTexelCopyTextureInfo dst = {.texture=destination,.origin={0,1,0}};
    wgpuCommandEncoderCopyTextureToTexture(encoder,&src,&dst,&extent);
    unsigned char expected_destination[36] = {0};
    memcpy(expected_destination+12,expected+4,8);
    memcpy(expected_destination+24,expected+16,8);
    download(encoder,source,first);
    download(encoder,destination,second);
    WGPUCommandBuffer commands = wgpuCommandEncoderFinish(encoder,NULL);
    assert(commands);
    wgpuCommandEncoderRelease(encoder);
    wgpuBufferRelease(upload);
    wgpuTextureRelease(source);
    wgpuTextureRelease(destination);
    wgpuQueueSubmit(s.queue,1,&commands);
    wgpuCommandBufferRelease(commands);
    verify(&s,first,expected,0xa7);
    verify(&s,second,expected_destination,0xa7);
    wgpuBufferRelease(first);
    wgpuBufferRelease(second);
    consumer_finish(&s);
    printf("PASS public texture transfers: zero publication, odd queue layouts, partial GPU buffer/texture/blit copies, all six cross-dimension copies, preserved padding, aligned placed-footprint and staged two-layer layouts, immutable view/sampler and early releases %s\n",adapter_class_scope());
}
