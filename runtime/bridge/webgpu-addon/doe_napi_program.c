/* SPDX-License-Identifier: MIT */
#include "doe_napi_internal.h"

napi_value doe_compute_program_timestamp_info(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 1);
    CHECK_LIB_LOADED(env);
    FnComputeProgramTimestampInfo read_info = pfn_doeNativeComputeProgramTimestampNanoseconds;
    const char* source = read_info ? "webgpu-nanoseconds" : "vulkan-query-ticks";
    if (!read_info) read_info = pfn_doeNativeComputeProgramTimestampInfo;
    void* device = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_DEVICE);
    double period_ns = 0;
    uint32_t valid_bits = 0;
    napi_value result, value;
    if (!read_info || !device || !read_info(device, &period_ns, &valid_bits)) {
        napi_get_null(env, &result);
        return result;
    }
    napi_create_object(env, &result);
    napi_create_double(env, period_ns, &value);
    napi_set_named_property(env, result, "periodNs", value);
    napi_create_uint32(env, valid_bits, &value);
    napi_set_named_property(env, result, "validBits", value);
    napi_create_string_utf8(env, source, NAPI_AUTO_LENGTH, &value);
    napi_set_named_property(env, result, "source", value);
    return result;
}

/* GPU-recorded program support for one device (the library decides from its
 * backend). A missing symbol or device reports false. */
napi_value doe_compute_program_supported(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 1);
    CHECK_LIB_LOADED(env);
    void* device = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_DEVICE);
    napi_value result;
    napi_get_boolean(env, pfn_doeNativeComputeProgramSupported && device && pfn_doeNativeComputeProgramSupported(device) != 0, &result);
    return result;
}

napi_value doe_compute_program_prepare(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 2);
    CHECK_LIB_LOADED(env);
    if (!pfn_doeNativeComputeProgramPrepare) NAPI_THROW(env, "DOE_PROGRAM_UNSUPPORTED: rebuild the native library for GPU-recorded programs");
    void* queue = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_QUEUE);
    void* commands = unwrap_typed_ptr(env, _args[1], DOE_HANDLE_COMMAND_BUFFER);
    if (!queue || !commands) NAPI_THROW(env, "DOE_PROGRAM_INVALID: expected live queue and command recording");
    void* program = pfn_doeNativeComputeProgramPrepare(queue, commands);
    if (!program) NAPI_THROW(env, "DOE_PROGRAM_GPU: GPU program preparation failed; requires Vulkan buffer compute on the selected device");
    return wrap_typed_ptr(env, program, DOE_HANDLE_PROGRAM);
}

/* Host replay of a claimed native recording. Providers whose standard queue
 * submission already replays recorded commands (the Zig provider) omit the
 * symbol; JS then keeps resubmitting through queueSubmitOne. */
napi_value doe_compute_program_host_replay_supported(napi_env env, napi_callback_info info) {
    (void)info;
    CHECK_LIB_LOADED(env);
    napi_value result;
    napi_get_boolean(env, pfn_doeNativeComputeProgramPrepareHostReplay != NULL, &result);
    return result;
}

napi_value doe_compute_program_prepare_host_replay(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 2);
    CHECK_LIB_LOADED(env);
    if (!pfn_doeNativeComputeProgramPrepareHostReplay) NAPI_THROW(env, "DOE_PROGRAM_UNSUPPORTED: provider has no host replay entry");
    void* queue = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_QUEUE);
    void* commands = unwrap_typed_ptr(env, _args[1], DOE_HANDLE_COMMAND_BUFFER);
    if (!queue || !commands) NAPI_THROW(env, "DOE_PROGRAM_INVALID: expected live queue and command recording");
    void* program = pfn_doeNativeComputeProgramPrepareHostReplay(queue, commands);
    if (!program) NAPI_THROW(env, "DOE_PROGRAM_GPU: native host replay preparation failed");
    return wrap_typed_ptr(env, program, DOE_HANDLE_PROGRAM);
}

napi_value doe_compute_program_submit(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 1);
    CHECK_LIB_LOADED(env);
    void* program = unwrap_typed_ptr(env, _args[0], DOE_HANDLE_PROGRAM);
    if (!pfn_doeNativeComputeProgramSubmit || !program) NAPI_THROW(env, "DOE_PROGRAM_INVALIDATED: GPU recording is unavailable");
    if (!pfn_doeNativeComputeProgramSubmit(program)) NAPI_THROW(env, "DOE_PROGRAM_INVALIDATED: GPU recording resources or submission failed");
    return NULL;
}

napi_value doe_compute_program_release(napi_env env, napi_callback_info info) {
    NAPI_ASSERT_ARGC(env, info, 1);
    if (!g_lib) return NULL;
    void* program = take_typed_ptr(env, _args[0], DOE_HANDLE_PROGRAM);
    if (!pfn_doeNativeComputeProgramRelease || !program) NAPI_THROW(env, "DOE_PROGRAM_INVALIDATED: GPU recording is unavailable");
    pfn_doeNativeComputeProgramRelease(program);
    return NULL;
}
