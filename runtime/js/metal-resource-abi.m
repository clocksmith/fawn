/* SPDX-License-Identifier: MIT */
// Textures, texture views and samplers. JavaScript supplies every Metal enumerant.

enum { TEXTURE_TYPE, TEXTURE_FORMAT, TEXTURE_WIDTH, TEXTURE_HEIGHT, TEXTURE_DEPTH, TEXTURE_MIPS, TEXTURE_SAMPLES,
       TEXTURE_LAYERS, TEXTURE_USAGE, TEXTURE_STORAGE };

uint32_t doe_js_mtl_texture(DoeMetal *metal, uint32_t handle, const uint32_t *words) {
    id<MTLDevice> device = doe_get(metal, handle, DOE_DEVICE);
    @autoreleasepool {
        MTLTextureDescriptor *d = [[[MTLTextureDescriptor alloc] init] autorelease];
        d.textureType = (MTLTextureType)words[TEXTURE_TYPE];
        d.pixelFormat = (MTLPixelFormat)words[TEXTURE_FORMAT];
        d.width = words[TEXTURE_WIDTH];
        d.height = words[TEXTURE_HEIGHT];
        d.depth = words[TEXTURE_DEPTH];
        d.mipmapLevelCount = words[TEXTURE_MIPS];
        d.sampleCount = words[TEXTURE_SAMPLES];
        d.arrayLength = words[TEXTURE_LAYERS];
        d.usage = (MTLTextureUsage)words[TEXTURE_USAGE];
        d.storageMode = (MTLStorageMode)words[TEXTURE_STORAGE];
        return doe_save(metal, "texture", [device newTextureWithDescriptor:d], DOE_TEXTURE, nil);
    }
}

// words: format, type, first level, levels, first slice, slices, red, green, blue, alpha.
uint32_t doe_js_mtl_texture_view(DoeMetal *metal, uint32_t handle, const uint32_t *words) {
    id<MTLTexture> texture = doe_get(metal, handle, DOE_TEXTURE);
    @autoreleasepool {
        const MTLTextureSwizzleChannels swizzle = MTLTextureSwizzleChannelsMake(
            (MTLTextureSwizzle)words[6], (MTLTextureSwizzle)words[7], (MTLTextureSwizzle)words[8], (MTLTextureSwizzle)words[9]);
        id<MTLTexture> view = [texture newTextureViewWithPixelFormat:(MTLPixelFormat)words[0]
                                                         textureType:(MTLTextureType)words[1]
                                                              levels:NSMakeRange(words[2], words[3])
                                                              slices:NSMakeRange(words[4], words[5])
                                                             swizzle:swizzle];
        return doe_save(metal, "texture view", view, DOE_TEXTURE, nil);
    }
}

// words: x, y, z, width, height, depth, level, slice, bytes per row, bytes per image. The byte count covers the region.
int32_t doe_js_mtl_replace_region(DoeMetal *metal, uint32_t handle, const uint32_t *words, const uint8_t *bytes,
                                  double length) {
    id<MTLTexture> texture = doe_get(metal, handle, DOE_TEXTURE);
    if (!texture || (double)words[9] * words[5] > length) return doe_fail(metal, "texture upload range", nil);
    @autoreleasepool {
        [texture replaceRegion:MTLRegionMake3D(words[0], words[1], words[2], words[3], words[4], words[5])
                   mipmapLevel:words[6] slice:words[7] withBytes:bytes bytesPerRow:words[8] bytesPerImage:words[9]];
    }
    return 0;
}

// words: address u, v, w, mag, min, mip, compare, anisotropy. floats: minimum and maximum level.
uint32_t doe_js_mtl_sampler(DoeMetal *metal, uint32_t handle, const uint32_t *words, const float *floats) {
    id<MTLDevice> device = doe_get(metal, handle, DOE_DEVICE);
    @autoreleasepool {
        MTLSamplerDescriptor *d = [[[MTLSamplerDescriptor alloc] init] autorelease];
        d.sAddressMode = (MTLSamplerAddressMode)words[0];
        d.tAddressMode = (MTLSamplerAddressMode)words[1];
        d.rAddressMode = (MTLSamplerAddressMode)words[2];
        d.magFilter = (MTLSamplerMinMagFilter)words[3];
        d.minFilter = (MTLSamplerMinMagFilter)words[4];
        d.mipFilter = (MTLSamplerMipFilter)words[5];
        d.compareFunction = (MTLCompareFunction)words[6];
        d.maxAnisotropy = words[7];
        d.lodMinClamp = floats[0];
        d.lodMaxClamp = floats[1];
        return doe_save(metal, "sampler", [device newSamplerStateWithDescriptor:d], DOE_SAMPLER, nil);
    }
}
