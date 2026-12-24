#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Doe contributors
"""Which loops the MSL and HLSL writers show to end, and which get a counter of their rounds."""
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest

import dxc_check

CLI = Path(os.environ['DOE_COMPILER_CLI'])
PRELUDE = '''@group(0) @binding(0) var<storage, read_write> data: array<u32>;
@group(0) @binding(1) var<uniform> limits: vec4u;
fn change(p: ptr<function, u32>) { *p = 0; }
fn fill(p: ptr<function, array<u32, 8>>) { for (var k = 0u; k < 8; k++) { (*p)[k] = k; } }
'''
ENTRY = '@compute @workgroup_size(1) fn main() { let n = data[0]; var i = 0u; var j = 0i; %s data[1] = i + u32(j); }'


def compile_text(body):
    texts = []
    with tempfile.TemporaryDirectory(prefix='doe-loops-') as directory:
        shader = Path(directory) / 'case.wgsl'
        shader.write_text(PRELUDE + ENTRY % body)
        for target in ('msl', 'hlsl'):
            output = Path(directory) / f'case.{target}'
            subprocess.run([str(CLI), '--shader-path', str(shader), '--out', str(output), '--target', target],
                           check=True, capture_output=True, text=True)
            texts.append(output.read_text())
        dxc_check.compile_hlsl(output)
    return texts


class LoopBounds(unittest.TestCase):
    def check(self, bodies, counters):
        for body in bodies:
            with self.subTest(body=body):
                for text in compile_text(body):
                    self.assertEqual(len(re.findall(r'uint rounds\d+ = 0u;', text)), counters, text)
                    self.assertEqual(len(re.findall(r'if \(\+\+rounds\d+ == 0u\) break;', text)), counters)
                    self.assertEqual(len(re.findall(r'if \(rounds\d+ != 0u\) break;', text)), counters)

    def test_loops_that_must_end(self):
        self.check([
            'for (; i < n; i++) { data[i] = 1; }',
            'for (var k = n; k > 0; k--) { if (k == 3) { continue; } data[k] = 1; }',
            'for (; i < 100; i += 7) {}',
            'for (; j >= 0; j -= 1) {}',
            'for (; 10 > j; j = 2 + j) {}',
            'while (i < n) { data[i] = 1; i++; }',
            'loop { if (i >= n) { break; } data[i] = 1; continuing { i++; } }',
            'loop { data[i] = 1; continuing { i++; break if i == 4; } }',
            'for (; !(i >= n); i++) { if (data[i] == 1) { return; } }',
            'for (; i < n; i++) { for (var k = 0u; k < i; k++) { data[k] = i; } }',
            'for (; i < n; i += 3) {}',
            'for (; i < 100; i -= 7) {}',
            'while (i != n) { i++; }',
            'while (data[0] != 0 && i < 4000) { i++; }',
            'loop { data[i] = 1; if (i >= n || data[i] == 3) { break; } i++; }',
            'loop { if (i == n) { return; } if (data[i] == 1) { continue; } continuing { i++; } }',
            'var k = 9u; while (i < k) { data[i] = 1; k--; }',
            # Limits made inside the loop, but always the same.
            'for (; i <= n / 2 - 1; i++) {}',
            'for (; i < arrayLength(&data); i += 4) { data[i] = 1; }',
            'for (; i <= limits.x; i++) {}',
            'for (; i <= limits[n & 3]; i++) {}',
            # Another variable's address does not matter, and neither does one taken for reading.
            'var a: array<u32, 8>; for (; i < n; i++) { fill(&a); data[i] = a[i & 7]; }',
            'let p = &i; for (; i < n; i++) { data[*p] = 1; }',
            'switch (n) { case 1: { for (; i < n; i++) { switch (i) { case 2: { continue; } default: { break; } } } } default: {} }',
        ], 0)

    def test_loops_that_may_never_end(self):
        self.check([
            'while (data[0] == 0) {}',
            'loop { data[2] = 1; continuing { break if false; } }',
            'for (; i <= data[1]; i++) {}',  # data[1] can be the largest value.
            'for (; i < data[1]; i += 2) {}',  # The counter can jump from below data[1] over the largest value.
            'for (; i >= 0; i--) {}',
            'for (; i > n; i -= 2) {}',
            'loop { let m = data[i]; if (i >= m - 1) { break; } i += 2; }',
            'loop { if (data[i] == 1) { continue; } if (i >= n) { break; } continuing { i += data[1]; } }',
            'loop { if (i >= n) { if (data[i] == 1) { continue; } break; } continuing { i++; } }',
            'while (i != n) { i += 2; }',
            'while (data[0] != 0 || i < 4000) { i++; }',
            'for (; i < n; i++) { if (data[i] == 1) { i = 0; } }',
            'for (; i < n; i++) { change(&i); }',
            'while (i < n) { if (data[i] == 1) { continue; } i++; }',
            'while (i < n) { if (data[i] == 1) { i++; } }',
            'loop { var k = 0u; if (k > 3) { break; } k++; }',
            'loop { var k: u32; if (k > 3) { break; } k++; }',  # Zero again in every round.
            'while (n >= 4) {}',
            'let p = &i; for (; i < n; i++) { *p = 0; }',
            'let p = &i; for (; i < n; i++) { change(p); }',
            'let k = i; while (k < n) { i++; }',  # The comparison never changes.
            'for (; i < n; i++) { let limit = data[i]; if (limit == 7) { loop { i++; if (i > n) { break; } } } }',
        ], 1)

    def test_limit_that_a_counter_could_jump_over(self):
        for body, expected in {
            'for (; i < n; i += 4) { data[i] = 1; }': r'v\d+ < min\(v\d+, 0xfffffffcu\)',
            'for (; i <= n; i++) { data[i] = 1; }': r'v\d+ <= min\(v\d+, 0xfffffffeu\)',
            'for (; n > i; i += 2) { data[i] = 1; }': r'min\(v\d+, 0xfffffffeu\) > v\d+',
            'loop { if (i > n) { break; } data[i] = 1; i++; }': r'v\d+ > min\(v\d+, 0xfffffffeu\)',
        }.items():
            with self.subTest(body=body):
                for text in compile_text(body):
                    self.assertRegex(text.lower(), expected)
                    self.assertNotIn('rounds', text)

    def test_limit_stays_when_the_loop_can_end_in_another_way(self):
        # The counter may wrap here and go on until the other way out, so a lower limit would change the result.
        for body in ('for (; i <= n; i++) { if (data[i] == 1) { break; } }',
                     'for (; i < n; i += 4) { if (data[i] == 1) { return; } }',
                     'while (i <= n && data[i] != 1) { i++; }'):
            with self.subTest(body=body):
                for text in compile_text(body):
                    self.assertNotIn('ffffffeu)', text.lower())
                    self.assertNotIn('ffffffcu)', text.lower())
                    self.assertIn('rounds', text)


if __name__ == '__main__':
    unittest.main(verbosity=2)
