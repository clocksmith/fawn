/* SPDX-License-Identifier: MIT */
/* Node-API binding of the D3D12 transport in d3d12-transport-abi.h.
 * Build in a Visual Studio x64 shell, with %NODE% holding node_api.h and node.lib, via build-host-library.js. */
#include "d3d12-transport-abi.h"
#define DOE_TRANSPORT DoeD3D12
#define DOE_FUNCTION(NAME) doe_js_d3d12_##NAME
#include "node-transport-abi.h"

DOE_BIND0(error, S)
DOE_BIND0(error_code, U)
DOE_BIND1(release, I, U)
DOE_BIND0(debug, I)
DOE_BIND3(message, U, U, MB, U)
DOE_BIND2(adapter, U, U, U)
DOE_BIND4(adapter_info, I, U, MW, MB, U)
DOE_BIND1(device, U, U)
DOE_BIND4(feature, I, U, U, MW, U)
DOE_BIND1(queue, U, U)
DOE_BIND1(timestamp_frequency, D, U)
DOE_BIND1(commands, U, U)
DOE_BIND4(buffer, U, U, D, U, U)
DOE_BIND4(write, I, U, D, CB, U)
DOE_BIND4(read, I, U, D, MB, U)
DOE_BIND2(texture, U, U, CW)
DOE_BIND4(heap, U, U, U, U, U)
DOE_BIND3(describe, I, U, CW, U)
DOE_BIND3(query_heap, U, U, U, U)
DOE_BIND2(dxc, I, CB, U)
DOE_BIND1(dxc_build, I, MW)
DOE_BIND4(compile, U, CB, U, CB, U)
DOE_BIND4(compile_later, U, CB, U, CB, U)
DOE_BIND1(job_ended, I, U)
DOE_BIND1(compiled, U, U)
DOE_BIND1(shader_size, U, U)
DOE_BIND3(shader_bytes, I, U, MB, U)
DOE_BIND2(shader, U, CB, U)
DOE_BIND3(root_signature, U, U, CW, U)
DOE_BIND3(command_signature, U, U, CW, U)
DOE_BIND3(compute_pipeline, U, U, U, U)
DOE_BIND3(render_pipeline, U, U, CW, U)
DOE_BIND5(submit, I, U, U, CW, U, D)
DOE_BIND0(completed, D)
DOE_BIND2(failed, I, MB, U)
DOE_BIND1(arm, I, D)
DOE_BIND0(drain, V)

static const DoeMethod doe_d3d12_methods[] = {
    DOE_METHOD(error, 0), DOE_METHOD(error_code, 0), DOE_METHOD(release, 0), DOE_METHOD(debug, 0),
    DOE_METHOD(message, 0, DOE_COUNT_IN(2)),
    DOE_METHOD(adapter, 0), DOE_METHOD(adapter_info, 0, 12, DOE_COUNT_IN(3)), DOE_METHOD(device, 0),
    DOE_METHOD(feature, 0, 0, DOE_COUNT_IN(3)),
    DOE_METHOD(queue, 0), DOE_METHOD(timestamp_frequency, 0), DOE_METHOD(commands, 0),
    DOE_METHOD(buffer, 0), DOE_METHOD(write, 0, 0, DOE_COUNT_IN(3)), DOE_METHOD(read, 0, 0, DOE_COUNT_IN(3)),
    DOE_METHOD(texture, 0, 9),
    DOE_METHOD(heap, 0), DOE_METHOD(describe, 0, DOE_COUNT_IN(2)), DOE_METHOD(query_heap, 0),
    DOE_METHOD(dxc, DOE_COUNT_IN(1)), DOE_METHOD(dxc_build, 3),
    DOE_METHOD(compile, DOE_COUNT_IN(1), 0, DOE_COUNT_IN(3)),
    DOE_METHOD(compile_later, DOE_COUNT_IN(1), 0, DOE_COUNT_IN(3)), DOE_METHOD(job_ended, 0), DOE_METHOD(compiled, 0),
    DOE_METHOD(shader_size, 0), DOE_METHOD(shader_bytes, 0, DOE_COUNT_IN(2)), DOE_METHOD(shader, DOE_COUNT_IN(1)),
    DOE_METHOD(root_signature, 0, DOE_COUNT_IN(2)), DOE_METHOD(command_signature, 0, DOE_COUNT_IN(2)),
    DOE_METHOD(compute_pipeline, 0), DOE_METHOD(render_pipeline, 0, DOE_COUNT_IN(2)),
    DOE_METHOD(submit, 0, 0, DOE_COUNT_IN(3)), DOE_METHOD(completed, 0), DOE_METHOD(failed, DOE_COUNT_IN(1)),
    DOE_METHOD(arm, 0), DOE_METHOD(drain, 0),
    {"on_wake", doe_transport_on_wake, {0}}, {"hold", doe_call_hold, {0}}, {"close", doe_transport_close, {0}},
};

DOE_TRANSPORT_MODULE(doe_js_d3d12, doe_d3d12_methods)
