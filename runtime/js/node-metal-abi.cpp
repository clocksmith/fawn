// Node-API binding of the Metal transport in metal-abi.h.
//
// Build, with $node_headers holding node_api.h:
//   clang -c -O2 -fno-objc-arc -fblocks metal-core-abi.m -o metal-core-abi.o
//   clang++ -std=c++17 -O2 -fvisibility=hidden -bundle -undefined dynamic_lookup -I"$node_headers" \
//     node-metal-abi.cpp metal-core-abi.o -framework Metal -framework Foundation -framework QuartzCore \
//     -o doe_js_metal.node
#include "metal-abi.h"
#define DOE_TRANSPORT DoeMetal
#define DOE_FUNCTION(NAME) doe_js_mtl_##NAME
#include "node-transport-abi.h"

namespace {
const Method methods[] = {
    METHOD(error), METHOD(release), METHOD(device),
    METHOD(device_info, 0, 24, count_in(3)), METHOD(device_clocks, 0, 2), METHOD(format_samples),
    METHOD(queue), METHOD(event), METHOD(buffer), METHOD(buffer_size),
    METHOD(write, 0, 0, count_in(3)), METHOD(read, 0, 0, count_in(3)), METHOD(copy),
    METHOD(texture, 0, 10), METHOD(texture_view, 0, 10), METHOD(replace_region, 0, 10, count_in(3)),
    METHOD(sampler, 0, 8, 2), METHOD(library, 0, count_in(2)), METHOD(function, 0, count_in(2)),
    METHOD(compute_pipeline, 0, 0, 3), METHOD(render_pipeline, 0, count_in(2)), METHOD(depth_state, 0, 13),
    METHOD(compute_later, 0, count_in(2), 0, count_in(4)), METHOD(render_later, 0, count_in(2)), METHOD(job_ended), METHOD(job_result, 0, 5),
    METHOD(counters), METHOD(layer), METHOD(object), METHOD(layer_configure, 0, 7), METHOD(next_drawable, 0, 1),
    METHOD(submit, 0, count_in(2)), METHOD(completed), METHOD(failed, count_in(1)), METHOD(arm), METHOD(drain),
    {"on_wake", on_wake, {}}, {"hold", hold, {}}, {"close", close, {}},
};
} // namespace

DOE_TRANSPORT_MODULE(doe_js_metal, methods)
