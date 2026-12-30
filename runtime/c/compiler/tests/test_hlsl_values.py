#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Doe contributors
"""HLSL text that DXC compiles quickly, however large the shader is."""
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest

import dxc_check

HEAD = '@group(0) @binding(0) var<storage, read_write> data: array<i32>;\n' \
    'var<workgroup> shared_words: array<i32, 6>;\n' \
    '@compute @workgroup_size(1) fn main() {\n'
PARTS = 'struct Parts { b: array<vec3i, 3>, c: vec2i }\n' \
    'fn parts(x: i32) -> Parts { return Parts(array(vec3i(x), vec3i(), vec3i(1, x, 2)), vec2i(x, 3)); }\n'
# A value that the text declares with an initializer, which can only be zero.
ZERO = re.compile(r'^ +(?:precise )?\w+ v\d+ = ', re.MULTILINE)


class HlslValues(unittest.TestCase):
    def emit(self, body, dxc=True):
        with tempfile.TemporaryDirectory(prefix='doe-hlsl-values-') as directory:
            shader, output = Path(directory) / 'source.wgsl', Path(directory) / 'output.hlsl'
            shader.write_text(HEAD + body + '}\n' + PARTS)
            subprocess.run([os.environ['DOE_COMPILER_CLI'], '--shader-path', str(shader), '--out', str(output),
                            '--target', 'hlsl'], check=True, capture_output=True, timeout=20)
            if dxc:
                dxc_check.compile_hlsl(output)
            return output.read_text()

    def test_no_needless_zero_in_a_large_function(self):
        # Zero in every value made DXC eight times slower for a shader of 12,000 values.
        step = 'if ((data[{0}] > 0 && data[1] < {0}) || (data[2] > 0 && data[3] % data[{0}] > 1)) {{ data[{0}] /= data[4]; }}\n'
        text = self.emit(''.join(step.format(i) for i in range(5, 105)) +
                         'for (var i = 0; i < 9 && data[i] > 0; i++) { data[i]++; }\n')
        self.assertGreater(text.count(';\n'), 3000)
        self.assertEqual(ZERO.findall(text), [])

    def test_zero_for_a_read_in_continuing(self):
        # The body reaches `continuing` by several ways, so `old` keeps its zero.
        text = self.emit('var i = 0; loop { let old = data[i] + 3; if (old > 9) { continue; } data[i] = old;\n'
                         'continuing { let far = old * 2; i += far; break if i > 4; } }\n')
        self.assertEqual(len(ZERO.findall(text)), 1)

    def test_only_variables_are_declared(self):
        # `m[1]`, `s.b[i]` and `pack().b[2]` read parts of values. The five variables are the only locals.
        text = self.emit('var idle: mat4x4f; var kept = data[0]; kept = data[1]; var used: array<i32, 3>; bump(&used[1]);\n'
                         'var next: vec2i; next.y = 5; var count = 0; loop { count += 1; if (count > 3) { break; } }\n'
                         'let m = make(); let s = pack(); let i = data[2];\n'
                         'data[3] = i32(m[1].x) + s.b[i] + pack().b[2] + used[1] + next.y + count;\n'
                         '}\nstruct S { a: i32, b: array<i32, 4> }\nfn pack() -> S { return S(1, array(1, 2, 3, data[4])); }\n'
                         'fn make() -> mat2x2f { return mat2x2f(1, 2, 3, f32(data[5])); }\nfn bump(p: ptr<function, i32>) { *p += 1;\n')
        declaration = re.compile(r'^    \w+ (l\d+) = \(\w+\)0;$', re.MULTILINE)
        self.assertEqual(len(declaration.findall(text)), 5)
        for function in text.split('\n}\n'):
            self.assertEqual(set(declaration.findall(function)),
                             set(re.findall(r'\bl\d+\b', declaration.sub('', function))))

    def test_vector_constants_are_written_in_place(self):
        text = self.emit('let i = data[0]; var lanes = vec4f(1, -2.5, 0, -0.0); lanes[i] = 3; var same = vec3u(7); same[i] = 8;\n'
                         'var none = vec2f(); none[i] = 4; var flags = vec2<bool>(true, false); flags[i] = true;\n'
                         'var table = array(vec2i(1, -1), vec2i(3)); table[i].x = 9; var m = mat2x2f(1, 2, 3, 4); m[i].x = 5;\n'
                         'data[1] = i32(lanes.x + none.x + m[1].y) + i32(same.x) + table[1].y + i32(flags.x);\n')
        self.assertIn(' = float4(asfloat(0x3f800000u), asfloat(0xc0200000u), asfloat(0x00000000u), asfloat(0x80000000u));', text)
        self.assertIn(' = uint3(0x00000007u, 0x00000007u, 0x00000007u);', text)
        self.assertIn(' = (float2)0;', text)
        self.assertIn(' = bool2(true, false);', text)
        # Arrays and matrices keep a function, which writes its vectors in place too.
        self.assertIn('.elements[0] = int2(asint(0x00000001u), asint(0xffffffffu));', text)
        self.assertIn('[1] = float2(asfloat(0x40400000u), asfloat(0x40800000u));', text)
        self.assertNotRegex(text, r'\b(?:float|int|uint|bool)[234] doe_constant')
        self.assertRegex(text, r'\bfloat2x2 doe_constant\d+\(\);')

    def test_a_move_used_once_stands_at_its_use(self):
        text = self.emit('let a = vec3f(f32(data[0]), 2, 3); let b = a.zxy; data[1] = i32(ceil(b.y));\n'
                         'let s = parts(data[2]); data[3] = s.b[2].y + s.c.x; data[4] = i32(dot(vec2f(), vec2f(f32(s.c.y), 1)));\n')
        self.assertRegex(text, r'ceil\(float3\(v\d+, asfloat\(0x40000000u\), asfloat\(0x40400000u\)\)\.zxy\[1\]\)')
        self.assertRegex(text, r'\(asuint\((v\d+)\.m0\.elements\[2u\]\[1\]\) \+ asuint\(\1\.m1\[0\]\)\)')
        self.assertRegex(text, r'dot\(\(\(float2\)0\), float2\(v\d+, asfloat\(0x3f800000u\)\)\)')

    def test_other_values_keep_their_variables(self):
        text = self.emit('let twice = vec2i(data[0], 4); data[1] = twice.x + twice.y;\n'
                         'let outside = vec2i(data[2], 5); if (data[3] > 1) { data[4] = min(outside, vec2i(6)).x; }\n'
                         'let indexed = vec4i(data[5], 7, 8, 9); data[6] = indexed[data[7]];\n'
                         'var v = vec2i(data[8], 10); let before = v.yx; v.x = 11; data[9] = before.y + v.x;\n')
        for number in (4, 5):
            self.assertRegex(text, r'v\d+ = int2\(v\d+, asint\(0x0000000%xu\)\);' % number)
        self.assertRegex(text, r'(v\d+) = int4\(v\d+, [^\n]*\n(?:[^\n]*\n)*? +v\d+ = \1\[min\(uint\(v\d+\), 3u\)\];')
        # The variable is read before the write to it.
        self.assertRegex(text, r'(v\d+) = l(\d+);\n +l\2\[0\] = asint\(0x0000000bu\);\n(?:[^\n]*\n)*?[^\n]*\1\.yx\[1\]')

    def test_few_moves_nest(self):
        text = self.emit('let v0 = vec2i(data[0], data[1]);\n' + ''.join(f'let v{i + 1} = v{i}.yx;\n' for i in range(300)) +
                         'data[2] = v300.x;\n')
        # Eight moves, and the statement's own.
        self.assertEqual(max(len(moves) for moves in re.findall(r'(?:\.yx)+', text)), 3 * 9)
        self.assertEqual(text.count('.yx'), 300)

    def test_division_does_not_branch(self):
        text = self.emit('data[0] = data[1] / data[2] + data[3] % data[4]; data[5] = i32(u32(data[6]) % u32(data[7]));\n')
        self.assertIn('int doe_rem(', text)
        self.assertNotRegex(text.split('#endif', 1)[1], r'&&|\|\|')

    def test_index_does_not_branch(self):
        text = self.emit('var near = array(1, 2, 3); let i = data[0]; near[i] = 4; near[7u - 5u] += near[i + 1];\n'
                         'let far = near; data[1] = far[i] + vec3(5, 6, 7)[i]; data[2] = shared_words[i]; shared_words[i] = 8;\n')
        function = text.split('void doe_fn0(')[2].split('[numthreads', 1)[0]
        self.assertNotRegex(function, r'\bif \(|&&')
        self.assertEqual(function.count(', 2u)]'), 4)
        self.assertEqual(function.count(', 5u)]'), 2)

    def test_deep_nesting_fits(self):
        text = self.emit('let n = data[0];\n' + ''.join(f'loop {{ if data[{i}] == n {{ break; }}\n' for i in range(126)) +
                         'data[200]++;' + '}' * 126, dxc=False)
        self.assertGreater(len(text), 1 << 20)


if __name__ == '__main__':
    unittest.main()
