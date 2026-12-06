// Individual Metal calls used by the independent JavaScript compute backend.
#import <Metal/Metal.h>
#include <stdint.h>

void *doe_js_mtl_library(void *device, const char *source, uint64_t size, void **reason) {
    NSString *text = [[NSString alloc] initWithBytes:source length:(NSUInteger)size encoding:NSUTF8StringEncoding];
    NSError *error = nil;
    id<MTLLibrary> library = [(id<MTLDevice>)device newLibraryWithSource:text options:nil error:&error];
    *reason = error;
    [text release];
    return library;
}

void *doe_js_mtl_function(void *library, const char *name, uint64_t size) {
    NSString *text = [[NSString alloc] initWithBytes:name length:(NSUInteger)size encoding:NSUTF8StringEncoding];
    id<MTLFunction> function = [(id<MTLLibrary>)library newFunctionWithName:text];
    [text release];
    return function;
}

void *doe_js_mtl_compute_pipeline(void *device, void *function, void **reason) {
    NSError *error = nil;
    id<MTLComputePipelineState> pipeline =
        [(id<MTLDevice>)device newComputePipelineStateWithFunction:(id<MTLFunction>)function error:&error];
    *reason = error;
    return pipeline;
}

const char *doe_js_mtl_error_text(void *error) { return [[(NSError *)error localizedDescription] UTF8String]; }
uint64_t doe_js_mtl_max_threads(void *pipeline) { return [(id<MTLComputePipelineState>)pipeline maxTotalThreadsPerThreadgroup]; }
void *doe_js_mtl_compute_encoder(void *command) { return [(id<MTLCommandBuffer>)command computeCommandEncoder]; }
void doe_js_mtl_set_pipeline(void *encoder, void *pipeline) {
    [(id<MTLComputeCommandEncoder>)encoder setComputePipelineState:(id<MTLComputePipelineState>)pipeline];
}
void doe_js_mtl_set_buffer(void *encoder, void *buffer, uint64_t offset, uint64_t slot) {
    [(id<MTLComputeCommandEncoder>)encoder setBuffer:(id<MTLBuffer>)buffer offset:(NSUInteger)offset atIndex:(NSUInteger)slot];
}
void doe_js_mtl_set_bytes(void *encoder, const void *bytes, uint64_t length, uint64_t slot) {
    [(id<MTLComputeCommandEncoder>)encoder setBytes:bytes length:(NSUInteger)length atIndex:(NSUInteger)slot];
}
void doe_js_mtl_dispatch(void *encoder, uint32_t x, uint32_t y, uint32_t z, uint32_t tx, uint32_t ty, uint32_t tz) {
    [(id<MTLComputeCommandEncoder>)encoder dispatchThreadgroups:MTLSizeMake(x, y, z)
                                         threadsPerThreadgroup:MTLSizeMake(tx, ty, tz)];
}
void doe_js_mtl_end_compute(void *encoder) { [(id<MTLComputeCommandEncoder>)encoder endEncoding]; }
