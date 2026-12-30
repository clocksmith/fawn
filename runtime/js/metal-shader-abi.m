/* SPDX-License-Identifier: MIT */
// On systems before macOS 15 the SDK's replacement mathMode is unavailable.
// The original setter takes a BOOL on every supported Metal runtime.
@protocol DoeLegacyMetalMath
- (void)setFastMathEnabled:(BOOL)enabled;
@end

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
            else [(id<DoeLegacyMetalMath>)compile setFastMathEnabled:NO];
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
static void read_limits(id<MTLComputePipelineState> pipeline, uint32_t *limits) {
    limits[0] = (uint32_t)[pipeline maxTotalThreadsPerThreadgroup];
    limits[1] = (uint32_t)[pipeline threadExecutionWidth];
    limits[2] = (uint32_t)[pipeline staticThreadgroupMemoryLength];
}

uint32_t doe_js_mtl_compute_pipeline(DoeMetal *metal, uint32_t handle, uint32_t function, uint32_t *limits) {
    id<MTLDevice> device = doe_get(metal, handle, DOE_DEVICE);
    @autoreleasepool {
        NSError *error = nil;
        id<MTLFunction> code = doe_get(metal, function, DOE_FUNCTION);
        id<MTLComputePipelineState> pipeline = code ? [device newComputePipelineStateWithFunction:code error:&error] : nil;
        if (pipeline) read_limits(pipeline, limits);
        return doe_save(metal, "compute pipeline", pipeline, DOE_COMPUTE, error);
    }
}

// === Jobs ===

enum { JOB_WORDS = 5 }; // as metal-abi.h lists them

static uint32_t job_begin(DoeMetal *metal, DoeKind pipeline_kind, DoeJob **out) {
    DoeJob *job = calloc(1, sizeof(*job));
    if (!job) { doe_fail(metal, "job", nil); return 0; }
    job->work = dispatch_group_create();
    job->pipeline_kind = pipeline_kind;
    const uint32_t handle = doe_save(metal, "job", job, DOE_JOB, nil);
    if (!handle) return 0;
    dispatch_group_enter(metal->running);
    dispatch_group_enter(job->work);
    *out = job;
    return handle;
}

// Runs on a thread of Metal or of `starts`. Without `failed_step` the job succeeded. Afterwards it may already be gone.
static void job_end(DoeMetal *metal, DoeJob *job, const char *failed_step, NSError *error) {
    job->failed_step = failed_step;
    if (failed_step) job->error = [error retain];
    dispatch_group_leave(job->work);
    if (metal->wake) metal->wake(metal->wake_data);
    dispatch_group_leave(metal->running);
}

void doe_free_job(DoeJob *job) {
    dispatch_group_wait(job->work, DISPATCH_TIME_FOREVER);
    [job->function release];
    [job->pipeline release];
    [job->error release];
    dispatch_release(job->work);
    free(job);
}

uint32_t doe_js_mtl_compute_later(DoeMetal *metal, uint32_t handle, const uint8_t *source, uint32_t length, const uint8_t *name,
                                  uint32_t name_length, uint32_t with_pipeline) {
    id<MTLDevice> device = doe_get(metal, handle, DOE_DEVICE);
    @autoreleasepool {
        NSString *text = [[[NSString alloc] initWithBytes:source length:length encoding:NSUTF8StringEncoding] autorelease];
        NSString *entry = [[[NSString alloc] initWithBytes:name length:name_length encoding:NSUTF8StringEncoding] autorelease];
        DoeJob *job;
        const uint32_t number = device && text && entry ? job_begin(metal, DOE_COMPUTE, &job) : 0;
        if (!number) return 0;
        MTLNewLibraryCompletionHandler compiled = ^(id<MTLLibrary> library, NSError *library_error) {
            job->function = [library newFunctionWithName:entry];
            if (!job->function) {
                job_end(metal, job, library ? "shader function" : "shader library", library ? nil : library_error);
                return;
            }
            if (!with_pipeline || atomic_load(&metal->is_closing)) {
                job_end(metal, job, NULL, nil);
                return;
            }
            [device newComputePipelineStateWithFunction:job->function
                                      completionHandler:^(id<MTLComputePipelineState> pipeline, NSError *error) {
                job->pipeline = [pipeline retain];
                job_end(metal, job, pipeline ? NULL : "compute pipeline", error);
            }];
        };
        // Metal compiles on its own threads, but handing it a text takes about 0.15 ms, and the first one about 10.
        dispatch_async(metal->starts, ^{
            if (atomic_load(&metal->is_closing)) {
                job_end(metal, job, "shader library", nil);
                return;
            }
            @autoreleasepool { [device newLibraryWithSource:text options:nil completionHandler:compiled]; }
        });
        return number;
    }
}

int32_t doe_js_mtl_job_ended(DoeMetal *metal, uint32_t handle) {
    const DoeJob *job = doe_get(metal, handle, DOE_JOB);
    return !job || dispatch_group_wait(job->work, DISPATCH_TIME_NOW) == 0;
}

int32_t doe_js_mtl_job_result(DoeMetal *metal, uint32_t handle, uint32_t *words) {
    DoeJob *job = doe_get(metal, handle, DOE_JOB);
    if (!job) return doe_fail(metal, "job", nil);
    dispatch_group_wait(job->work, DISPATCH_TIME_FOREVER);
    int32_t result = job->failed_step ? doe_fail(metal, job->failed_step, job->error) : 0;
    memset(words, 0, JOB_WORDS * sizeof(*words));
    @autoreleasepool {
        if (!result && job->pipeline) {
            if (job->pipeline_kind == DOE_COMPUTE) read_limits(job->pipeline, words + 2);
            words[1] = doe_save(metal, "pipeline", [job->pipeline retain], job->pipeline_kind, nil);
            if (!words[1]) result = -1;
        }
        if (!result && job->function) {
            words[0] = doe_save(metal, "shader function", [job->function retain], DOE_FUNCTION, nil);
            if (!words[0]) result = -1;
        }
    }
    if (result && words[1]) doe_js_mtl_release(metal, words[1]);
    doe_js_mtl_release(metal, handle);
    return result;
}
