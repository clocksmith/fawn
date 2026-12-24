// What the CSL tools use of the compiler.
pub const compiler = struct {
    pub fn targets() type {
        return @import("compiler/targets/mod.zig");
    }
    pub fn tsir() type {
        return @import("compiler/tsir/mod.zig");
    }
    pub fn wgsl() type {
        return @import("compiler/wgsl/mod.zig");
    }
    pub const wgsl_csl = struct {
        pub fn hostCompileSource() type {
            return @import("compiler/wgsl/emit/csl/emit_csl_host_compile_source.zig");
        }
        pub fn simulator() type {
            return @import("compiler/wgsl/emit/csl/emit_csl_simulator.zig");
        }
        pub fn spec() type {
            return @import("compiler/wgsl/emit/csl/csl_spec.zig");
        }
    };
};
