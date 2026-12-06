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
void *doe_js_mtl_sampler(void *device) {
    MTLSamplerDescriptor *d = [[MTLSamplerDescriptor alloc] init];
    d.minFilter = MTLSamplerMinMagFilterNearest; d.magFilter = MTLSamplerMinMagFilterNearest;
    d.mipFilter = MTLSamplerMipFilterNearest;
    d.sAddressMode = d.tAddressMode = d.rAddressMode = MTLSamplerAddressModeClampToEdge;
    d.lodMaxClamp = 32;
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
