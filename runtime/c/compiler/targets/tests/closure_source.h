/* SPDX-License-Identifier: MIT */
#ifndef DOE_TARGET_CLOSURE_SOURCE_H
#define DOE_TARGET_CLOSURE_SOURCE_H
static const char target_closure_source[] =
    "struct Pair{key:u32,value:f32,}"
    "@group(0) @binding(0) var<storage,read_write> a:array<u32>;"
    "@group(0) @binding(1) var<storage,read> b:array<Pair>;"
    "@group(0) @binding(2) var<storage,read_write> c:array<f32>;"
    "fn put_word(){a[0]=7u;}"
    "fn pair_value()->f32{let p=b[0];return p.value;}"
    "@compute @workgroup_size(1) fn alpha(){put_word();}"
    "@compute @workgroup_size(1) fn beta(){c[0]=pair_value();}";
/* Shared-callee branching is source syntax, not a flattened generated fixture. */
#include <stdio.h>
static inline bool target_dag_source(char *buffer, size_t capacity) {
    int count = snprintf(buffer, capacity,
        "@group(0) @binding(0) var<storage,read_write> data:array<u32>;"
        "fn f0(){data[0]=7u;}");
    if (count < 0 || (size_t)count >= capacity) return false;
    size_t used = (size_t)count;
    for (unsigned i = 1u; i <= 24u; ++i) {
        count = snprintf(buffer + used, capacity - used,
            "fn f%u(){f%u();f%u();}", i, i - 1u, i - 1u);
        if (count < 0 || (size_t)count >= capacity - used) return false;
        used += (size_t)count;
    }
    count = snprintf(buffer + used, capacity - used,
        "fn unrelated(){} @compute @workgroup_size(1) fn main(){f24();}");
    return count >= 0 && (size_t)count < capacity - used;
}
static inline bool target_type_dag_source(char *buffer, size_t capacity) {
    int count = snprintf(buffer, capacity, "struct T0{a:u32,b:u32}");
    if (count < 0 || (size_t)count >= capacity) return false;
    size_t used = (size_t)count;
    for (unsigned i = 1u; i <= 16u; ++i) {
        count = snprintf(buffer + used, capacity - used,
            "struct T%u{a:T%u,b:T%u}", i, i - 1u, i - 1u);
        if (count < 0 || (size_t)count >= capacity - used) return false;
        used += (size_t)count;
    }
    count = snprintf(buffer + used, capacity - used,
        "@compute @workgroup_size(1) fn main(){}");
    return count >= 0 && (size_t)count < capacity - used;
}
#endif
