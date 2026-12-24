const std = @import("std");

pub fn expectArrayLengthInComparisonCompiles(
    allocator: std.mem.Allocator,
    comptime translateToMslFn: anytype,
    comptime max_output: usize,
) !void {
    const source =
        \\@group(0) @binding(0) var<storage, read_write> buf: array<f32>;
        \\@compute @workgroup_size(64)
        \\fn main(@builtin(global_invocation_id) id: vec3u) {
        \\    if (id.x < arrayLength(&buf)) { buf[id.x] = buf[id.x] * 2.0; }
        \\}
    ;
    var out: [max_output]u8 = undefined;
    const len = try translateToMslFn(allocator, source, &out);
    try std.testing.expect(len > 0);
}

pub fn expectRuntimeSizedConstantIndexCoercesAbstractIntForMslMin(
    allocator: std.mem.Allocator,
    comptime translateToMslFn: anytype,
    comptime max_output: usize,
) !void {
    const source =
        \\@group(0) @binding(0) var<storage, read_write> buf: array<u32>;
        \\@compute @workgroup_size(1)
        \\fn main() {
        \\    buf[0] = 42u;
        \\}
    ;
    var out: [max_output]u8 = undefined;
    const len = try translateToMslFn(allocator, source, &out);
    const msl = out[0..len];
    try std.testing.expect(std.mem.indexOf(u8, msl, "const uint _doe_len_0 = uint(_doe_sizes[0] / sizeof(uint));") != null);
    try std.testing.expect(std.mem.indexOf(u8, msl, "min(uint(0), (_doe_len_0 - 1u))") != null);
}

pub fn expectVertexArrayClampCoercesU32LiteralForMslMin(
    allocator: std.mem.Allocator,
    comptime translateToMslFn: anytype,
    comptime max_output: usize,
) !void {
    const source =
        \\@vertex
        \\fn main(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4f {
        \\    var pos = array<vec2f, 3>(
        \\        vec2f( 0.0,  0.5),
        \\        vec2f(-0.5, -0.5),
        \\        vec2f( 0.5, -0.5),
        \\    );
        \\    return vec4f(pos[vid], 0.0, 1.0);
        \\}
    ;
    var out: [max_output]u8 = undefined;
    const len = try translateToMslFn(allocator, source, &out);
    const msl = out[0..len];
    try std.testing.expect(std.mem.indexOf(u8, msl, "min(vid, uint(2u))") != null);
}

pub fn expectArrayLengthOnStructMemberCompilesToMsl(
    allocator: std.mem.Allocator,
    comptime translateToMslFn: anytype,
    comptime max_output: usize,
) !void {
    const source =
        \\struct Storage {
        \\    count: u32,
        \\    data: array<f32>,
        \\}
        \\@group(0) @binding(0) var<storage, read_write> buf: Storage;
        \\@compute @workgroup_size(64)
        \\fn main(@builtin(global_invocation_id) gid: vec3u) {
        \\    let len = arrayLength(&buf.data);
        \\    buf.data[0] = f32(len);
        \\}
    ;
    var out: [max_output]u8 = undefined;
    const len = try translateToMslFn(allocator, source, &out);
    try std.testing.expect(len > 0);
    const msl = out[0..len];
    try std.testing.expect(std.mem.indexOf(u8, msl, "_doe_sizes[") != null);
    try std.testing.expect(std.mem.indexOf(u8, msl, "- 4)") != null);
    try std.testing.expect(std.mem.indexOf(u8, msl, "sizeof(float)") != null);
}

pub fn expectArrayLengthOnStructMemberCompilesToHlsl(
    allocator: std.mem.Allocator,
    comptime translateToHlslFn: anytype,
    comptime max_output: usize,
) !void {
    const source =
        \\struct Storage {
        \\    count: u32,
        \\    data: array<f32>,
        \\}
        \\@group(0) @binding(0) var<storage, read_write> buf: Storage;
        \\@compute @workgroup_size(64)
        \\fn main(@builtin(global_invocation_id) gid: vec3u) {
        \\    let len = arrayLength(&buf.data);
        \\    buf.data[0] = f32(len);
        \\}
    ;
    var out: [max_output]u8 = undefined;
    const len = try translateToHlslFn(allocator, source, &out);
    try std.testing.expect(len > 0);
    const hlsl = out[0..len];
    try std.testing.expect(std.mem.indexOf(u8, hlsl, "doe_arrayLength_buf_data()") != null);
    try std.testing.expect(std.mem.indexOf(u8, hlsl, "GetDimensions") != null);
}

pub fn expectArrayLengthOnStructMemberCompilesToSpirv(
    allocator: std.mem.Allocator,
    comptime translateToSpirvFn: anytype,
    comptime max_output: usize,
) !void {
    const source =
        \\struct Storage {
        \\    count: u32,
        \\    data: array<f32>,
        \\}
        \\@group(0) @binding(0) var<storage, read_write> buf: Storage;
        \\@compute @workgroup_size(64)
        \\fn main(@builtin(global_invocation_id) gid: vec3u) {
        \\    let len = arrayLength(&buf.data);
        \\    buf.data[0] = f32(len);
        \\}
    ;
    var out: [max_output]u8 = undefined;
    const len = try translateToSpirvFn(allocator, source, &out);
    try std.testing.expect(len > 0);
    try std.testing.expect(len >= 20);
    const magic = std.mem.readInt(u32, @as(*const [4]u8, @ptrCast(out[0..4].ptr)), .little);
    try std.testing.expectEqual(@as(u32, 0x07230203), magic);
}
