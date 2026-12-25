// Node-API binding of the D3D12 transport in d3d12-transport-abi.h. The whole addon is one unit.
//
// Build in a Visual Studio x64 shell, with %NODE% holding node_api.h and node.lib:
//   cl /nologo /std:c++17 /O2 /EHsc /LD /I%NODE% node-d3d12-transport-abi.cpp /link d3d12.lib dxgi.lib node.lib
//     /OUT:doe_js_d3d12.node
#include "d3d12-core-abi.cpp"
#include "d3d12-resource-abi.cpp"
#include "d3d12-pipeline-abi.cpp"
#include "d3d12-stream-abi.cpp"
#define DOE_TRANSPORT DoeD3D12
#define DOE_FUNCTION(NAME) doe_js_d3d12_##NAME
#include "node-transport-abi.h"

namespace {
const Method methods[] = {
    METHOD(error), METHOD(error_code), METHOD(release), METHOD(debug), METHOD(message, 0, count_in(2)),
    METHOD(adapter), METHOD(adapter_info, 0, 12, count_in(3)), METHOD(device), METHOD(feature, 0, 0, count_in(3)),
    METHOD(queue), METHOD(timestamp_frequency), METHOD(commands),
    METHOD(buffer), METHOD(write, 0, 0, count_in(3)), METHOD(read, 0, 0, count_in(3)), METHOD(texture, 0, 9),
    METHOD(heap), METHOD(describe, 0, count_in(2)), METHOD(query_heap),
    METHOD(dxc, count_in(1)), METHOD(dxc_build, 3), METHOD(compile, count_in(1), 0, count_in(3)),
    METHOD(compile_later, count_in(1), 0, count_in(3)), METHOD(job_ended), METHOD(compiled),
    METHOD(shader_size), METHOD(shader_bytes, 0, count_in(2)), METHOD(shader, count_in(1)),
    METHOD(root_signature, 0, count_in(2)), METHOD(command_signature, 0, count_in(2)),
    METHOD(compute_pipeline), METHOD(render_pipeline, 0, count_in(2)),
    METHOD(submit, 0, 0, count_in(3)), METHOD(completed), METHOD(failed, count_in(1)), METHOD(arm), METHOD(drain),
    {"on_wake", on_wake, {}}, {"hold", hold, {}}, {"close", close, {}},
};
} // namespace

DOE_TRANSPORT_MODULE(doe_js_d3d12, methods)
