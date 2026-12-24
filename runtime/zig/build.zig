const std = @import("std");

// Emission settings the compiler reads.
fn options(b: *std.Build) *std.Build.Module {
    const o = b.addOptions();
    o.addOption(bool, "enable_csl", true);
    o.addOption(bool, "lean_verified", false);
    o.addOption([]const u8, "lean_proof_json", "");
    o.addOption([]const u8, "comparability_obligations_sha256", "");
    o.addOption([]const u8, "generated_comparability_contract_sha256", "");
    o.addOption([]const u8, "lean_extract_program_sha256", "");
    o.addOption([]const u8, "lean_source_tree_sha256", "");
    o.addOption([]const u8, "lean_toolchain_ref", "");
    o.addOption([]const u8, "proof_pattern_spec_sha256", "");
    o.addOption(bool, "spirv_compute_fuse_trailing_add", true);
    o.addOption(bool, "spirv_compute_preserve_multi_dot_loops", true);
    return o.createModule();
}

const Tool = struct { step: []const u8, name: []const u8, root: []const u8 };
const TOOLS = [_]Tool{
    .{ .step = "emit-csl", .name = "doe-emit-csl", .root = "src/cli/entrypoints/main_emit_csl.zig" },
    .{ .step = "emit-tsir-attention-canary", .name = "doe-emit-tsir-attention-canary", .root = "src/cli/entrypoints/main_emit_tsir_attention_canary.zig" },
    .{ .step = "csl-sim-runner", .name = "doe-csl-sim-runner", .root = "src/spatial/csl/csl_sim_runner.zig" },
    .{ .step = "csl-bundle-emitter", .name = "doe-csl-bundle-emitter", .root = "src/spatial/csl/csl_bundle_emitter.zig" },
    .{ .step = "csl-host-plan-tool", .name = "doe-csl-host-plan-tool", .root = "src/spatial/csl/csl_host_plan_tool.zig" },
};

// Builds nothing by default: CSL stays opt-in (config/csl-quarantine.json).
pub fn build(b: *std.Build) void {
    const target = b.standardTargetOptions(.{});
    const optimize = b.standardOptimizeOption(.{});
    if (!(b.option(bool, "enable-csl", "Explicitly enable quarantined CSL compiler and tools") orelse false)) return;

    const build_options = options(b);
    const settings = std.Build.Module.Import{ .name = "build_options", .module = build_options };
    const doe = b.createModule(.{ .root_source_file = b.path("src/doe.zig"), .target = target, .optimize = optimize, .imports = &.{settings} });
    const all = b.step("csl", "Build every CSL tool");
    for (TOOLS) |tool| {
        const root = b.createModule(.{ .root_source_file = b.path(tool.root), .target = target, .optimize = optimize, .imports = &.{ settings, .{ .name = "doe", .module = doe } } });
        const exe = b.addExecutable(.{ .name = tool.name, .root_module = root });
        exe.linkLibC();
        const step = b.step(tool.step, b.fmt("Build {s}", .{tool.name}));
        step.dependOn(&b.addInstallArtifact(exe, .{}).step);
        all.dependOn(step);
    }
    const suite = b.createModule(.{ .root_source_file = b.path("test_suite_csl.zig"), .target = target, .optimize = optimize, .imports = &.{settings} });
    const tests = b.addTest(.{ .root_module = suite });
    tests.linkLibC();
    b.step("test-csl", "Run the CSL tests").dependOn(&b.addRunArtifact(tests).step);
}
