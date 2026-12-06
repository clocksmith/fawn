// ABI-only Metal image, sampler and blit adapters for the rgba8unorm 2D slice.
#import <Metal/Metal.h>
#include <stdint.h>

void *doe_js_mtl_texture(void *device, uint32_t width, uint32_t height) {
    MTLTextureDescriptor *d = [MTLTextureDescriptor texture2DDescriptorWithPixelFormat:MTLPixelFormatRGBA8Unorm
        width:width height:height mipmapped:NO];
    d.storageMode = MTLStorageModeShared;
    d.usage = MTLTextureUsageShaderRead | MTLTextureUsagePixelFormatView;
    return [(id<MTLDevice>)device newTextureWithDescriptor:d];
}
void doe_js_mtl_replace_texture(void *texture, uint32_t w, uint32_t h, const void *bytes, uint32_t pitch) {
    [(id<MTLTexture>)texture replaceRegion:MTLRegionMake2D(0,0,w,h) mipmapLevel:0 withBytes:bytes bytesPerRow:pitch];
}
void *doe_js_mtl_texture_view(void *texture) {
    return [(id<MTLTexture>)texture newTextureViewWithPixelFormat:MTLPixelFormatRGBA8Unorm];
}
void *doe_js_mtl_sampler_descriptor(void *device, const uint32_t *fields, float lod_min, float lod_max) {
    MTLSamplerDescriptor *d = [[MTLSamplerDescriptor alloc] init];
    d.sAddressMode = (MTLSamplerAddressMode)fields[0];
    d.tAddressMode = (MTLSamplerAddressMode)fields[1];
    d.rAddressMode = (MTLSamplerAddressMode)fields[2];
    d.magFilter = (MTLSamplerMinMagFilter)fields[3];
    d.minFilter = (MTLSamplerMinMagFilter)fields[4];
    d.mipFilter = (MTLSamplerMipFilter)fields[5];
    d.compareFunction = (MTLCompareFunction)fields[6];
    d.maxAnisotropy = fields[7];
    d.lodMinClamp = lod_min;
    d.lodMaxClamp = lod_max;
    id<MTLSamplerState> sampler = [(id<MTLDevice>)device newSamplerStateWithDescriptor:d];
    [d release];
    return sampler;
}
void doe_js_mtl_buffer_to_texture(void *blit, void *buffer, void *image, uint64_t offset, uint32_t pitch,
                                 uint32_t x, uint32_t y, uint32_t w, uint32_t h) {
    [(id<MTLBlitCommandEncoder>)blit copyFromBuffer:(id<MTLBuffer>)buffer sourceOffset:offset
        sourceBytesPerRow:pitch sourceBytesPerImage:(NSUInteger)pitch*h sourceSize:MTLSizeMake(w,h,1)
        toTexture:(id<MTLTexture>)image destinationSlice:0 destinationLevel:0 destinationOrigin:MTLOriginMake(x,y,0)];
}
void doe_js_mtl_texture_to_buffer(void *blit, void *buffer, void *image, uint64_t offset, uint32_t pitch,
                                 uint32_t x, uint32_t y, uint32_t w, uint32_t h) {
    [(id<MTLBlitCommandEncoder>)blit copyFromTexture:(id<MTLTexture>)image sourceSlice:0 sourceLevel:0
        sourceOrigin:MTLOriginMake(x,y,0) sourceSize:MTLSizeMake(w,h,1) toBuffer:(id<MTLBuffer>)buffer
        destinationOffset:offset destinationBytesPerRow:pitch destinationBytesPerImage:(NSUInteger)pitch*h];
}
