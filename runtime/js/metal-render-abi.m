/* SPDX-License-Identifier: MIT */
// Render pipelines, depth-stencil states and timestamp counter buffers.

// words: vertex function, fragment function or 0, samples, alpha to coverage, topology class, depth format,
// stencil format, color count, vertex buffer count, attribute count, then
//   per color: format, write mask, blend, color op, source, destination, alpha op, source, destination
//   per vertex buffer: slot, stride, step function, step rate
//   per attribute: location, format, offset, slot
enum { PIPELINE_HEADER = 10, COLOR_WORDS = 9, LAYOUT_WORDS = 4, ATTRIBUTE_WORDS = 4 };

static MTLRenderPipelineDescriptor *render_descriptor(DoeMetal *metal, const uint32_t *words, uint32_t count) {
    id<MTLFunction> vertex = count >= PIPELINE_HEADER ? doe_get(metal, words[0], DOE_FUNCTION) : nil;
    id<MTLFunction> fragment = count >= PIPELINE_HEADER && words[1] ? doe_get(metal, words[1], DOE_FUNCTION) : nil;
    if (!vertex || (words[1] && !fragment) ||
        count != PIPELINE_HEADER + COLOR_WORDS * words[7] + LAYOUT_WORDS * words[8] + ATTRIBUTE_WORDS * words[9]) {
        doe_fail(metal, "render pipeline description", nil);
        return nil;
    }
    MTLRenderPipelineDescriptor *d = [[[MTLRenderPipelineDescriptor alloc] init] autorelease];
    d.vertexFunction = vertex;
    d.fragmentFunction = fragment;
    d.rasterSampleCount = words[2];
    d.alphaToCoverageEnabled = words[3] != 0;
    d.inputPrimitiveTopology = (MTLPrimitiveTopologyClass)words[4];
    d.depthAttachmentPixelFormat = (MTLPixelFormat)words[5];
    d.stencilAttachmentPixelFormat = (MTLPixelFormat)words[6];
    const uint32_t *w = words + PIPELINE_HEADER;
    for (uint32_t i = 0; i < words[7]; i++, w += COLOR_WORDS) {
        MTLRenderPipelineColorAttachmentDescriptor *color = d.colorAttachments[i];
        color.pixelFormat = (MTLPixelFormat)w[0];
        color.writeMask = (MTLColorWriteMask)w[1];
        color.blendingEnabled = w[2] != 0;
        color.rgbBlendOperation = (MTLBlendOperation)w[3];
        color.sourceRGBBlendFactor = (MTLBlendFactor)w[4];
        color.destinationRGBBlendFactor = (MTLBlendFactor)w[5];
        color.alphaBlendOperation = (MTLBlendOperation)w[6];
        color.sourceAlphaBlendFactor = (MTLBlendFactor)w[7];
        color.destinationAlphaBlendFactor = (MTLBlendFactor)w[8];
    }
    if (words[8]) {
        MTLVertexDescriptor *layout = [MTLVertexDescriptor vertexDescriptor];
        for (uint32_t i = 0; i < words[8]; i++, w += LAYOUT_WORDS) {
            layout.layouts[w[0]].stride = w[1];
            layout.layouts[w[0]].stepFunction = (MTLVertexStepFunction)w[2];
            layout.layouts[w[0]].stepRate = w[3];
        }
        for (uint32_t i = 0; i < words[9]; i++, w += ATTRIBUTE_WORDS) {
            layout.attributes[w[0]].format = (MTLVertexFormat)w[1];
            layout.attributes[w[0]].offset = w[2];
            layout.attributes[w[0]].bufferIndex = w[3];
        }
        d.vertexDescriptor = layout;
    }
    return d;
}

uint32_t doe_js_mtl_render_pipeline(DoeMetal *metal, uint32_t handle, const uint32_t *words, uint32_t count) {
    id<MTLDevice> device = doe_get(metal, handle, DOE_DEVICE);
    @autoreleasepool {
        MTLRenderPipelineDescriptor *descriptor = render_descriptor(metal, words, count);
        if (!descriptor) return 0;
        NSError *error = nil;
        return doe_save(metal, "render pipeline", [device newRenderPipelineStateWithDescriptor:descriptor error:&error], DOE_RENDER, error);
    }
}

uint32_t doe_js_mtl_render_later(DoeMetal *metal, uint32_t handle, const uint32_t *words, uint32_t count) {
    id<MTLDevice> device = doe_get(metal, handle, DOE_DEVICE);
    @autoreleasepool {
        MTLRenderPipelineDescriptor *descriptor = render_descriptor(metal, words, count);
        DoeJob *job;
        const uint32_t number = descriptor && device ? job_begin(metal, DOE_RENDER, &job) : 0;
        if (!number) return 0;
        [device newRenderPipelineStateWithDescriptor:descriptor
                                   completionHandler:^(id<MTLRenderPipelineState> pipeline, NSError *error) {
            job->pipeline = [pipeline retain];
            job_end(metal, job, pipeline ? NULL : "render pipeline", error);
        }];
        return number;
    }
}

static MTLStencilDescriptor *stencil_face(const uint32_t *w, uint32_t read_mask, uint32_t write_mask) {
    MTLStencilDescriptor *face = [[[MTLStencilDescriptor alloc] init] autorelease];
    face.stencilCompareFunction = (MTLCompareFunction)w[0];
    face.stencilFailureOperation = (MTLStencilOperation)w[1];
    face.depthFailureOperation = (MTLStencilOperation)w[2];
    face.depthStencilPassOperation = (MTLStencilOperation)w[3];
    face.readMask = read_mask;
    face.writeMask = write_mask;
    return face;
}

// words: compare, depth write, stencil enabled, read mask, write mask, front (compare, fail, depth fail, pass), back.
uint32_t doe_js_mtl_depth_state(DoeMetal *metal, uint32_t handle, const uint32_t *words) {
    id<MTLDevice> device = doe_get(metal, handle, DOE_DEVICE);
    @autoreleasepool {
        MTLDepthStencilDescriptor *d = [[[MTLDepthStencilDescriptor alloc] init] autorelease];
        d.depthCompareFunction = (MTLCompareFunction)words[0];
        d.depthWriteEnabled = words[1] != 0;
        if (words[2]) {
            d.frontFaceStencil = stencil_face(words + 5, words[3], words[4]);
            d.backFaceStencil = stencil_face(words + 9, words[3], words[4]);
        }
        return doe_save(metal, "depth-stencil state", [device newDepthStencilStateWithDescriptor:d], DOE_DEPTH, nil);
    }
}

uint32_t doe_js_mtl_counters(DoeMetal *metal, uint32_t handle, uint32_t count) {
    id<MTLDevice> device = doe_get(metal, handle, DOE_DEVICE);
    @autoreleasepool {
        NSError *error = nil;
        id<MTLCounterSampleBuffer> buffer = nil;
        for (id<MTLCounterSet> set in [device counterSets]) {
            if (![[set name] isEqualToString:MTLCommonCounterSetTimestamp]) continue;
            MTLCounterSampleBufferDescriptor *d = [[[MTLCounterSampleBufferDescriptor alloc] init] autorelease];
            d.counterSet = set;
            d.sampleCount = count;
            d.storageMode = MTLStorageModeShared;
            buffer = [device newCounterSampleBufferWithDescriptor:d error:&error];
            break;
        }
        return doe_save(metal, "timestamp counters", buffer, DOE_COUNTERS, error);
    }
}
