// ABI-only adapters: all dispatch sequencing, validation, and ownership live in JS.
#import <Metal/Metal.h>
#include <stdint.h>

extern void *objc_autoreleasePoolPush(void);
extern void objc_autoreleasePoolPop(void *);

void *doe_js_mtl_pool_push(void) { return objc_autoreleasePoolPush(); }
void doe_js_mtl_pool_pop(void *pool) { objc_autoreleasePoolPop(pool); }
void *doe_js_mtl_device(void) { return (void *)MTLCreateSystemDefaultDevice(); }
void *doe_js_mtl_queue(void *device) { return (void *)[(id<MTLDevice>)device newCommandQueue]; }
void *doe_js_mtl_buffer(void *device, uint64_t size) {
    return (void *)[(id<MTLDevice>)device newBufferWithLength:(NSUInteger)size
                                                       options:MTLResourceStorageModeShared];
}
void *doe_js_mtl_contents(void *buffer) { return [(id<MTLBuffer>)buffer contents]; }
void *doe_js_mtl_command(void *queue) { return (void *)[(id<MTLCommandQueue>)queue commandBuffer]; }
void *doe_js_mtl_blit(void *command) {
    return (void *)[(id<MTLCommandBuffer>)command blitCommandEncoder];
}
void doe_js_mtl_copy(void *encoder, void *src, uint64_t src_offset, void *dst,
                     uint64_t dst_offset, uint64_t length) {
    [(id<MTLBlitCommandEncoder>)encoder copyFromBuffer:(id<MTLBuffer>)src
                                           sourceOffset:(NSUInteger)src_offset
                                               toBuffer:(id<MTLBuffer>)dst
                                      destinationOffset:(NSUInteger)dst_offset
                                                   size:(NSUInteger)length];
}
void doe_js_mtl_end(void *encoder) { [(id<MTLBlitCommandEncoder>)encoder endEncoding]; }
void doe_js_mtl_commit(void *command) { [(id<MTLCommandBuffer>)command commit]; }
void doe_js_mtl_wait(void *command) { [(id<MTLCommandBuffer>)command waitUntilCompleted]; }
uint64_t doe_js_mtl_status(void *command) { return [(id<MTLCommandBuffer>)command status]; }
void doe_js_mtl_release(void *object) { [(id)object release]; }
