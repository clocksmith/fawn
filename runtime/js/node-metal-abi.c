/* SPDX-License-Identifier: MIT */
/* Node-API binding of the Metal transport in metal-abi.h.
 *
 * Build, with $node_headers holding node_api.h:
 *   clang -c -O2 -fno-objc-arc -fblocks metal-core-abi.m -o metal-core-abi.o
 *   clang -std=c11 -O2 -fvisibility=hidden -bundle -undefined dynamic_lookup -I"$node_headers" \
 *     node-metal-abi.c metal-core-abi.o -framework Metal -framework Foundation -framework QuartzCore \
 *     -o doe_js_metal.node */
#include "metal-abi.h"
#define DOE_TRANSPORT DoeMetal
#define DOE_FUNCTION(NAME) doe_js_mtl_##NAME
#include "node-transport-abi.h"

DOE_BIND0(error, S)
DOE_BIND1(release, I, U)
DOE_BIND0(device, U)
DOE_BIND4(device_info, I, U, MW, MB, U)
DOE_BIND2(device_clocks, I, U, MD)
DOE_BIND2(format_samples, U, U, U)
DOE_BIND1(queue, U, U)
DOE_BIND1(event, U, U)
DOE_BIND3(buffer, U, U, D, U)
DOE_BIND1(buffer_size, D, U)
DOE_BIND4(write, I, U, D, CB, D)
DOE_BIND4(read, I, U, D, MB, D)
DOE_BIND5(copy, I, U, D, U, D, D)
DOE_BIND2(texture, U, U, CW)
DOE_BIND2(texture_view, U, U, CW)
DOE_BIND4(replace_region, I, U, CW, CB, D)
DOE_BIND3(sampler, U, U, CW, CF)
DOE_BIND4(library, U, U, CB, U, U)
DOE_BIND3(function, U, U, CB, U)
DOE_BIND3(compute_pipeline, U, U, U, MW)
DOE_BIND3(render_pipeline, U, U, CW, U)
DOE_BIND2(depth_state, U, U, CW)
DOE_BIND6(compute_later, U, U, CB, U, CB, U, U)
DOE_BIND3(render_later, U, U, CW, U)
DOE_BIND1(job_ended, I, U)
DOE_BIND2(job_result, I, U, MW)
DOE_BIND2(counters, U, U, U)
DOE_BIND1(layer, U, U)
DOE_BIND1(object, P, U)
DOE_BIND2(layer_configure, I, U, CW)
DOE_BIND2(next_drawable, U, U, MW)
DOE_BIND4(submit, I, U, CW, U, D)
DOE_BIND0(completed, D)
DOE_BIND2(failed, D, MB, U)
DOE_BIND1(arm, I, D)
DOE_BIND0(drain, V)

static const DoeMethod doe_metal_methods[] = {
    DOE_METHOD(error, 0), DOE_METHOD(release, 0), DOE_METHOD(device, 0),
    DOE_METHOD(device_info, 0, 24, DOE_COUNT_IN(3)), DOE_METHOD(device_clocks, 0, 2), DOE_METHOD(format_samples, 0),
    DOE_METHOD(queue, 0), DOE_METHOD(event, 0), DOE_METHOD(buffer, 0), DOE_METHOD(buffer_size, 0),
    DOE_METHOD(write, 0, 0, DOE_COUNT_IN(3)), DOE_METHOD(read, 0, 0, DOE_COUNT_IN(3)), DOE_METHOD(copy, 0),
    DOE_METHOD(texture, 0, 10), DOE_METHOD(texture_view, 0, 10), DOE_METHOD(replace_region, 0, 10, DOE_COUNT_IN(3)),
    DOE_METHOD(sampler, 0, 8, 2), DOE_METHOD(library, 0, DOE_COUNT_IN(2)), DOE_METHOD(function, 0, DOE_COUNT_IN(2)),
    DOE_METHOD(compute_pipeline, 0, 0, 3), DOE_METHOD(render_pipeline, 0, DOE_COUNT_IN(2)), DOE_METHOD(depth_state, 0, 13),
    DOE_METHOD(compute_later, 0, DOE_COUNT_IN(2), 0, DOE_COUNT_IN(4)), DOE_METHOD(render_later, 0, DOE_COUNT_IN(2)),
    DOE_METHOD(job_ended, 0), DOE_METHOD(job_result, 0, 5),
    DOE_METHOD(counters, 0), DOE_METHOD(layer, 0), DOE_METHOD(object, 0),
    DOE_METHOD(layer_configure, 0, 7), DOE_METHOD(next_drawable, 0, 1),
    DOE_METHOD(submit, 0, DOE_COUNT_IN(2)), DOE_METHOD(completed, 0), DOE_METHOD(failed, DOE_COUNT_IN(1)),
    DOE_METHOD(arm, 0), DOE_METHOD(drain, 0),
    {"on_wake", doe_transport_on_wake, {0}}, {"hold", doe_call_hold, {0}}, {"close", doe_transport_close, {0}},
};

DOE_TRANSPORT_MODULE(doe_js_metal, doe_metal_methods)
