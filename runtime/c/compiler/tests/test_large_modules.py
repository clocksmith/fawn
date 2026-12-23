#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Doe contributors
"""Large but ordinary modules compile for every target: work grows with their size, not with a product of its parts."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

import dxc_check

CLI = Path(os.environ['DOE_COMPILER_CLI'])
VALIDATOR = Path(os.environ['SPIRV_VAL'])
TARGETS = ('spirv', 'msl', 'hlsl')
SECONDS = 20  # A module here takes a few milliseconds; a walk that repeats itself takes minutes.
ENTRY = '@compute @workgroup_size(1) fn main(@builtin(global_invocation_id) id: vec3u)'
OUTPUT = '@group(1) @binding(0) var<storage, read_write> results: array<vec4f>;\n'


def many_structs(count):
    """One structure per texture call, each with its own constant offset."""
    declared = ''.join(f'struct Args{i} {{ @align(16) coords: vec2f, @align(16) scale: vec2f }}\n' for i in range(count))
    members = ', '.join(f'a{i}: Args{i}' for i in range(count))
    cases = ''.join(f'case {i}: {{ let args = data.a{i}; return textureGather({i % 4}, t, s, args.coords * args.scale, '
                    f'vec2i({i % 16 - 8}, {i // 16 % 16 - 8})); }}\n' for i in range(count))
    return (declared + f'struct Data {{ {members} }}\n' + OUTPUT + '@group(0) @binding(0) var t: texture_2d<f32>;\n'
            '@group(0) @binding(1) var s: sampler;\n@group(0) @binding(2) var<uniform> data: Data;\n'
            f'fn one(id: u32) -> vec4f {{ switch (id) {{ {cases} default: {{ return vec4f(); }} }} }}\n'
            f'{ENTRY} {{ results[id.x] = one(id.x); }}')


def shared_calls(levels):
    """Each function calls the one below twice, so there are 2^levels paths. The entry point alone reads `u`."""
    functions = ''.join(f'fn f{i}(p: vec2u) -> vec4f {{ return f{i - 1}(p) + f{i - 1}(p + 1); }}\n'
                        for i in range(1, levels + 1))
    return (OUTPUT + '@group(0) @binding(0) var t: texture_2d<f32>;\n@group(0) @binding(1) var u: texture_2d<f32>;\n'
            'fn f0(p: vec2u) -> vec4f { return textureLoad(t, p, 0); }\n' + functions +
            f'{ENTRY} {{ results[0] = f{levels}(id.xy) + textureLoad(u, id.xy, 0); }}')


def many_functions(count):
    """Functions with their own local arrays and structures, workgroup and private variables."""
    shared = ''.join(f'struct S{i} {{ a: array<vec4f, {i % 5 + 1}>, m: mat3x3f }}\nvar<private> p{i}: S{i};\n'
                     f'var<workgroup> w{i}: array<S{i}, 2>;\n' for i in range(count // 8))
    functions = ''.join(f'fn f{i}(n: u32) -> vec4f {{ var x: S{i % (count // 8)}; x.a[n] = results[n + {i}]; '
                        f'p{i % (count // 8)} = x; w{i % (count // 8)}[n] = x; '
                        f'return p{i % (count // 8)}.a[n] + w{i % (count // 8)}[1].a[0]; }}\n' for i in range(count))
    calls = ''.join(f'sum += f{i}(id.x);\n' for i in range(count))
    return OUTPUT + shared + functions + f'{ENTRY} {{ var sum: vec4f; {calls} results[0] = sum; }}'


class LargeModules(unittest.TestCase):
    def compile(self, source, dxc=True):
        with tempfile.TemporaryDirectory(prefix='doe-large-') as directory:
            shader = Path(directory) / 'case.wgsl'
            shader.write_text(source)
            for target in TARGETS:
                output = Path(directory) / f'case.{target}'
                result = subprocess.run([str(CLI), '--shader-path', str(shader), '--out', str(output), '--target', target],
                                        capture_output=True, text=True, timeout=SECONDS)
                self.assertEqual(result.returncode, 0, (target, result.stderr))
                if target == 'spirv':
                    subprocess.run([str(VALIDATOR), '--target-env', 'vulkan1.1', str(output)], check=True, timeout=SECONDS)
                if target == 'hlsl' and dxc:
                    dxc_check.compile_hlsl(output)

    def test_many_structures(self):
        for count in (60, 400):
            with self.subTest(count=count):
                self.compile(many_structs(count))

    def test_many_paths_through_shared_functions(self):
        self.compile(shared_calls(24), dxc=False)  # DXC inlines calls, and so writes out every path.

    def test_many_functions(self):
        self.compile(many_functions(160))


if __name__ == '__main__':
    unittest.main(verbosity=2)
