/* SPDX-License-Identifier: MIT */
#include "objc_abi.h"

/* One constructor owns source encoding, native errors and library creation.
 * Both early native-module validation and actual stage compilation use it. */
static doe_mtl_status library_create(doe_mtl_objc *runtime, void *device, const doe_outside *outside,
    const char *msl, size_t length, void **out, doe_mtl_error *error) {
    void *cached = doe_mtl_objc_library_lookup(runtime,device,msl,length);
    if (cached) { *out = cached; return DOE_MTL_OK; }
    /* Publish the same immutable bytes passed to NSString, even if a native
     * callback changes the caller's original source before returning. */
    char *snapshot = doe_mtl_objc_library_source(runtime,msl,length);
    void *source=doe_mtl_objc_string(runtime,snapshot ? snapshot : msl,length), *native_error=NULL;
    if (!source) { free(snapshot); return doe_mtl_fail(DOE_MTL_INVALID_ARGUMENT,"MSL UTF-8 encoding",error); }
    doe_outside_begin(outside);
    void *library=runtime->library_call(device,runtime->new_library,source,NULL,&native_error);
    doe_outside_end(outside);
    doe_mtl_objc_void(runtime,source,runtime->release);
    if (library && snapshot) doe_mtl_objc_library_store(runtime,device,snapshot,length,library);
    free(snapshot);
    if (!library) return doe_mtl_objc_error(runtime,native_error,"newLibraryWithSource:options:error:",error);
    *out=library;
    return DOE_MTL_OK;
}

doe_mtl_status doe_mtl_objc_shader_validate(void *userdata, void *device,
    const char *source, size_t length, doe_mtl_error *error) {
    doe_mtl_objc *runtime=userdata;
    void *pool=doe_mtl_objc_pool(runtime), *library=NULL;
    if (!pool) return doe_mtl_fail(DOE_MTL_NATIVE_FAILURE,"autorelease pool",error);
    doe_mtl_status status=library_create(runtime,device,NULL,source,length,&library,error);
    if (library) doe_mtl_objc_void(runtime,library,runtime->release);
    doe_mtl_objc_drain(runtime,pool);
    return status;
}

/* Caller owns an autorelease pool. The function owns +1 on success; strings and
 * temporary library ownership never escape this shared stage constructor. */
doe_mtl_status doe_mtl_objc_function(doe_mtl_objc *runtime, void *device, const doe_outside *outside,
    const char *msl, size_t length, const char *entrypoint, void **out, doe_mtl_error *error) {
    void *name=NULL, *library=NULL, *function=NULL;
    doe_mtl_status status=library_create(runtime,device,outside,msl,length,&library,error);
    if (status!=DOE_MTL_OK) return status;
    name=doe_mtl_objc_string(runtime,entrypoint,strlen(entrypoint));
    if (!name) {
        status=doe_mtl_fail(DOE_MTL_INVALID_ARGUMENT,"MSL entry UTF-8 encoding",error);
        goto cleanup;
    }
    function=runtime->named_call(library,runtime->new_function,name);
    if (!function) {
        status=doe_mtl_fail(DOE_MTL_NATIVE_FAILURE,"newFunctionWithName:",error);
        goto cleanup;
    }
    *out=function;
cleanup:
    if (library) doe_mtl_objc_void(runtime,library,runtime->release);
    if (name) doe_mtl_objc_void(runtime,name,runtime->release);
    return status;
}

doe_mtl_status doe_mtl_objc_pipeline(void *userdata, void *device,
    const doe_mtl_pipeline_desc *desc, void **out, size_t *max_threads, doe_mtl_error *error) {
    doe_mtl_objc *runtime = userdata;
    void *pool = doe_mtl_objc_pool(runtime), *function = NULL, *pipeline = NULL, *native_error = NULL;
    void *descriptor = NULL;
    doe_mtl_status status;
    if (pool == NULL) return doe_mtl_fail(DOE_MTL_NATIVE_FAILURE, "autorelease pool", error);
    status = doe_mtl_objc_function(runtime, device, desc->outside, desc->msl, desc->msl_length, desc->entrypoint, &function, error);
    if (status != DOE_MTL_OK) goto cleanup;
    bool archived = false;
    if (runtime->archives.archive) {
        descriptor = doe_mtl_objc_object(runtime, runtime->archives.compute_class, runtime->new_object);
        if (descriptor) {
            runtime->set_object_call(descriptor, runtime->archives.set_compute_function, function);
            archived = doe_mtl_objc_archive_attach(runtime, descriptor);
            if (archived) pipeline = runtime->archives.compute_call(device, runtime->archives.new_compute,
                descriptor, 0, NULL, &native_error);
        }
    }
    /* Optional cache lookup cannot turn a valid ordinary pipeline into a failure. */
    if (!pipeline) {
        native_error = NULL;
        doe_outside_begin(desc->outside);
        pipeline = runtime->pipeline_call(device, runtime->new_pipeline, function, &native_error);
        doe_outside_end(desc->outside);
    }
    if (pipeline == NULL) {
        status = doe_mtl_objc_error(runtime, native_error, "newComputePipelineStateWithFunction:error:", error);
        goto cleanup;
    }
    if (archived) doe_mtl_objc_archive_add(runtime, descriptor, true);
    *max_threads = doe_mtl_objc_size(runtime, pipeline, runtime->pipeline_max_threads);
    *out = pipeline;
    status = doe_mtl_fail(DOE_MTL_OK, "compute pipeline create", error);
cleanup:
    if (descriptor != NULL) doe_mtl_objc_void(runtime, descriptor, runtime->release);
    if (function != NULL) doe_mtl_objc_void(runtime, function, runtime->release);
    doe_mtl_objc_drain(runtime, pool);
    return status;
}
