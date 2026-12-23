// Shader libraries and compute pipelines.

// Without flags the library uses Metal's own defaults, as the C runtime does.
enum { LIBRARY_STRICT_MATH = 1, LIBRARY_INVARIANT = 2 };

uint32_t doe_js_mtl_library(DoeMetal *metal, uint32_t handle, const uint8_t *source, uint32_t length, uint32_t options) {
    id<MTLDevice> device = doe_get(metal, handle, DOE_DEVICE);
    @autoreleasepool {
        NSString *text = [[[NSString alloc] initWithBytes:source length:length encoding:NSUTF8StringEncoding] autorelease];
        MTLCompileOptions *compile = options ? [[[MTLCompileOptions alloc] init] autorelease] : nil;
        if (options & LIBRARY_STRICT_MATH) {
            if (@available(macOS 15.0, *)) compile.mathMode = MTLMathModeSafe;
            else {
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
                compile.fastMathEnabled = NO;
#pragma clang diagnostic pop
            }
        }
        if (options & LIBRARY_INVARIANT) compile.preserveInvariance = YES;
        NSError *error = nil;
        id<MTLLibrary> library = text ? [device newLibraryWithSource:text options:compile error:&error] : nil;
        return doe_save(metal, "shader library", library, DOE_LIBRARY, error);
    }
}

uint32_t doe_js_mtl_function(DoeMetal *metal, uint32_t library, const uint8_t *name, uint32_t length) {
    @autoreleasepool {
        NSString *text = [[[NSString alloc] initWithBytes:name length:length encoding:NSUTF8StringEncoding] autorelease];
        return doe_save(metal, "shader function", [(id<MTLLibrary>)doe_get(metal, library, DOE_LIBRARY) newFunctionWithName:text],
                        DOE_FUNCTION, nil);
    }
}

// limits: maximum threads per threadgroup, execution width, static threadgroup memory.
uint32_t doe_js_mtl_compute_pipeline(DoeMetal *metal, uint32_t handle, uint32_t function, uint32_t *limits) {
    id<MTLDevice> device = doe_get(metal, handle, DOE_DEVICE);
    @autoreleasepool {
        NSError *error = nil;
        id<MTLFunction> code = doe_get(metal, function, DOE_FUNCTION);
        id<MTLComputePipelineState> pipeline = code ? [device newComputePipelineStateWithFunction:code error:&error] : nil;
        if (pipeline) {
            limits[0] = (uint32_t)[pipeline maxTotalThreadsPerThreadgroup];
            limits[1] = (uint32_t)[pipeline threadExecutionWidth];
            limits[2] = (uint32_t)[pipeline staticThreadgroupMemoryLength];
        }
        return doe_save(metal, "compute pipeline", pipeline, DOE_COMPUTE, error);
    }
}
