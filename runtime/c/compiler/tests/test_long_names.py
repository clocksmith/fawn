#!/usr/bin/env python3
# SPDX-License-Identifier: MIT
"""Exact long source names across compiler targets, not device qualification."""
import os
from pathlib import Path
import struct
import subprocess
import tempfile
import unittest
from test_cli import decode


class LongNames(unittest.TestCase):
    def test_source_spans_and_debug_names(self):
        for length in (63, 64, 65, 257):
            names = [prefix + 'x' * (length - 1) for prefix in 'ABCDEF']
            structure, alias, resource, entry, helper, shared = names
            source = (
                f'struct {structure} {{v:u32}} alias {alias}={structure};'
                f'@group(0) @binding(0) var<storage,read_write> {resource}:array<u32>;'
                f'var<workgroup> {shared}:array<u32,1>;'
                f'fn {helper}()->u32{{let a={structure}(7u);let b={alias}(9u);return a.v+b.v;}}'
                f'@compute @workgroup_size(1) fn {entry}(){{{shared}[0]={helper}();'
                f'{resource}[0]={shared}[0];}}')
            for target in ('spirv', 'msl', 'hlsl'):
                with self.subTest(length=length, target=target):
                    with tempfile.TemporaryDirectory(prefix='doe-long-names-') as directory:
                        path = Path(directory)
                        shader, output = path / 'source.wgsl', path / 'output'
                        shader.write_text(source)
                        result = subprocess.run(
                            [os.environ['DOE_COMPILER_CLI'], '--shader-path', str(shader),
                             '--out', str(output), '--target', target],
                            capture_output=True, text=True, timeout=10)
                        self.assertEqual(result.returncode, 0, result.stderr)
                        self.assertTrue(output.exists())
                        if target == 'spirv':
                            validation = subprocess.run(
                                [os.environ['SPIRV_VAL'], '--target-env', 'vulkan1.1', str(output)],
                                capture_output=True, text=True, timeout=10)
                            self.assertEqual(validation.returncode, 0, validation.stderr)
                            actual = []
                            for opcode, operands in decode(output.read_bytes()):
                                if opcode == 5:  # OpName: id, exact NUL-terminated UTF-8 bytes.
                                    data = struct.pack('<' + 'I' * (len(operands) - 1), *operands[1:])
                                    actual.append(data.split(b'\0', 1)[0].decode('ascii'))
                            # Ordinary helper calls may be inlined; only surviving
                            # declarations promise OpName identity.
                            for name in (resource, entry, shared):
                                self.assertIn(name, actual)
                        else:
                            text = output.read_text()
                            self.assertTrue(text)
                            if length > 63:
                                self.assertIn('doe_long_entry_', text)

    def compile(self, source, target='spirv'):
        with tempfile.TemporaryDirectory(prefix='doe-names-') as directory:
            shader, output = Path(directory) / 'source.wgsl', Path(directory) / 'output'
            shader.write_bytes(source if isinstance(source, bytes) else source.encode())
            result = subprocess.run([os.environ['DOE_COMPILER_CLI'], '--shader-path', str(shader), '--out', str(output),
                                     '--target', target], capture_output=True, text=True, timeout=10)
            return output.read_bytes() if result.returncode == 0 else None

    def test_unicode_names(self):
        for name in ('\u00e9t\u00e9', '\u5024', 'a\u0301', '\U00020000', '\u0394x', '_\u0394'):
            source = (f'@group(0)@binding(0)var<storage,read_write>r{name}:u32;struct S{name}{{{name}:u32}}'
                      f'@compute @workgroup_size(1)fn {name}(){{let l{name}=S{name}(7u);r{name}=l{name}.{name};}}')
            for target in ('spirv', 'msl', 'hlsl'):
                with self.subTest(name=name, target=target):
                    text = self.compile(source, target)
                    self.assertIsNotNone(text)
                    if target != 'spirv':
                        self.assertIn(b'doe_long_entry_', text)
                        self.assertTrue(text.isascii())
        main = '@compute @workgroup_size(1)fn main(){let %s=1;}'
        # Names that look alike are different names; neither form is normalized.
        self.assertIsNotNone(self.compile(main % '\u00e9=1;let e\u0301'))
        for name in ('\u0301a', 'a\u00d7b', '\u2603', '\u00b7', '\U0001f600'):
            self.assertIsNone(self.compile(main % name), name)
        for name in (b'\xc3', b'\xc0\xaf', b'\xed\xa0\x80', b'\xf4\x90\x80\x80', b'a\xff'):
            self.assertIsNone(self.compile((main % 'N').encode().replace(b'N', name)), name)

    def test_blankspace_and_comments(self):
        main = '@compute%s@workgroup_size(1)fn main(){}'
        for blank in '\t\n\v\f\r\u0085\u200e\u200f\u2028\u2029':
            self.assertIsNotNone(self.compile(main % blank), ascii(blank))
        for end in '\n\v\f\r\u0085\u2028\u2029':
            self.assertIsNotNone(self.compile(f'// note{end}{main % " "}'), ascii(end))
            self.assertIsNone(self.compile(f'// note{end}not WGSL'), ascii(end))
        for other in '\u00a0\u200e\u3000':
            self.assertIsNotNone(self.compile(f'// note{other}not WGSL\n{main % " "}'), ascii(other))

    def test_module_names_hide_enumerants(self):
        main = '@compute @workgroup_size(1)fn main(){%s}'
        for word, use in (('read', 'var<storage,read>x:i32;'), ('read_write', 'var<storage,read_write>x:i32;'),
                          ('storage', 'var<storage>x:i32;'), ('uniform', 'var<uniform>x:i32;')):
            use = '@group(0)@binding(0)' + use
            for hidden in (f'const {word}=1;', f'fn {word}(){{}}', f'struct {word}{{a:i32}}', f'var<private>{word}:i32;'):
                self.assertIsNone(self.compile(hidden + use + main % ''), hidden)
                self.assertIsNone(self.compile(use + main % '' + hidden), hidden)
                self.assertIsNotNone(self.compile(hidden + main % ''), hidden)
            self.assertIsNotNone(self.compile(use + main % f'let {word}=1;'), word)


if __name__ == '__main__':
    unittest.main()
