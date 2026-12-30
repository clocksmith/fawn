/* SPDX-License-Identifier: MIT */
// Command stream. Each record is one Metal call: an opcode word followed by that call's arguments.
//
// JavaScript chooses every record and its order. The records exist because a host call into native code costs
// more than most Metal encoder calls, so one crossing per submission replaces one per command.
// metal-stream.js writes these records. Keep the two lists in the same order.

enum {
    OP_END = 1, OP_COMPUTE, OP_BLIT, OP_RENDER,
    OP_COMPUTE_PIPELINE, OP_COMPUTE_BUFFERS, OP_COMPUTE_TEXTURES, OP_COMPUTE_SAMPLERS, OP_COMPUTE_BYTES,
    OP_COMPUTE_OFFSET, OP_DISPATCH, OP_DISPATCH_INDIRECT, OP_COMPUTE_BARRIER,
    OP_RENDER_PIPELINE, OP_DEPTH_STATE, OP_STAGE_BUFFERS, OP_STAGE_TEXTURES, OP_STAGE_SAMPLERS, OP_STAGE_BYTES,
    OP_STAGE_OFFSET, OP_VIEWPORT, OP_SCISSOR, OP_BLEND_COLOR, OP_STENCIL_REFERENCE, OP_CULL_MODE, OP_FRONT_FACE,
    OP_DEPTH_BIAS, OP_DEPTH_CLIP, OP_VISIBILITY, OP_DRAW, OP_DRAW_INDEXED, OP_DRAW_INDIRECT, OP_DRAW_INDEXED_INDIRECT,
    OP_COPY_BUFFER, OP_FILL_BUFFER, OP_BUFFER_TO_TEXTURE, OP_TEXTURE_TO_BUFFER, OP_COPY_TEXTURE, OP_RESOLVE_COUNTERS,
    OP_SIGNAL_EVENT, OP_WAIT_EVENT, OP_PRESENT, OP_PUSH_GROUP, OP_POP_GROUP,
    OP_COUNT,
};

enum { MAX_BUFFERS = 31, MAX_TEXTURES = 128, MAX_SAMPLERS = 16, STAGE_VERTEX = 0 };
// An Apple M3 runs out of memory for one command buffer between 24,576 and 65,536 render encoders.
enum { ENCODERS_PER_COMMAND_BUFFER = 8192 };
static const uint32_t NO_SAMPLE = UINT32_MAX;

typedef struct {
    DoeMetal *metal;
    const uint32_t *words;
    uint32_t count, at;
    bool bad;
    uint32_t encoders, groups; // opened in the command buffer, and debug groups still open in it
    uint64_t serial;
    id<MTLCommandQueue> queue;
    id<MTLCommandBuffer> command;
    id<MTLComputeCommandEncoder> compute;
    id<MTLBlitCommandEncoder> blit;
    id<MTLRenderCommandEncoder> render;
} Stream;

static uint32_t word(Stream *s) {
    if (s->at >= s->count) { s->bad = true; return 0; }
    return s->words[s->at++];
}
static NSUInteger wide_word(Stream *s) {
    const uint64_t low = word(s);
    return (NSUInteger)(low | (uint64_t)word(s) << 32);
}
static float real(Stream *s) {
    const uint32_t bits = word(s);
    float value;
    memcpy(&value, &bits, sizeof(value));
    return value;
}
static double precise(Stream *s) {
    uint64_t bits = word(s);
    bits |= (uint64_t)word(s) << 32;
    double value;
    memcpy(&value, &bits, sizeof(value));
    return value;
}
static void *object(Stream *s, DoeKind kind) {
    void *value = doe_get(s->metal, word(s), kind);
    if (!value) s->bad = true;
    return value;
}
static void *optional(Stream *s, DoeKind kind) {
    if (s->at < s->count && !s->words[s->at]) { s->at++; return NULL; }
    return object(s, kind);
}
static NSUInteger sample_index(uint32_t value) { return value == NO_SAMPLE ? MTLCounterDontSample : value; }

static void end_encoder(Stream *s) {
    [s->compute endEncoding];
    [s->blit endEncoding];
    [s->render endEncoding];
    s->compute = nil;
    s->blit = nil;
    s->render = nil;
}

// counters or 0, first sample, last sample.
static void begin_compute(Stream *s) {
    id<MTLCounterSampleBuffer> counters = optional(s, DOE_COUNTERS);
    const uint32_t first = word(s), last = word(s);
    if (!counters) { s->compute = [s->command computeCommandEncoder]; return; }
    MTLComputePassDescriptor *d = [MTLComputePassDescriptor computePassDescriptor];
    d.sampleBufferAttachments[0].sampleBuffer = counters;
    d.sampleBufferAttachments[0].startOfEncoderSampleIndex = sample_index(first);
    d.sampleBufferAttachments[0].endOfEncoderSampleIndex = sample_index(last);
    s->compute = [s->command computeCommandEncoderWithDescriptor:d];
}

static void begin_blit(Stream *s) {
    id<MTLCounterSampleBuffer> counters = optional(s, DOE_COUNTERS);
    const uint32_t first = word(s), last = word(s);
    if (!counters) { s->blit = [s->command blitCommandEncoder]; return; }
    MTLBlitPassDescriptor *d = [MTLBlitPassDescriptor blitPassDescriptor];
    d.sampleBufferAttachments[0].sampleBuffer = counters;
    d.sampleBufferAttachments[0].startOfEncoderSampleIndex = sample_index(first);
    d.sampleBufferAttachments[0].endOfEncoderSampleIndex = sample_index(last);
    s->blit = [s->command blitCommandEncoderWithDescriptor:d];
}

static void attach(MTLRenderPassAttachmentDescriptor *attachment, NSUInteger plane, id<MTLTexture> resolve,
                   uint32_t load, uint32_t store) {
    attachment.depthPlane = plane;
    attachment.resolveTexture = resolve;
    attachment.loadAction = (MTLLoadAction)load;
    attachment.storeAction = (MTLStoreAction)store;
}

// counters or 0, first sample, last sample, visibility buffer or 0, width, height, layers, samples, colors,
// then per color: texture or 0, plane, resolve or 0, load, store, and red, green, blue, alpha as doubles,
// then depth: texture or 0, load, store, clear; then stencil: texture or 0, load, store, clear.
static void begin_render(Stream *s) {
    MTLRenderPassDescriptor *d = [MTLRenderPassDescriptor renderPassDescriptor];
    id<MTLCounterSampleBuffer> counters = optional(s, DOE_COUNTERS);
    const uint32_t first = word(s), last = word(s);
    if (counters) {
        MTLRenderPassSampleBufferAttachmentDescriptor *sample = d.sampleBufferAttachments[0];
        sample.sampleBuffer = counters;
        sample.startOfVertexSampleIndex = sample_index(first);
        sample.endOfVertexSampleIndex = MTLCounterDontSample;
        sample.startOfFragmentSampleIndex = MTLCounterDontSample;
        sample.endOfFragmentSampleIndex = sample_index(last);
    }
    d.visibilityResultBuffer = optional(s, DOE_BUFFER);
    d.renderTargetWidth = word(s);
    d.renderTargetHeight = word(s);
    const uint32_t layers = word(s), samples = word(s), colors = word(s);
    if (layers) d.renderTargetArrayLength = layers;
    if (samples) d.defaultRasterSampleCount = samples;
    for (uint32_t i = 0; i < colors && !s->bad; i++) {
        id<MTLTexture> texture = optional(s, DOE_TEXTURE);
        const uint32_t plane = word(s);
        id<MTLTexture> resolve = optional(s, DOE_TEXTURE);
        const uint32_t load = word(s), store = word(s);
        const double red = precise(s), green = precise(s), blue = precise(s), alpha = precise(s);
        if (!texture) continue;
        d.colorAttachments[i].texture = texture;
        attach(d.colorAttachments[i], plane, resolve, load, store);
        d.colorAttachments[i].clearColor = MTLClearColorMake(red, green, blue, alpha);
    }
    id<MTLTexture> depth = optional(s, DOE_TEXTURE);
    const uint32_t depth_load = word(s), depth_store = word(s);
    const float depth_clear = real(s);
    if (depth) {
        d.depthAttachment.texture = depth;
        attach(d.depthAttachment, 0, nil, depth_load, depth_store);
        d.depthAttachment.clearDepth = depth_clear;
    }
    id<MTLTexture> stencil = optional(s, DOE_TEXTURE);
    const uint32_t stencil_load = word(s), stencil_store = word(s), stencil_clear = word(s);
    if (stencil) {
        d.stencilAttachment.texture = stencil;
        attach(d.stencilAttachment, 0, nil, stencil_load, stencil_store);
        d.stencilAttachment.clearStencil = stencil_clear;
    }
    if (!s->bad) s->render = [s->command renderCommandEncoderWithDescriptor:d];
}

typedef struct {
    uint32_t stage;
    NSRange range;
    id<MTLBuffer> buffers[MAX_BUFFERS];
    NSUInteger offsets[MAX_BUFFERS];
} Buffers;

static bool read_range(Stream *s, NSRange *range, uint32_t limit) {
    const uint32_t first = word(s), count = word(s);
    *range = NSMakeRange(first, count);
    if (first > limit || count > limit - first) s->bad = true;
    return !s->bad;
}
static bool read_buffers(Stream *s, Buffers *b) {
    if (!read_range(s, &b->range, MAX_BUFFERS)) return false;
    for (NSUInteger i = 0; i < b->range.length; i++) {
        b->buffers[i] = optional(s, DOE_BUFFER);
        b->offsets[i] = wide_word(s);
    }
    return !s->bad;
}
static bool read_objects(Stream *s, NSRange *range, id *objects, uint32_t limit, DoeKind kind) {
    if (!read_range(s, range, limit)) return false;
    for (NSUInteger i = 0; i < range->length; i++) objects[i] = optional(s, kind);
    return !s->bad;
}
// The byte count is a multiple of four and the bytes follow in the stream.
static const uint32_t *read_bytes(Stream *s, uint32_t *length) {
    *length = word(s);
    const uint32_t words = *length / 4;
    if (s->bad || *length % 4 || words > s->count - s->at) { s->bad = true; return NULL; }
    const uint32_t *bytes = s->words + s->at;
    s->at += words;
    return bytes;
}
static MTLSize read_size(Stream *s) {
    const NSUInteger x = word(s), y = word(s), z = word(s);
    return MTLSizeMake(x, y, z);
}
static MTLOrigin read_origin(Stream *s) {
    const NSUInteger x = word(s), y = word(s), z = word(s);
    return MTLOriginMake(x, y, z);
}

static void compute_record(Stream *s, uint32_t op) {
    if (!s->compute) { s->bad = true; return; }
    switch (op) {
    case OP_COMPUTE_PIPELINE: {
        id<MTLComputePipelineState> pipeline = object(s, DOE_COMPUTE);
        if (pipeline) [s->compute setComputePipelineState:pipeline];
        break;
    }
    case OP_COMPUTE_BUFFERS: {
        Buffers b;
        if (read_buffers(s, &b)) [s->compute setBuffers:b.buffers offsets:b.offsets withRange:b.range];
        break;
    }
    case OP_COMPUTE_TEXTURES: {
        NSRange range;
        id textures[MAX_TEXTURES];
        if (read_objects(s, &range, textures, MAX_TEXTURES, DOE_TEXTURE)) [s->compute setTextures:textures withRange:range];
        break;
    }
    case OP_COMPUTE_SAMPLERS: {
        NSRange range;
        id samplers[MAX_SAMPLERS];
        if (read_objects(s, &range, samplers, MAX_SAMPLERS, DOE_SAMPLER)) [s->compute setSamplerStates:samplers withRange:range];
        break;
    }
    case OP_COMPUTE_BYTES: {
        const uint32_t slot = word(s);
        uint32_t length;
        const uint32_t *bytes = read_bytes(s, &length);
        if (bytes && slot < MAX_BUFFERS) [s->compute setBytes:bytes length:length atIndex:slot];
        break;
    }
    case OP_COMPUTE_OFFSET: {
        const uint32_t slot = word(s);
        const NSUInteger offset = wide_word(s);
        if (slot >= MAX_BUFFERS) s->bad = true;
        if (!s->bad) [s->compute setBufferOffset:offset atIndex:slot];
        break;
    }
    case OP_DISPATCH: {
        const MTLSize groups = read_size(s), threads = read_size(s);
        if (!s->bad) [s->compute dispatchThreadgroups:groups threadsPerThreadgroup:threads];
        break;
    }
    case OP_DISPATCH_INDIRECT: {
        id<MTLBuffer> arguments = object(s, DOE_BUFFER);
        const NSUInteger offset = wide_word(s);
        const MTLSize threads = read_size(s);
        if (!s->bad)
            [s->compute dispatchThreadgroupsWithIndirectBuffer:arguments indirectBufferOffset:offset threadsPerThreadgroup:threads];
        break;
    }
    default:
        [s->compute memoryBarrierWithScope:(MTLBarrierScope)word(s)];
    }
}

static void render_bindings(Stream *s, uint32_t op) {
    const bool vertex = word(s) == STAGE_VERTEX;
    switch (op) {
    case OP_STAGE_BUFFERS: {
        Buffers b;
        if (!read_buffers(s, &b)) return;
        if (vertex) [s->render setVertexBuffers:b.buffers offsets:b.offsets withRange:b.range];
        else [s->render setFragmentBuffers:b.buffers offsets:b.offsets withRange:b.range];
        break;
    }
    case OP_STAGE_TEXTURES: {
        NSRange range;
        id textures[MAX_TEXTURES];
        if (!read_objects(s, &range, textures, MAX_TEXTURES, DOE_TEXTURE)) return;
        if (vertex) [s->render setVertexTextures:textures withRange:range];
        else [s->render setFragmentTextures:textures withRange:range];
        break;
    }
    case OP_STAGE_SAMPLERS: {
        NSRange range;
        id samplers[MAX_SAMPLERS];
        if (!read_objects(s, &range, samplers, MAX_SAMPLERS, DOE_SAMPLER)) return;
        if (vertex) [s->render setVertexSamplerStates:samplers withRange:range];
        else [s->render setFragmentSamplerStates:samplers withRange:range];
        break;
    }
    case OP_STAGE_BYTES: {
        const uint32_t slot = word(s);
        uint32_t length;
        const uint32_t *bytes = read_bytes(s, &length);
        if (!bytes || slot >= MAX_BUFFERS) return;
        if (vertex) [s->render setVertexBytes:bytes length:length atIndex:slot];
        else [s->render setFragmentBytes:bytes length:length atIndex:slot];
        break;
    }
    default: {
        const uint32_t slot = word(s);
        const NSUInteger offset = wide_word(s);
        if (slot >= MAX_BUFFERS) s->bad = true;
        if (s->bad) return;
        if (vertex) [s->render setVertexBufferOffset:offset atIndex:slot];
        else [s->render setFragmentBufferOffset:offset atIndex:slot];
    }
    }
}

static void draw_record(Stream *s, uint32_t op) {
    const MTLPrimitiveType primitive = (MTLPrimitiveType)word(s);
    switch (op) {
    case OP_DRAW: {
        const NSUInteger first = word(s), count = word(s), instances = word(s), first_instance = word(s);
        if (!s->bad)
            [s->render drawPrimitives:primitive vertexStart:first vertexCount:count instanceCount:instances baseInstance:first_instance];
        break;
    }
    case OP_DRAW_INDEXED: {
        const NSUInteger count = word(s);
        const MTLIndexType type = (MTLIndexType)word(s);
        id<MTLBuffer> indices = object(s, DOE_BUFFER);
        const NSUInteger offset = wide_word(s), instances = word(s);
        const NSInteger base_vertex = (int32_t)word(s);
        const NSUInteger first_instance = word(s);
        if (!s->bad)
            [s->render drawIndexedPrimitives:primitive indexCount:count indexType:type indexBuffer:indices
                           indexBufferOffset:offset instanceCount:instances baseVertex:base_vertex baseInstance:first_instance];
        break;
    }
    case OP_DRAW_INDIRECT: {
        id<MTLBuffer> arguments = object(s, DOE_BUFFER);
        const NSUInteger offset = wide_word(s);
        if (!s->bad) [s->render drawPrimitives:primitive indirectBuffer:arguments indirectBufferOffset:offset];
        break;
    }
    default: {
        const MTLIndexType type = (MTLIndexType)word(s);
        id<MTLBuffer> indices = object(s, DOE_BUFFER);
        const NSUInteger index_offset = wide_word(s);
        id<MTLBuffer> arguments = object(s, DOE_BUFFER);
        const NSUInteger offset = wide_word(s);
        if (!s->bad)
            [s->render drawIndexedPrimitives:primitive indexType:type indexBuffer:indices indexBufferOffset:index_offset
                              indirectBuffer:arguments indirectBufferOffset:offset];
    }
    }
}

static void render_record(Stream *s, uint32_t op) {
    if (!s->render) { s->bad = true; return; }
    if (op >= OP_STAGE_BUFFERS && op <= OP_STAGE_OFFSET) { render_bindings(s, op); return; }
    if (op >= OP_DRAW) { draw_record(s, op); return; }
    switch (op) {
    case OP_RENDER_PIPELINE: {
        id<MTLRenderPipelineState> pipeline = object(s, DOE_RENDER);
        if (pipeline) [s->render setRenderPipelineState:pipeline];
        break;
    }
    case OP_DEPTH_STATE:
        [s->render setDepthStencilState:optional(s, DOE_DEPTH)];
        break;
    case OP_VIEWPORT: {
        const float x = real(s), y = real(s), width = real(s), height = real(s), near = real(s), far = real(s);
        [s->render setViewport:(MTLViewport){x, y, width, height, near, far}];
        break;
    }
    case OP_SCISSOR: {
        const NSUInteger x = word(s), y = word(s), width = word(s), height = word(s);
        [s->render setScissorRect:(MTLScissorRect){x, y, width, height}];
        break;
    }
    case OP_BLEND_COLOR: {
        const float red = real(s), green = real(s), blue = real(s), alpha = real(s);
        [s->render setBlendColorRed:red green:green blue:blue alpha:alpha];
        break;
    }
    case OP_STENCIL_REFERENCE:
        [s->render setStencilReferenceValue:word(s)];
        break;
    case OP_CULL_MODE:
        [s->render setCullMode:(MTLCullMode)word(s)];
        break;
    case OP_FRONT_FACE:
        [s->render setFrontFacingWinding:(MTLWinding)word(s)];
        break;
    case OP_DEPTH_BIAS: {
        const float bias = real(s), slope = real(s), clamp = real(s);
        [s->render setDepthBias:bias slopeScale:slope clamp:clamp];
        break;
    }
    case OP_DEPTH_CLIP:
        [s->render setDepthClipMode:(MTLDepthClipMode)word(s)];
        break;
    default: {
        const MTLVisibilityResultMode mode = (MTLVisibilityResultMode)word(s);
        [s->render setVisibilityResultMode:mode offset:wide_word(s)];
    }
    }
}

static void blit_record(Stream *s, uint32_t op) {
    if (!s->blit) { s->bad = true; return; }
    switch (op) {
    case OP_COPY_BUFFER: {
        id<MTLBuffer> source = object(s, DOE_BUFFER);
        const NSUInteger source_offset = wide_word(s);
        id<MTLBuffer> target = object(s, DOE_BUFFER);
        const NSUInteger target_offset = wide_word(s), size = wide_word(s);
        if (!s->bad)
            [s->blit copyFromBuffer:source sourceOffset:source_offset toBuffer:target destinationOffset:target_offset size:size];
        break;
    }
    case OP_FILL_BUFFER: {
        id<MTLBuffer> target = object(s, DOE_BUFFER);
        const NSUInteger offset = wide_word(s), size = wide_word(s);
        const uint8_t value = (uint8_t)word(s);
        if (!s->bad) [s->blit fillBuffer:target range:NSMakeRange(offset, size) value:value];
        break;
    }
    case OP_BUFFER_TO_TEXTURE:
    case OP_TEXTURE_TO_BUFFER: {
        id<MTLBuffer> buffer = object(s, DOE_BUFFER);
        const NSUInteger offset = wide_word(s), row = wide_word(s), image = wide_word(s);
        id<MTLTexture> texture = object(s, DOE_TEXTURE);
        const NSUInteger slice = word(s), level = word(s);
        const MTLOrigin origin = read_origin(s);
        const MTLSize size = read_size(s);
        const MTLBlitOption options = (MTLBlitOption)word(s);
        if (s->bad) return;
        if (op == OP_BUFFER_TO_TEXTURE)
            [s->blit copyFromBuffer:buffer sourceOffset:offset sourceBytesPerRow:row sourceBytesPerImage:image sourceSize:size
                          toTexture:texture destinationSlice:slice destinationLevel:level destinationOrigin:origin options:options];
        else
            [s->blit copyFromTexture:texture sourceSlice:slice sourceLevel:level sourceOrigin:origin sourceSize:size
                            toBuffer:buffer destinationOffset:offset destinationBytesPerRow:row destinationBytesPerImage:image
                             options:options];
        break;
    }
    case OP_COPY_TEXTURE: {
        id<MTLTexture> source = object(s, DOE_TEXTURE);
        const NSUInteger source_slice = word(s), source_level = word(s);
        const MTLOrigin source_origin = read_origin(s);
        id<MTLTexture> target = object(s, DOE_TEXTURE);
        const NSUInteger target_slice = word(s), target_level = word(s);
        const MTLOrigin target_origin = read_origin(s);
        const MTLSize size = read_size(s);
        if (!s->bad)
            [s->blit copyFromTexture:source sourceSlice:source_slice sourceLevel:source_level sourceOrigin:source_origin
                          sourceSize:size toTexture:target destinationSlice:target_slice destinationLevel:target_level
                   destinationOrigin:target_origin];
        break;
    }
    default: {
        id<MTLCounterSampleBuffer> counters = object(s, DOE_COUNTERS);
        const NSUInteger first = word(s), count = word(s);
        id<MTLBuffer> target = object(s, DOE_BUFFER);
        const NSUInteger offset = wide_word(s);
        if (!s->bad)
            [s->blit resolveCounters:counters inRange:NSMakeRange(first, count) destinationBuffer:target destinationOffset:offset];
    }
    }
}

static void group_record(Stream *s, uint32_t op) {
    id encoder = s->compute ? (id)s->compute : s->blit ? (id)s->blit : s->render ? (id)s->render : (id)s->command;
    const bool outside = encoder == s->command;
    if (op == OP_POP_GROUP) {
        [encoder popDebugGroup];
        if (outside) s->groups--;
        return;
    }
    uint32_t length;
    const uint32_t *bytes = read_bytes(s, &length);
    // Padded with zero bytes to a whole word.
    NSString *label = bytes ? [NSString stringWithUTF8String:(const char *)bytes] : nil;
    if (!label) return;
    [encoder pushDebugGroup:label];
    if (outside) s->groups++;
}

static void record_failure(DoeMetal *metal, id<MTLCommandBuffer> command, uint64_t serial) {
    if ([command status] != MTLCommandBufferStatusError || atomic_load(&metal->failed)) return;
    const char *reason = [[[command error] localizedDescription] UTF8String];
    strlcpy(metal->failure, reason ? reason : "command buffer failed", sizeof(metal->failure));
    atomic_store(&metal->failed, serial);
}

// Runs on Metal's completion thread. `completed` is written before `armed` is read, and arm() does the reverse.
static void finish(DoeMetal *metal, id<MTLCommandBuffer> command, uint64_t serial) {
    record_failure(metal, command, serial);
    uint64_t completed = atomic_load(&metal->completed);
    while (completed < serial && !atomic_compare_exchange_weak(&metal->completed, &completed, serial)) {}
    uint64_t armed = atomic_load(&metal->armed);
    if (serial >= armed && atomic_compare_exchange_strong(&metal->armed, &armed, UINT64_MAX) && metal->wake)
        metal->wake(metal->wake_data);
}

static void commit(Stream *s, void (*done)(DoeMetal *, id<MTLCommandBuffer>, uint64_t)) {
    DoeMetal *metal = s->metal;
    const uint64_t serial = s->serial;
    dispatch_group_enter(metal->running);
    [s->command addCompletedHandler:^(id<MTLCommandBuffer> command) {
        done(metal, command, serial);
        dispatch_group_leave(metal->running);
    }];
    [s->command commit];
}

// The queue runs command buffers in order, so the rest of a long submission can go into the next one.
static void split_long_command(Stream *s) {
    if (s->encoders++ < ENCODERS_PER_COMMAND_BUFFER || s->groups) return;
    id<MTLCommandBuffer> next = [s->queue commandBufferWithUnretainedReferences];
    if (!next) return;
    commit(s, record_failure);
    s->command = next;
    s->encoders = 1;
}

static void command_record(Stream *s, uint32_t op) {
    const bool open = s->compute || s->blit || s->render;
    if (op == OP_END) {
        if (!open) s->bad = true;
        end_encoder(s);
        return;
    }
    if (open) { s->bad = true; return; }
    if (op == OP_COMPUTE || op == OP_BLIT || op == OP_RENDER) split_long_command(s);
    switch (op) {
    case OP_COMPUTE: begin_compute(s); break;
    case OP_BLIT: begin_blit(s); break;
    case OP_RENDER: begin_render(s); break;
    case OP_PRESENT: {
        id<CAMetalDrawable> drawable = object(s, DOE_DRAWABLE);
        if (drawable) [s->command presentDrawable:drawable];
        break;
    }
    default: {
        id<MTLEvent> event = object(s, DOE_EVENT);
        const NSUInteger value = wide_word(s);
        if (s->bad) return;
        if (op == OP_SIGNAL_EVENT) [s->command encodeSignalEvent:event value:value];
        else [s->command encodeWaitForEvent:event value:value];
    }
    }
}

static void replay(Stream *s) {
    while (s->at < s->count && !s->bad) {
        const uint32_t op = word(s);
        if (op >= OP_COMPUTE_PIPELINE && op <= OP_COMPUTE_BARRIER) compute_record(s, op);
        else if (op >= OP_RENDER_PIPELINE && op <= OP_DRAW_INDEXED_INDIRECT) render_record(s, op);
        else if (op >= OP_COPY_BUFFER && op <= OP_RESOLVE_COUNTERS) blit_record(s, op);
        else if (op == OP_PUSH_GROUP || op == OP_POP_GROUP) group_record(s, op);
        else if (op >= OP_END && op < OP_COUNT) command_record(s, op);
        else s->bad = true;
    }
    if (s->compute || s->blit || s->render) s->bad = true;
}

// JavaScript keeps every object alive until the submission that uses it completes, so Metal takes no references.
int32_t doe_js_mtl_submit(DoeMetal *metal, uint32_t handle, const uint32_t *words, uint32_t count, double serial) {
    id<MTLCommandQueue> queue = doe_get(metal, handle, DOE_QUEUE);
    @autoreleasepool {
        Stream s = {.metal = metal, .words = words, .count = count, .serial = (uint64_t)serial, .queue = queue,
                    .command = [queue commandBufferWithUnretainedReferences]};
        if (!s.command) return doe_fail(metal, "command buffer", nil);
        replay(&s);
        if (s.bad) {
            end_encoder(&s);
            snprintf(metal->error, sizeof(metal->error), "Metal command stream: invalid record ending at word %u of %u", s.at, count);
            return -1;
        }
        commit(&s, finish);
        atomic_store(&metal->submitted, (uint64_t)serial);
    }
    return 0;
}

double doe_js_mtl_completed(DoeMetal *metal) { return (double)atomic_load(&metal->completed); }

double doe_js_mtl_failed(DoeMetal *metal, uint8_t *reason, uint32_t capacity) {
    const uint64_t failed = atomic_load(&metal->failed);
    if (failed && capacity) strlcpy((char *)reason, metal->failure, capacity);
    return (double)failed;
}

int32_t doe_js_mtl_arm(DoeMetal *metal, double serial) {
    atomic_store(&metal->armed, (uint64_t)serial);
    if (atomic_load(&metal->completed) < (uint64_t)serial) return 0;
    // The handler may have taken this arm already. Then a wake is on its way and the caller must expect it.
    uint64_t armed = (uint64_t)serial;
    return atomic_compare_exchange_strong(&metal->armed, &armed, UINT64_MAX);
}

void doe_js_mtl_set_wake(DoeMetal *metal, DoeMetalWake wake, void *data) {
    metal->wake_data = data;
    metal->wake = wake;
}
