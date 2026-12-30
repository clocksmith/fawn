/* SPDX-License-Identifier: MIT */
// CAMetalLayer presentation. The stream presents a drawable in the command buffer that rendered it.

uint32_t doe_js_mtl_layer(DoeMetal *metal, uint32_t handle) {
    id<MTLDevice> device = doe_get(metal, handle, DOE_DEVICE);
    @autoreleasepool {
        CAMetalLayer *layer = device ? [[CAMetalLayer alloc] init] : nil;
        layer.device = device;
        return doe_save(metal, "layer", layer, DOE_LAYER, nil);
    }
}

// words: pixel format, width, height, framebuffer only, display sync, opaque, maximum drawables.
int32_t doe_js_mtl_layer_configure(DoeMetal *metal, uint32_t handle, const uint32_t *words) {
    CAMetalLayer *layer = doe_get(metal, handle, DOE_LAYER);
    if (!layer) return doe_fail(metal, "layer configuration", nil);
    @autoreleasepool {
        layer.pixelFormat = (MTLPixelFormat)words[0];
        layer.drawableSize = CGSizeMake(words[1], words[2]);
        layer.framebufferOnly = words[3] != 0;
        layer.displaySyncEnabled = words[4] != 0;
        layer.opaque = words[5] != 0;
        layer.maximumDrawableCount = words[6];
        layer.allowsNextDrawableTimeout = YES;
    }
    return 0;
}

uint32_t doe_js_mtl_next_drawable(DoeMetal *metal, uint32_t handle, uint32_t *texture) {
    CAMetalLayer *layer = doe_get(metal, handle, DOE_LAYER);
    @autoreleasepool {
        id<CAMetalDrawable> drawable = [[layer nextDrawable] retain];
        const uint32_t saved = doe_save(metal, "drawable", drawable, DOE_DRAWABLE, nil);
        *texture = saved ? doe_save(metal, "drawable texture", [[drawable texture] retain], DOE_TEXTURE, nil) : 0;
        return saved;
    }
}
