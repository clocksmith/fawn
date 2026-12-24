#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Doe contributors
"""An index known when the shader is compiled but past the end, in values and variables of every kind.

WGSL refuses such an index only in a const expression. A `let` is not one, so the
shader is valid: a read gives some element or zero, a write some element or nothing."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

import dxc_check

CLI = Path(os.environ['DOE_COMPILER_CLI'])
SPIRV_VAL = os.environ.get('SPIRV_VAL', 'spirv-val')
# Every vector, matrix and array here has at most three elements, so that `past` is outside all of them.
PRELUDE = '''struct Parts { words: vec3i, pairs: array<vec2u, 3>, rows: mat3x2f }
@group(0) @binding(0) var<storage, read_write> data: array<u32>;
@group(0) @binding(1) var<storage, read_write> stored: Parts;
@group(0) @binding(2) var<uniform> constants: mat3x2f;
var<private> own: Parts;
var<workgroup> shared_parts: Parts;
var<workgroup> counters: array<atomic<u32>, 3>;
const FIXED = vec2u(4, 5);
fn result() -> vec2u { return vec2u(data[4], 3); }
fn through(p: ptr<function, vec2u>) -> u32 { let past = 3u; (*p)[past] = 1; return (*p)[past]; }
@compute @workgroup_size(1) fn main() {
  let past = 3u;
  var local: Parts;
  let value = Parts(vec3i(i32(data[5])), array(vec2u(1), vec2u(2), vec2u(data[6])), mat3x2f());
'''
READ = 'data[0] = u32({0}.words[past]) + {0}.pairs[past].x + {0}.pairs[1][past] + {0}.pairs[past][past]' \
    ' + u32({0}.rows[past].x) + u32({0}.rows[1][past]);'
WRITE = '{0}.words[past] = 1; {0}.pairs[past] = vec2u(1); {0}.pairs[1][past] = 1; {0}.pairs[past][past]++;' \
    ' {0}.rows[past] = vec2f(1); {0}.rows[1][past] = 1; data[1] = {0}.pairs[1].x + {0}.pairs[2].y;'


class IndexBounds(unittest.TestCase):
    def check(self, body, enable=''):
        with self.subTest(body=body), tempfile.TemporaryDirectory(prefix='doe-index-') as directory:
            shader = Path(directory) / 'case.wgsl'
            shader.write_text(enable + PRELUDE + body + '}\n')
            for target in ('spirv', 'hlsl'):
                output = Path(directory) / f'case.{target}'
                subprocess.run([str(CLI), '--shader-path', str(shader), '--out', str(output), '--target', target],
                               check=True, capture_output=True, text=True)
            checked = subprocess.run([SPIRV_VAL, '--target-env', 'vulkan1.1', str(Path(directory) / 'case.spirv')],
                                     capture_output=True, text=True)
            self.assertEqual(checked.returncode, 0, checked.stderr)
            # DXC refuses this text even under a condition that is always false.
            self.assertNotIn('[uint(0x00000003u)]', output.read_text())
            dxc_check.compile_hlsl(output)

    def test_variables(self):
        for name in ('local', 'own', 'shared_parts', 'stored'):
            self.check(READ.format(name))
            self.check(WRITE.format(name))
        self.check('data[0] = u32(constants[past].x) + u32(constants[1][past]);')
        self.check('var pair: vec2u; data[0] = through(&pair) + pair.x;')
        self.check('atomicStore(&counters[past], 1); data[0] = atomicAdd(&counters[past], 1) + atomicLoad(&counters[past]);')

    def test_values(self):
        self.check(READ.format('value'))
        for value in ('FIXED', 'result()', 'vec3f(1, 2, 3)', 'value.pairs[1]', 'value.words.xy', 'vec2<bool>(data[2] == 1)'):
            self.check(f'data[0] = u32({value}[past]);')

    def test_signed_and_half_types(self):
        self.check('let before = -1; local.words[before] = 2; data[0] = value.pairs[1][before] + u32(local.words[before]);')
        self.check('var halves: vec2<f16>; halves[past] = 1h; data[0] = u32(halves[past]);', 'enable f16;\n')


if __name__ == '__main__':
    unittest.main()
